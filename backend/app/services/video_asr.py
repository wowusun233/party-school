"""视频语音转写(faster-whisper,本地 CPU 推理)。

用途
----
发布视频时,让 AI 不光看文件名,还能"听懂"视频里讲了什么,从而生成
更贴切的标题/摘要/分类/标签。

设计要点
--------
· **模型是可选的**:模型目录里没有 `model.bin` 就当没有语音识别能力,
  接口照常工作(只按文件名生成),绝不因为缺模型而报错。
· **绝不抛异常**:`get_transcript` 由 `asyncio.to_thread` 调用,超时被
  `wait_for` 取消后线程仍在跑,若此时抛异常会污染事件循环日志。
  因此函数体内 catch-all,失败也缓存 None。
· **超时自愈**:第一次请求可能等不及(模型加载 + 转码),但线程会在后台
  跑完并写入缓存;管理员再点一次「AI 补全」就是秒回。
· **不改数据**:只读取 uploads 里的视频,把临时 wav 写到系统临时目录。

模型从哪来
----------
`backend/scripts/download_whisper_model.py` 一次性下载到
`backend/whisper_models/<模型名>/`,随项目文件夹一起拷贝给另一台机器,
不需要在每台机器重新下载。
"""

from __future__ import annotations

import logging
import os
import subprocess
import tempfile
import threading
from pathlib import Path

logger = logging.getLogger(__name__)

# backend/ 目录(app/services/video_asr.py → 上三级)
BASE_DIR = Path(__file__).resolve().parents[2]

# ── 配置(刻意留在这个模块里,不放进 app/config.py)────────────────────────
# app/config.py 里的 ASR_* / TENCENT_* 是**腾讯云一句话识别**(小程序语音答题用),
# 与这里不是一条链路:本模块跑的是**本机 Whisper**,不联网、不用密钥,
# 只服务于「发布视频时自动生成标题摘要」。两者配置混在一起会看不懂,故各自独立。
# 要调整:改这里的默认值,或在启动前设同名**环境变量**(注意 .env 文件不会生效,
# 那是 pydantic-settings 自己读的,os.getenv 看不到)。
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "small")
WHISPER_MODEL_DIR = os.getenv("WHISPER_MODEL_DIR", "")
# 只转写前 N 秒语音 —— 生成标题摘要够用,又能控制单次耗时
WHISPER_MAX_SECONDS = int(os.getenv("WHISPER_MAX_SECONDS", "300"))
# 生成发布信息时等待转写的墙钟上限(首次含模型加载,别设太小)
WHISPER_TIMEOUT = float(os.getenv("WHISPER_TIMEOUT", "120"))

# 模型单例 + 锁:只在第一次真正要转写时才加载(加载一次约 10~30 秒)
_model = None
_model_lock = threading.Lock()

# 转写结果缓存:key = "文件名:秒数",失败值也缓存,避免反复重试同一个坏文件
_cache: dict[str, str | None] = {}
_cache_lock = threading.Lock()
_CACHE_MAX = 256

# ASR 是否可用(模型目录 + 依赖包)的结果缓存:可用与否在一次进程内不会变
_available_cache: bool | None = None


def model_dir() -> Path:
    """模型所在目录;可用 WHISPER_MODEL_DIR 覆盖。"""
    override = (WHISPER_MODEL_DIR or "").strip()
    if override:
        return Path(override)
    return BASE_DIR / "whisper_models" / WHISPER_MODEL


def asr_available() -> bool:
    """本机是否具备语音识别能力(装了包 + 下好了模型)。

    先查目录再试导入:没装 faster-whisper 时也不会抛 ImportError。
    """
    global _available_cache
    if _available_cache is not None:
        return _available_cache

    d = model_dir()
    if not (d / "model.bin").is_file() or not (d / "config.json").is_file():
        _available_cache = False
        return False

    try:
        import faster_whisper  # noqa: F401
    except ImportError:
        logger.info("已下载 Whisper 模型但未安装 faster-whisper,跳过语音识别")
        _available_cache = False
        return False

    _available_cache = True
    return True


def _load_model():
    """懒加载并复用模型单例(双检锁)。"""
    global _model
    if _model is not None:
        return _model
    with _model_lock:
        if _model is None:
            from faster_whisper import WhisperModel

            logger.info("加载 Whisper 模型 %s(首次较慢,请稍候)", model_dir())
            # device/compute_type 显式指定:不给它自动挑 CUDA 的机会
            _model = WhisperModel(str(model_dir()), device="cpu", compute_type="int8")
            logger.info("Whisper 模型加载完成")
    return _model


def _extract_audio(video_path: Path, max_seconds: int) -> Path | None:
    """用 ffmpeg(imageio-ffmpeg 自带)抽单声道 16k wav,只取前 max_seconds 秒。"""
    import imageio_ffmpeg

    fd, wav_name = tempfile.mkstemp(suffix=".wav", prefix="asr_")
    os.close(fd)
    wav = Path(wav_name)
    try:
        subprocess.run(
            [
                imageio_ffmpeg.get_ffmpeg_exe(),
                "-y",
                "-i", str(video_path),
                "-t", str(max_seconds),   # 只截前 N 秒
                "-vn",                    # 丢掉画面
                "-ac", "1",               # 单声道
                "-ar", "16000",           # 16kHz —— Whisper 的输入采样率
                "-f", "wav",
                str(wav),
            ],
            check=True,
            capture_output=True,
            timeout=180,
        )
        if not wav.exists() or wav.stat().st_size == 0:
            return None
        return wav
    except Exception as e:
        logger.warning("抽音频失败 %s: %s", video_path.name, e)
        try:
            wav.unlink()
        except OSError:
            pass
        return None


def _transcribe(video_path: Path, max_seconds: int) -> str | None:
    """同步转写:抽音频 → Whisper 识别 → 拼接文本。失败返回 None。"""
    wav = _extract_audio(video_path, max_seconds)
    if wav is None:
        return None
    try:
        model = _load_model()
        # 返回 (segments 生成器, info),必须在这里消费完再返回
        segments, _info = model.transcribe(
            str(wav),
            language="zh",
            beam_size=1,      # 贪心解码,快;标题摘要够用
            vad_filter=True,  # 静音切掉,既提速也少些幻觉
        )
        text = "".join(seg.text for seg in segments).strip()
        return text or None
    finally:
        try:
            wav.unlink()
        except OSError:
            pass


def get_transcript(video_path: Path, key: str, max_seconds: int) -> str | None:
    """取视频语音转写文本(带进程内缓存)。同步函数,调用方用 to_thread 包。

    永不抛异常 —— 任何失败都记日志并返回 None。
    """
    with _cache_lock:
        if key in _cache:
            return _cache[key]

    try:
        text = _transcribe(video_path, max_seconds)
    except Exception as e:  # 兜底:被超时取消的任务若抛异常会污染日志
        logger.warning("语音识别失败 %s: %s", video_path.name, e)
        text = None

    if text:
        logger.info("语音识别完成 %s:%d 字", video_path.name, len(text))

    with _cache_lock:
        if len(_cache) >= _CACHE_MAX:  # 简单淘汰,防止长期运行内存涨
            _cache.pop(next(iter(_cache)))
        _cache[key] = text
    return text
