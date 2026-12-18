"""Only download artwork from the selected publisher and its image hosts."""
import asyncio
import hashlib
import logging
import re
from html.parser import HTMLParser
from io import BytesIO
from pathlib import Path
from urllib.parse import urljoin

import httpx
from PIL import Image, ImageOps

from .crawler import IMG_SKIP_RE, UA, _scope_html

logger = logging.getLogger(__name__)
IMAGE_DIR = Path(__file__).resolve().parents[3] / "uploads" / "images"
MAX_BYTES = 5 * 1024 * 1024
DOMAINS = {
    "xinhua": ("news.cn", "xinhuanet.com"),
    "people_theory": ("people.com.cn",),
    "people_dangjian": ("people.com.cn",),
    "qstheory": ("qstheory.cn",),
    "12371": ("12371.cn", "cctvpic.com"),
    "cctv": ("cctv.com", "cctvpic.com"),
}


def allowed(url: httpx.URL, key: str, *, image=False) -> bool:
    domains = DOMAINS.get(key, ())
    if not image:
        domains = domains[:1]
    return (url.scheme in ("http", "https") and not url.userinfo and url.port is None
            and any(url.host == root or url.host.endswith("." + root) for root in domains))


class Pictures(HTMLParser):
    def __init__(self):
        super().__init__()
        self.primary = []
        self.inline = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "meta" and (a.get("property") or a.get("name") or "").lower() in (
            "og:image", "og:image:url", "twitter:image", "image"
        ):
            self.primary.append(a.get("content"))
        if tag == "img":
            self.inline.extend(a.get(k) for k in ("data-src", "data-original", "data-actualsrc", "src"))


def store_cover(data: bytes) -> str:
    with Image.open(BytesIO(data), formats=("JPEG", "PNG", "WEBP", "GIF")) as im:
        w, h = im.size
        if w < 240 or h < 135 or w*h > 16_000_000 or not 0.5 <= w/h <= 3.2:
            return ""
        im.thumbnail((1280, 960))
        buf = BytesIO()
        ImageOps.exif_transpose(im).convert("RGB").save(buf, "JPEG", quality=86)
    content = buf.getvalue()
    name = "article-" + hashlib.sha256(content).hexdigest() + ".jpg"
    IMAGE_DIR.mkdir(parents=True, exist_ok=True)
    path = IMAGE_DIR / name
    if not path.exists():
        path.write_bytes(content)
    return "/uploads/images/" + name


async def download(client, source, page, url):
    for _ in range(4):
        if not allowed(url, source.key, image=True):
            return ""
        async with client.stream("GET", url, follow_redirects=False, timeout=4,
                                 headers={"User-Agent": UA, "Referer": page, "Accept-Encoding": "identity"}) as r:
            if r.is_redirect and r.next_request:
                url = r.next_request.url
                continue
            r.raise_for_status()
            if int(r.headers.get("content-length", 0)) > MAX_BYTES or r.headers.get("content-encoding", "identity") != "identity":
                return ""
            data = bytearray()
            async for chunk in r.aiter_bytes():
                if len(data) + len(chunk) > MAX_BYTES:
                    return ""
                data.extend(chunk)
            return await asyncio.to_thread(store_cover, bytes(data))
    return ""


async def find_cover(client, source, html, page):
    full, body = Pictures(), Pictures()
    full.feed(html)
    scope = _scope_html(html, source)
    if scope is html:
        # 未定位到外层容器时，只看文章和段落里的图片，避免页头和侧栏广告。
        articles = re.findall(r"<article\b[^>]*>(.*?)</article>", html, re.I | re.S)
        scope = "".join(articles or re.findall(r"<p\b[^>]*>(.*?)</p>", html, re.I | re.S))
    body.feed(scope)
    seen = set()
    for value in full.primary + body.inline:
        if not value or value.startswith("data:"):
            continue
        try:
            url = httpx.URL(urljoin(page, value.strip()))
            if (url in seen or not allowed(url, source.key, image=True)
                    or IMG_SKIP_RE.search(url.path) or "二维码" in url.path):
                continue
            seen.add(url)
            path = await download(client, source, page, url)
            if path:
                return path
        except Exception as exc:
            logger.debug("跳过不可用封面 %s", type(exc).__name__)
        if len(seen) >= 4:
            break
    return ""
