"""File upload router — handles video and image uploads."""

import logging
import os
import struct
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, Query, UploadFile, File, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_db

logger = logging.getLogger(__name__)


def _find_moov_payload(f, file_size: int) -> bytes | None:
    """Walk top-level MP4 atoms and return the moov payload.

    手机/微信导出的视频常把 moov 放在文件开头(fast-start)，而旧实现只扫最后
    512KB —— 这类视频会被误判成「无法检测时长」。按 atom 链跳读 mdat 即可
    同时覆盖「moov 在前」和「moov 在后」，且不用把整个视频读进内存。
    """
    pos = 0
    while pos + 8 <= file_size:
        f.seek(pos)
        header = f.read(8)
        if len(header) < 8:
            break
        size = struct.unpack(">I", header[:4])[0]
        box_type = header[4:8]
        header_len = 8
        if size == 1:  # 64-bit largesize
            ext = f.read(8)
            if len(ext) < 8:
                break
            size = struct.unpack(">Q", ext)[0]
            header_len = 16
        elif size == 0:  # box extends to EOF
            size = file_size - pos
        if size < header_len:
            break
        if box_type == b"moov":
            return f.read(size - header_len)
        pos += size
    return None


def _get_mp4_duration(filepath: Path) -> float | None:
    """Extract duration (seconds) from an MP4/MOV file by parsing the mvhd atom.
    Returns None if the file is not a valid MP4 or the atom can't be found."""
    try:
        with open(filepath, "rb") as f:
            # Read first 8 bytes to verify it's an MP4-like file
            f.seek(0)
            first = f.read(8)
            if len(first) < 8:
                return None

            f.seek(0, 2)  # end
            file_size = f.tell()

            # 优先按 atom 链找 moov（开头/结尾都行）
            moov_data = _find_moov_payload(f, file_size)

            # 兜底：盒子结构异常时仍按旧逻辑扫文件尾部
            if moov_data is None:
                search_start = max(0, file_size - 512 * 1024)
                f.seek(search_start)
                tail_data = f.read(file_size - search_start)

                moov_pos = tail_data.find(b"moov")
                if moov_pos == -1:
                    return None

                # The 4 bytes before 'moov' are the atom size (big-endian uint32)
                if moov_pos >= 4:
                    moov_size = struct.unpack(">I", tail_data[moov_pos - 4:moov_pos])[0]
                else:
                    # moov at very start of search range — read from original offset
                    f.seek(search_start + moov_pos - 4)
                    moov_size = struct.unpack(">I", f.read(4))[0]

                # Read moov atom content
                f.seek(search_start + moov_pos + 4)  # skip "moov" fourcc
                moov_data = f.read(moov_size - 8) if moov_size > 8 else b""

            mvhd_offset = moov_data.find(b"mvhd")
            if mvhd_offset == -1:
                return None

            idx = mvhd_offset + 4  # skip "mvhd" fourcc
            version = moov_data[idx]
            idx += 1 + 3  # version byte + 3 flags bytes

            if version == 0:
                idx += 8  # creation + modification time (4 bytes each)
                timescale = struct.unpack(">I", moov_data[idx:idx + 4])[0]
                idx += 4
                duration = struct.unpack(">I", moov_data[idx:idx + 4])[0]
            elif version == 1:
                idx += 16  # creation + modification time (8 bytes each)
                timescale = struct.unpack(">I", moov_data[idx:idx + 4])[0]
                idx += 4
                duration = struct.unpack(">Q", moov_data[idx:idx + 8])[0]
            else:
                return None

            if timescale > 0:
                return round(duration / timescale)
            return None
    except Exception:
        return None


router = APIRouter(prefix="/upload", tags=["文件上传"])


# Resolve upload directories relative to the backend package
BASE_DIR = Path(__file__).resolve().parent.parent.parent.parent  # backend/
UPLOAD_DIR = BASE_DIR / "uploads"
VIDEO_DIR = UPLOAD_DIR / "videos"
IMAGE_DIR = UPLOAD_DIR / "images"

