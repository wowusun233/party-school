"""视频首帧封面提取。

列表/详情页需要封面。没有封面时，从本地视频文件抽一帧存成 jpg，
后续所有页面就能直接展示——省得上传时还要人工截一张图。

依赖 imageio-ffmpeg（video_asr 已经在用，不额外装系统 ffmpeg）。
"""

import os
import subprocess

UPLOAD_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "uploads"))


def _local_path(url: str) -> str | None:
    """/uploads/xxx/yyy.mp4 -> 本地绝对路径；非本地文件返回 None。"""
    if not url or not url.startswith("/uploads/"):
        return None
    p = os.path.join(UPLOAD_ROOT, url[len("/uploads/"):])
    return p if os.path.exists(p) else None


def extract_cover(video_url: str, content_id: int, at_seconds: float = 1.0) -> str | None:
    """抽首帧作为封面，返回相对 URL；失败返回 None（不影响主流程）。"""
    src = _local_path(video_url)
    if not src:
        return None
    try:
        import imageio_ffmpeg
        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None

    out_dir = os.path.join(UPLOAD_ROOT, "covers")
    os.makedirs(out_dir, exist_ok=True)
    out = os.path.join(out_dir, f"cover_{content_id}.jpg")

    for ss in (at_seconds, 0):  # 1 秒处取不到（过短的视频）就退回第 0 帧
        try:
            subprocess.run(
                [ffmpeg, "-y", "-ss", str(ss), "-i", src,
                 "-frames:v", "1", "-vf", "scale=720:-2", "-q:v", "3", out],
                capture_output=True, timeout=40,
            )
        except Exception:
            continue
        if os.path.exists(out) and os.path.getsize(out) > 1024:
            return f"/uploads/covers/cover_{content_id}.jpg"
    return None
