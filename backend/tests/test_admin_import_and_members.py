"""Integration checks with local fixtures only."""
from io import BytesIO
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from PIL import Image
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import database, models as m
from app.api.v1 import organizations
from app.api.v1.collect import PreviewRequest, preview
from app.core.exceptions import AppException
from app.dependencies import get_current_user, get_db
from app.services.collector import cover
from app.services.learning_pdf import query_pdf


@pytest.mark.asyncio
async def test_committee_members():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(database.Base.metadata.create_all)
    async with async_sessionmaker(engine, expire_on_commit=False)() as db:
        db.add_all([
            m.Organization(id=1, name="党委", org_code="P", org_type="party_committee"),
            m.Organization(id=2, name="一支部", org_code="B", org_type="branch", parent_id=1),
        ])
        roles = ["super_admin", "admin", "member", "branch_secretary", "member"]
        for i, role in enumerate(roles, 1):
            db.add(m.User(id=i, org_id=1 if i < 5 else 2, role=role, real_name=f"姓名{i}",
                          username=f"u{i}", status="inactive" if i == 3 else "active", password_hash="x"))
        await db.commit()
        app = FastAPI()
        app.include_router(organizations.router)
        actor = SimpleNamespace(role="super_admin", status="active")
        app.dependency_overrides[get_current_user] = lambda: actor
        app.dependency_overrides[get_db] = lambda: db

        @app.exception_handler(AppException)
        async def domain_error(request, exc):
            return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            async def counts():
                root = (await client.get("/orgs/tree")).json()[0]
                return root["member_count"], root["children"][0]["member_count"]
            assert await counts() == (4, 1)
            url = "/orgs/1/members"
            listing = (await client.get(url)).json()
            assert [r["role"] for r in listing["items"]] == [
                "super_admin", "admin", "branch_secretary", "member"]
            assert listing["items"][3]["status"] == "inactive"
            assert (await client.get(url, params={"keyword": "姓名2"})).json()["total"] == 1
            assert (await client.get(url + "?page_size=2&page=2")).json()["items"][0]["id"] == 4
            assert (await client.put(url + "/2", json={"target_org_id": 1})).status_code == 400
            assert (await client.put(url + "/2", json={"target_org_id": 99})).status_code == 404
            assert (await client.put(url + "/2", json={"target_org_id": 2})).status_code == 200
            assert await counts() == (3, 2)
            assert (await client.put(url + "/2", json={"target_org_id": 2})).status_code == 409
            assert (await db.get(m.User, 2)).role == "admin"
            actor.role = "branch_secretary"
            assert (await client.get(url)).status_code == 403
            assert (await client.put(url + "/1", json={"target_org_id": 2})).status_code == 403
    await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["primary", "fallback", "missing", "redirect"])
async def test_preview_cover(tmp_path, monkeypatch, mode):
    monkeypatch.setattr(cover, "IMAGE_DIR", tmp_path)
    buf = BytesIO()
    Image.new("RGB", (480, 270), "blue").save(buf, "PNG")
    paths = []
    def handler(request):
        assert request.url.host == "www.news.cn"
        path = request.url.path
        paths.append(path)
        if path == "/page":
            html = ('<meta content="/main.jpg" property="og:image"><div id="detail"><p>' +
                    "本次主题教育学习活动参加人员情况介绍。" * 28 +
                    '</p><img src="logo.png"><img data-src="pic.png" src="blank.gif"></div>')
            return httpx.Response(200, text=html)
        if path == "/main.jpg" and mode == "redirect":
            return httpx.Response(302, headers={"Location": "https://outside.invalid/page"})
        if mode == "missing" or (mode == "fallback" and path == "/main.jpg"):
            return httpx.Response(200, content=b"not an image")
        return httpx.Response(200, content=buf.getvalue())
    cls = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: cls(transport=httpx.MockTransport(handler), **kw))
    result = await preview(PreviewRequest(url="https://www.news.cn/page", source_key="xinhua"))
    assert not result["too_short"] and "原文链接" in result["body"]
    assert paths == ["/page", "/main.jpg"] + ([] if mode == "primary" else ["/pic.png"])
    if mode == "missing":
        assert not result["cover_image_url"]
    else:
        url = result["cover_image_url"]
        assert url.startswith("/uploads/images/article-")
        with Image.open(tmp_path / url.split("/")[-1]) as im:
            assert im.format == "JPEG" and im.size == (480, 270)


def test_pdf_font_and_pagination():
    rows = [dict(名次=i, 学员=f"学员{i}", 组织="党委", 积分=i, 备注=None) for i in range(1, 71)]
    result = query_pdf("本周 <党员> 学习", dict(data=rows, answer_text="**统计**", chart_config={"key": "积分"}))
    assert result.body.startswith(b"%PDF") and b"/FontFile2" in result.body and b"/ToUnicode" in result.body
    assert b"STSong-Light" not in result.body and result.body.count(b"/Type /Page\n") >= 2
