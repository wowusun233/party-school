"""管理端待办聚合 schema。

铃铛角标用的数据形状：前端只负责渲染，文案与语义都由后端组装，
避免"前端自己编数字"（这正是之前那个假红点的教训）。
"""

from pydantic import BaseModel, Field


class AdminTodoItem(BaseModel):
    """单条待办。count 为 0 的项不会出现在响应里。"""

    type: str = Field(description="待办类型标识，前端可用于选图标")
    title: str = Field(description="主文案")
    hint: str = Field(description="补充说明，点明口径")
    count: int = Field(description="待处理数量，恒 > 0")
    route: str = Field(description="点击后跳转的前端路由")


class AdminTodoResponse(BaseModel):
    """待办汇总。total 是各项 count 之和，可用于铃铛角标。"""

    total: int = Field(description="所有待办数量之和")
    items: list[AdminTodoItem] = Field(default_factory=list, description="待办列表，按 count 降序")