# Ensure directories exist
VIDEO_DIR.mkdir(parents=True, exist_ok=True)
IMAGE_DIR.mkdir(parents=True, exist_ok=True)

# Allowed extensions
VIDEO_EXTENSIONS = {".mp4", ".mov", ".avi", ".mkv", ".webm", ".flv", ".m3u8", ".ts"}
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".svg"}

# Max file sizes (in bytes)
MAX_VIDEO_SIZE = 500 * 1024 * 1024  # 500 MB
MAX_IMAGE_SIZE = 10 * 1024 * 1024   # 10 MB


def _resolve_upload_path(url: str) -> Path:
    """把上传后的 URL(相对或绝对)解析成 uploads 目录内的真实文件路径。

    只允许读取 uploads 目录内的文件 —— 规范化后仍在目录之外的一律拒绝,
    避免用 ../../ 探测服务器上任意文件。文件不存在 / 格式不支持时抛 HTTPException。
    """
    from urllib.parse import urlparse

    # Resolve relative URL to local file path
    parsed = urlparse(url)
    path = parsed.path if parsed.scheme else url
    # Remove leading /uploads/ to get relative path
    if path.startswith("/uploads/"):
        path = path[len("/uploads/"):]

    upload_root = UPLOAD_DIR.resolve()
    file_path = (UPLOAD_DIR / path).resolve()
    if file_path != upload_root and not file_path.is_relative_to(upload_root):
        raise HTTPException(status_code=400, detail="非法路径")

    if not file_path.exists():
        raise HTTPException(status_code=404, detail=f"视频文件不存在: {path}")

    if file_path.suffix.lower() not in VIDEO_EXTENSIONS:
        raise HTTPException(status_code=400, detail="不支持的文件格式")

    return file_path


@router.get("/detect-duration")
async def detect_video_duration(
    url: str = Query(..., description="Video file URL (relative or absolute)"),
    current_user=Depends(get_current_user),
):
    """Detect video duration from an uploaded file. Returns duration in seconds.

    仅登录用户可调用；文件路径校验见 _resolve_upload_path。
    """
    file_path = _resolve_upload_path(url)

    duration = _get_mp4_duration(file_path)
    if duration is None:
        raise HTTPException(status_code=400, detail="无法检测该视频的时长，请手动填写")

    return {"url": url, "duration": duration}


def _extract_cover(video_path: Path, out_dir: Path) -> str | None:
    """从视频里抽一帧作为封面,返回 `/uploads/images/xxx.jpg`。

    细节:
      · 跳过片头(前 10 帧常是黑场/台标),取亮度合适的一帧;
      · 写文件走 imencode + Python 写字节,不用 cv2.imwrite —— 后者在
        含中文的路径(本项目目录就叫"智慧党建系统")上会静默失败,只返回
        False 不写文件,封面会一直"抽不出来";
      · OpenCV 缺失或解码失败时返回 None —— 封面只是锦上添花,不能因此让上传失败。
    """
    try:
        import cv2  # 延迟导入:没装 OpenCV 也不影响上传本身
    except ImportError:
        return None

    cap = None
    try:
        cap = cv2.VideoCapture(str(video_path))
        if not cap.isOpened():
            return None

        frame = None
        for i in range(180):          # 最多扫 180 帧(约前 6 秒)
            ok, f = cap.read()
            if not ok or f is None:
                break
            if i < 12:                # 跳过片头黑场
                continue
            if float(f.mean()) > 25:  # 太暗的帧不要
                frame = f
                break
        if frame is None:
            return None

        out_dir.mkdir(parents=True, exist_ok=True)
        name = f"{video_path.stem}.jpg"
        target = out_dir / name
        ok, buf = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
        if not ok:
            return None
        target.write_bytes(buf.tobytes())
        if not target.exists():
            return None
        return f"/uploads/images/{name}"
    except Exception as e:  # 解码失败等
        logger.warning("抽视频封面失败 %s: %s", video_path.name, e)
        return None
    finally:
        if cap is not None:
            cap.release()


