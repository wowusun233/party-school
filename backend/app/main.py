"""FastAPI application — serves both API and built frontend from port 8000."""

import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.config import settings
from app.core.exceptions import AppException


@asynccontextmanager
async def lifespan(app: FastAPI):
    print(f"[START] {settings.APP_NAME}")
    if settings.DEBUG:
        from app.database import init_db, AsyncSessionLocal
        from app.seed import seed_data
        await init_db()
        print("   [OK] 数据库已初始化")
        async with AsyncSessionLocal() as session:
            await seed_data(session)
        print("   [OK] 种子数据已就绪")
    elif settings.DATABASE_URL.startswith("sqlite"):
        # 本地旧库关闭调试后也需要读取题目修订状态。仅补齐关联表，不写入种子数据。
        from app.database import ensure_adaptive_tables
        await ensure_adaptive_tables(existing_only=True)
    # 清理过期的语音合成缓存(关怀模式朗读功能,保留 7 天)
    from app.api.v1.tts import cleanup_tts_cache
    cleanup_tts_cache()
    # 清理排查用的 ASR 音频(默认零留存;开启 ASR_KEEP_AUDIO_FOR_DEBUG 时最多留 24 小时)
    from app.api.v1.asr import cleanup_asr_debug
    cleanup_asr_debug()

    yield
    print(f"[STOP] {settings.APP_NAME}")


app = FastAPI(
    title=f"{settings.APP_NAME} API",
    version="1.0.0",
    lifespan=lifespan,
)


# ── Exception handler for custom domain exceptions ────────────────────────────


@app.exception_handler(AppException)
async def app_exception_handler(request: Request, exc: AppException):
    """Map domain exceptions (401/403/404/409 etc.) to proper HTTP responses."""
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail},
    )


# ── CORS (keep for dev flexibility) ───────────────────────────────────────────

origins = [o.strip() for o in settings.CORS_ORIGINS.split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── API routes ────────────────────────────────────────────────────────────────

from app.api.v1 import router as v1_router
app.include_router(v1_router)


# ── Serve uploaded files ──────────────────────────────────────────────────────

UPLOAD_DIR = os.path.join(os.path.dirname(__file__), "..", "uploads")
os.makedirs(os.path.join(UPLOAD_DIR, "videos"), exist_ok=True)
os.makedirs(os.path.join(UPLOAD_DIR, "images"), exist_ok=True)
if os.path.isdir(UPLOAD_DIR):
    app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploads")

# ── Serve built frontend (optional) ───────────────────────────────────────────

STATIC_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "admin-frontend", "dist")
USE_SPA = os.path.isdir(STATIC_DIR)

if USE_SPA:
    # Mount static assets
    assets_dir = os.path.join(STATIC_DIR, "assets")
    if os.path.isdir(assets_dir):
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/health")
    async def health():
        return {"status": "ok"}

    @app.get("/")
    async def root():
        return FileResponse(os.path.join(STATIC_DIR, "index.html"))

    # SPA catch-all — MUST be last so API routes take priority
    @app.get("/{path:path}")
    async def spa_fallback(path: str):
        file = os.path.join(STATIC_DIR, path)
        if path and os.path.isfile(file):
            return FileResponse(file)
        return FileResponse(os.path.join(STATIC_DIR, "index.html"))

    print(f"   [OK] 前端集成完毕，访问 http://localhost:8001")
else:
    @app.get("/health")
    async def health():
        return {"status": "ok"}

    @app.get("/")
    async def root():
        return {"app": settings.APP_NAME, "version": "1.0.0", "docs": "/docs"}
