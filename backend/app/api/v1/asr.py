"""ASR 语音识别路由 —— 关怀模式「按住说话」的语音转文字来源。

为什么这么写(每条都是决定,不是随手):
- **零落盘**:上传的音频只在内存里转一圈(base64 → 腾讯云 → 丢弃),
  不写 uploads/、不写缓存目录。原始录音没有复用价值,留着只是风险。
  ⚠️ FastAPI 的 UploadFile 底层是 SpooledTemporaryFile,**超过 1MB 会自动
  落到系统临时目录**(60 秒 16k 单声道 wav ≈ 1.9MB,必然超),所以必须
  `await file.close()` 让它当场销毁 —— 否则"内存处理"只是自欺欺人。
- **不新增依赖**:用项目已有的 httpx 手写腾讯云 TC3-HMAC-SHA256 签名。
  为一个接口装 tencentcloud-sdk 不值当(对齐本项目"最小依赖"的取舍)。
- **密钥只在后端**:子用户密钥(仅 asr:SentenceRecognition 权限)放 .env,
  小程序端永远拿不到。密钥留空时返回 503,不影响服务启动(同 tts.py)。
- **日志不含隐私**:只记字节数/耗时/结果长度,**不记音频,也不记识别文本全文**。

隐私依据(腾讯云《语音识别服务条款》):
- 2.12 数据处理地点为中国境内,仅在提供服务的必要期间内保留;
- 2.11 ⚠️ 腾讯云可为"问题排查"使用识别失败的数据与相关音频,可通过售后支持撤回;
- 2.6(3) ⚠️ 音频含个人信息(声纹属敏感个人信息),作为独立个人信息处理者,
  我们须取得用户同意并委托腾讯云处理 —— 对应小程序的麦克风隐私声明。
本模块因此采取"默认零留存 + 排查开关"策略。
"""

import base64
import hashlib
import hmac
import json
import time
from datetime import datetime, timezone
from pathlib import Path

import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from app.config import settings
from app.dependencies import get_current_user

router = APIRouter(prefix="/asr", tags=["语音识别"])

# ── 腾讯云一句话识别常量 ─────────────────────────────────────────────────────
ENDPOINT = "https://asr.tencentcloudapi.com"
HOST = "asr.tencentcloudapi.com"
SERVICE = "asr"
ACTION = "SentenceRecognition"
API_VERSION = "2019-06-14"

# 腾讯云上限:音频 ≤60s、文件 ≤3MB(base64 后)。base64 膨胀 4/3,
# 故原始音频卡在 2.25MB 以内即可稳定通过。
MAX_AUDIO_BYTES = 2_300_000
REQUEST_TIMEOUT = 20.0

# 引擎白名单(前端传什么都不会打到腾讯云去猜)
ALLOWED_ENGINES = {
    "16k_zh": "普通话",
    "16k_zh_dialect": "多方言(23 种)",
    "16k_zh-PY": "中英粤",
    "16k_en": "英语",
    "16k_yue": "粤语",
    "8k_zh": "中文电话",
    "8k_en": "英文电话",
}

# 扩展名 → 腾讯云 VoiceFormat(官方支持: wav pcm ogg-opus speex silk mp3 m4a aac amr)
FORMAT_BY_EXT = {
    "wav": "wav",
    "pcm": "pcm",
    "mp3": "mp3",
    "m4a": "m4a",
    "aac": "aac",
    "amr": "amr",
    "ogg": "ogg-opus",
    "opus": "ogg-opus",
    "spx": "speex",
    "speex": "speex",
    "silk": "silk",
}

# 仅当 ASR_KEEP_AUDIO_FOR_DEBUG=true 时才会用到的排查目录
DEBUG_DIR = Path(__file__).resolve().parents[3] / "asr_debug"
DEBUG_MAX_AGE_SECONDS = 24 * 3600


class AsrError(Exception):
    """识别失败(带 HTTP 状态码),由路由翻译成 HTTPException。"""

    def __init__(self, message: str, status_code: int = 502, code: str = "") -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.code = code


