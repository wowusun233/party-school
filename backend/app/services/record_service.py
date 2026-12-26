"""Learning record service — progress tracking, start/update, summaries.

进度判定规则（服务端为准，客户端只上报"事实"）：

* **阅读比例 read_ratio**：客户端上报"已滚动到的位置 / 全文高度"（0~1），
  服务端取历史最大值，只增不减。
* **目标时长 target_seconds**：文章按正文字数 / 1800 字每分钟估算，
  下限 10 秒、上限 300 秒；视频取视频时长。
* **有效时长 duration_seconds**：每次心跳累加，单次最多计 20 秒；
  同一内容每天最多累计 `目标时长 × 1.5`，防止挂机刷时长。
* **进度** = min(阅读比例, 有效时长 / 目标时长) × 100。
* **完成** = 阅读比例 ≥ 0.90 且 有效时长 ≥ 目标时长 × 0.80。

旧版客户端只传 progress_percent，这里把它当作 read_ratio 使用，
但仍要满足时长条件才能完成 —— 即"划到底就 100%"不会再成立。
"""

import re
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.services.participation import learners as eligible_member
from app.core.exceptions import NotFoundException
from app.core.pagination import PaginationParams, paginate
from app.core.sql_compat import sql_if
from app.models.learning_content import LearningContent
from app.models.learning_record import (
    LearningRecord,
    RecordStatusEnum,
)
from app.models.learning_task import LearningTask
from app.models.organization import Organization
from app.models.study_log import StudyLog
from app.models.user import User
from app.repositories.base import BaseRepository
from app.schemas.record import RecordCreate

# ── 判定参数 ────────────────────────────────────────────────────────
CHARS_PER_MINUTE = 1800         # 中文阅读速度估算（30 字/秒：300 字≈10 秒，1800 字≈60 秒）
MIN_TARGET_SECONDS = 10         # 再短的文章也要求 10 秒
MAX_TARGET_SECONDS = 300        # 再长的文章最多要求 5 分钟
MAX_HEARTBEAT_SECONDS = 20      # 单次心跳最多计入 20 秒
DAILY_CAP_MULTIPLIER = 1.5      # 同一内容每天累计上限 = 目标时长 × 1.5
COMPLETE_READ_RATIO = 0.90      # 完成所需阅读比例
COMPLETE_TIME_RATIO = 0.80      # 完成所需时长比例
POINTS_PER_COMPLETION = 10      # 每完成一篇内容 +10 分


def _content_kind(content: LearningContent) -> str:
    ct = getattr(content, "content_type", "")
    return getattr(ct, "value", str(ct)) or ""


def _plain_chars(text: Optional[str]) -> int:
    if not text:
        return 0
    from html import unescape
    text = re.sub(r"(?is)<(script|style)\b[^>]*>.*?</\1>|<!--.*?-->|<[^>]+>", "", text)
    return len(re.sub(r"[\s\u200b-\u200f\u2060\ufeff\xad]", "", unescape(text)))


def compute_target_seconds(content: LearningContent) -> int:
    """该内容要求的学习时长（秒）。"""
    if _content_kind(content) == "video":
        dur = int(getattr(content, "video_duration", 0) or 0)
        return max(30, min(dur if dur > 0 else 60, 3600))
    chars = _plain_chars(getattr(content, "body_text", "") or "")
    if chars <= 0:
        return MIN_TARGET_SECONDS
    secs = chars * 60 // CHARS_PER_MINUTE
    return int(max(MIN_TARGET_SECONDS, min(MAX_TARGET_SECONDS, secs)))


def progress_facts(content, record=None):
    """心跳、任务和推荐使用同一条记录，不从百分比反推时长。"""
    from math import ceil
    target = compute_target_seconds(content)
    required = ceil(target * COMPLETE_TIME_RATIO)
    studied = max(0, int(getattr(record, "duration_seconds", 0) or 0))
    video = _content_kind(content) == "video"
    read = 0 if video else min(1, max(0, float(getattr(record, "read_ratio", 0) or 0)))
    ratio = min(studied / target, 1 if video else read)
    completed = (getattr(record, "status", None) == "completed" or
                 (studied >= required and (video or read >= COMPLETE_READ_RATIO)))
    return dict(target_seconds=target, required_seconds=required, studied_seconds=studied,
                remaining_seconds=0 if completed else max(0, required - studied),
                read_ratio=read, progress_percent=100 if completed else round(100 * ratio, 1),
                is_completed=completed)


