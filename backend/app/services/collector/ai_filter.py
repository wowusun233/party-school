"""AI 加工层:对采集到的候选文章做相关性排序、生成摘要、建议分类。

设计要点
--------
* **只让 AI 做"判断题"和"概括题",不让它编内容** —— 摘要基于标题+来源生成,
  正文仍用原文抓取结果,避免党建内容出现模型臆造;
* AI 不可用(密钥失效/断网)时**降级**:原样返回候选、不生成摘要,采集功能仍可用;
* 输出严格 JSON,便于前端渲染。
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any

logger = logging.getLogger(__name__)

MAX_CANDIDATES = 20        # 单次交给模型的候选上限
AI_TIMEOUT = 60            # 秒


PROMPT = """你是党校学习平台的内容运营助手。下面是围绕主题「{keyword}」抓取到的党建媒体报道候选,请逐条判断并加工。

## 候选列表
{items}

## 平台已有的内容分类
{categories}

## 任务
对**每一条**候选输出:
1. `relevance`: 与主题的相关度,0-100 整数(标题明显跑题的给 30 以下)
2. `keep`: 是否推荐采用(true/false)。要求:内容确属党建/理论学习范畴、与主题相关;广告、图片集锦、纯视频页、期刊目录一律 false
3. `summary`: 60-120 字的中文摘要,**只依据标题与来源客观概括**,不得编造正文中没有的信息;跑题或 keep=false 的可给空串
4. `category`: 从上面分类里选一个最贴切的(写分类名;都不合适就给空串)

## 输出格式
只返回 JSON 数组,不要任何其他文字:
[{{"index": 1, "relevance": 92, "keep": true, "summary": "...", "category": "理论学习"}}, ...]
"""


def _parse_json_array(text: str) -> list[dict]:
    """从模型输出里抠出 JSON 数组(容忍 ```json 包裹与前后废话)。"""
    if not text:
        return []
    m = re.search(r"```(?:json)?\s*(.*?)```", text, re.S | re.I)
    if m:
        text = m.group(1)
    start, end = text.find("["), text.rfind("]")
    if start < 0 or end <= start:
        return []
    try:
        data = json.loads(text[start:end + 1])
        return data if isinstance(data, list) else []
    except (ValueError, TypeError):
        return []


async def enrich(
    keyword: str,
    items: list[dict],
    categories: list[str],
) -> list[dict]:
    """给候选补充 relevance / summary / category。

    Args:
        keyword: 检索主题
        items: [{title, source_name, publish_date, url}, ...]
        categories: 平台已有的内容分类名列表

    Returns:
        与入参等长的列表,每项附加 relevance / summary / category / keep;
        AI 不可用时这些字段为空值,调用方照常展示。
    """
    if not items:
        return []

    # 默认值(降级时的返回)
    enriched = [
        {**it, "relevance": 0, "keep": True, "summary": "", "category": ""}
        for it in items
    ]

    try:
        from ai_models import create_client, get_model  # 延迟导入,避免循环依赖
    except Exception as e:  # pragma: no cover
        logger.warning("AI 客户端不可用,跳过加工: %s", e)
        return enriched

    pool = items[:MAX_CANDIDATES]
    lines = [
        f"{i + 1}. 标题：{it.get('title', '')}｜来源：{it.get('source_name', '')}"
        f"｜日期：{it.get('publish_date') or '未知'}"
        for i, it in enumerate(pool)
    ]
    prompt = PROMPT.format(
        keyword=keyword,
        items="\n".join(lines),
        categories="、".join(categories) if categories else "(暂无分类)",
    )

    try:
        client = create_client()
        resp = await asyncio.wait_for(
            client.chat.completions.create(
                model=get_model(),
                messages=[{"role": "user", "content": prompt}],
                temperature=0.3,
                max_tokens=3000,
            ),
            timeout=AI_TIMEOUT,
        )
        text = resp.choices[0].message.content or ""
        parsed = _parse_json_array(text)
    except Exception as e:
        logger.warning("AI 加工失败,返回未加工结果: %s", e)
        return enriched

    # 用 index 回填(模型可能乱序)
    for row in parsed:
        try:
            idx = int(row.get("index", 0)) - 1
        except (TypeError, ValueError):
            continue
        if 0 <= idx < len(pool):
            target = enriched[idx]
            if isinstance(row.get("relevance"), (int, float)):
                target["relevance"] = max(0, min(100, int(row["relevance"])))
            if isinstance(row.get("keep"), bool):
                target["keep"] = row["keep"]
            if isinstance(row.get("summary"), str):
                target["summary"] = row["summary"].strip()[:200]
            if isinstance(row.get("category"), str):
                cat = row["category"].strip()
                target["category"] = cat if cat in categories else ""

    # 未加工的尾巴(超出 MAX_CANDIDATES 的)给保守默认值
    return enriched


def sort_and_trim(items: list[dict], limit: int) -> list[dict]:
    """按采纳标记与相关度排序,并截断到 limit 条。"""
    kept = [x for x in items if x.get("keep", True)]
    dropped = [x for x in items if not x.get("keep", True)]
    kept.sort(key=lambda x: x.get("relevance", 0), reverse=True)
    return kept[:limit] if kept else dropped[:limit]