# ── TC3-HMAC-SHA256 签名 ─────────────────────────────────────────────────────
# 官方说明: https://cloud.tencent.com/document/api/1093/35640 (签名方法 v3)
# 只要签 content-type 与 host 两个头,其余 X-TC-* 头不参与签名。


def _hmac_sha256(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _authorization(secret_id: str, secret_key: str, body: bytes, timestamp: int) -> str:
    """按腾讯云签名 v3 生成 Authorization 头。"""
    date = datetime.fromtimestamp(timestamp, tz=timezone.utc).strftime("%Y-%m-%d")
    content_type = "application/json; charset=utf-8"
    canonical_headers = f"content-type:{content_type}\nhost:{HOST}\n"
    signed_headers = "content-type;host"
    hashed_payload = hashlib.sha256(body).hexdigest()

    canonical_request = "\n".join(
        ["POST", "/", "", canonical_headers, signed_headers, hashed_payload]
    )
    credential_scope = f"{date}/{SERVICE}/tc3_request"
    string_to_sign = "\n".join(
        [
            "TC3-HMAC-SHA256",
            str(timestamp),
            credential_scope,
            hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
        ]
    )

    secret_date = _hmac_sha256(("TC3" + secret_key).encode("utf-8"), date)
    secret_service = _hmac_sha256(secret_date, SERVICE)
    secret_signing = _hmac_sha256(secret_service, "tc3_request")
    signature = hmac.new(
        secret_signing, string_to_sign.encode("utf-8"), hashlib.sha256
    ).hexdigest()

    return (
        f"TC3-HMAC-SHA256 Credential={secret_id}/{credential_scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )


def _http_status(code: str) -> int:
    if code.startswith("AuthFailure"):
        return 500
    if code.startswith("InvalidParameter"):
        return 400
    if code == "FailedOperation.ErrorRecognize":
        # 音频本身有问题(空/太短/太轻) → 属于客户端错误,不是服务端故障
        return 400
    if code.startswith("FailedOperation.User") or code == "FailedOperation.ServiceIsolate":
        return 503
    return 502


def _friendly(code: str, message: str) -> str:
    """把腾讯云错误码翻译成用户/运维看得懂的话。"""
    table = {
        "FailedOperation.UserNotRegistered":
            "语音识别服务未开通(请先在腾讯云控制台开通语音识别)",
        "FailedOperation.UserHasNoFreeAmount":
            "语音识别免费额度已用尽(请到控制台开通后付费或购买资源包)",
        "FailedOperation.UserHasNoAmount":
            "语音识别资源包已耗尽(请到控制台续购)",
        "FailedOperation.ServiceIsolate":
            "腾讯云账号欠费,语音识别已停止服务",
        "InvalidParameterValue.ErrorVoicedataTooLong":
            "录音过长(超过 60 秒),请说短一点",
        "InvalidParameterValue.ErrorInvalidVoiceFormat":
            "音频格式不支持,请改用 wav / mp3 / m4a",
        "InvalidParameterValue.ErrorInvalidVoicedata":
            "音频数据无效(可能是文件损坏或格式与扩展名不符)",
    }
    if code in table:
        return table[code]
    if code == "FailedOperation.ErrorRecognize":
        # 最常见的原因是"音频是空的/太小":开发者工具没录到声音时腾讯云就回这个
        # (实测 message = "audio data empty")。原样把它甩给用户等于没说。
        low = (message or "").lower()
        if any(hint in low for hint in ("empty", "no audio", "silence", "无音频")):
            return "没有录到声音(音频是空的),请检查麦克风后再说一遍"
        return "没听清(音频太短或太轻),请靠近麦克风再说一遍"
    if code.startswith("AuthFailure"):
        return "腾讯云鉴权失败,请检查 SecretId/SecretKey 与子用户策略"
    return f"语音识别失败({code or '未知错误'}:{message or '无详情'})"


def _resolve_format(filename: str, override: str | None) -> str:
    if override:
        fmt = override.strip().lower()
        if fmt in set(FORMAT_BY_EXT.values()):
            return fmt
        raise AsrError("不支持的音频格式:" + override, 400, "BadVoiceFormat")
    ext = (filename or "").rsplit(".", 1)[-1].lower() if "." in (filename or "") else ""
    if ext in FORMAT_BY_EXT:
        return FORMAT_BY_EXT[ext]
    raise AsrError(
        "无法识别音频格式(支持 wav/pcm/mp3/m4a/aac/amr/ogg-opus/speex/silk)",
        400,
        "BadVoiceFormat",
    )


def _keep_audio_for_debug(raw: bytes, filename: str, voice_format: str) -> None:
    """仅在 ASR_KEEP_AUDIO_FOR_DEBUG=true 时留一份音频,便于排查。

    默认关闭 —— 音频是个人信息,不该为"也许以后有用"而常驻磁盘。
    """
    if not settings.ASR_KEEP_AUDIO_FOR_DEBUG:
        return
    try:
        DEBUG_DIR.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        digest = hashlib.sha256(raw).hexdigest()[:8]
        (DEBUG_DIR / f"{stamp}-{digest}.{voice_format}").write_bytes(raw)
        print(f"[ASR] 调试留存音频 1 份({len(raw)} 字节),启动时自动清理")
    except OSError as exc:
        print(f"[ASR] 调试留存失败(已忽略): {exc}")


def _request_error_text(exc: Exception) -> str:
    """把 httpx 的 RequestError 转成人话。

    ⚠️ httpx 会把 **SSL 证书错误**也包成 ConnectError,所以不能一律说"无法连接" ——
       实测加速器/代理做 HTTPS 拦截时就报 CERTIFICATE_VERIFY_FAILED,
       说"网络不通"会把排查的人直接带偏(2026-10-01 真机)。
    """
    low = str(exc).lower()
    if "certificate_verify_failed" in low or "certificate verify failed" in low:
        return (
            "语音服务不可用:TLS 证书校验失败(通常是加速器/代理在做 HTTPS 拦截)。"
            "请关闭加速器,或把 asr.tencentcloudapi.com 设为直连;"
            "也可以在后端配置 ASR_CA_BUNDLE 指向代理的根证书"
        )
    if "timeout" in low:
        return "语音服务不可用:连接腾讯云超时,请稍后重试"
    return f"无法连接语音识别服务({type(exc).__name__}),请检查服务器网络"


async def recognize(
    raw: bytes,
    filename: str = "",
    engine: str | None = None,
    voice_format: str | None = None,
) -> dict:
    """把音频字节识别成文字。核心逻辑(路由与命令行自测脚本共用)。"""
    if not raw:
        raise AsrError("音频为空", 400, "EmptyAudio")
    if len(raw) > MAX_AUDIO_BYTES:
        raise AsrError(
            f"录音过大({len(raw) // 1024}KB),超过单次上限,请说短一点", 413, "TooLarge"
        )
    if not (settings.TENCENT_SECRET_ID and settings.TENCENT_SECRET_KEY):
        raise AsrError(
            "语音识别未部署(缺少 TENCENT_SECRET_ID / TENCENT_SECRET_KEY)", 503, "NoKey"
        )

    use_engine = engine if engine in ALLOWED_ENGINES else settings.ASR_ENGINE
    if use_engine not in ALLOWED_ENGINES:
        use_engine = "16k_zh"
    fmt = _resolve_format(filename, voice_format)

    payload: dict = {
        "EngSerViceType": use_engine,
        "SourceType": 1,               # 1 = 直接上传音频数据(不用 COS/URL)
        "VoiceFormat": fmt,
        "Data": base64.b64encode(raw).decode("ascii"),   # 不带换行
        "DataLen": len(raw),                             # ⚠️ 编码前的字节数
    }
    if settings.ASR_HOTWORDS.strip():
        payload["HotwordList"] = settings.ASR_HOTWORDS.strip()

    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    timestamp = int(time.time())
    headers = {
        "Authorization": _authorization(
            settings.TENCENT_SECRET_ID, settings.TENCENT_SECRET_KEY, body, timestamp
        ),
        "Content-Type": "application/json; charset=utf-8",
        "X-TC-Action": ACTION,
        "X-TC-Timestamp": str(timestamp),
        "X-TC-Version": API_VERSION,
        "X-TC-Region": settings.ASR_REGION,
    }

    _keep_audio_for_debug(raw, filename, fmt)
    started = time.monotonic()
    # 留空 = 不传 verify(httpx 默认用 Python 自带证书清单),行为与以前完全一致;
    # 仅当配置了 ASR_CA_BUNDLE 才走自定义根证书(加速器/代理做 HTTPS 拦截时用)。
    client_kwargs: dict = {"timeout": REQUEST_TIMEOUT}
    if settings.ASR_CA_BUNDLE:
        client_kwargs["verify"] = settings.ASR_CA_BUNDLE
    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            resp = await client.post(ENDPOINT, content=body, headers=headers)
    except httpx.RequestError as exc:
        raise AsrError(_request_error_text(exc), 502)

    try:
        data = resp.json()
    except ValueError:
        raise AsrError(f"语音识别服务返回异常(HTTP {resp.status_code})", 502)

    result = data.get("Response") or {}
    err = result.get("Error") or {}
    if err:
        code = err.get("Code") or ""
        raise AsrError(_friendly(code, err.get("Message") or ""), _http_status(code), code)

    text = (result.get("Result") or "").strip()
    elapsed_ms = int((time.monotonic() - started) * 1000)
    # 只记元数据 —— 不记音频,不记识别文本
    print(
        f"[ASR] {len(raw)}B fmt={fmt} engine={use_engine} "
        f"{elapsed_ms}ms -> {len(text)}字"
    )

    return {
        "text": text,
        "duration_ms": result.get("AudioDuration") or 0,
        "engine": use_engine,
        "request_id": result.get("RequestId") or "",
    }


# ── 路由 ─────────────────────────────────────────────────────────────────────


@router.get("/status")
async def asr_status(_user=Depends(get_current_user)):
    """前端可用它决定要不要显示麦克风按钮(未部署时不显示,而不是点了报错)。"""
    return {
        "configured": bool(settings.TENCENT_SECRET_ID and settings.TENCENT_SECRET_KEY),
        "engine": settings.ASR_ENGINE,
        "engines": ALLOWED_ENGINES,
        "max_seconds": 60,
        "keep_audio": settings.ASR_KEEP_AUDIO_FOR_DEBUG,
    }


@router.post("/transcribe")
async def transcribe(
    file: UploadFile = File(..., description="录音文件(wav/mp3/m4a/aac/amr...)"),
    engine: str | None = Form(None, description="引擎模型,默认取配置"),
    format: str | None = Form(None, description="音频格式,默认按扩展名推断"),
    _user=Depends(get_current_user),
):
    """上传一段录音(≤60 秒),返回识别文本。**音频不在本服务留存。**"""
    filename = file.filename or ""
    try:
        raw = await file.read()
    finally:
        # ★ 必须关:SpooledTemporaryFile 超 1MB 已落盘到系统临时目录,
        #   close() 才会真正删除它。
        await file.close()

    try:
        return await recognize(raw, filename, engine, format)
    except AsrError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message)


def cleanup_asr_debug() -> None:
    """删除排查用的过期音频(服务启动时调用)。默认目录不存在就直接返回。"""
    if not DEBUG_DIR.is_dir():
        return
    deadline = time.time() - DEBUG_MAX_AGE_SECONDS
    removed = 0
    for entry in DEBUG_DIR.iterdir():
        try:
            if entry.is_file() and entry.stat().st_mtime < deadline:
                entry.unlink()
                removed += 1
        except OSError:
            continue
    if removed:
        print(f"   [OK]已清理调试音频 {removed} 个文件")
