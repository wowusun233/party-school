"""TTS 语音合成路由 —— 关怀模式朗读功能的语音来源。

设计:
- 合成结果按 md5(文本|语速|音色) 落盘缓存,同一段内容只会真正合成一次;
- 音频文件用 32 位十六进制名做文件名,以公开静态资源方式提供
  (小程序 innerAudioContext 无法携带鉴权头,故靠不可枚举的文件名做保护);
- edge-tts 为可选依赖:未安装时返回 503 而不是启动失败。
"""

import asyncio
import hashlib
import os
import re
import time
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.config import settings
from app.dependencies import get_current_user

router = APIRouter(prefix="/tts", tags=["语音合成"])

# backend/tts_cache —— 与 uploads 同级,不随代码发布
CACHE_DIR = Path(__file__).resolve().parents[3] / "tts_cache"

# 语速白名单(与小程序 5 档语速一一对应)
ALLOWED_RATES = {"-40%", "-20%", "+0%", "+20%", "+40%"}
DEFAULT_RATE = "+0%"

MAX_TEXT_LEN = 1500          # 单次请求文本上限(防护线;客户端按 500 字分块)
CACHE_MAX_AGE_SECONDS = 7 * 24 * 3600   # 缓存保留 7 天

_SAFE_NAME = re.compile(r"^[0-9a-f]{32}\.mp3$")

# 同一段文本并发请求时只合成一次
_synthesize_lock = asyncio.Lock()


class TTSSynthesizeRequest(BaseModel):
    text: str = Field(..., description="待合成文本")
    rate: str = Field(default=DEFAULT_RATE, description="语速,形如 +20% / -20%")


@router.post("/synthesize")
async def synthesize(
    body: TTSSynthesizeRequest,
    _user=Depends(get_current_user),
):
    """把文本合成为语音,返回可播放的音频地址(命中缓存则秒回)。"""
    text = (body.text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="文本不能为空")
    if len(text) > MAX_TEXT_LEN:
        text = text[:MAX_TEXT_LEN]

    rate = body.rate if body.rate in ALLOWED_RATES else DEFAULT_RATE

    key = f"{text}|{rate}|{settings.TTS_VOICE}"
    name = hashlib.md5(key.encode("utf-8")).hexdigest() + ".mp3"
    target = CACHE_DIR / name

    if not target.exists():
        async with _synthesize_lock:
            # 双重检查:等锁期间可能已被其他请求合成
            if not target.exists():
                await _do_synthesize(text, rate, target)

    return {"url": f"/api/v1/tts/audio/{name}"}


async def _do_synthesize(text: str, rate: str, target: Path) -> None:
    """调用 edge-tts 合成并原子落盘。"""
    try:
        import edge_tts  # 函数内导入:未安装时仅本接口 503,不影响服务启动
    except ImportError:
        raise HTTPException(
            status_code=503, detail="语音服务未部署(缺少 edge-tts 依赖)"
        )

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(".mp3.tmp")
    communicate = edge_tts.Communicate(text, voice=settings.TTS_VOICE, rate=rate)
    try:
        await asyncio.wait_for(communicate.save(str(tmp)), timeout=120)
    except Exception as exc:  # 网络中断、微软接口变更等
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise HTTPException(
            status_code=502, detail=f"语音合成失败({type(exc).__name__}),请联网后重试"
        )

    # 原子替换:避免半成品文件被后续请求命中
    os.replace(tmp, target)


@router.get("/audio/{name}")
async def get_audio(name: str):
    """提供已合成的音频文件(公开访问,文件名不可枚举)。"""
    if not _SAFE_NAME.match(name):
        raise HTTPException(status_code=404, detail="音频不存在")

    path = CACHE_DIR / name
    if not path.exists():
        raise HTTPException(status_code=404, detail="音频不存在")

    return FileResponse(
        path,
        media_type="audio/mpeg",
        headers={"Cache-Control": "public, max-age=604800"},
    )


def cleanup_tts_cache() -> None:
    """删除过期缓存(服务启动时调用)。同步函数,逐文件容错。"""
    if not CACHE_DIR.is_dir():
        return
    deadline = time.time() - CACHE_MAX_AGE_SECONDS
    removed = 0
    for entry in CACHE_DIR.iterdir():
        try:
            if entry.is_file() and entry.stat().st_mtime < deadline:
                entry.unlink()
                removed += 1
        except OSError:
            continue
    if removed:
        print(f"   [OK]已清理过期语音缓存 {removed} 个文件")
