"""成绩量纲回归测试（考试统计被污染的根因）。

背景（实测踩到的）：
    `TestResult.total_score` 有**两条写入路径**，量纲不同 ——
      · 正式考试（result_service）：卷面分数  ✓
      · 自主练习（questions.py）    ：**答对题数** ✗
    混在一张表里之后：
      · 成绩分布写的是 `total_score < 60 → "0-59"`，而题数永远 < 60
        → **所有练习全挤在最低档，整张图只剩一根柱子**
      · 「平均 2.7 分却 100% 通过」→ 均分算题数、通过率算百分制，两个数互相矛盾
      · 试卷统计里练习卷与正式卷的平均分混在一起没法比

这组测试锁住：**两条路径都必须写百分制**，且练习的 `is_passed` 必须是 None
（统计层的通过率查询带 `.isnot(None)`，所以 None 会让练习自动不参与通过率）。
"""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
Q_SRC = (ROOT / "app/api/v1/questions.py").read_text(encoding="utf-8")
R_SRC = (ROOT / "app/services/result_service.py").read_text(encoding="utf-8")


def _practice_block():
    """取 questions.py 里构造 practice_result 的那一段。"""
    i = Q_SRC.index("practice_result = TestResult(")
    # 到配对的右括号（这段里没有嵌套括号，取到第一个 "\n    )"）
    j = Q_SRC.index("\n    )", i)
    return Q_SRC[i:j]


class TestPracticeWritesPercentage:
    def test_total_score_is_percentage_not_count(self):
        block = _practice_block()
        assert "total_score=score," in block, (
            "自主练习必须写百分制 score —— 写 correct_count 会让成绩分布全挤在 0-59"
        )
        assert "total_score=float(correct_count)" not in block, (
            "又退回到把「答对题数」写进 total_score 了 —— 这就是成绩分布只剩一根柱子的根因"
        )

    def test_max_score_is_100(self):
        block = _practice_block()
        assert "max_score=100.0" in block, "百分制的满分应该是 100"
        assert "max_score=float(total_questions)" not in block, (
            "max_score 又写成题数了 —— 量纲必须和 total_score 一致"
        )

    def test_is_passed_is_none(self):
        """练习「只记分数、不记通过」—— None 会让它自动不参与通过率统计。"""
        block = _practice_block()
        assert "is_passed=None" in block, (
            "练习的 is_passed 应为 None。若写成布尔值，练习会混进「通过率」，"
            "而练习本来就没有通过的概念"
        )

    def test_score_variable_is_percentage(self):
        """`score` 这个变量本身得是百分制 —— 它是被写进去的那个值。"""
        m = re.search(r"score = round\(\(correct_count / total_questions\) \* 100, 1\)", Q_SRC)
        assert m, "score 的计算式变了，确认它仍是百分制"


class TestFormalExamPathUnchanged:
    """正式考试那条路本来就是对的，别被误改。"""

    def test_result_service_writes_paper_score(self):
        assert "total_score = float(score_result.scalar() or 0)" in R_SRC
        assert "test_result.total_score = total_score" in R_SRC

    def test_result_service_pass_uses_pass_score(self):
        assert "is_passed = total_score >= pass_score" in R_SRC, (
            "正式考试的通过判断必须和卷面分同量纲（pass_score 来自试卷）"
        )


class TestNoRemainingCountAsScore:
    def test_no_other_site_writes_correct_count_as_total_score(self):
        """全 backend 扫一遍：不许再有 total_score=...correct_count 这种写法。

         扫描前**必须去掉注释** —— 本次修复的说明注释里就引用了旧写法
        （"原来这里写的是 total_score=float(correct_count)"），
        第一版没去注释，于是测试匹配到自己的说明文字而假红。
        """
        bad = []
        for p in (ROOT / "app").rglob("*.py"):
            for lineno, raw in enumerate(p.read_text(encoding="utf-8").splitlines(), 1):
                line = raw.split("#", 1)[0]  # ← 去掉行尾注释
                if re.search(r"total_score\s*=\s*[^\n]*correct_count", line):
                    bad.append(f"{p.relative_to(ROOT)}:{lineno}: {line.strip()}")
        assert not bad, "还有把答对题数当分数写的地方：\n  " + "\n  ".join(bad)
