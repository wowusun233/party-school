r"""命令行自测:把一段本地音频丢给腾讯云一句话识别,看能不能出文字。

为什么单独做一个脚本:小程序端还没改(用户要求先别动),而"能不能识别"
这件事必须在动前端之前先证伪。这个脚本直接调用后端同一份核心逻辑
(``app.api.v1.asr.recognize``),不需要起服务、不需要登录态。

用法(在 backend 目录下执行)::

    .\..\.venv\Scripts\python.exe scripts\asr_selftest.py 录音.wav
    .\..\.venv\Scripts\python.exe scripts\asr_selftest.py 录音.mp3 16k_zh_dialect

音频怎么来:手机录一段微信语音发到电脑、或用微信开发者工具的录音
(任意 wav/mp3/m4a 都行,60 秒以内、2MB 以内)。
"""

import asyncio
import sys
from pathlib import Path

# 让脚本能 import app.*(把 backend/ 放进 sys.path)
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.api.v1.asr import ALLOWED_ENGINES, MAX_AUDIO_BYTES, AsrError, recognize  # noqa: E402
from app.config import settings  # noqa: E402


async def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2

    path = Path(sys.argv[1])
    if not path.is_file():
        print(f"✗ 找不到文件:{path}")
        return 2

    engine = sys.argv[2] if len(sys.argv) > 2 else None
    if engine and engine not in ALLOWED_ENGINES:
        print(f"✗ 未知引擎 {engine};可选:{', '.join(ALLOWED_ENGINES)}")
        return 2

    if not (settings.TENCENT_SECRET_ID and settings.TENCENT_SECRET_KEY):
        print("✗ .env 里还缺 TENCENT_SECRET_ID / TENCENT_SECRET_KEY")
        print(f"  期望位置:{Path(__file__).resolve().parents[1] / '.env'}")
        return 2

    raw = path.read_bytes()
    print(f"… {path.name}  {len(raw)} 字节  ({len(raw) / 1024:.0f} KB / 上限 {MAX_AUDIO_BYTES // 1024} KB)")
    print(f"… 引擎 {engine or settings.ASR_ENGINE}  Region {settings.ASR_REGION}")

    try:
        result = await recognize(raw, path.name, engine)
    except AsrError as exc:
        print(f"✗ 识别失败 [{exc.status_code}] {exc.code or '-'} {exc.message}")
        return 1

    if not result["text"]:
        print("△ 调用成功,但没识别出文字(录音太短或太安静?)")
        return 1

    print(f"✓ 识别结果:{result['text']}")
    print(f"  音频时长 {result['duration_ms']}ms  引擎 {result['engine']}")
    print(f"  RequestId {result['request_id']}")
    print("\n(音频没有被保存在本机:本服务零落盘,除非 .env 里 ASR_KEEP_AUDIO_FOR_DEBUG=true)")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
