"""支部书记数据隔离测试（越权漏洞回归）。

背景：技术服务商明确回复「支部书记**不可以**查看其他支部的统计数据」。
但原实现里 `statistics.py` 只对**汇总数字**做了 `scope_org`，
三个"按组织分组"的辅助函数**压根不收 org_id**，于是响应体里
`completion_by_org` / `duration_by_org` / `pass_rate_by_org`
**带着全部支部的数据** —— 前端画不画都挡不住，打开开发者工具就能读到。

这组测试锁住修复：**这三个函数必须接受 org_id，并且在没有 org_id 时必须报错路径清晰。**
 这里不用 DB（本项目 conftest 无 DB fixture）——
   用 inspect 检查签名 + 源码，属于"契约测试"：
   只要有人把 org_id 参数删掉、或者调用方忘了传，这里就会红。
"""

import inspect
import re
from pathlib import Path

from app.services import statistics_service as ss

SRC = Path(ss.__file__).read_text(encoding="utf-8")


def _fn(name):
    return getattr(ss, name)


class TestScopedHelpersAcceptOrgId:
    """三个 *_by_org 辅助函数必须收 org_id。"""

    def test_completion_by_org_takes_org_id(self):
        params = inspect.signature(_fn("_get_completion_by_org")).parameters
        assert "org_id" in params, (
            "_get_completion_by_org 必须接受 org_id —— "
            "否则支部书记能读到全部支部的完成率（越权）"
        )

    def test_duration_by_org_takes_org_id(self):
        params = inspect.signature(_fn("_get_duration_by_org")).parameters
        assert "org_id" in params, "_get_duration_by_org 必须接受 org_id"

    def test_pass_rate_by_org_takes_org_id(self):
        params = inspect.signature(_fn("_get_pass_rate_by_org")).parameters
        assert "org_id" in params, "_get_pass_rate_by_org 必须接受 org_id"

    def test_org_id_is_optional(self):
        """默认 None = 不限定（管理员视角）。"""
        for name in (
            "_get_completion_by_org",
            "_get_duration_by_org",
            "_get_pass_rate_by_org",
        ):
            p = inspect.signature(_fn(name)).parameters["org_id"]
            assert p.default is None, name


class TestHelpersActuallyFilter:
    """光有参数不够 —— 得真的用它过滤。"""

    def _body(self, name):
        i = SRC.index(f"async def {name}(")
        # 取到下一个顶层 def 之前
        rest = SRC[i + 10 :]
        m = re.search(r"\nasync def |\ndef ", rest)
        return SRC[i : i + 10 + (m.start() if m else len(rest))]

    def test_completion_filters_by_org(self):
        body = self._body("_get_completion_by_org")
        assert "User.org_id == org_id" in body, "收了 org_id 却没用它过滤 —— 等于没修"

    def test_duration_filters_by_org(self):
        body = self._body("_get_duration_by_org")
        assert "User.org_id == org_id" in body, "收了 org_id 却没用它过滤"

    def test_pass_rate_filters_by_org(self):
        body = self._body("_get_pass_rate_by_org")
        assert "User.org_id == org_id" in body, "收了 org_id 却没用它过滤"

    def test_all_filter_inside_a_none_guard(self):
        """必须是 `if org_id is not None:` 守卫 —— 无条件过滤会让管理员也只看到 1 个支部。"""
        for name in (
            "_get_completion_by_org",
            "_get_duration_by_org",
            "_get_pass_rate_by_org",
        ):
            body = self._body(name)
            assert "if org_id is not None:" in body, f"{name} 缺少 org_id 的 None 守卫"


class TestCallersPassOrgId:
    """调用方必须把 org_id 传下去 —— 修了函数却忘了传，等于没修。"""

    def test_learning_stats_passes_org_id_to_completion(self):
        body = self._body_of("get_learning_stats")
        assert "_get_completion_by_org(db, org_id)" in body, (
            "get_learning_stats 没把 org_id 传给 _get_completion_by_org —— 漏洞仍在"
        )

    def test_learning_stats_passes_org_id_to_duration(self):
        body = self._body_of("get_learning_stats")
        assert "_get_duration_by_org(db, org_id)" in body, (
            "get_learning_stats 没把 org_id 传给 _get_duration_by_org —— 漏洞仍在"
        )

    def test_exam_stats_passes_org_id_to_pass_rate(self):
        body = self._body_of("get_exam_stats")
        assert "_get_pass_rate_by_org(db, org_id)" in body, (
            "get_exam_stats 没把 org_id 传给 _get_pass_rate_by_org —— 漏洞仍在"
        )

    def _body_of(self, name):
        i = SRC.index(f"async def {name}(")
        rest = SRC[i + 10 :]
        m = re.search(r"\nasync def |\ndef ", rest)
        return SRC[i : i + 10 + (m.start() if m else len(rest))]


class TestNoCallerLeftUnscoped:
    """全文件扫一遍：不允许再出现不带 org_id 的调用。"""

    def test_no_bare_by_org_calls(self):
        for name in (
            "_get_completion_by_org",
            "_get_duration_by_org",
            "_get_pass_rate_by_org",
        ):
            # 调用形如 _get_completion_by_org(db) —— 只有 db 一个实参
            bare = re.findall(rf"{name}\(db\)", SRC)
            assert not bare, (
                f"还有 {len(bare)} 处 {name}(db) 没传 org_id —— 这就是越权口子"
            )