def duration_text(seconds):
    minutes, rest = divmod(seconds, 60)
    if not minutes:
        return f"{rest}秒"
    return f"{minutes}分{rest}秒" if rest else f"{minutes}分钟"


def remaining_text(facts):
    if facts["is_completed"]:
        return "已完成"
    remaining = facts["remaining_seconds"]
    if not remaining:
        return "请继续阅读正文"
    return ("还需" if facts["studied_seconds"] or facts["read_ratio"] else "约需") + duration_text(remaining)


def _day_start() -> datetime:
    now = datetime.now(timezone(timedelta(hours=8)))
    return now.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)


async def _reload(db: AsyncSession, record_id: int) -> LearningRecord:
    result = await db.execute(
        select(LearningRecord)
        .options(
            selectinload(LearningRecord.content),
            selectinload(LearningRecord.task),
        )
        .where(LearningRecord.id == record_id)
    )
    return result.scalar_one()


async def _apply_progress(
    db: AsyncSession,
    user_id: int,
    content: LearningContent,
    task_id: Optional[int],
    elapsed_seconds: int,
    read_ratio: float,
) -> LearningRecord:
    """核心：累加时长、更新阅读比例、重算进度、按规则判定完成。"""
    if task_id is not None:
        from app.models.learning_task import TaskContentItem
        from app.services.task_state import task_state
        task = await db.scalar(select(LearningTask).join(TaskContentItem, TaskContentItem.task_id == LearningTask.id)
                    .join(User, User.org_id == LearningTask.org_id)
                    .where(User.id == user_id, LearningTask.id == task_id, TaskContentItem.content_id == content.id))
        if not task or not task_state(task)["can_study"]:
            raise NotFoundException("任务未开放或已关闭")
    target = compute_target_seconds(content)

    # 单次心跳截断
    elapsed = int(max(0, min(int(elapsed_seconds or 0), MAX_HEARTBEAT_SECONDS)))
    ratio = float(max(0.0, min(1.0, float(read_ratio or 0))))

    result = await db.execute(
        select(LearningRecord).where(
            LearningRecord.user_id == user_id,
            LearningRecord.content_id == content.id,
            LearningRecord.task_id == task_id,
        )
    )
    record = result.scalar_one_or_none()
    if record is None:
        record = LearningRecord(
            user_id=user_id,
            content_id=content.id,
            task_id=task_id,
            duration_seconds=0,
            progress_percent=0.0,
            read_ratio=0.0,
            target_seconds=target,
            status=RecordStatusEnum.in_progress,
            started_at=datetime.now(timezone.utc),
        )
        db.add(record)
        await db.flush()

    # 当日该内容的学习秒数（含本次之前的流水）。
    # 按「同一内容 + 同一任务」统计：同一篇文章可能同时挂在多个学习任务下，
    # 各自的记录独立推进，不能因为另一条任务已累计到上限就把这条也卡住。
    task_cond = StudyLog.task_id.is_(None) if task_id is None else StudyLog.task_id == task_id
    day_used = (
        await db.execute(
            select(func.coalesce(func.sum(StudyLog.seconds), 0)).where(
                StudyLog.user_id == user_id,
                StudyLog.content_id == content.id,
                task_cond,
                StudyLog.created_at >= _day_start(),
            )
        )
    ).scalar() or 0
    day_cap = int(target * DAILY_CAP_MULTIPLIER)
    elapsed = max(0, min(elapsed, day_cap - int(day_used)))

    is_video = _content_kind(content) == "video"
    record.duration_seconds = int(record.duration_seconds or 0) + elapsed
    record.target_seconds = target

    record.read_ratio = 0 if is_video else max(float(record.read_ratio or 0), ratio)
    facts = progress_facts(content, record)
    record.progress_percent = facts["progress_percent"]
    can_complete = facts["is_completed"]
    if can_complete and record.status != RecordStatusEnum.completed:
        record.status = RecordStatusEnum.completed
        record.completed_at = datetime.now(timezone.utc)

    if elapsed > 0:
        db.add(
            StudyLog(
                user_id=user_id,
                content_id=content.id,
                task_id=task_id,
                seconds=elapsed,
            )
        )

    await db.commit()
    return await _reload(db, record.id)


