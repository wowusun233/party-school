"""Test bootstrap: make backend/ and the project root importable."""

import shutil
import sys
import uuid
from pathlib import Path

import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent

for _p in (PROJECT_ROOT, BACKEND_DIR):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))


# ── tmp_path 适配（DSH 沙箱环境）─────────────────────────────────────────
# 本机 %TEMP% 在沙箱下**禁止写文件**（一写就 PermissionError），而 pytest 内置的
# tmp_path / tmp_path_factory 恰好建在那里 —— 任何用 tmp_path 的测试都会红。
# 这里把 tmp_path 改到工作区内：工作区能建目录、能写文件，只是目录**内部**的
# 文件删不掉（沙箱给新建目录继承了「禁止删除子项」规则），所以清理用
# ignore_errors —— 残留的空壳目录不影响任何断言。
_TMP_ROOT = Path(__file__).resolve().parent / "_tmp"


@pytest.fixture
def tmp_path():
    """覆盖 pytest 内置 tmp_path：改用工作区内目录（原因见上）。"""
    target = _TMP_ROOT / uuid.uuid4().hex[:10]
    target.mkdir(parents=True, exist_ok=True)
    yield target
    shutil.rmtree(target, ignore_errors=True)
