"""响应 schema 与 service 返回值的字段一致性测试。

 为什么需要这组测试（踩过的坑）：
    路由带了 `response_model=ExamStats` 时，FastAPI 会**按 schema 过滤返回值** ——
    service 里明明返回了 `test_stats`，但 schema 没声明，就被**静默丢掉**，
    接口响应里根本没有这个字段，而源码里看着一切正常。
    排查时容易误判成"进程陈旧 / 没重启"（我就是这么误判了半天的）。

这组测试直接比对两边，**漏声明就红**。
"""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCHEMAS = (ROOT / "app/schemas/statistics.py").read_text(encoding="utf-8")
SERVICE = (ROOT / "app/services/statistics_service.py").read_text(encoding="utf-8")
ROUTER = (ROOT / "app/api/v1/statistics.py").read_text(encoding="utf-8")


def _service_return_keys(fn_name: str) -> list[str]:
    """取 service 里某个函数 `return { ... }` 的顶层 key。"""
    i = SERVICE.index(f"async def {fn_name}(")
    body = SERVICE[i : i + 4000]
    # 最后一个 return { 通常是这个函数的返回
    j = body.rfind("return {")
    if j < 0:
        return []
    seg = body[j : j + 3000]
    # 到配对的大括号
    depth = 0
    end = len(seg)
    for k, ch in enumerate(seg):
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                end = k
                break
    return re.findall(r'"(\w+)":', seg[:end])


def _schema_fields(cls_name: str) -> list[str]:
    i = SCHEMAS.index(f"class {cls_name}(BaseModel):")
    seg = SCHEMAS[i:]
    # 到下个 class 或文件尾
    m = re.search(r"\nclass \w+\(", seg[10:])
    if m:
        seg = seg[: m.start() + 10]
    return re.findall(r"^\s{4}(\w+):", seg, re.M)


CASES = [
    ("get_overview", "OverviewStats"),
    ("get_learning_stats", "LearningStats"),
    ("get_exam_stats", "ExamStats"),
]


class TestSchemaMatchesService:
    def test_each_service_return_is_declared_in_schema(self):
        problems = []
        for fn, cls in CASES:
            keys = _service_return_keys(fn)
            declared = _schema_fields(cls)
            missing = [k for k in keys if k not in declared]
            if missing:
                problems.append(f"{fn} -> {cls} 漏声明: {missing}")
        assert not problems, (
            "响应 schema 漏了字段，FastAPI 会把它们静默丢掉：\n  " + "\n  ".join(problems)
        )

    def test_test_stats_specifically_declared(self):
        """单点确认 —— 这个字段最容易在改返回时忘了同步 schema。"""
        assert "test_stats" in _schema_fields("ExamStats")
        assert "test_stats" in _service_return_keys("get_exam_stats")

    def test_router_actually_uses_the_response_model(self):
        """确认 /exams 确实带 response_model（否则本组测试的前提不成立，会变成空跑）。"""
        i = ROUTER.index('@router.get("/exams"')
        seg = ROUTER[i : i + 400]
        assert "response_model=ExamStats" in seg, (
            "/exams 没有 response_model —— 若以后去掉，本组测试就失去意义，请一并更新"
        )
