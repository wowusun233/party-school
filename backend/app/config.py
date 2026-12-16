"""Application configuration via Pydantic Settings.

Loads environment variables from a ``.env`` file located in the project root.
"""

from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """Application-wide settings sourced from environment / .env file."""

    # ── Database ──────────────────────────────────────────────────────────
    DATABASE_URL: str

    # ── JWT / Authentication ──────────────────────────────────────────────
    JWT_SECRET_KEY: str
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 15
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7

    # ── WeChat Mini-Program ───────────────────────────────────────────────
    WECHAT_APP_ID: str = ""
    WECHAT_APP_SECRET: str = ""

    # ── 浙里办统一单点登录（H5 党员端）──────────────────────────────────
    # IRS 应用发布处获取：appId、servicecode(AK)、servicepwd(SK)。
    # 留空且 ZHELIBAN_MOCK=false 时接口返回 503，不影响其他功能。
    ZHELIBAN_APP_ID: str = ""
    ZHELIBAN_ACCESS_KEY: str = ""
    ZHELIBAN_SECRET_KEY: str = ""
    # test = ibcdsg 联调环境；prod = bcdsg 生产环境（通常仅政务外网可达）
    ZHELIBAN_ENV: str = "test"
    # 没有真实资质时开启：任意 ticket 都登录到 ZHELIBAN_MOCK_USER，
    # 便于本地/答辩演示「从浙里办进入 → 免登」的完整链路。
    ZHELIBAN_MOCK: bool = False
    ZHELIBAN_MOCK_USER: str = "member1"
    # 签名编码：官方 Java 示例实际使用 Base64；正文写 HEX。默认按示例走。
    ZHELIBAN_SIGNATURE_ENCODING: str = "base64"
    ZHELIBAN_VERIFY_TLS: bool = True
    ZHELIBAN_TIMEOUT: float = 10.0
    # 可选覆盖，默认按 ZHELIBAN_ENV 拼官方地址
    ZHELIBAN_ACCESS_TOKEN_URL: str = ""
    ZHELIBAN_USERINFO_URL: str = ""

    # ── Application ───────────────────────────────────────────────────────
    APP_NAME: str = "数智党校学习系统"
    DEBUG: bool = True
    CORS_ORIGINS: str = "http://localhost:5173"

    # ── 适老化关怀模式 ────────────────────────────────────────────────────
    # 管理员联系电话,"一键呼叫管理员"用;留空则前端提示"暂未配置"
    CONTACT_PHONE: str = ""
    # 语音合成音色(edge-tts 音色名,如 zh-CN-XiaoxiaoNeural 女声 / zh-CN-YunxiNeural 男声)
    TTS_VOICE: str = "zh-CN-XiaoxiaoNeural"

    # ── 语音识别(ASR,腾讯云一句话识别)──────────────────────────────────
    # 小程序「语音答题」用。子用户密钥(建议只授 asr:SentenceRecognition)。
    # 留空 = 接口返回 503,不影响服务启动 —— 与 edge-tts 未安装时的处理保持一致。
    TENCENT_SECRET_ID: str = ""
    TENCENT_SECRET_KEY: str = ""
    # 一句话识别接口本身不需要 Region,签名里带上即可
    ASR_REGION: str = "ap-guangzhou"
    # 引擎模型:16k_zh 普通话 / 16k_zh_dialect 多方言(23 种,老人方言口音用) / 16k_zh-PY 中英粤
    ASR_ENGINE: str = "16k_zh"
    # 临时热词表,提升党建专有名词准确率。形如 "党史|10,入党积极分子|5",
    # 单个热词不超过 10 个汉字,最多 128 个。留空则不启用。
    ASR_HOTWORDS: str = ""
    # 排查用开关:true 才把上传的音频留一份到 backend/asr_debug/,
    # 启动时自动清理 24 小时前的。默认 false = 零落盘(用完即弃)。
    ASR_KEEP_AUDIO_FOR_DEBUG: bool = False
    # 可选:自定义 CA 证书路径(用了会做 HTTPS 拦截的加速器/代理时才需要)。
    # 留空 = 用 Python 自带的证书清单;填了就走这个 bundle,
    # 不必为了跑通而关掉证书校验(关校验 = 中间人可以随便看密钥)。
    ASR_CA_BUNDLE: str = ""

    # ── 视频发布自动识别(本地 Whisper 转写)──────────────────────────────
    # 与上面腾讯云 ASR 是两回事:这里的识别跑在本机、不联网、不用密钥,
    # 只用于「发布视频时自动生成标题/摘要/分类/标签」。
    # 模型名:Systran/faster-whisper-<名字>;small 中文效果与体积较平衡
    WHISPER_MODEL: str = "small"
    # 模型目录覆盖;留空则用 backend/whisper_models/<WHISPER_MODEL>
    WHISPER_MODEL_DIR: str = ""
    # 只转写前 N 秒语音 —— 生成标题摘要够用,又能控制单次耗时
    WHISPER_MAX_SECONDS: int = 300
    # 生成发布信息时等待转写的墙钟上限(首次含模型加载,别设太小)
    WHISPER_TIMEOUT: float = 120.0


    # ── RAG 知识检索（本地 embedding + SQLite 向量）──────────────────────
    RAG_ENABLED: bool = True
    RAG_CHUNK_SIZE: int = 450
    RAG_CHUNK_OVERLAP: int = 80
    RAG_TOP_K: int = 6
    RAG_SCORE_THRESHOLD: float = 0.48
    RAG_MAX_CONTEXT_CHARS: int = 2400

    model_config = {
        "env_file": ".env",
        "case_sensitive": True,
        "extra": "ignore",
    }


# Module-level singleton — import this everywhere.
settings = Settings()
