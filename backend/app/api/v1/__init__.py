"""API v1 — Main router that aggregates all sub-routers."""

from fastapi import APIRouter

from app.api.v1.ai import router as ai_router
from app.api.v1.admin_todo import router as admin_todo_router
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
router.include_router(questions_router)
router.include_router(paper_groups_router)
router.include_router(papers_router)
router.include_router(tests_router)
router.include_router(results_router)
router.include_router(review_router)
router.include_router(statistics_router)
router.include_router(admin_todo_router)
router.include_router(ai_router)
router.include_router(tts_router)
router.include_router(asr_router)
router.include_router(system_router)
router.include_router(collect_router)
