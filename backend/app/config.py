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

    # ── Application ───────────────────────────────────────────────────────
    APP_NAME: str = "数智党校学习系统"
    DEBUG: bool = True
    CORS_ORIGINS: str = "http://localhost:5173"

    # ── 适老化关怀模式 ────────────────────────────────────────────────────
    # 管理员联系电话,"一键呼叫管理员"用;留空则前端提示"暂未配置"
    CONTACT_PHONE: str = ""
    # 语音合成音色(edge-tts 音色名,如 zh-CN-XiaoxiaoNeural 女声 / zh-CN-YunxiNeural 男声)
    TTS_VOICE: str = "zh-CN-XiaoxiaoNeural"

    # ── 语音识别(ASR,腾讯云一句话识别) ──────────────────────────────────
    # 子用户密钥(建议只授 asr:SentenceRecognition)。留空 = 接口返回 503,
    # 不影响服务启动 —— 与 edge-tts 未安装时的处理保持一致。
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

    # ── RAG 知识检索（本地 embedding + SQLite 向量）──────────────────────
    # 模型名与模型目录在 `ai_models/embedding.py` 里（模型层不能 import 本模块）。
    # 这里的都是**检索策略参数**，要按语料实测调整。
    RAG_ENABLED: bool = True
    RAG_CHUNK_SIZE: int = 450          # 目标块长
    RAG_CHUNK_OVERLAP: int = 80        # 相邻块重叠
    RAG_TOP_K: int = 6                 # 最多取几块
    # 单块接入分数线：低于它直接丢弃。0.35 是 bge 系列中文场景的经验起点，
    # **必须用 build_rag_index.py --probe 实测校准**（见设计文档 §6.3）。
    RAG_SCORE_THRESHOLD: float = 0.35
    RAG_MAX_CONTEXT_CHARS: int = 2400  # 送进 prompt 的片段总长上限

    model_config = {
        "env_file": ".env",
        "case_sensitive": True,
        "extra": "ignore",
    }


# Module-level singleton — import this everywhere.
settings = Settings()