@router.post("/video")
async def upload_video(
    file: UploadFile = File(...),
    _admin=Depends(get_current_admin),
):
    """Upload a video file. Returns the accessible URL. Admin only."""
    if not file.filename:
        raise HTTPException(status_code=400, detail="文件名不能为空")

    ext = Path(file.filename).suffix.lower()
    if ext not in VIDEO_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"不支持的视频格式: {ext}，支持的格式: {', '.join(sorted(VIDEO_EXTENSIONS))}",
        )

    # Generate unique filename to prevent collisions
    unique_name = f"{uuid.uuid4().hex}{ext}"
    file_path = VIDEO_DIR / unique_name

    # Read and write the file
    content = await file.read()
    if len(content) > MAX_VIDEO_SIZE:
        raise HTTPException(
            status_code=400,
            detail=f"视频文件不能超过 {MAX_VIDEO_SIZE // (1024*1024)} MB",
        )

    with open(file_path, "wb") as f:
        f.write(content)

    # Auto-detect video duration from MP4/MOV metadata
    video_duration = None
    if ext in (".mp4", ".mov", ".m4v"):
        video_duration = _get_mp4_duration(file_path)

    # 顺手抽一帧当封面,省掉管理员再单独上传封面的步骤
    cover_url = _extract_cover(file_path, IMAGE_DIR)

    # Return the relative URL path (served via static files mount)
    url = f"/uploads/videos/{unique_name}"
    return JSONResponse(
        content={
            "url": url,
            "filename": unique_name,
            "original_name": file.filename,
            "size": len(content),
            "duration": video_duration,
            "cover_url": cover_url,
        }
    )


class VideoMetaRequest(BaseModel):
    filename: str = Field(default="", max_length=200)
    hint: str = Field(default="", max_length=200)
    # 上传后的视频 URL(相对路径)。给了且本机装了 Whisper 就做语音识别
    url: str = Field(default="", max_length=500)
    use_asr: bool = True


@router.post("/video/meta")
async def video_meta(
    payload: VideoMetaRequest,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
):
    """生成视频发布信息:标题 / 摘要 / 分类 / 标签 / 标签 id。

    依据是「文件名 + 管理员填的一句话主题」;若本机装了 Whisper
    (backend/whisper_models/),还会先做语音识别,让 AI 按视频**实际讲的
    内容**成文 —— 这时候标题和摘要才真正"看得懂"视频。

    识别不可用(没下模型)或超时都不影响出结果:自动退回文件名方案,
    响应里的 asr_available / asr_used 会如实说明。

    ⚠️ 无论哪条路径都不编造视频里没有的内容;生成的字段仅供预填,需人工审核。
    """
    import asyncio

    from sqlalchemy import select

    from app.config import settings
    from app.core.exceptions import ConflictException
    from app.models.learning_content import ContentCategory, Tag
    from app.schemas.content import TagCreate
    from app.services import tag_service
    from app.services.video_asr import asr_available, get_transcript
    from app.services.video_meta import generate_video_meta

    rows = await db.execute(
        select(ContentCategory.name).order_by(ContentCategory.sort_order)
    )
    categories = [r[0] for r in rows.all() if r[0]]

    # ── 语音识别(可选)──────────────────────────────────────────────
    asr_avail = asr_available()
    transcript: str | None = None
    if payload.use_asr and payload.url and asr_avail:
        try:
            # 外部 http(s) 地址解析不到本地文件 —— 只出文件名方案,不算错误
            video_path = _resolve_upload_path(payload.url)
        except HTTPException:
            video_path = None

        if video_path is not None:
            key = f"{video_path.name}:{settings.WHISPER_MAX_SECONDS}"
            try:
                transcript = await asyncio.wait_for(
                    asyncio.to_thread(
                        get_transcript,
                        video_path,
                        key,
                        settings.WHISPER_MAX_SECONDS,
                    ),
                    timeout=settings.WHISPER_TIMEOUT,
                )
            except (asyncio.TimeoutError, TimeoutError):
                # 识别还在后台跑,跑完会进缓存 —— 管理员再点一次即秒回
                logger.info("语音识别超时,本次先按文件名生成: %s", video_path.name)

    # ── 生成发布信息 ────────────────────────────────────────────────
    meta = await generate_video_meta(
        payload.filename, payload.hint, categories, transcript or ""
    )

    # 分类名 → 分类 id(前端表单要的是 id)
    category_id = None
    if meta.get("category"):
        row = await db.execute(
            select(ContentCategory.id).where(ContentCategory.name == meta["category"])
        )
        category_id = row.scalar_one_or_none()

    # 标签名 → 标签 id;平台没有的标签顺手建好,省得管理员再跑一趟标签管理
    tag_ids: list[int] = []
    tags_created: list[str] = []
    names = [n for n in (meta.get("tags") or []) if n]
    if names:
        found = await db.execute(select(Tag).where(Tag.name.in_(names)))
        by_name = {t.name: t.id for t in found.scalars().all()}
        for name in names:
            if name in by_name:
                tag_ids.append(by_name[name])
                continue
            try:
                tag = await tag_service.create_tag(db, TagCreate(name=name))
                tag_ids.append(tag.id)
                tags_created.append(name)
            except ConflictException:
                # 并发下被别人先建了 —— 再查一次拿 id 即可
                again = await db.execute(select(Tag).where(Tag.name == name))
                existing = again.scalar_one_or_none()
                if existing is not None:
                    tag_ids.append(existing.id)

    return {
        **meta,
        "category_id": category_id,
        "tag_ids": tag_ids,
        "tags_created": tags_created,
        "transcript_len": len(transcript or ""),
        "asr_used": bool(transcript) and bool(meta.get("ai_applied")),
        "asr_available": asr_avail,
    }


