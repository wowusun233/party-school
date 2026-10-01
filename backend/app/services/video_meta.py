"""视频元信息 AI 生成。

能做什么、不能做什么(如实说明,避免误用)
----------------------------------------
依据「文件名 + 管理员写的一句话主题」生成学习内容的标准元信息 ——
标题、摘要、建议分类、标签。这与人工运营的做法一致:管理员本来也是
先知道主题,再写标题和摘要。

若本机装了 Whisper 语音识别(见 ``video_asr.py``),还会把**视频里的
语音转写片段**一并交给 AI —— 此时它能真正"听懂"内容,生成的标题和摘要
更贴切。没有转写时退回文件名方案,功能不受影响。

无论哪种情况,提示词都明确要求**不得编造视频中没有的内容**,避免出现
"AI 说视频讲了 X"这种幻觉。
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any

logger = logging.getLogger(__name__)

TIMEOUT = 60

# 转写片段最多交给 AI 多少字 —— 标题摘要用不着整篇,控制 token 与耗时
TRANSCRIPT_MAX_CHARS = 2000

PROMPT = """你是党校学习平台的内容编辑。现在要给一个**已上传的视频**填写发布信息。

## 已知信息
- 视频文件名:{filename}
- 管理员填写的主题/备注:{hint}
{transcript_section}
## 平台已有的内容分类
{categories}

## 要求
请生成:
1. `title`: 规范的中文标题,12-25 字,体现党建/理论学习主题,不要出现"视频""mp4""上传"这类词
2. `summary`: 80-120 字的摘要,说明这条内容适合学什么、为什么值得学
3. `category`: 从上面分类里选最贴切的一个(写分类名;都不合适给空串)
4. `tags`: 3-5 个关键词标签(2-6 字/个)

⚠️ 严格约束:
- **只能依据上面已知信息推断**,不得编造视频里的具体内容、数据、人物讲话细节;
- 有语音转写时,标题和摘要要**紧扣转写里实际讲的内容**,但不要写"视频中提到…某某观点"这种未确认的细节;
- 没有转写时,摘要用"本视频围绕…"这类概括表述;
- 若已知信息太少、无法判断主题,title 就给一个中性标题,summary 写清"内容待补充",不要硬编。

## 输出格式
只返回 JSON,不要任何其他文字:
{{"title": "...", "summary": "...", "category": "...", "tags": ["...", "..."]}}
"""

# 有转写时插进提示词的那一段
TRANSCRIPT_SECTION = """- 视频语音转写片段(自动识别,可能有错别字):
\"\"\"
{transcript}
\"\"\"

"""


def _clean_filename(filename: str) -> str:
    """文件名去掉扩展名与常见的无意义前缀(VID_20260101 这种)。"""
    stem = re.sub(r"\.[a-z0-9]+$", "", filename or "", flags=re.I)
    stem = re.sub(r"^(VID|IMG|MOV|video|微信视频)[-_ ]?\d*[-_ ]?", "", stem, flags=re.I)
    return stem.replace("_", " ").strip() or "(文件名无有效信息)"


def _build_prompt(
    filename: str, hint: str, categories: list[str], transcript: str = ""
) -> str:
    """拼提示词。有转写就带上,让 AI 按实际内容成文。"""
    text = (transcript or "").strip()[:TRANSCRIPT_MAX_CHARS]
    return PROMPT.format(
        filename=filename,
        hint=(hint or "(未填写)"),
        transcript_section=TRANSCRIPT_SECTION.format(transcript=text) if text else "",
        categories="、".join(categories) if categories else "(暂无分类)",
    )


def _extract_json(text: str) -> dict:
    if not text:
        return {}
    m = re.search(r"```(?:json)?\s*(.*?)```", text, re.S | re.I)
    if m:
        text = m.group(1)
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        return {}
    try:
        data = json.loads(text[start:end + 1])
        return data if isinstance(data, dict) else {}
    except (ValueError, TypeError):
        return {}


async def generate_video_meta(
    filename: str, hint: str, categories: list[str], transcript: str = ""
) -> dict[str, Any]:
    """生成视频发布信息。AI 不可用时返回空值,由前端提示手动填写。

    transcript 非空时(来自 Whisper 语音识别),AI 会依据真实讲的内容成文。
    """
    stem = _clean_filename(filename)

    fallback = {"title": "", "summary": "", "category": "", "tags": [], "ai_applied": False}

    try:
        from ai_models import create_client, get_model
    except Exception as e:
        logger.warning("AI 客户端不可用: %s", e)
        return fallback

    prompt = _build_prompt(stem, hint, categories, transcript)

    try:
        client = create_client()
        resp = await asyncio.wait_for(
            client.chat.completions.create(
                model=get_model(),
                messages=[{"role": "user", "content": prompt}],
                temperature=0.5,
                max_tokens=800,
            ),
            timeout=TIMEOUT,
        )
        data = _extract_json(resp.choices[0].message.content or "")
    except Exception as e:
        logger.warning("视频元信息生成失败: %s", e)
        return fallback

    if not data:
        return fallback

    cat = (data.get("category") or "").strip()
    return {
        "title": (data.get("title") or "").strip()[:60],
        "summary": (data.get("summary") or "").strip()[:400],
        "category": cat if cat in categories else "",
        "tags": [str(t).strip()[:12] for t in (data.get("tags") or []) if str(t).strip()][:5],
        "ai_applied": True,
    }
