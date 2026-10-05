"""内容抓取器:抓列表页 → 抽文章链接 → 抓正文并清洗。

只依赖 httpx + 标准库 re(项目已有 httpx),不引入新依赖。
所有抓取都限定在 sources.py 的白名单内。
"""

from __future__ import annotations

import asyncio
import html as html_lib
import logging
import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx

from app.services.collector.sources import (
    NOISE_LINE_RE,
    NOISE_PATTERNS,
    TITLE_EXCLUDE_RE,
    Source,
)

logger = logging.getLogger(__name__)

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
TIMEOUT = httpx.Timeout(12.0, connect=8.0)
MAX_ITEMS_PER_SOURCE = 12       # 每个源最多取多少条,避免抓太多
MAX_BODY_CHARS = 20000          # 正文长度上限
REQUEST_INTERVAL = 0.5          # 同一源内的请求间隔(秒),礼貌抓取


@dataclass
class RawItem:
    """一条候选内容(尚未经 AI 加工)。"""

    title: str
    url: str
    source_key: str
    source_name: str
    publish_date: str = ""
    body: str = ""
    error: str = ""

    def to_dict(self) -> dict:
        return {
            "title": self.title,
            "url": self.url,
            "source_key": self.source_key,
            "source_name": self.source_name,
            "publish_date": self.publish_date,
            "body": self.body,
            "error": self.error,
        }


# ── 基础工具 ────────────────────────────────────────────────────────────────

def _decode(raw: bytes, resp: httpx.Response | None = None) -> str:
    """解码 HTML。

    中文站点编码混乱(utf-8 / gb2312 / gbk 都有),而且 httpx 给出的
    resp.encoding 常常是猜的、不准。所以:
      1. **先看文档里声明的 charset**(最可信);
      2. 再看响应头;
      3. 都没有就先用 utf-8 试,出现大量替换字符再退 gb18030。
    """
    enc = ""
    m = re.search(rb'charset=["\']?([\w-]+)', raw[:4000], re.I)
    if m:
        enc = m.group(1).decode("ascii", "ignore").lower()
    if not enc and resp is not None:
        enc = (resp.encoding or "").lower()
    if enc in ("gb2312", "gbk", "gb-2312"):
        enc = "gb18030"
    if enc in ("utf-8", "utf8"):
        return raw.decode("utf-8", "ignore")

    if enc:
        try:
            return raw.decode(enc, "ignore")
        except LookupError:
            pass

    # 无声明:先 utf-8,乱码率高再退 gb18030
    text = raw.decode("utf-8", "ignore")
    if text.count("�") > len(text) * 0.02:
        text = raw.decode("gb18030", "ignore")
    return text


def strip_tags(fragment: str) -> str:
    """去标签 + 反转义 + 压缩空白。"""
    txt = re.sub(r"<script.*?</script>", "", fragment, flags=re.S | re.I)
    txt = re.sub(r"<style.*?</style>", "", txt, flags=re.S | re.I)
    txt = re.sub(r"<br\s*/?>", "\n", txt, flags=re.I)
    txt = re.sub(r"</p>", "\n", txt, flags=re.I)
    txt = re.sub(r"<[^>]+>", "", txt)
    txt = html_lib.unescape(txt)
    txt = re.sub(r"[ \t　]+", " ", txt)
    txt = re.sub(r"\n{2,}", "\n", txt)
    return txt.strip()


def _is_noise(line: str) -> bool:
    """导航、版权、署名等噪声行。"""
    s = line.strip()
    if len(s) < 12:
        return True
    for pat in NOISE_PATTERNS:
        if pat in s:
            return True
    for pat in NOISE_LINE_RE:
        if re.match(pat, s):
            return True
    # 大量「|」多为底部导航
    if s.count("|") >= 3:
        return True
    # 无标点的中短行基本是导航菜单(如「高层动态干部论坛人事理论党建群团独家视频」);
    # 正文句子总会有标点
    if len(s) < 60 and not re.search(r"[。，、；：？！“”‘’（）《》]", s):
        return True
    return False


