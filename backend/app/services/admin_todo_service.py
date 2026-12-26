"""按授权范围汇总待办。考试草稿和空白试卷为校级待办。"""

from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.exam_paper import ExamPaper, PaperQuestion, PaperStatusEnum
from app.models.learning_task import LearningTask, TaskStatusEnum
from app.models.test import Test, TestStatusEnum
from app.models.user import User, UserStatusEnum
from app.services.org_scope import OrgFilter, org_match
from app.schemas.admin_todo import AdminTodoItem, AdminTodoResponse

# 「临近到期」的窗口天数
DUE_SOON_DAYS = 7
# 「长期未登录」的阈值天数
INACTIVE_DAYS = 30


async def get_todos(db: AsyncSession, org_id: OrgFilter = None) -> AdminTodoResponse:
    """汇总当前所有待办。"""
    items: list[AdminTodoItem] = []
    scoped = org_id is not None

    # ── 1. 草稿状态的考试（尚未发布）────────────────────────────
    if not scoped:
        # 只有已绑定试卷的草稿才是「可以发布」的；
        # 没绑定试卷的还在编辑中，不算待办。
        draft_with_paper = await db.scalar(
            select(func.count())
            .select_from(Test)
            .where(
                Test.status == TestStatusEnum.draft,
                (Test.paper_id.is_not(None)) | (Test.paper_group_id.is_not(None)),
            )
        )
        draft_total = await db.scalar(
            select(func.count()).select_from(Test).where(Test.status == TestStatusEnum.draft)
        )
        if draft_with_paper:
            other = (draft_total or 0) - draft_with_paper
            hint = "已绑定试卷，可直接发布"
            if other > 0:
                hint += f"；另有 {other} 个草稿尚未绑定试卷"
            items.append(
                AdminTodoItem(
                    type="draft_test",
                    title="待发布考试",
                    hint=hint,
                    count=draft_with_paper,
                    route="/tests",
                )
            )

    # ── 2. 学习任务：进行中且临近到期 ────────────────────────────
    today = datetime.now().date()
    deadline = today + timedelta(days=DUE_SOON_DAYS)
    task_query = (
        select(func.count())
        .select_from(LearningTask)
        .where(
            LearningTask.status == TaskStatusEnum.active,
            LearningTask.end_date.is_not(None),
            LearningTask.end_date <= deadline,
        )
    )
    if scoped:
        task_query = task_query.where(org_match(LearningTask.org_id, org_id))
    due_soon = await db.scalar(task_query)
    if due_soon:
        items.append(
            AdminTodoItem(
                type="task_due",
                title="学习任务临近到期",
                hint=f"{DUE_SOON_DAYS} 天内到期或已过期，仍为进行中",
                count=due_soon,
                route="/tasks",
            )
        )

    # ── 3. 已发布但没有题目的试卷（发布即不可用）─────────────────
    if not scoped:
        empty_papers = await db.scalar(
            select(func.count())
            .select_from(ExamPaper)
            .where(
                ExamPaper.status == PaperStatusEnum.published,
                ~select(PaperQuestion.id)
                .where(PaperQuestion.paper_id == ExamPaper.id)
                .exists(),
            )
        )
        if empty_papers:
            items.append(
                AdminTodoItem(
                    type="paper_empty",
                    title="试卷缺少题目",
                    hint="已发布但没有任何题目，学员打开会是空卷",
                    count=empty_papers,
                    route="/exam-papers",
                )
            )

    # ── 4. 长期未登录的党员 ─────────────────────────────────────
    # 包含「从未登录」——这类账号同样需要跟进（如通知激活）。
    user_query = (
        select(func.count())
        .select_from(User)
        .where(
            User.status == UserStatusEnum.active,
            (User.last_login_at.is_(None))
            | (User.last_login_at < datetime.now() - timedelta(days=INACTIVE_DAYS)),
        )
    )
    if scoped:
        user_query = user_query.where(org_match(User.org_id, org_id), User.role.in_(("member", "branch_secretary")))
    inactive = await db.scalar(user_query)
    if inactive:
        items.append(
            AdminTodoItem(
                type="user_inactive",
                title="党员长期未登录",
                hint=(
                    f"本支部成员中，从未登录或超过 {INACTIVE_DAYS} 天未活跃"
                    if scoped
                    else f"从未登录或超过 {INACTIVE_DAYS} 天未活跃"
                ),
                count=inactive,
                route="/personnel",
            )
        )

    items.sort(key=lambda i: i.count, reverse=True)
    return AdminTodoResponse(total=sum(i.count for i in items), items=items)
