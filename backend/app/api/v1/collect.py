"""内容智能采集接口。

给管理端「AI 智能采集」用:
  POST /collect/sources  列出可采集的源(白名单,给前端渲染)
  POST /collect/search   按主题检索 → 抓列表 → AI 排序/摘要
  POST /collect/preview  抓单篇正文(用户点预览或填入表单时调)

合规红线(见 README / 方案文档):
  * 源是硬编码白名单,不接受任意 URL(抓正文时也校验域名);
  * 采集结果只回填表单,**绝不自动发布**,必须人工审核;
  * 抓正文时自动在末尾附原文链接,尊重版权。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

import httpx
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_db  # 管理端权限守卫 + 会话
from app.core.exceptions import BadRequestException
from app.models.learning_content import ContentCategory
from app.models.user import User
from app.services.collector import SOURCES, collect, resolve_sources
from app.services.collector.crawler import UA, _decode, extract_body
from app.services.collector.cover import allowed, find_cover
from app.services.collector.ai_filter import enrich, sort_and_trim

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/collect", tags=["内容采集"])

MAX_RESULTS = 12          # 返回给前端的条数上限


class SearchRequest(BaseModel):
    keyword: str = Field(..., min_length=1, max_length=40)
    sources: list[str] | None = None
    limit: int = Field(default=MAX_RESULTS, ge=1, le=MAX_RESULTS)


class PreviewRequest(BaseModel):
    url: str = Field(..., min_length=8, max_length=500)
    source_key: str = Field(..., min_length=2, max_length=40)


def _assert_allowed_url(url: str, source_key: str) -> None:
    """只允许抓白名单源站内的 URL(防 SSRF / 防被当作任意代理)。"""
    src = SOURCES.get(source_key)
    if src is None:
        raise BadRequestException("未知的内容来源")
    try:
        if allowed(httpx.URL(url), source_key):
            return
    except httpx.InvalidURL:
        pass
    raise BadRequestException("只能采集已授权的来源站点")


@router.get("/sources")
async def list_sources(current_user: User = Depends(get_current_admin)) -> dict[str, Any]:
    """列出可采集的源(白名单)。"""
    return {
        "items": [
            {"key": s.key, "name": s.name}
            for s in SOURCES.values()
        ]
    }


@router.post("/search")
async def search(
    payload: SearchRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
) -> dict[str, Any]:
    """按主题检索权威党建媒体,并用 AI 排序、生成摘要与分类建议。"""
    sources = resolve_sources(payload.sources)
    if not sources:
        raise BadRequestException("请至少选择一个采集来源")

    keyword = payload.keyword.strip()
    try:
        raw = await collect(keyword, sources, limit=payload.limit)
    except Exception as e:
        logger.exception("采集失败")
        raise BadRequestException(f"采集失败：{e}") from e

    if not raw:
        return {
            "keyword": keyword,
            "items": [],
            "message": "未检索到相关内容，可换个关键词或稍后再试",
        }

    # 平台已有分类(供 AI 建议)
    cat_rows = await db.execute(
        select(ContentCategory.name).order_by(ContentCategory.sort_order)
    )
    categories = [r[0] for r in cat_rows.all() if r[0]]

    items = [x.to_dict() for x in raw]
    enriched = await enrich(keyword, items, categories)
    result = sort_and_trim(enriched, payload.limit)

    return {
        "keyword": keyword,
        "count": len(result),
        "ai_applied": any(x.get("summary") for x in result),
        "categories": categories,
        "items": [
            {
                "title": x.get("title", ""),
                "url": x.get("url", ""),
                "source_key": x.get("source_key", ""),
                "source_name": x.get("source_name", ""),
                "publish_date": x.get("publish_date", ""),
                "relevance": x.get("relevance", 0),
                "summary": x.get("summary", ""),
                "category": x.get("category", ""),
            }
            for x in result
        ],
    }


MIN_ARTICLE_CHARS = 300      # 少于此长度基本是视频/图集页,不适合当文章采集


@router.post("/preview")
async def preview(
    payload: PreviewRequest,
    current_user: User = Depends(get_current_admin),
) -> dict[str, Any]:
    """抓取单篇文章正文,供预览与填入表单。

    正文过短(视频页/图集页)不报错,而是返回 `too_short` 标记 —— 让前端
    明确告诉用户"这条不适合当文章用",而不是丢一个看不懂的报错。
    """
    _assert_allowed_url(payload.url, payload.source_key)
    src = SOURCES[payload.source_key]

    cover = ""
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(15.0, connect=8.0)) as client:
            url = httpx.URL(payload.url)
            for _ in range(5):
                if not allowed(url, src.key):
                    raise ValueError("未授权的文章跳转")
                response = await client.get(url, headers={"User-Agent": UA, "Accept-Language": "zh-CN"})
                if not response.is_redirect or not response.next_request:
                    break
                url = response.next_request.url
            response.raise_for_status()
            html = _decode(response.content, response)
            body = extract_body(html, src)
            if body:
                try:
                    cover = await asyncio.wait_for(find_cover(client, src, html, str(response.url)), timeout=7)
                except Exception as error:
                    logger.info("保留正文，跳过封面 %s", type(error).__name__)
    except Exception as e:
        logger.warning("正文抓取失败 %s: %s", payload.url, e)
        raise BadRequestException("正文抓取失败，请点「查看原文」在浏览器中打开") from e

    too_short = len(body) < MIN_ARTICLE_CHARS
    warning = ""
    if not body:
        warning = "该页面没有可提取的文字正文（多为视频或图片页），不适合作为文章采集"
    elif too_short:
        warning = (
            f"该页面正文只有 {len(body)} 字（多为视频或图片页），"
            "作为学习文章内容偏少，建议换一条"
        )

    # 版权与可追溯:正文末尾附来源与原文链接
    credit = src.credit or src.name
    body_with_credit = (
        f"{body}\n\n—— 来源：{credit}\n原文链接：{payload.url}" if body else ""
    )

    return {
        "body": body_with_credit,
        "cover_image_url": cover,
        "source": credit,
        "url": payload.url,
        "chars": len(body),
        "too_short": too_short,
        "warning": warning,
    }