def _guess_date(text: str, url: str) -> str:
    """从页面或 URL 里猜发布日期(YYYY-MM-DD)。

    URL 形态五花八门,常见的三种都要认:
      · /20260930/xxxx/c.html      (求是网:年月日连写)
      · /n1/2025/0114/cxxx.html    (人民网:年/月日)
      · /2026/09/30/xxx.html       (央视网等:年/月/日)
    """
    m = re.search(r"(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})", text[:4000])
    if m:
        return f"{m.group(1)}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    m = re.search(r"/(20\d{2})(\d{2})(\d{2})/", url)
    if m:
        return f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
    m = re.search(r"/(20\d{2})/(\d{2})(\d{2})/", url)
    if m:
        return f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
    m = re.search(r"/(20\d{2})/(\d{1,2})/(\d{1,2})/", url)
    if m:
        return f"{m.group(1)}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    return ""


def extract_body(html: str, source: Source) -> str:
    """按源配置抽正文;与全页 <p> 兜底取**更长**的那个。

    单一容器规则容易只匹配到正文的一小段(实测人民网就出现过),
    因此同时算一遍全页 <p> 聚合,谁长用谁。
    """
    candidates: list[str] = []

    # 1) 站点专属容器(最精确)
    for pat in source.body_patterns:
        m = re.search(pat, html, re.S | re.I)
        if m:
            body = _clean_body(strip_tags(m.group(1)))
            # 站点规则命中且内容够长就直接采用,不再看兜底
            # (兜底会把页面导航一起收进来,反而不干净)
            if len(body) >= 300:
                return body
            if body:
                candidates.append(body)

    # 2) 兜底:全页 <p> 聚合
    paras = re.findall(r"<p[^>]*>(.*?)</p>", html, re.S | re.I)
    lines = [strip_tags(p) for p in paras]
    fallback = _clean_body("\n".join(x for x in lines if x and not _is_noise(x)))
    if fallback:
        candidates.append(fallback)

    if not candidates:
        return ""
    return max(candidates, key=len)


def _clean_body(body: str) -> str:
    lines = [ln.strip() for ln in body.split("\n")]
    lines = [ln for ln in lines if ln and not _is_noise(ln)]
    out = "\n".join(lines)
    return out[:MAX_BODY_CHARS]


# ── 抓取 ────────────────────────────────────────────────────────────────────

async def _get(client: httpx.AsyncClient, url: str) -> str:
    headers = {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "zh-CN,zh;q=0.9",
    }
    resp = await client.get(url, headers=headers)
    resp.raise_for_status()
    return _decode(resp.content, resp)


async def fetch_list(client: httpx.AsyncClient, source: Source) -> list[RawItem]:
    """抓一个源的列表页,抽出候选文章(标题 + 链接 + 日期)。"""
    items: list[RawItem] = []
    seen: set[str] = set()

    for list_url in source.list_urls:
        if len(items) >= MAX_ITEMS_PER_SOURCE:
            break
        try:
            html = await _get(client, list_url)
        except Exception as e:  # 单页失败不影响其他页
            logger.warning("采集列表失败 %s: %s", list_url, e)
            continue

        # 链接 + 标题(标题可能带内层标签,这里取纯文本)
        for m in re.finditer(
            r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', html, re.S | re.I
        ):
            href, inner = m.group(1), m.group(2)
            title = strip_tags(inner)
            if not title or len(title) < 8 or len(title) > 80:
                continue
            # 期刊目录、索引页等非文章标题
            if any(re.match(p, title) for p in TITLE_EXCLUDE_RE):
                continue
            if not re.search(source.link_pattern, f'href="{href}"'):
                continue
            full = urljoin(list_url, href)
            if source.link_must_contain and not any(k in full for k in source.link_must_contain):
                continue
            if source.link_exclude and any(k in full for k in source.link_exclude):
                continue
            if full in seen:
                continue
            seen.add(full)
            items.append(
                RawItem(
                    title=title,
                    url=full,
                    source_key=source.key,
                    source_name=source.name,
                    publish_date=_guess_date("", full),
                )
            )
            if len(items) >= MAX_ITEMS_PER_SOURCE:
                break

        await asyncio.sleep(REQUEST_INTERVAL)

    return items


async def fetch_body(client: httpx.AsyncClient, source: Source, url: str) -> str:
    """抓单篇文章正文(纯文本)。"""
    html = await _get(client, url)
    body = extract_body(html, source)
    if not body:
        # 有些站点正文在动态加载,取不到就返回空串(由调用方提示)
        logger.info("正文为空: %s", url)
    return body