async def start_or_update_record(
    db: AsyncSession,
    user_id: int,
    data: RecordCreate,
) -> LearningRecord:
    """创建或更新学习记录。

    兼容旧客户端：它只传 progress_percent，这里当作阅读比例；
    但完成与否仍由服务端按"时长 + 阅读比例"判定。
    """
    content = await BaseRepository.get_by_id(db, LearningContent, data.content_id)
    if content is None:
        raise NotFoundException("内容不存在")

    return await _apply_progress(
        db=db,
        user_id=user_id,
        content=content,
        task_id=data.task_id,
        elapsed_seconds=data.duration_seconds,
        read_ratio=max(float(data.progress_percent or 0) / 100.0, 0.0),
    )


async def heartbeat(
    db: AsyncSession,
    user_id: int,
    content_id: int,
    task_id: Optional[int],
    elapsed_seconds: int,
    read_ratio: float,
) -> LearningRecord:
    """学习心跳：客户端每 15 秒一次，页面隐藏/长时间无操作时停发。"""
    content = await BaseRepository.get_by_id(db, LearningContent, content_id)
    if content is None:
        raise NotFoundException("内容不存在")
    return await _apply_progress(
        db=db,
        user_id=user_id,
        content=content,
        task_id=task_id,
        elapsed_seconds=elapsed_seconds,
        read_ratio=read_ratio,
    )


async def get_user_records(
    db: AsyncSession,
    user_id: int,
    params: PaginationParams,
    task_id: Optional[int] = None,
) -> dict[str, Any]:
    """Return a paginated list of a user's learning records.

    When ``task_id`` is given, only that task's records are returned. Callers that
    need one task's progress (e.g. the task-detail page) then no longer depend on
    those records happening to fall inside a page of the user's whole history.
    """
    query = (
        select(LearningRecord)
        .options(
            selectinload(LearningRecord.content),
            selectinload(LearningRecord.task),
        )
        .where(LearningRecord.user_id == user_id)
        .order_by(LearningRecord.updated_at.desc())
    )

    if task_id is not None:
        query = query.where(LearningRecord.task_id == task_id)

    return await paginate(
        db=db,
        query=query,
        page=params.page,
        page_size=params.page_size,
    )


async def get_task_summary(
    db: AsyncSession,
    task_id: int,
    *,
    allowed_orgs: set[int] | None = None,
) -> list[dict[str, Any]]:
    """Return learning progress summary per user for a given task."""
    task = await BaseRepository.get_by_id(db, LearningTask, task_id)
    if task is None or (allowed_orgs is not None and task.org_id not in allowed_orgs):
        raise NotFoundException("学习任务不存在")

    # Total content items in this task — query directly to avoid async lazy-load
    from app.models.learning_task import TaskContentItem
    count_result = await db.execute(
        select(func.count(TaskContentItem.id)).where(TaskContentItem.task_id == task_id)
    )
    total_items = count_result.scalar() or 0

    # 既校验任务归属，也按学员当前所属组织限定明细，防止调离人员跨范围展示。
    conditions = [LearningRecord.task_id == task_id]
    if allowed_orgs is not None:
        conditions.append(User.org_id.in_(allowed_orgs))
    result = await db.execute(
        select(
            LearningRecord.user_id,
            User.real_name,
            Organization.name,
            func.sum(
                sql_if(
                    LearningRecord.status == RecordStatusEnum.completed, 1, 0
                )
            ).label("completed"),
            func.max(LearningRecord.progress_percent).label("max_progress"),
        )
        .join(User, User.id == LearningRecord.user_id)
        .outerjoin(Organization, Organization.id == User.org_id)
        .where(*conditions)
        .group_by(LearningRecord.user_id, User.real_name, Organization.name)
    )

    summaries = []
    for row in result:
        completed = int(row.completed) if row.completed else 0
        summaries.append({
            "user_id": row.user_id,
            "real_name": row.real_name,
            "org_name": row.name or "",
            "completed_count": completed,
            "total_count": total_items,
            "progress_percent": float(row.max_progress) if row.max_progress else 0.0,
        })

    return summaries


