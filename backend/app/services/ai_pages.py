"""AI 助手可以带用户跳转的页面清单（白名单）。

为什么单独成文件、而不是把页面清单写在 prompt 字符串里：
模型可能编造路径，前端必须能**校验**。清单放一处，prompt 与校验共用同一份数据，
加页面时只改这里 —— 不会出现「prompt 里写了、白名单里没有」的漂移。

只列**该由 AI 带用户去**的页面。带参数的页面把参数名列在 params 里，由模型填。
关怀模式下这些页面样式不同但路径一致，无需区分。

 前端 `miniprogram/components/ai-float/index.js` 里有一份等价的 `AI_PATHS`，
   `miniprogram/tests/definitions.test.js` 会断言两份清单的路径集合相同。
   改这里就要同步改那边（或先跑那个测试看它报错）。
"""

from typing import Optional

PAGES: list[dict] = [
    {"path": "/pages/index/index", "title": "首页", "desc": "今日待办、学习任务、AI 推荐", "params": []},
    {"path": "/pages/learning/learning", "title": "学习中心", "desc": "学习任务与公开课程列表", "params": []},
    {"path": "/pages/exams/exams", "title": "考试中心", "desc": "待考、进行中、已完成的考试", "params": []},
    {"path": "/pages/profile/profile", "title": "我的", "desc": "个人信息与各项统计", "params": []},
    {
        "path": "/subpkg-learning/task-detail/index", "title": "任务详情", "desc": "当前组织的学习任务", "params": ["task_id"],
    },
    {
        "path": "/subpkg-learning/leaderboard/index", "title": "学习排行榜", "desc": "学习积分", "params": [],
    },
    {
        "path": "/subpkg-exam/test-taking/index", "title": "自主练习", "desc": "仅支持 mode=practice", "params": ["mode"],
    },
    {
        "path": "/subpkg-learning/review/index",
        "title": "我的复习",
        "desc": "今天要复习的内容，可以直接开始答题",
        "params": ["tab"],
    },
    {
        "path": "/subpkg-learning/records/index",
        "title": "学习记录",
        "desc": "每段学习的时长与完成情况",
        "params": [],
    },
    {
        "path": "/subpkg-exam/results/index",
        "title": "我的成绩",
        "desc": "历次考试的分数与通过情况",
        "params": [],
    },
    {
        "path": "/subpkg-ai/evaluation/index",
        "title": "AI 评估报告",
        "desc": "综合素质评估分数与改进建议",
        "params": [],
    },
    {
        "path": "/subpkg-ai/recommendations/index",
        "title": "AI 推荐",
        "desc": "个性化推荐的学习内容",
        "params": [],
    },
    {
        "path": "/subpkg-learning/content-detail/index",
        "title": "内容详情",
        "desc": "某篇文章或视频的正文",
        #  必须带 content_id 才能打开 —— 没有它页面会一直停在「加载中」
        #    （看 content-detail 的 onLoad：`if (contentId) {...}`，没 id 就什么都不做，
        #      而 loading 初始为 true，只有 loadContent 才会置 false）。
        "params": ["content_id", "task_id"],
    },
]

# 底部 tab 页要用 switchTab 跳,子包页用 navigateTo —— 前端据此选 API。
TAB_PATHS: set[str] = {
    "/pages/index/index",
    "/pages/learning/learning",
    "/pages/exams/exams",
    "/pages/profile/profile",
}


def allowed_paths() -> set[str]:
    return {p["path"] for p in PAGES}


def allowed_params(path: Optional[str]) -> set[str]:
    """这个页面接受哪些 query 参数。

     参数**必须按页面声明**，不能把模型给的 params 原样拼进 URL ——
    那等于开放任意 query 注入（模型可以塞任何键值）。只放行声明过的键。
    """
    for p in PAGES:
        if p["path"] == path:
            return set(p.get("params") or [])
    return set()


def is_allowed(path: Optional[str]) -> bool:
    """模型的输出一律按不可信处理。

    精确匹配 —— 故意不宽容：
    - 空 / None / 非字符串 → 不合法
    - 带 query 的 `/pages/index/index?id=1` → 不合法（参数要走 params 字段）
    - 末尾多一个斜杠 → 不合法（写错了就该被发现,而不是被静默纠正）
    """
    if not path or not isinstance(path, str):
        return False
    return path in allowed_paths()


def prompt_lines() -> str:
    """拼成给模型看的清单。带参数的页面把参数名列出来。

     这段每轮对话都要发给模型（Task 3 的 system prompt 里），必须保持简短。
    """
    lines = []
    for p in PAGES:
        args = ("，参数：" + "、".join(p["params"])) if p["params"] else ""
        lines.append(f"- {p['path']} —— {p['title']}：{p['desc']}{args}")
    return "\n".join(lines)
