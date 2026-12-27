"""试卷和考试列表通过真实路由校验跨页检索、时间交集与组织范围。"""
from datetime import datetime
from urllib.parse import urlencode

import pytest
import pytest_asyncio

from app import models as m
from test_policy_workflow import api

pytestmark = pytest.mark.asyncio
DAY = "2026-05-01"
WINDOW = {"start_date": DAY, "end_date": DAY}


@pytest_asyncio.fixture
async def catalog(api):
    async with api.sessions() as db:
        for oid, parent in ((1, None), (2, 1), (3, 2)):
            db.add(m.Organization(id=oid, parent_id=parent, name=f"组织{oid}", org_code=f"O{oid}", org_type="branch"))
        db.add(m.PaperGroup(id=40, title="春季平行卷", set_count=2))
        for pid, title in ((1, "月考%_甲"), (2, "月考%_乙"), (3, "月考%_丙"),
                           (4, "月考普通"), (5, "专题一"), (6, "专题二"), (11, "常规卷")):
            db.add(m.ExamPaper(
                id=pid, title=title, created_by=1, created_at=datetime(2026, 1, 1),
                status="archived" if pid == 3 else "published", total_score=100, pass_score=60,
                duration_minutes=45, paper_group_id=40 if pid in (5, 6) else None,
            ))

        def add(tid, title, org, start, end, *, creator=1, status="published", **paper):
            db.add(m.Test(
                id=tid, title=title, created_by=creator, status=status, test_type="formal_exam",
                created_at=datetime(2026, 1, 1), start_time=start, end_time=end,
                assignments=[m.TestAssignment(assignee_type="org", assignee_id=org)], **paper,
            ))

        prev, today, tomorrow = datetime(2026, 4, 30), datetime(2026, 5, 1), datetime(2026, 5, 2)
        add(1, "单卷", 2, prev, today, paper_id=1)
        add(2, "组卷", 3, datetime(2026, 5, 1, 23, 59, 59, 999999), tomorrow, paper_group_id=40)
        add(3, "多卷", 2, prev, tomorrow, paper_ids=[11, 2, 1])
        add(4, "月考%_次日", 2, tomorrow, datetime(2026, 5, 3))
        add(5, "月考%_前日", 3, prev, datetime(2026, 4, 30, 23, 59, 59, 999999))
        add(6, "上级考试", 1, today, tomorrow, paper_id=1)
        add(7, "月考%_草稿", 2, today, tomorrow, status="draft")
        add(8, "月考%_本人创建", 1, today, tomorrow, creator=4)
        add(9, "其他平行卷", 2, today, tomorrow, paper_ids=[11, 4])
        add(10, "未安排", 2, None, None)
        await db.commit()
    return api


async def test_paper_title_and_status_are_filtered_before_pagination(catalog):
    for page, pid in ((1, 2), (2, 1)):
        query = urlencode(dict(page=page, page_size=1, keyword="  月考%_  ", status="published"))
        data = await catalog("/papers/?" + query, uid=4)
        assert data["total"] == data["total_pages"] == 2
        assert [item["id"] for item in data["items"]] == [pid]
    assert (await catalog("/papers/?keyword=%20%20")) == await catalog("/papers/")
    await catalog("/papers/?keyword=月考", uid=3, status=403)


@pytest.mark.parametrize("keyword,expected", [
    ("  月考%_  ", [8, 7, 6, 5, 4, 3, 1]),
    ("甲", [6, 3, 1]),  # ID 1 不能误命中 [11, 4]
    ("春季平行", [2]),
    ("专题", [2]),  # 两套组内卷都命中时，考试只计一次
    ("专题二", [2]),
    ("常规卷", [9, 3]),
    ("不存在", []),
])
async def test_exam_title_single_group_and_explicit_parallel_papers(catalog, keyword, expected):
    data = await catalog("/tests/?" + urlencode({"keyword": keyword}))
    assert data["total"] == len(expected)
    assert [item["id"] for item in data["items"]] == expected


async def test_exam_filters_keep_scope_and_creator_rules_before_pagination(catalog):
    filters = dict(**WINDOW, keyword="月考%_", status="published", page_size=1)
    for page, tid in enumerate((8, 3, 1), start=1):
        data = await catalog("/tests/?" + urlencode(dict(filters, page=page)), uid=4)
        assert data["total"] == data["total_pages"] == 3
        assert [item["id"] for item in data["items"]] == [tid]
    local = await catalog("/tests/?" + urlencode(dict(filters, org_id=2)), uid=4)
    assert local["total"] == 2 and local["items"][0]["id"] == 3
    await catalog("/tests/?" + urlencode(dict(filters, org_id=1)), uid=4, status=403)
    await catalog("/tests/?" + urlencode(filters), uid=3, status=403)
    assert (await catalog("/tests/?keyword=%20%20", uid=4)) == await catalog("/tests/", uid=4)


@pytest.mark.parametrize("dates,expected", [
    (WINDOW, [9, 8, 7, 6, 3, 2, 1]),
    ({"start_date": DAY}, [9, 8, 7, 6, 4, 3, 2, 1]),
    ({"end_date": DAY}, [9, 8, 7, 6, 5, 3, 2, 1]),
])
async def test_exam_interval_intersects_whole_local_days(catalog, dates, expected):
    data = await catalog("/tests/?" + urlencode(dates))
    assert [item["id"] for item in data["items"]] == expected


async def test_exam_filter_rejects_invalid_dates(catalog):
    await catalog("/tests/?start_date=2026-05-02&end_date=2026-05-01", status=400)
    await catalog("/tests/?start_date=2026-02-29", status=422)
    await catalog("/tests/?start_date=2026-05-01T00:00:00", status=422)
    await catalog("/tests/?end_date=0", status=422)


async def test_open_ended_schedules_match_only_their_active_days(catalog):
    async with catalog.sessions() as db:
        for tid, start, end in (
            (11, None, datetime(2026, 5, 1)),
            (12, None, datetime(2026, 4, 30)),
            (13, datetime(2026, 5, 1), None),
            (14, datetime(2026, 5, 2), None),
        ):
            db.add(m.Test(id=tid, title="单边日程", test_type="formal_exam", start_time=start, end_time=end))
        await db.commit()
    data = await catalog("/tests/?" + urlencode(dict(WINDOW, keyword="单边")))
    assert {item["id"] for item in data["items"]} == {11, 13}
