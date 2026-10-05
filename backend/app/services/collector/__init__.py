"""党建内容智能采集(白名单权威源 + AI 加工)。

对外只暴露三个入口:
  · SOURCES / resolve_sources —— 源白名单
  · collect / fetch_body      —— 抓取
  · ai_filter.enrich          —— AI 排序与摘要
"""

from app.services.collector.crawler import collect, fetch_body
from app.services.collector.sources import DEFAULT_SOURCES, SOURCES, resolve_sources

__all__ = [
    "SOURCES",
    "DEFAULT_SOURCES",
    "resolve_sources",
    "collect",
    "fetch_body",
]