@router.post("/image")
async def upload_image(
    file: UploadFile = File(...),
    _admin=Depends(get_current_admin),
):
    """Upload an image file (cover, thumbnail, etc.). Returns the accessible URL. Admin only."""
    if not file.filename:
        raise HTTPException(status_code=400, detail="文件名不能为空")

    ext = Path(file.filename).suffix.lower()
    if ext not in IMAGE_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"不支持的图片格式: {ext}，支持的格式: {', '.join(sorted(IMAGE_EXTENSIONS))}",
        )

    unique_name = f"{uuid.uuid4().hex}{ext}"
    file_path = IMAGE_DIR / unique_name

    content = await file.read()
    if len(content) > MAX_IMAGE_SIZE:
        raise HTTPException(
            status_code=400,
            detail=f"图片文件不能超过 {MAX_IMAGE_SIZE // (1024*1024)} MB",
        )

    with open(file_path, "wb") as f:
        f.write(content)

    url = f"/uploads/images/{unique_name}"
    return JSONResponse(
        content={
            "url": url,
            "filename": unique_name,
            "original_name": file.filename,
            "size": len(content),
        }
    )


@router.post("/avatar")
async def upload_avatar(
    file: UploadFile = File(...),
    db=Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Upload avatar image and update user profile. Any authenticated user."""
    ext = Path(file.filename).suffix.lower()
    if ext not in IMAGE_EXTENSIONS:
        raise HTTPException(status_code=400, detail="不支持的文件格式")

    unique_name = f"avatar_{current_user.id}_{uuid.uuid4().hex[:8]}{ext}"
    file_path = IMAGE_DIR / unique_name

    content = await file.read()
    if len(content) > MAX_IMAGE_SIZE:
        raise HTTPException(status_code=400, detail="文件过大")

    with open(file_path, "wb") as f:
        f.write(content)

    url = f"/uploads/images/{unique_name}"
    # Update user avatar_url
    from app.repositories.base import BaseRepository
    await BaseRepository.update(db, current_user, {"avatar_url": url})

    return JSONResponse(content={"url": url})
