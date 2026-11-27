"""本地 embedding 模型（bge-small-zh-v1.5，ONNX CPU 推理）。

与 `backend/app/services/video_asr.py` 完全同一套可选模型范式：
· **模型是可选的**：目录里没有 `model.onnx` / `tokenizer.json`，或者没装
  `onnxruntime`，就当没有向量能力 —— 调用方拿到空结果后自行降级，
  绝不因缺模型而报错，绝不影响后端启动。
· **绝不抛异常**：`embedding_available()` 只做检查，不加载模型。
· 只做「文本 → 向量」，**不碰数据库、不碰业务、不 import app.***。

模型从哪来
----------
**已随仓库提供**：`backend/embedding_models/bge-small-zh-v1.5/`（int8 量化版，约 23MB），
clone 下来即可离线检索，不需要先下载。
想重新下载/换机器：`backend/scripts/download_embedding_model.py`（幂等，默认 int8）。
换模型时注意：目录里的二进制会被 git 历史永久保留，能不动就不动。
"""

from __future__ import annotations

import logging
import os
import threading
from pathlib import Path

logger = logging.getLogger(__name__)

# 本仓库的 `ai_models/` 在**项目根**（不在 backend/ 下），所以 parents[1] 是项目根。
# 模型统一落在 `backend/embedding_models/`，与下载脚本、README 的「RAG 知识检索」指向同一处。
BASE_DIR = Path(__file__).resolve().parents[1] / "backend"

# ── 配置刻意留在这个模块里，不放 `app/config.py` ──────────────────────────
# 理由：`ai_models` 不能 import `app.*`（那会破掉「模型层不依赖后端」的边界）。
# 要调整：改这里的默认值，或在启动前设同名**环境变量**。
EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "bge-small-zh-v1.5")
EMBEDDING_MODEL_DIR = os.getenv("EMBEDDING_MODEL_DIR", "")

# bge 系列的**规定查询前缀**。文档侧不加、查询侧必须加 ——
# 漏掉不会报错，只会悄悄掉检索质量，属于最难发现的一类坑。
QUERY_PREFIX = "为这个句子生成表示以用于检索相关文章："

EMBEDDING_DIM = 512
MAX_SEQ_LEN = 512

_session = None
_tokenizer = None
_load_lock = threading.Lock()
_available: bool | None = None


def model_dir() -> Path:
    """模型所在目录；可用 EMBEDDING_MODEL_DIR 覆盖。"""
    override = (EMBEDDING_MODEL_DIR or "").strip()
    if override:
        return Path(override)
    return BASE_DIR / "embedding_models" / EMBEDDING_MODEL


def build_query_text(text: str | None) -> str:
    """查询侧拼上 bge 规定的前缀。**纯函数**，文档侧不要调用它。"""
    return QUERY_PREFIX + (text or "").strip()


def embedding_available() -> bool:
    """本机是否具备向量化能力（模型文件齐 + 依赖装好）。

    结果在一次进程内不会变，缓存起来 —— 免得每轮对话都 stat 一遍目录。
    先查目录再试导入：没装 onnxruntime 时也不会抛 ImportError。
    """
    global _available
    if _available is not None:
        return _available

    d = model_dir()
    if not (d / "model.onnx").is_file() or not (d / "tokenizer.json").is_file():
        logger.info("[rag] 未找到 embedding 模型 %s，知识检索降级为截断模式", d)
        _available = False
        return False

    try:
        import numpy  # noqa: F401
        import onnxruntime  # noqa: F401
        import tokenizers  # noqa: F401
    except ImportError as exc:
        logger.info("[rag] 已下载 embedding 模型但缺依赖(%s)，知识检索降级为截断模式", exc)
        _available = False
        return False

    _available = True
    return True


def _load():
    """懒加载并复用 ONNX 会话与 tokenizer（双检锁，同 video_asr）。"""
    global _session, _tokenizer
    if _session is not None:
        return _session, _tokenizer
    with _load_lock:
        if _session is None:
            import onnxruntime as ort
            from tokenizers import Tokenizer

            d = model_dir()
            logger.info("[rag] 加载 embedding 模型 %s（首次较慢，请稍候）", d)
            tokenizer = Tokenizer.from_file(str(d / "tokenizer.json"))
            tokenizer.enable_truncation(max_length=MAX_SEQ_LEN)
            tokenizer.enable_padding(pad_id=0, pad_token="[PAD]")
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = 2
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            session = ort.InferenceSession(
                str(d / "model.onnx"), sess_options=opts, providers=["CPUExecutionProvider"]
            )
            _tokenizer = tokenizer
            _session = session
            logger.info("[rag] embedding 模型加载完成")
    return _session, _tokenizer


def _encode(texts: list[str]):
    """批量编码并 L2 归一化（归一化后内积即余弦，省一次除法）。"""
    import numpy as np

    session, tokenizer = _load()
    encodings = tokenizer.encode_batch(texts)
    input_ids = np.asarray([e.ids for e in encodings], dtype=np.int64)
    attention_mask = np.asarray([e.attention_mask for e in encodings], dtype=np.int64)

    feeds = {"input_ids": input_ids, "attention_mask": attention_mask}
    input_names = {i.name for i in session.get_inputs()}
    if "token_type_ids" in input_names:
        feeds["token_type_ids"] = np.zeros_like(input_ids)

    # bge 系列用 CLS pooling：取 last_hidden_state 的第 0 个 token
    hidden = session.run(None, feeds)[0]
    vectors = hidden[:, 0, :].astype(np.float32)

    norms = np.linalg.norm(vectors, axis=1, keepdims=True)
    norms[norms == 0] = 1.0  # 全零向量不该把结果变成 NaN
    return vectors / norms


def encode_documents(texts: list[str]):
    """文档侧编码（**不加**查询前缀）。返回 (N, 512) float32，已归一化。"""
    if not texts:
        import numpy as np

        return np.zeros((0, EMBEDDING_DIM), dtype=np.float32)
    return _encode(list(texts))


def encode_query(text: str):
    """查询侧编码（自动加前缀）。返回 (512,) float32，已归一化。"""
    return _encode([build_query_text(text)])[0]


def pack_vector(vec) -> bytes:
    """把向量打成 float32 字节（存 SQLite BLOB）。**纯函数**。"""
    import numpy as np

    return np.asarray(vec, dtype=np.float32).tobytes()


def unpack_vector(blob: bytes):
    """从 BLOB 还原向量。**纯函数**。"""
    import numpy as np

    return np.frombuffer(blob, dtype=np.float32)
