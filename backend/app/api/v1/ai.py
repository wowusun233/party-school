"""AI feature router — NL query, recommendations, and learning evaluations."""

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_db
from app.schemas.ai import (
    ChatRequest,
    ChatResponse,
    EvaluationResponse,
    FollowupRequest,
    FollowupResponse,
    NLQueryRequest,
    NLQueryResponse,
    QuestionAnalysisRequest,
    QuestionAnalysisResponse,
    RecommendationResponse,
)
from app.services.ai_service import ai_service

router = APIRouter(prefix="/ai", tags=["AI功能"])


@router.get("/nl-query/history")
async def get_nl_query_history(
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Get the current user's NL query history."""
    from sqlalchemy import select as sa_select
    from app.models.ai_log import AiNlQueryLog
    result = await db.execute(
        sa_select(AiNlQueryLog)
        .where(AiNlQueryLog.user_id == current_user.id)
        .order_by(AiNlQueryLog.created_at.desc())
        .limit(50)
    )
    logs = result.scalars().all()
    return [
        {
            "id": log.id,
            "query_text": log.query_text,
            "generated_sql": log.generated_sql,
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
    current_user=Depends(get_current_user),
):
    """Delete a single NL query history record. Own records only."""
    from sqlalchemy import delete as sa_delete
    from app.models.ai_log import AiNlQueryLog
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
    result = await ai_service.nl_query(db, current_admin.id, body.query_text)
    return result


@router.get("/recommendations", response_model=list[RecommendationResponse])
async def get_recommendations(
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Get personalized learning recommendations. Any authenticated user."""
    result = await ai_service.get_recommendations(db, current_user.id)
    return result


@router.post("/evaluation/me", response_model=EvaluationResponse)
async def trigger_my_evaluation(
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Trigger an AI evaluation for the current user. Any authenticated user."""
    result = await ai_service.generate_evaluation(db, current_user.id)
    return result


@router.post("/evaluation/{user_id}", response_model=EvaluationResponse)
async def trigger_evaluation(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
):
    """Trigger an AI evaluation for a specific user. Admin role required."""
    result = await ai_service.generate_evaluation(db, user_id)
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
        source=body.source,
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
            db, body.content_id, messages, current_user, body.source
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
    items = await ai_service.followups(db, body.content_id, body.question, body.answer)
    return {"items": items}
