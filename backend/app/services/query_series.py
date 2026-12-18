"""Aggregate the same bounded study heartbeats as learning_metrics, in Beijing time."""
from collections import Counter, defaultdict
from datetime import timedelta, timezone
from sqlalchemy import select
from app.models.study_log import StudyLog
from app.services.learning_metrics import bounds, BJ
from app.core.exceptions import BadRequestException


async def series(db, people, start, end, bucket, cumulative, count):
    days = (end-start).days + 1
    if days > 366 or (days > 300 and bucket == "day"):
        raise BadRequestException("按日最多查询300天，按月或时段最多查询366天")
    lo, hi = bounds(start, end)
    def period(d):
        return d.strftime("%Y-%m") if bucket == "month" else d.isoformat()
    totals, users = Counter(), defaultdict(set)
    for i in range(0, len(people), 200):
        stmt = select(StudyLog.user_id, StudyLog.created_at, StudyLog.seconds).where(
            StudyLog.user_id.in_([p.id for p in people[i:i+200]]), StudyLog.seconds > 0,
            StudyLog.created_at >= lo, StudyLog.created_at < hi)
        async for uid, stamp, seconds in await db.stream(stmt):
            local = (stamp if stamp.tzinfo else stamp.replace(tzinfo=timezone.utc)).astimezone(BJ)
            k = (local.weekday(),local.hour) if bucket == "hour" else period(local.date())
            totals[k] += min(20, seconds)
            if count:
                users[k].add(uid)
    key = ("累计" if cumulative else "") + ("学习人数" if count else "有效秒数")
    if not totals:
        return [], key
    if bucket == "hour":
        return [(d*24+h, {"日期":"周"+"一二三四五六日"[d],"时段":f"{h:02d}:00",key:totals[d,h]})
                for d in range(7) for h in range(24)], key
    rows, seen, running = [], set(), 0
    for i,k in enumerate(dict.fromkeys(period(start+timedelta(days=j)) for j in range(days))):
        running += totals[k]
        seen.update(users[k])
        value = len(seen if cumulative else users[k]) if count else running if cumulative else totals[k]
        rows.append((i, {"日期":k,key:value}))
    return rows, key