# ── 积分与排行榜 ────────────────────────────────────────────────────

def compute_points(completed_count: int, study_seconds: int) -> int:
    """经验值 = 完成篇数 × 10 + 有效学习分钟数。"""
    return int(completed_count) * POINTS_PER_COMPLETION + int(study_seconds) // 60


def _period_start(period: str) -> Optional[datetime]:
    now = datetime.now(timezone(timedelta(hours=8)))
    if period == "day":
        return now.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)
    if period == "week":
        return (now - timedelta(days=now.weekday())).replace(
            hour=0, minute=0, second=0, microsecond=0
        ).astimezone(timezone.utc)
    if period == "month":
        return now.replace(day=1, hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)
    return None  # all


async def get_leaderboard(
    db: AsyncSession,
    current_user: User,
    period: str = "week",
    scope: str = "all",
    limit: int = 50,
    *,
    org_id: int | None = None,
) -> dict[str, Any]:
    """学习排行榜。

    period: day / week / month / all
    scope : all（全部）/ org（本组织）

    在用学员和支部书记均参与，依次按积分、有效秒数和用户编号排序。
    """

    since = _period_start(period)

    dur_q = select(StudyLog.user_id, func.coalesce(func.sum(StudyLog.seconds), 0).label("secs"))
    if since is not None:
        dur_q = dur_q.where(StudyLog.created_at >= since)
    dur_q = dur_q.group_by(StudyLog.user_id)
    dur_rows = {row.user_id: int(row.secs or 0) for row in (await db.execute(dur_q))}

    comp_q = select(
        LearningRecord.user_id,
        func.count(LearningRecord.id).label("cnt"),
    ).where(LearningRecord.status == RecordStatusEnum.completed)
    if since is not None:
        comp_q = comp_q.where(LearningRecord.completed_at >= since)
    comp_q = comp_q.group_by(LearningRecord.user_id)
    comp_rows = {row.user_id: int(row.cnt or 0) for row in (await db.execute(comp_q))}

    # 在用学员和支部书记，没有学习记录时积分为零。
    uq = select(User).where(
        eligible_member(),
    )
    if scope == "org":
        target = current_user.org_id if org_id is None else org_id
        uq = uq.where(User.org_id == target, User.org_id.isnot(None))
    users = (await db.execute(uq)).scalars().all()

    rows = []
    for u in users:
        secs = dur_rows.get(u.id, 0)
        comp = comp_rows.get(u.id, 0)
        rows.append({
            "user_id": u.id,
            "real_name": u.real_name,
            "avatar_url": u.avatar_url or "",
            "gender": (getattr(u.gender, "value", None) or "").lower(),
            "org_id": u.org_id,
            "org_name": "",
            "study_seconds": secs,
            "study_minutes": secs // 60,
            "completed_count": comp,
            "points": compute_points(comp, secs),
        })

    # 组织名
    org_ids = {r["org_id"] for r in rows if r["org_id"]}
    if org_ids:
        org_rows = await db.execute(
            select(Organization.id, Organization.name).where(Organization.id.in_(org_ids))
        )
        org_map = {oid: name for oid, name in org_rows}
        for r in rows:
            r["org_name"] = org_map.get(r["org_id"], "")

    rows.sort(key=lambda r: (-r["points"], -r["study_seconds"], r["user_id"]))
    for i, r in enumerate(rows, start=1):
        r["rank"] = i

    my = next((r for r in rows if r["user_id"] == current_user.id), None)
    return {
        "period": period,
        "scope": scope,
        "entries": rows[: max(1, min(limit, 100))],
        "my_rank": my["rank"] if my else 0,
        "my_points": my["points"] if my else 0,
        "my_study_minutes": my["study_minutes"] if my else 0,
        "my_completed": my["completed_count"] if my else 0,
        "total_users": len(rows),
    }


