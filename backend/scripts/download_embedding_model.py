"""一次性下载 bge-small-zh-v1.5 的 ONNX 模型(供 RAG 知识检索用)。

用法(在项目根执行):
    cd backend
    ..\\.venv\\Scripts\\python.exe scripts\\download_embedding_model.py
    ..\\.venv\\Scripts\\python.exe scripts\\download_embedding_model.py --full

说明
----
· 默认下 **int8 量化版**(`onnx/model_quantized.onnx`,约 23MB):CPU 推理快 2~3 倍、
  体积小、下载快。检索是排序任务,量化对召回的影响极小;担心精度就用 --full 换
  fp32 版(约 91MB)。两者都存成 `model.onnx`,下游代码不区分。
· **刻意不用 huggingface_hub**:那需要额外装包,而本机 pip 装不了
  (PermissionError,见计划的全局约束)。这里直接走镜像的 /resolve/ 文件 URL ——
  镜像的 /api/ 接口会 429,但 /resolve/ 正常(已实测)。
· 落盘在 `backend/embedding_models/bge-small-zh-v1.5/`,**随项目文件夹一起拷贝**,
  另一台机器不用重新下载。
· 幂等:model.onnx 与 tokenizer.json 都在就跳过。
· 下完不必重启 —— 检索是懒加载,下一次对话自动生效。
"""

import argparse
import ssl
import urllib.request
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
TARGET = BACKEND_DIR / "embedding_models" / "bge-small-zh-v1.5"

REPO = "Xenova/bge-small-zh-v1.5"   # 已实测存在（tokenizer / onnx/ 均 200）
MIRROR = "https://hf-mirror.com"

TOKENIZER_FILE = "tokenizer.json"
MODEL_PATHS = {
    "quantized": "onnx/model_quantized.onnx",
    "full": "onnx/model.onnx",
}

_ctx = ssl.create_default_context()


def _download(remote_path: str, dest: Path) -> None:
    url = f"{MIRROR}/{REPO}/resolve/main/{remote_path}"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=120, context=_ctx) as resp:
        with open(dest, "wb") as fh:
            while True:
                chunk = resp.read(1024 * 256)
                if not chunk:
                    break
                fh.write(chunk)
    size_mb = dest.stat().st_size / 1024 / 1024
    print(f"  {remote_path} -> {dest.name} ({size_mb:.1f} MB)")


def main() -> int:
    parser = argparse.ArgumentParser(description="下载 bge-small-zh-v1.5 ONNX 模型")
    parser.add_argument(
        "--full", action="store_true",
        help="用 fp32 版(约 91MB);默认 int8 量化版(约 23MB)",
    )
    args = parser.parse_args()

    model_path = MODEL_PATHS["full" if args.full else "quantized"]
    model_dest = TARGET / "model.onnx"
    tok_dest = TARGET / TOKENIZER_FILE

    if model_dest.is_file() and tok_dest.is_file():
        print(f"模型已存在,跳过:{TARGET}")
        return 0

    TARGET.mkdir(parents=True, exist_ok=True)
    try:
        if not tok_dest.is_file():
            print("下载 tokenizer…")
            _download(TOKENIZER_FILE, tok_dest)
        if not model_dest.is_file():
            print(f"下载模型({model_path})…")
            _download(model_path, model_dest)
    except Exception as exc:  # noqa: BLE001
        print(f"下载失败:{type(exc).__name__} {exc}")
        print("镜像可能限流,稍等重试;或确认能访问 hf-mirror.com")
        return 1

    size_mb = sum(f.stat().st_size for f in TARGET.rglob("*") if f.is_file()) / 1024 / 1024
    print(f"完成:{TARGET}(共 {size_mb:.1f} MB)")
    print("下一次 AI 对话自动使用知识检索;删掉这个目录就自动退回截断模式。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
