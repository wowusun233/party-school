"""按北京时间自然日判断。现有 active 任务截止后仍接受补学。"""
from app.services.learning_metrics import today


def task_state(task, completed=False, day=None):
    day = day or today()
    days = (task.end_date - day).days if task.end_date else None
    if completed:
        code, label = "completed", "已完成"
    elif task.status == "closed":
        code, label = "closed", "任务已关闭"
    elif task.status != "active" or (task.start_date and task.start_date > day):
        code, label = "upcoming", "尚未开放"
    elif days is not None and days < 0:
        code, label = ("overdue", f"已逾期{-days}天，可补学") if getattr(task, "allow_makeup", True) else ("expired", "已截止")
    elif days == 0:
        code, label = "today", "今日截止"
    elif days is not None and days <= 3:
        code, label = "soon", f"剩余{days}天"
    else:
        code, label = "active", "进行中"
    return dict(code=code, label=label, days=days, can_study=code in ("active","today","soon","overdue"))
