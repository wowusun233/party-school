"""两端一致性测试 —— AI 评估报告在「管理后台」与「微信小程序」必须完全一致。

背景（用户明确要求）：
    「AI 评估报告如果改动要管理后台和微信小程序的两端一致。」

历史教训：
    · 曾经两端**各写一份推导**逻辑 → 同一条报告在两处显示不同的雷达图；
    · 也曾经一端读数据库列、另一端推导 → 新数据一致、老数据分裂。
    所以现在的规则是：**六维只有 `resolve_dimensions()` 一个入口**，
    新记录读 AI 的原始打分、老记录退回推导，两条路都在这一个函数里。

本测试分两层：
  ① **源码契约**：两端各自的调用点都必须走 `resolve_dimensions`，
     且**不许**直接调 `derive_dimensions`（那是内部实现细节）。
  ② **行为**：`resolve_dimensions` 对新记录（有维度）和老记录（NULL）都返回一致的形状。
"""

import inspect
import re
from pathlib import Path
from unittest.mock import MagicMock

from app.services import ai_service

ROOT = Path(__file__).resolve().parent.parent
AI_SRC = (ROOT / "app/services/ai_service.py").read_text(encoding="utf-8")
STAT_SRC = (ROOT / "app/services/statistics_service.py").read_text(encoding="utf-8")


def _body(src: str, fn_name: str) -> str:
    i = src.index(f"async def {fn_name}(")
    rest = src[i + 10 :]
    m = re.search(r"\nasync def |\ndef |\nclass ", rest)
    return src[i : i + 10 + (m.start() if m else len(rest))]


class TestSingleEntryPoint:
    """源码契约：两端都只能走 resolve_dimensions。"""

    def test_resolve_dimensions_exists(self):
        assert hasattr(ai_service, "resolve_dimensions"), (
            "必须存在 resolve_dimensions —— 它是两端唯一的六维入口"
        )

    def test_miniprogram_path_uses_resolve(self):
        """/ai/evaluation/my-report → get_evaluation_history（小程序报告页）。"""
        body = _body(AI_SRC, "get_evaluation_history")
        assert "resolve_dimensions(log)" in body, (
            "小程序那条路必须调 resolve_dimensions —— 否则与后台不一致"
        )

    def test_admin_path_uses_resolve(self):
        """/statistics/ranking/report/{id} → get_evaluation_report（后台报告抽屉）。"""
        body = _body(STAT_SRC, "get_evaluation_report")
        assert "resolve_dimensions(row)" in body, (
            "管理后台那条路必须调 resolve_dimensions —— 否则与小程序不一致"
        )

    def test_both_ends_use_the_same_import(self):
        assert "from app.services.ai_service import resolve_dimensions" in STAT_SRC
        # 小程序路径在 ai_service 内部，直接引用同名函数
        assert "resolve_dimensions(log)" in AI_SRC

    def test_no_caller_calls_derive_directly(self):
        """除 resolve_dimensions 自己内部兜底外，**任何调用点都不许直接调 derive**。

         这是防"又各写一份"的关键：直接调 derive 就等于绕过存下来的 AI 原始分。

         扫描必须排除**注释与 docstring** —— 说明文字里会引用
        `` `derive_dimensions(log)` ``（带反引号），那不是调用。
        第一版没排除，于是测试匹配到自己的说明文字而假红（踩过）。
        """
        offenders = []
        for name, src in (("ai_service", AI_SRC), ("statistics_service", STAT_SRC)):
            for m in re.finditer(r"derive_dimensions\((\w+)\)", src):
                line_no = src[: m.start()].count("\n") + 1
                raw = src.splitlines()[line_no - 1]
                line = raw.strip()
                # 跳过注释行、以及带反引号的文档引用
                if line.startswith("#") or "`" in line:
                    continue
                if "#" in line and line.index("#") < line.index("derive_dimensions"):
                    continue
                # resolve_dimensions 内部那一句是允许的（它就是兜底实现）
                if line.startswith("return derive_dimensions("):
                    continue
                offenders.append(f"{name}:{line_no}  {line[:90]}")
        assert not offenders, (
            "有调用点绕过 resolve_dimensions 直接调 derive_dimensions：\n  "
            + "\n  ".join(offenders)
        )