async def get_my_stats(db: AsyncSession, user_id: int) -> dict[str, Any]:
    """我的学习概览：今日/本周时长、完成数、经验值、周排名。"""
    day_start = _period_start("day")
    week_start = _period_start("week")

    today_secs = (
        await db.execute(
            select(func.coalesce(func.sum(StudyLog.seconds), 0)).where(
                StudyLog.user_id == user_id, StudyLog.created_at >= day_start
            )
        )
    ).scalar() or 0
    week_secs = (
        await db.execute(
            select(func.coalesce(func.sum(StudyLog.seconds), 0)).where(
                StudyLog.user_id == user_id, StudyLog.created_at >= week_start
            )
        )
    ).scalar() or 0
    total_secs = (
        await db.execute(
            select(func.coalesce(func.sum(StudyLog.seconds), 0)).where(
                StudyLog.user_id == user_id
            )
        )
    ).scalar() or 0
    comp = (
        await db.execute(
            select(func.count(LearningRecord.id)).where(
                LearningRecord.user_id == user_id,
                LearningRecord.status == RecordStatusEnum.completed,
            )
        )
    ).scalar() or 0

    return {
        "today_minutes": int(today_secs) // 60,
        "week_minutes": int(week_secs) // 60,
        "total_minutes": int(total_secs) // 60,
        "completed_count": int(comp),
        "points": compute_points(int(comp), int(total_secs)),
    }


async def get_org_leaderboard(
    db: AsyncSession,
    current_user: User,
    period: str = "week",
    limit: int = 50,
) -> dict[str, Any]:
    """支部排行榜。

    统计口径：
    * 支部人均经验值 = 支部成员总积分 / 支部成员数（含 0 分成员）
    * 支部总积分、总学习分钟、完成篇数一并返回
    总分也相同时按组织编号稳定排序。
    """

    since = _period_start(period)

    dur_q = select(StudyLog.user_id, func.coalesce(func.sum(StudyLog.seconds), 0).label("secs"))
    if since is not None:
        dur_q = dur_q.where(StudyLog.created_at >= since)
    dur_q = dur_q.group_by(StudyLog.user_id)
    dur_rows = {row.user_id: int(row.secs or 0) for row in (await db.execute(dur_q))}

    comp_q = select(
        LearningRecord.user_id,
        func.count(LearningRecord.id).label("cnt"),
    ).where(LearningRecord.status == RecordStatusEnum.completed)
    if since is not None:
        comp_q = comp_q.where(LearningRecord.completed_at >= since)
    comp_q = comp_q.group_by(LearningRecord.user_id)
    comp_rows = {row.user_id: int(row.cnt or 0) for row in (await db.execute(comp_q))}

    uq = select(User).where(
        eligible_member(),
        User.org_id.isnot(None),
    )
    users = (await db.execute(uq)).scalars().all()

    org_rows = await db.execute(select(Organization.id, Organization.name))
    org_names = {oid: name for oid, name in org_rows}

    buckets: dict[int, dict[str, Any]] = {}
    for u in users:
        b = buckets.setdefault(u.org_id, {
            "org_id": u.org_id,
            "org_name": org_names.get(u.org_id, ""),
            "member_count": 0,
            "total_points": 0,
            "total_seconds": 0,
            "completed_count": 0,
        })
        secs = dur_rows.get(u.id, 0)
        comp = comp_rows.get(u.id, 0)
        b["member_count"] += 1
        b["total_seconds"] += secs
        b["completed_count"] += comp
        b["total_points"] += compute_points(comp, secs)

    entries = []
    for b in buckets.values():
        members = b["member_count"]
        entries.append({
            "org_id": b["org_id"],
            "org_name": b["org_name"] or "未命名支部",
            "member_count": b["member_count"],
            "total_points": b["total_points"],
            "avg_points": round(b["total_points"] / members, 1),
            "total_minutes": b["total_seconds"] // 60,
            "completed_count": b["completed_count"],
        })

    entries.sort(key=lambda e: (-e["avg_points"], -e["total_points"], e["org_id"]))
    for i, e in enumerate(entries, start=1):
        e["rank"] = i

    my_org = next((e for e in entries if e["org_id"] == current_user.org_id), None)
    return {
        "period": period,
        "entries": entries[: max(1, min(limit, 100))],
        "my_org_rank": my_org["rank"] if my_org else 0,
        "my_org_name": (my_org or {}).get("org_name", ""),
        "my_org_points": (my_org or {}).get("total_points", 0),
        "total_orgs": len(entries),
    }
