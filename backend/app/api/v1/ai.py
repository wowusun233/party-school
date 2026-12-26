"""AI feature router — NL query, recommendations, and learning evaluations."""

from fastapi import APIRouter, Depends, Request, Query
from typing import Literal
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_db
from app.schemas.ai import (
    ChatRequest,
    ChatResponse,
    EvaluationRequest, EvaluationResponse,
    FollowupRequest,
    FollowupResponse,
    NLQueryRequest, QueryViewExport,
    NLQueryResponse,
    QuestionAnalysisRequest,
    QuestionAnalysisResponse,
    RecommendationResponse,
)
from app.services.ai_service import ai_service
from app.services.org_scope import org_match, resolve_org_filter

router = APIRouter(prefix="/ai", tags=["AI功能"])


@router.get("/assistant/options")
async def assistant_options(org_id: int | None = None, days: int = Query(7, ge=1, le=90),
                            db: AsyncSession = Depends(get_db), user=Depends(get_current_admin)):
    from app.services.assistant_options import options
    return await options(db, user, org_id, days)


@router.get("/nl-query/history")
async def get_nl_query_history(
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Get the current user's NL query history."""
    from sqlalchemy import select as sa_select
    from app.models.ai_log import AiNlQueryLog as Log
    from app.services.learning_query import assistant_scope
    scope = await assistant_scope(db, current_user)
    # Read metadata only. Older authorized results must not disappear behind
    # 50 newer records from a different posting.
    stmt = (
        sa_select(
            Log.id, Log.query_text, Log.is_success, Log.elapsed_ms, Log.created_at,
            Log.query_params["assistant_scope"].label("scope"),
            Log.query_params["verified"].as_boolean().label("verified"),
            Log.query_params["favorite"].as_boolean().label("favorite"),
            Log.response_data["root_id"].as_integer().label("root_id"),
            Log.response_data["turn"].as_integer().label("turn"),
        )
        .where(Log.user_id == current_user.id)
        .order_by(Log.created_at.desc(), Log.id.desc())
    )
    if scope is None:
        stmt = stmt.limit(50)
    result = await db.stream(stmt.execution_options(yield_per=50))
    logs = []
    try:
        async for log in result:
            if scope is not None and (not log.verified or log.scope != scope):
                continue
            logs.append(log)
            if len(logs) == 50:
                break
    finally:
        await result.close()
    return [
        {
            "id": log.id,
            "query_text": log.query_text,
            "root_id": log.root_id or log.id,
            "turn": log.turn or 1,
            "available": bool(log.verified),
            "favorite": bool(log.favorite),
            "is_success": log.is_success,
            "elapsed_ms": log.elapsed_ms,
            "created_at": log.created_at.isoformat() if log.created_at else None,
        }
        for log in logs
    ]


@router.delete("/nl-query/{log_id}")
async def delete_nl_query_log(
    log_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Delete a single NL query history record. Own records only."""
    from sqlalchemy import delete as sa_delete
    from app.models.ai_log import AiNlQueryLog
    if current_user.role == "branch_secretary":
        from app.services.learning_query import snapshot
        await snapshot(db, current_user, log_id)
    await db.execute(
        sa_delete(AiNlQueryLog).where(
            AiNlQueryLog.id == log_id,
            AiNlQueryLog.user_id == current_user.id,
        )
    )
    await db.commit()
    return {"message": "已删除"}


@router.post("/nl-query", response_model=NLQueryResponse)
async def nl_query(
    body: NLQueryRequest,
    db: AsyncSession = Depends(get_db),
    current_admin=Depends(get_current_admin),
):
    """Natural-language data query. Admin role required."""
    result = await ai_service.nl_query(db, current_admin, body)
    return result


@router.get("/nl-query/history/{log_id}")
async def query_snapshot(log_id: int, db: AsyncSession = Depends(get_db), user=Depends(get_current_admin)):
    from app.services.learning_query import snapshot
    log = await snapshot(db, user, log_id)
    return dict(log.response_data, id=log.id)


@router.put("/nl-query/history/{log_id}/favorite")
async def favorite(log_id: int, db: AsyncSession = Depends(get_db), user=Depends(get_current_admin)):
    from app.services.learning_query import snapshot
    log = await snapshot(db, user, log_id)
    log.query_params = dict(log.query_params, favorite=not log.query_params.get("favorite"))
    await db.commit()
    return {"saved": True}


@router.get("/nl-query/history/{log_id}/export")
async def query_export(log_id: int, format: Literal["xlsx","pdf"], db: AsyncSession = Depends(get_db),
                       user=Depends(get_current_admin)):
    from app.services.learning_query import snapshot
    from app.services.learning_export import excel
    from fastapi.concurrency import run_in_threadpool
    log = await snapshot(db, user, log_id)
    result = log.response_data
    if format == "xlsx":
        return excel(result["data"])
    from app.services.learning_pdf import query_pdf
    return await run_in_threadpool(query_pdf, log.query_text, result)


@router.post("/nl-query/history/{log_id}/view")
async def export_view(log_id: int, format: Literal["xlsx","pdf"], body: QueryViewExport,
                      db: AsyncSession = Depends(get_db), user=Depends(get_current_admin)):
    from app.services.learning_query import snapshot
    from app.services.learning_export import excel
    from app.core.exceptions import BadRequestException
    from fastapi.concurrency import run_in_threadpool
    log = await snapshot(db, user, log_id)
    rows = log.response_data["data"]
    if len(set(body.indices)) != len(body.indices) or any(i < 0 or i >= len(rows) for i in body.indices):
        raise BadRequestException("筛选范围无效")
    selected = [rows[i] for i in body.indices]
    if format == "xlsx":
        return await run_in_threadpool(excel, selected)
    from app.services.learning_pdf import query_pdf
    result = dict(log.response_data, data=selected)
    if len(selected) != len(rows):
        result.update(answer_text=f"筛选后共 {len(selected)} 条记录。", analysis="", advice="")
    return await run_in_threadpool(query_pdf, log.query_text, result, body.png)


@router.get("/evaluation/history/{log_id}/pdf")
async def evaluation_pdf(log_id: int, db: AsyncSession = Depends(get_db), user=Depends(get_current_user),
                         org_id: int | None = None):
    from app.services.statistics_service import get_evaluation_report
    from app.services.learning_export import pdf, report_lines
    from app.core.exceptions import NotFoundException
    from app.models.ai_log import AiEvaluationLog
    from sqlalchemy import select
    owner = await db.scalar(select(AiEvaluationLog.user_id).where(AiEvaluationLog.id == log_id))
    if user.id != owner and user.role not in ("admin","super_admin","branch_secretary"):
        raise NotFoundException("报告不存在")
    scope = None if user.role == "member" else await resolve_org_filter(db, user, org_id)
    report = await get_evaluation_report(db, log_id, scope)
    return pdf("数智党校 · 学习评估报告", report_lines(report))


@router.get("/recommendations", response_model=list[RecommendationResponse])
async def get_recommendations(
    kind: Literal["all", "weak", "continue", "consolidate", "explore"] = "all",
    topic: str = Query("", max_length=100),
    exclude: str = Query("", max_length=1600),
    hidden: str = Query("", max_length=1600),
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Get personalized learning recommendations. Any authenticated user."""
    omitted = tuple(int(v) for v in exclude.split(",") if v.isdecimal() and len(v) <= 10)[:120]
    feedback = tuple(int(v) for v in hidden.split(",") if v.isdecimal() and len(v) <= 10)[:120]
    result = await ai_service.get_recommendations(db, current_user.id, kind=kind,
                                                  topic=topic.strip(), exclude=omitted, hidden=feedback)
    return result


@router.post("/evaluation/me", response_model=EvaluationResponse)
async def trigger_my_evaluation(
    reuse: bool = False,
    body: EvaluationRequest | None = None,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Trigger an AI evaluation for the current user. Any authenticated user."""
    result = await ai_service.generate_evaluation(db, current_user.id, body and body.start_date, body and body.end_date, reuse=reuse)
    return result


@router.post("/evaluation/{user_id}", response_model=EvaluationResponse)
async def trigger_evaluation(
    user_id: int,
    body: EvaluationRequest | None = None,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
):
    """Trigger an AI evaluation for a specific user. Admin role required."""
    from sqlalchemy import select
    from app.models.user import User
    from app.core.exceptions import NotFoundException
    from app.services.participation import learners

    scope = await resolve_org_filter(db, _admin)
    query = select(User.id).where(User.id == user_id)
    if scope is not None:
        query = query.where(learners(), org_match(User.org_id, scope))
    if await db.scalar(query) is None:
        raise NotFoundException("学员不存在或无权访问")
    result = await ai_service.generate_evaluation(db, user_id, body and body.start_date, body and body.end_date)
    return result


@router.delete("/evaluation/history/{log_id}")
async def delete_evaluation_log(
    log_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Delete a single AI evaluation record. Own records only."""
    from sqlalchemy import delete as sa_delete
    from app.core.exceptions import NotFoundException
    from app.models.ai_log import AiEvaluationLog

    result = await db.execute(
        sa_delete(AiEvaluationLog).where(
            AiEvaluationLog.id == log_id,
            AiEvaluationLog.user_id == current_user.id,
        )
    )
    await db.commit()
    if not result.rowcount:
        raise NotFoundException("评估记录不存在或无权删除")
    return {"message": "已删除"}


@router.get("/evaluation/my-report", response_model=dict)
async def get_my_evaluation_report(
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Get the current user's latest AI evaluation report. Any authenticated user."""
    result = await ai_service.get_evaluation_history(db, current_user.id)
    # Return latest evaluation directly (frontend expects flat object)
    evaluations = result.get("evaluations", [])
    if evaluations:
        return evaluations[0]
    return {}


@router.get("/evaluation/history", response_model=dict)
async def get_evaluation_history(
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Get the current user's evaluation history. Any authenticated user."""
    result = await ai_service.get_evaluation_history(db, current_user.id)
    return result


@router.post("/question-analysis", response_model=QuestionAnalysisResponse)
async def question_analysis(
    body: QuestionAnalysisRequest,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """AI 题目解析：题库有解析则在其基础上深化，没有则从零生成。

    结果按题缓存（questions.ai_analysis）—— 同一道题全站只生成一次。
    答题时按需调用，不预生成。
    """
    return await ai_service.generate_question_analysis(db, body.question_id)


@router.post("/question-analysis/stream")
async def question_analysis_stream(
    body: QuestionAnalysisRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """AI 题目解析（流式，NDJSON 分块）。

    命中缓存时一次性推完；否则边生成边推，只有正常结束才写缓存。
    客户端关闭（弹层点 ✕）时停止消费生成器，上游连接随之关闭。
    """
    async def event_stream():
        async for line in ai_service.question_analysis_stream(db, body.question_id):
            if await request.is_disconnected():
                break
            yield line

    return StreamingResponse(event_stream(), media_type="application/x-ndjson")


@router.post("/chat", response_model=ChatResponse)
async def chat(
    body: ChatRequest,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """AI 助教对话（最小验证版：带单份材料上下文的多轮问答）。

    正文由服务端按 content_id 取，客户端只传 content_id 与最近几轮消息。
    对话不缓存，每轮消耗 token；用量记在日志里便于估算成本。
    """
    return await ai_service.chat(
        db,
        content_id=body.content_id,
        messages=[m.model_dump() for m in body.messages],
        #  current_user 必须传 —— 助手分支要拿它读学员数据。
        #    早先这里漏了，导致老基础库走非流式兜底时**永远报「登录状态异常」**。
        user=current_user,
        source=body.source, hidden=tuple(body.hidden_recommendations),
        recommendation_ids=tuple(body.recommendation_ids), report_id=body.report_id,
    )


@router.post("/chat/stream")
async def chat_stream(
    body: ChatRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """AI 对话（流式，NDJSON 分块）。

    每行一个 JSON：{"type":"delta","text":…} / {"type":"done","tokens":…} / {"type":"error",…}。
    客户端断开（点了「停止生成」）时停止消费生成器，上游连接随之关闭，不再白烧 token。

    **按 content_id 分流两种身份**（服务层里分）：
    - 带 content_id → 文章里的「AI 助教」，只读那篇文章
    - 不带 → 底部圆钮的「AI 助手」，读学员数据 + 页面清单（所以要透传 current_user）
    """
    messages = [m.model_dump() for m in body.messages]

    async def event_stream():
        async for line in ai_service.chat_stream(
            db, body.content_id, messages, current_user, body.source,
            hidden=tuple(body.hidden_recommendations), recommendation_ids=tuple(body.recommendation_ids), report_id=body.report_id
        ):
            if await request.is_disconnected():
                break
            yield line

    return StreamingResponse(event_stream(), media_type="application/x-ndjson")


@router.post("/followups", response_model=FollowupResponse)
async def followups(
    body: FollowupRequest,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """推荐追问：基于材料与刚才的问答生成 3 条问题（前端点开「更多问题」才调用）。"""
    items = await ai_service.followups(db, body.content_id, body.question, body.answer, current_user)
    return {"items": items}