# ── 说明 ────────────────────────────────────────────────────────────────
# 曾经实现过「正文保留图片 + 图片下载到本地 + 视频直链识别」,
# 实测可用但采集一篇要多下 8 张图(每张几十 KB),且多数党媒视频页是播放器
# 嵌入、取不到直链。产品上确定**只采纯文字**,故相关代码已移除。
# 若日后要恢复:思路是把正文 HTML 里的 <img> 下载到 uploads/collected/ 后改写地址
# (外链图在小程序里受域名白名单限制,真机加载不出来)。


# ── 图文采集:正文 HTML + 图片 + 视频 ──────────────────────────────────────

IMG_SKIP_RE = re.compile(
    r"logo|icon|qrcode|erweima|ewm|banner|share|blank|spacer|nav|btn|button|"
    r"line\.|dot\.|arrow|tips?\.|bg\.|background|avatar|head\.jpg",
    re.I,
)
# 常见正文容器(比正文抽取更保守:只取正文区内的图,避免把页头页尾模板图收进来)
BODY_SCOPE_PATTERNS = [
    r'<div[^>]+id="content"[^>]*>(.*?)</div>\s*(?:<div|<footer|</body)',
    r'<div[^>]+class="[^"]*(?:content|article|detail|main)[^"]*"[^>]*>(.*?)</div>\s*</div>',
    r'<div[^>]+id="rwb_zw"[^>]*>(.*?)</div>',
]


def _scope_html(html: str, source: Source) -> str:
    """尽量把 HTML 收敛到正文区域(用于抽图/抽视频)。取不到就返回全文。"""
    for pat in list(source.body_patterns) + BODY_SCOPE_PATTERNS:
        m = re.search(pat, html, re.S | re.I)
        if m and len(m.group(1)) > 400:
            return m.group(1)
    return html


def extract_images(html: str, source: Source, base_url: str) -> list[str]:
    """从正文区域内抽取图片 URL(按出现顺序,已过滤模板图标)。"""
    scope = _scope_html(html, source)
    urls: list[str] = []
    seen: set[str] = set()
    for m in re.finditer(r'<img[^>]+src=["\']([^"\']+)["\']', scope, re.I):
        src = m.group(1).strip()
        if not src or src.startswith("data:"):
            continue
        if IMG_SKIP_RE.search(src):
            continue
        full = urljoin(base_url, src)
        if full in seen:
            continue
        seen.add(full)
        urls.append(full)
    return urls


