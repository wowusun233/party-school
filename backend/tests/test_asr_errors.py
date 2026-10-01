"""语音识别错误码 → 用户看得懂的话(纯函数,不联网)。

为什么要有这组测试:
    真机/模拟器踩过两次,两次腾讯云都回了错误码,而**用户看到的必须是"该怎么办"**:
      · FailedOperation.ErrorRecognize + "audio data empty"
        → 模拟器没录到声音(PC 麦克风),却显示成
          "语音识别失败(FailedOperation.ErrorRecognize:audio data empty)" —— 等于没说。
    所以这里钉住:任何错误码都不允许把腾讯云的原始 code/message 直接甩给用户。
"""

import pytest

from app.api.v1.asr import _friendly, _http_status, _request_error_text


def test_audio_empty_says_no_sound_received():
    """音频为空(模拟器没录到声音) → 提示检查麦克风,而不是回显错误码。"""
    msg = _friendly("FailedOperation.ErrorRecognize", "audio data empty")
    assert "没有录到声音" in msg
    assert "FailedOperation" not in msg and "audio data empty" not in msg


def test_recognize_failed_without_empty_hint_is_generic_advice():
    """同样是识别失败,但没说是"空音频" → 提示靠近麦克风再说一遍。"""
    msg = _friendly("FailedOperation.ErrorRecognize", "recognize failed")
    assert "没听清" in msg
    assert "FailedOperation" not in msg


@pytest.mark.parametrize(
    "code,expect",
    [
        ("FailedOperation.UserNotRegistered", "开通"),          # 服务没开通
        ("FailedOperation.UserHasNoFreeAmount", "额度"),        # 免费额度用尽
        ("InvalidParameterValue.ErrorVoicedataTooLong", "录音过长"),
        ("InvalidParameterValue.ErrorInvalidVoiceFormat", "格式"),
        ("AuthFailure.SignatureFailure", "SecretId"),           # 鉴权失败 → 指向密钥
    ],
)
def test_known_codes_keep_their_friendly_text(code, expect):
    assert expect in _friendly(code, "")


def test_unknown_code_still_returns_something_readable():
    msg = _friendly("SomeUnknown.Code", "whatever")
    assert msg and "语音识别失败" in msg


@pytest.mark.parametrize(
    "code,status",
    [
        ("FailedOperation.ErrorRecognize", 400),      # 音频有问题 → 客户端错误
        ("InvalidParameterValue.ErrorVoiceFormat", 400),
        ("FailedOperation.UserNotRegistered", 503),   # 服务不可用
        ("AuthFailure.SignatureFailure", 500),        # 我们这边配置错
        ("SomethingElse", 502),                       # 上游异常
    ],
)
def test_http_status_mapping(code, status):
    assert _http_status(code) == status


# ── 传输层异常(httpx.RequestError)→ 人话 ────────────────────────────────────
# 为什么单独钉这里(2026-10-01 真机):
#     用户两条语音链路都弹「无法连接语音识别服务(ConnectError),请检查服务器网络」,
#     实测真因是 [SSL: CERTIFICATE_VERIFY_FAILED](加速器/代理做 HTTPS 拦截,
#     自签根证书不在 Python 的 CA 清单里)—— 跟"网络不通"完全是两码事,
#     旧文案把排查方向直接带偏。httpx 会把 SSL 错误也包成 ConnectError,故必须分流。


def test_cert_verify_failure_points_at_proxy_not_network():
    class E(Exception):
        pass

    msg = _request_error_text(
        E(
            "[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed: "
            "unable to get local issuer certificate"
        )
    )
    assert "证书" in msg and "加速器" in msg
    assert "无法连接" not in msg  # 旧文案会把排查带偏


def test_connect_timeout_says_timeout():
    msg = _request_error_text(type("E", (Exception,), {})("ConnectTimeout: timed out"))
    assert "超时" in msg


def test_generic_request_error_keeps_old_wording():
    msg = _request_error_text(type("E", (Exception,), {})("Connection refused"))
    assert "无法连接" in msg