class TestResolveBehaviour:
    """行为：新记录读存值，老记录退回推导，两者形状一致。"""

    def _log(self, stored=None, eng=80.0, exam=60.0, comp=70.0):
        log = MagicMock()
        log.dimensions = stored
        log.learning_score = eng
        log.test_score = exam
        log.composite_score = comp
        return log

    def test_new_record_uses_stored(self):
        """有存值 → 原样返回（这才是 AI 的原始打分）。"""
        stored = {"学习投入度": 88, "知识掌握度": 77, "任务完成度": 66,
                  "考试表现力": 55, "学习持续性": 44, "综合素养": 33}
        out = ai_service.resolve_dimensions(self._log(stored=stored))
        assert out == stored

    def test_old_record_falls_back_to_derivation(self):
        """老记录（列是 NULL）→ 退回推导，不能报错、也不能返回空。"""
        out = ai_service.resolve_dimensions(self._log(stored=None))
        assert out, "老记录必须能拿到六维（退回推导）"
        assert set(out.keys()) == set(ai_service.derive_dimensions(self._log()).keys())

    def test_empty_dict_falls_back(self):
        out = ai_service.resolve_dimensions(self._log(stored={}))
        assert out, "空 dict 也要退回推导（不能返回空雷达图）"

    def test_stored_takes_precedence_over_derivation(self):
        """存值与推导结果不同时，必须以存值为准。"""
        stored = {"学习投入度": 1, "知识掌握度": 2, "任务完成度": 3,
                  "考试表现力": 4, "学习持续性": 5, "综合素养": 6}
        out = ai_service.resolve_dimensions(self._log(stored=stored))
        assert out["学习投入度"] == 1
        assert out != ai_service.derive_dimensions(self._log())

    def test_string_payload_does_not_crash(self):
        """防御：某些方言下 JSON 列可能回成字符串，不能让它把接口打崩。"""
        out = ai_service.resolve_dimensions(
            self._log(stored='{"学习投入度": 50, "知识掌握度": 50, "任务完成度": 50,'
                             ' "考试表现力": 50, "学习持续性": 50, "综合素养": 50}')
        )
        assert out.get("学习投入度") == 50

    def test_garbage_string_falls_back(self):
        out = ai_service.resolve_dimensions(self._log(stored="not json"))
        assert out, "坏数据也要能退回推导"


class TestEvaluationPersistsDimensions:
    """生成报告时必须把 后端计算的六维写进 log —— 不写就永远只能靠推导。"""

    def test_log_creation_passes_dimensions(self):
        src = (ROOT / "app/services/ai_service.py").read_text(encoding="utf-8")
        # 找 AiEvaluationLog( 的构造块
        i = src.index("log = AiEvaluationLog(")
        block = src[i : i + 1200]
        assert "dimensions=dims" in block, (
            "生成评价报告时必须把 后端计算的六维写进 log.dimensions，"
            "否则两端都只能退回推导，权重功能也无从实现"
        )

    def test_normalized_is_built_before_log(self):
        """归一化必须发生在写日志之前 —— 否则存进去的是英文 key。"""
        src = (ROOT / "app/services/ai_service.py").read_text(encoding="utf-8")
        i_norm = src.index('score, dims, ev = evaluate(metrics, weights)')
        i_log = src.index("log = AiEvaluationLog(")
        assert i_norm < i_log, "归一化必须在 log 构造之前，否则存进去的维度名是英文"

    def test_resolve_signature(self):
        params = inspect.signature(ai_service.resolve_dimensions).parameters
        assert list(params) == ["log"]
