"""新增五项统计接口的路由契约测试。

锁住两件事：
1. 五个新路由都存在，且路径正确
2. **每个路由都做了 branch_secretary 自动限定** —— 即那两行：
       effective_org = scope_org if scope_org is not None else org_id
   这是权限边界。漏一个 = 一个越权口子。
    顺序也不能反：`scope_org` 必须在前面，否则前端传的 org_id 会覆盖它。
"""

import inspect
import re
from pathlib import Path

from app.api.v1 import statistics as st

SRC = Path(st.__file__).read_text(encoding="utf-8")

NEW_ROUTES = ["/resources", "/students", "/contents", "/ai", "/ranking"]
NEW_FUNCS = [
    "get_resource_overview",
    "get_student_learning",
    "get_content_learning",
    "get_ai_stats",
    "get_evaluation_ranking",
]


def _route_block(path):
    """取某个 @router.get("<path>") 到下一个 @router.get 之间的源码。"""
    i = SRC.index(f'@router.get("{path}")')
    rest = SRC[i + 10 :]
    m = re.search(r'\n@router\.get\(', rest)
    return SRC[i : i + 10 + (m.start() if m else len(rest))]


class TestRoutesExist:
    def test_all_five_declared(self):
        for p in NEW_ROUTES:
            assert f'@router.get("{p}")' in SRC, f"缺少路由 {p}"

    def test_all_five_callable(self):
        for f in NEW_FUNCS:
            fn = getattr(st, f, None)
            assert fn is not None, f"路由函数 {f} 不存在"
            assert inspect.iscoroutinefunction(fn), f"{f} 应该是 async"


class TestEveryRouteIsScoped:
    """ 本组是核心：每个新路由都必须把 scope_org 用在 org_id 前面。"""

    def test_each_route_has_effective_org_line(self):
        for p in NEW_ROUTES:
            block = _route_block(p)
            assert (
                "effective_org = scope_org if scope_org is not None else org_id" in block
            ), f"{p} 缺少 effective_org 一行 —— 支部书记会看到其他支部的数据"

    def test_each_route_passes_effective_org(self):
        for p in NEW_ROUTES:
            block = _route_block(p)
            assert "org_id=effective_org" in block, (
                f"{p} 算了 effective_org 却没传给 service —— 等于没限定"
            )

    def test_scope_org_precedes_org_id(self):
        """顺序不能反：scope_org 在前，前端传的 org_id 才盖不掉它。"""
        for p in NEW_ROUTES:
            block = _route_block(p)
            line = next(
                (l for l in block.splitlines() if "effective_org =" in l), ""
            )
            assert line.index("scope_org") < line.index("org_id"), (
                f"{p} 的 effective_org 顺序反了 —— 前端传 org_id 就能越权"
            )

    def test_each_route_has_scope_dependency(self):
        for p in NEW_ROUTES:
            block = _route_block(p)
            assert "get_admin_or_scope_org" in block, f"{p} 没有注入 scope_org 依赖"


class TestServiceSignaturesAcceptOrgId:
    """service 层五个函数都收 org_id（路由传了、service 不收也是白搭）。"""

    def test_all_services_accept_org_id(self):
        from app.services import statistics_service as ss

        for fn_name in NEW_FUNCS:
            fn = getattr(ss, fn_name)
            params = inspect.signature(fn).parameters
            assert "org_id" in params, f"{fn_name} 不接受 org_id"
            assert params["org_id"].default is None, f"{fn_name} 的 org_id 默认值应为 None"