def extract_og_image(html: str, base_url: str) -> str:
    """取 og:image / 文章首图(常用于社交分享,基本就是文章主图)。"""
    m = re.search(
        r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)["\']',
        html, re.I,
    )
    if not m:
        m = re.search(
            r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:image["\']',
            html, re.I,
        )
    if m:
        return urljoin(base_url, m.group(1).strip())
    return ""


def extract_video_url(html: str, base_url: str) -> str:
    """从页面里找**可直接播放**的视频地址(mp4/m3u8)。

    多数党媒视频页是播放器嵌入,取不到直链 —— 这时返回空串,
    由调用方当作"外部视频"处理(存原文链接)。
    """
    for pat in [
        r'<video[^>]+src=["\']([^"\']+\.(?:mp4|m3u8)[^"\']*)["\']',
        r'<source[^>]+src=["\']([^"\']+\.(?:mp4|m3u8)[^"\']*)["\']',
        r'["\'](https?://[^"\']+\.(?:mp4|m3u8))["\']',
    ]:
        m = re.search(pat, html, re.I)
        if m:
            return urljoin(base_url, m.group(1))
    return ""


def html_to_text(html_fragment: str) -> str:
    """HTML → 纯文本(给摘要/朗读用)。"""
    return _clean_body(strip_tags(html_fragment))


async def fetch_article(
    client: httpx.AsyncClient, source: Source, url: str
) -> dict[str, Any]:
    """（保留给将来的图文采集用）抓一篇文章的完整素材。

    当前产品只采纯文字,入口见 fetch_body;此函数暂未被调用。
    """
    html = await _get(client, url)
    body_html, body_text = _build_body(html, source)
    images = extract_images(html, source, url)
    og = extract_og_image(html, url)
    if og and og not in images:
        images.insert(0, og)
    return {
        "body_text": body_text,
        "body_html": body_html,
        "images": images,
        "video_url": extract_video_url(html, url),
        "og_image": og,
    }


def _build_body(html: str, source: Source) -> tuple[str, str]:
    """从页面里抽正文,同时产出 HTML 与纯文本(按文档顺序保留段落与图片)。"""
    scope = _scope_html(html, source)

    blocks: list[str] = []
    for m in re.finditer(r"<p[^>]*>(.*?)</p>|<img[^>]*>", scope, re.S | re.I):
        if m.group(1) is not None:
            inner = m.group(1)
            plain = strip_tags(inner)
            if not plain or _is_noise(plain):
                # 段落被过滤,但里面若含正文配图仍要保留(常见:图片包在无文字的 p 里)
                for src in re.findall(r'<img[^>]+src=["\']([^"\']+)["\']', inner, re.I):
                    if not IMG_SKIP_RE.search(src):
                        blocks.append(f'<img src="{src}"/>')
                continue
            cleaned = _clean_paragraph(inner)
            if cleaned:
                blocks.append(f"<p>{cleaned}</p>")
        else:
            src_m = re.search(r'src=["\']([^"\']+)["\']', m.group(0), re.I)
            if src_m and not IMG_SKIP_RE.search(src_m.group(1)):
                blocks.append(f'<img src="{src_m.group(1)}"/>')

    body_html = "".join(blocks)[:MAX_BODY_CHARS]
    body_text = _clean_body("\n".join(strip_tags(b) for b in blocks if b.startswith("<p")) if blocks else "")
    if not body_text:
        body_text = extract_body(html, source)
        body_html = "".join(f"<p>{ln}</p>" for ln in body_text.split("\n") if ln.strip())[:MAX_BODY_CHARS]
    return body_html, body_text


def _clean_paragraph(inner: str) -> str:
    """段落清洗:去脚本/样式/链接标签,保留文字、换行与图片。"""
    x = re.sub(r"<script.*?</script>", "", inner, flags=re.S | re.I)
    x = re.sub(r"<style.*?</style>", "", x, flags=re.S | re.I)
    x = re.sub(r"<!--.*?-->", "", x, flags=re.S)
    x = re.sub(
        r"<(?!img\b|br\b|strong\b|/strong\b|em\b|/em\b|span\b|/span\b)[^>]+>", "", x, flags=re.I
    )

    def _clean_img(m: re.Match) -> str:
        src = re.search(r'src=["\']([^"\']+)["\']', m.group(0), re.I)
        return f'<img src="{src.group(1)}"/>' if src else ""

    x = re.sub(r"<img[^>]*>", _clean_img, x, flags=re.I)
    return x.strip()


async def collect(keyword: str, sources: list[Source], limit: int = 20) -> list[RawItem]:
    """按关键词采集多个源的候选文章(只抓列表,不抓正文)。

    正文在用户点「预览」或「填入表单」时按需抓取,避免一次性发太多请求。
    """
    async with httpx.AsyncClient(timeout=TIMEOUT, follow_redirects=True) as client:
        results = await asyncio.gather(
            *(fetch_list(client, s) for s in sources), return_exceptions=True
        )

    merged: list[RawItem] = []
    failed_sources: list[str] = []
    for src, res in zip(sources, results):
        if isinstance(res, Exception):
            logger.warning("源 %s 采集异常: %s", src.name, res)
            failed_sources.append(src.name)
            continue
        if not res:
            failed_sources.append(src.name)
            continue
        merged.extend(res)

    if failed_sources:
        logger.info("以下来源本次未取到内容: %s", "、".join(failed_sources))

    # 关键词初筛:按重合度打分,再按日期排序。
    # 不能用「标题必须包含完整关键词」——像「党的二十大精神」这种长词,
    # 标题里往往是「二十大报告」「学习贯彻党的二十大精神」等变体,精确匹配会漏掉。
    kw = keyword.strip()
    merged.sort(key=lambda x: (-_match_score(kw, x.title), _neg_date(x.publish_date)))

    return merged[: limit * 2]      # 多给 AI 一些候选去筛选


def _match_score(keyword: str, title: str) -> int:
    """标题与关键词的重合度评分(越大越相关)。

    完整命中给高分;否则按 2-gram 覆盖率累加,避免长关键词全军覆没。
    """
    if not keyword:
        return 0
    if keyword in title:
        return 100

    grams = [keyword[i:i + 2] for i in range(len(keyword) - 1)]
    if not grams:
        return 0
    hit = sum(1 for g in grams if g in title)
    return int(hit / len(grams) * 100)


def _neg_date(d: str) -> str:
    """日期倒序用的排序键(有日期的新在前,无日期的排最后)。"""
    return d if d else "0000-00-00"
