"""API v1 — Main router that aggregates all sub-routers."""

from fastapi import APIRouter, Depends

from app.api.v1.branch_scope import router as branch_scope_router
from app.api.v1.adaptive import router as adaptive_router
from app.api.v1.policy import admin_router as revisions_router, study_router
from app.services.policy_service import activate_due
from app.dependencies import get_current_user

from app.api.v1.ai import router as ai_router
from app.api.v1.admin_todo import router as admin_todo_router
from app.api.v1.teaching_week import router as teaching_week_router
from app.api.v1.teaching_followup import router as teaching_followup_router
from app.api.v1.asr import router as asr_router
from app.api.v1.auth import router as auth_router
from app.api.v1.collect import router as collect_router
from app.api.v1.categories import router as categories_router
from app.api.v1.contents import router as contents_router
from app.api.v1.organizations import router as org_router
from app.api.v1.paper_groups import router as paper_groups_router
from app.api.v1.papers import router as papers_router
from app.api.v1.questions import router as questions_router
from app.api.v1.records import router as records_router
from app.api.v1.results import router as results_router
from app.api.v1.review import router as review_router
from app.api.v1.statistics import router as statistics_router
from app.api.v1.system import router as system_router
from app.api.v1.tags import router as tags_router
from app.api.v1.tasks import router as tasks_router
from app.api.v1.tests import router as tests_router
from app.api.v1.tts import router as tts_router
from app.api.v1.upload import router as upload_router
from app.api.v1.users import router as users_router

router = APIRouter(prefix="/api/v1")
router.include_router(upload_router)
router.include_router(auth_router)
router.include_router(org_router)
router.include_router(users_router)
router.include_router(contents_router)
router.include_router(categories_router)
router.include_router(tags_router)
router.include_router(tasks_router)
router.include_router(records_router)
# 触发点包含所有新组卷、开考、练习、复习和审核入口。
version_checks = [Depends(get_current_user), Depends(activate_due)]
router.include_router(adaptive_router, dependencies=version_checks)
router.include_router(revisions_router, dependencies=version_checks)
router.include_router(study_router, dependencies=version_checks)
router.include_router(questions_router, dependencies=version_checks)
router.include_router(paper_groups_router, dependencies=version_checks)
router.include_router(papers_router, dependencies=version_checks)
router.include_router(tests_router, dependencies=version_checks)
router.include_router(results_router, dependencies=version_checks)
router.include_router(review_router, dependencies=version_checks)
router.include_router(branch_scope_router)
router.include_router(statistics_router)
router.include_router(admin_todo_router)
router.include_router(teaching_week_router)
router.include_router(teaching_followup_router)
router.include_router(ai_router, dependencies=version_checks)
router.include_router(tts_router)
router.include_router(asr_router)
router.include_router(system_router)
router.include_router(collect_router)
