"""`ai_models/embedding.py` 的纯逻辑单测。

真实编码需要真实模型文件，测试里**不加载**它 —— 只测三件能出错的事：
模型目录解析、查询前缀、向量打包解包。真编码由 Task 11 的冒烟脚本验证。
"""

from pathlib import Path

import numpy as np

from ai_models import embedding


def _make_fake_model(root: Path) -> None:
    """造一个「看上去有模型」的目录（只有文件名，不加载）。"""
    root.mkdir(parents=True, exist_ok=True)
    (root / "model.onnx").write_bytes(b"fake")
    (root / "tokenizer.json").write_text("{}", encoding="utf-8")


class TestModelDir:
    def test_default_uses_backend_embedding_models(self, monkeypatch):
        monkeypatch.setattr(embedding, "EMBEDDING_MODEL_DIR", "")
        monkeypatch.setattr(embedding, "EMBEDDING_MODEL", "bge-small-zh-v1.5")
        assert embedding.model_dir() == embedding.BASE_DIR / "embedding_models" / "bge-small-zh-v1.5"

    def test_env_override_wins(self, monkeypatch, tmp_path):
        monkeypatch.setattr(embedding, "EMBEDDING_MODEL_DIR", str(tmp_path))
        assert embedding.model_dir() == tmp_path

    def test_blank_override_falls_back_to_default(self, monkeypatch):
        monkeypatch.setattr(embedding, "EMBEDDING_MODEL_DIR", "   ")
        assert embedding.model_dir().name == embedding.EMBEDDING_MODEL


class TestQueryPrefix:
    def test_prefix_is_added(self):
        assert embedding.build_query_text("党员义务是什么").startswith(embedding.QUERY_PREFIX)

    def test_original_text_is_kept(self):
        assert embedding.build_query_text("党员义务是什么").endswith("党员义务是什么")

    def test_none_becomes_prefix_only(self):
        assert embedding.build_query_text(None) == embedding.QUERY_PREFIX

    def test_surrounding_spaces_trimmed(self):
        assert embedding.build_query_text("  党章  ") == embedding.QUERY_PREFIX + "党章"


class TestAvailability:
    def test_missing_dir_is_unavailable(self, monkeypatch, tmp_path):
        monkeypatch.setattr(embedding, "EMBEDDING_MODEL_DIR", str(tmp_path / "nope"))
        monkeypatch.setattr(embedding, "_available", None)
        assert embedding.embedding_available() is False

    def test_only_onnx_without_tokenizer_is_unavailable(self, monkeypatch, tmp_path):
        monkeypatch.setattr(embedding, "EMBEDDING_MODEL_DIR", str(tmp_path))
        monkeypatch.setattr(embedding, "_available", None)
        (tmp_path / "model.onnx").write_bytes(b"fake")
        assert embedding.embedding_available() is False

    def test_complete_files_are_available(self, monkeypatch, tmp_path):
        """依赖要到 Task 11 才装 —— 这里注入三个假模块，测试不依赖真安装。"""
        import sys
        import types

        monkeypatch.setattr(embedding, "EMBEDDING_MODEL_DIR", str(tmp_path))
        monkeypatch.setattr(embedding, "_available", None)
        _make_fake_model(tmp_path)
        for name in ("numpy", "onnxruntime", "tokenizers"):
            monkeypatch.setitem(sys.modules, name, types.ModuleType(name))
        assert embedding.embedding_available() is True


class TestVectorPacking:
    def test_roundtrip_is_lossless(self):
        vec = np.asarray([0.1, -0.2, 0.3], dtype=np.float32)
        back = embedding.unpack_vector(embedding.pack_vector(vec))
        assert np.allclose(back, vec)

    def test_packed_is_float32_bytes(self):
        vec = np.asarray([1.0, 2.0], dtype=np.float32)
        assert embedding.pack_vector(vec) == b"\x00\x00\x80\x3f\x00\x00\x00\x40"
