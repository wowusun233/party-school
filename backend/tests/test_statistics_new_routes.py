"""统计路由必须先核实组织选择，再把解析出的范围整体传给服务层。"""

import inspect

import pytest

from app.api.v1 import statistics as st
from app.dependencies import get_current_admin
from app.services import statistics_service


ROUTES = {
    "/overview": "get_overview_stats",
    "/learning": "get_learning_stats",
    "/exams": "get_exam_stats",
    "/export": "export_statistics",
    "/resources": "get_resource_overview",
    "/students": "get_student_learning",
    "/students/{user_id}": "get_student_detail",
    "/contents": "get_content_learning",
    "/ai": "get_ai_stats",
    "/ranking": "get_evaluation_ranking",
    "/ranking/report/{log_id}": "get_evaluation_report",
}


@pytest.mark.parametrize("path, handler", ROUTES.items())
def test_every_route_uses_the_verified_organization_filter(path, handler):
    route = next(r for r in st.router.routes if r.path == "/statistics" + path and "GET" in r.methods)
    fn = getattr(st, handler)
    assert route.endpoint is fn and inspect.iscoroutinefunction(fn)
    params = inspect.signature(fn).parameters
    assert params["current_user"].default.dependency is get_current_admin
    assert params["org_id"].default is None
    code = inspect.getsource(fn)
    assert "effective_org = await resolve_org_filter(db, current_user, org_id)" in code
    assert "org_id=effective_org" in code


@pytest.mark.parametrize("name", [
    "get_resource_overview", "get_student_learning", "get_content_learning", "get_ai_stats",
    "get_evaluation_ranking", "get_evaluation_report",
])
def test_statistics_service_accepts_org_id(name):
    params = inspect.signature(getattr(statistics_service, name)).parameters
    assert params["org_id"].default is None
