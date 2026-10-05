"""一次性下载 Whisper 语音识别模型(供发布视频时自动识别内容用)。

用法(在项目根目录执行):
    .venv\\Scripts\\python.exe backend\\scripts\\download_whisper_model.py

说明
----
· 默认下 `small`(约 460MB),中文识别效果与体积较平衡;想换模型加参数即可:
      ... download_whisper_model.py tiny     # 约 75MB,更快但更不准
      ... download_whisper_model.py medium   # 约 1.5GB,更准但更慢
· 走 **hf-mirror.com** 国内镜像(HuggingFace 直连不通);想用官方源就设
  HF_ENDPOINT 环境变量后再跑,脚本不覆盖已设的值。
· 模型落在 `backend/whisper_models/<模型名>/`,**随项目文件夹一起拷贝**,
  另一台机器不用重新下载。
· 幂等:已经下好(model.bin 存在)就直接跳过。
"""

import os
import sys
from pathlib import Path

# ⚠️ 必须在 import huggingface_hub 之前设置,否则镜像不生效
os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
# 新版 huggingface_hub 默认走 Xet 传输,它只连官方 cas-server.xethub.hf.co,
# 不认 HF_ENDPOINT 镜像 —— 实测报 401 Unauthorized。关掉,退回传统下载路径。
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

BACKEND_DIR = Path(__file__).resolve().parents[1]

MODELS = {
    "tiny": "Systran/faster-whisper-tiny",
    "base": "Systran/faster-whisper-base",
    "small": "Systran/faster-whisper-small",
    "medium": "Systran/faster-whisper-medium",
}


def main() -> int:
    name = (sys.argv[1] if len(sys.argv) > 1 else "small").strip()
    repo = MODELS.get(name)
    if repo is None:
        print(f"未知模型 '{name}',可选:{', '.join(MODELS)}")
        return 1

    target = BACKEND_DIR / "whisper_models" / name
    if (target / "model.bin").is_file():
        print(f"模型已存在,跳过:{target}")
        return 0

    print(f"准备下载 {repo} → {target}")
    print(f"镜像:{os.environ['HF_ENDPOINT']}(如需重置请删除该环境变量)")

    from huggingface_hub import snapshot_download

    target.mkdir(parents=True, exist_ok=True)
    snapshot_download(repo_id=repo, local_dir=str(target))

    if not (target / "model.bin").is_file():
        print("下载结束但没有找到 model.bin,请检查网络或镜像")
        return 1

    size_mb = sum(f.stat().st_size for f in target.rglob("*") if f.is_file()) // (1024 * 1024)
    print(f"完成:{target}(约 {size_mb} MB)")
    print("重启后端即可生效(语音识别失败也不影响上传,会自动退回文件名方案)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
