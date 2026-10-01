"""File upload router — handles video and image uploads."""

import os
import struct
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, Query, UploadFile, File, HTTPException
from fastapi.responses import JSONResponse

from app.dependencies import get_current_admin, get_current_user, get_db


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

            # Search for 'moov' atom in the last 512KB (moov is usually at end)
            f.seek(0, 2)  # end
            file_size = f.tell()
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

from app.dependencies import get_current_admin, get_current_user, get_db

router = APIRouter(prefix="/upload", tags=["文件上传"])


@router.get("/detect-duration")
async def detect_video_duration(
    url: str = Query(..., description="Video file URL (relative or absolute)"),
    current_user=Depends(get_current_user),
):
    """Detect video duration from an uploaded file. Returns duration in seconds.

    仅登录用户可调用；并且只允许读取 uploads 目录内的文件 ——
    规范化后仍在目录之外的一律拒绝，避免用 ../../ 探测服务器上任意文件。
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

    duration = _get_mp4_duration(file_path)
    if duration is None:
        raise HTTPException(status_code=400, detail="无法检测该视频的时长，请手动填写")

    return {"url": url, "duration": duration}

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

    # Return the relative URL path (served via static files mount)
    url = f"/uploads/videos/{unique_name}"
    return JSONResponse(
        content={
            "url": url,
            "filename": unique_name,
            "original_name": file.filename,
            "size": len(content),
            "duration": video_duration,
        }
    )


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
