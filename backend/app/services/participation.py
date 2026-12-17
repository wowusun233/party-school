"""直接归属本组织的在用学员与支部书记。所有人数按用户去重。"""
from sqlalchemy import func, select, cast, Integer
from app.models.ai_log import AiEvaluationLog as Log
from app.models.user import User
from app.models.study_log import StudyLog
from app.models.learning_record import LearningRecord
from app.models.test import Test
from app.models.test_result import TestResult as Result
from app.services.learning_metrics import bounds, scored_result, avg


def learners():
    return (User.status == "active") & User.role.in_(("member", "branch_secretary"))


def formal_best(*conditions):
    return (select(Result.user_id, Result.test_id,
                   func.max(100.0 * Result.total_score / Result.max_score).label("score"),
                   func.max(cast(Result.is_passed, Integer)).label("passed"))
            .join(Test, Test.id == Result.test_id)
            .where(Test.test_type == "formal_exam", *scored_result(), *conditions)
            .group_by(Result.user_id, Result.test_id).subquery())


async def exam_summary(db, *conditions):
    best = formal_best(*conditions)
    row = (await db.execute(select(func.count(best.c.score), func.avg(best.c.score),
                                   func.count(best.c.passed), func.sum(best.c.passed)))).one()
    return dict(completed_tests=row[0], passed_tests=int(row[3]) if row[2] else None, avg_score=round(float(row[1]), 1) if row[1] is not None else None,
                pass_rate=round(100 * int(row[3]) / row[2], 1) if row[2] else None)


def scoring_basis(ev):
    return (ev.get("version"), tuple(sorted((ev.get("weights") or {}).items())),
            tuple(sorted(d["name"] for d in ev.get("details", []) if d.get("weight") and d.get("score") is not None)))


async def organization_stats(db, user, start, end, current=None):
    if not user.org_id:
        return {}
    lo, hi = bounds(start, end)
    ids = select(User.id).where(learners(), User.org_id == user.org_id)
    total = await db.scalar(select(func.count()).select_from(ids.subquery()))
    studying = select(StudyLog.user_id).where(StudyLog.user_id.in_(ids), StudyLog.seconds > 0,
                StudyLog.created_at >= lo, StudyLog.created_at < hi).union(
        select(LearningRecord.user_id).where(LearningRecord.user_id.in_(ids),
                LearningRecord.completed_at >= lo, LearningRecord.completed_at < hi,
                LearningRecord.status == "completed"))
    studied = await db.scalar(select(func.count()).select_from(studying.subquery()))
    attempts = dict((await db.execute(select(Test.test_type, func.count(func.distinct(Result.user_id)))
        .join(Result, Result.test_id == Test.id).where(Result.user_id.in_(ids), *scored_result(),
            Result.submit_time >= lo, Result.submit_time < hi).group_by(Test.test_type))).all())
    logs = await db.execute(select(Log.user_id, Log.composite_score, Log.evidence)
        .where(Log.user_id.in_(ids), Log.evaluation_period_start == start,
               Log.evaluation_period_end == end, Log.composite_score.isnot(None))
        .order_by(Log.created_at.desc(), Log.id.desc()))
    valid = {}
    for uid, score, evidence in logs:
        valid.setdefault(uid, (float(score), evidence or {}))
    if current is not None and current[0] is not None and user.role in ("member","branch_secretary") and user.status == "active":
        valid[user.id] = current
    basis = scoring_basis(valid.get(user.id, (None, {}))[1])
    comparable = {uid: s for uid, (s, ev) in valid.items() if basis[0] and basis[2] and scoring_basis(ev) == basis}
    peers = [s for uid, s in comparable.items() if uid != user.id]
    rank = (1 + sum(s > comparable[user.id] for s in peers)
            if user.id in comparable and len(comparable) >= 2 else None)
    message = f"所在组织共有{total}名成员，本期有{len(valid)}名成员生成有效评估报告。"
    message += (f"同口径可比较{len(comparable)}人（含本人），排名第{rank}。" if rank else
                "可比较样本不足，暂不展示评估排名。")
    return dict(org_total=total, learning_count=studied, exam_participants=attempts.get("formal_exam", 0),
                practice_participants=attempts.get("practice", 0), evaluation_count=len(valid),
                comparable_count=len(comparable), peer_count=len(peers), peer_average=avg(peers),
                evaluation_rank=rank, organization_note=message)
