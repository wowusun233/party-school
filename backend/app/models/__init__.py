"""Party School Learning System — ORM Models Package."""

from app.models.organization import Organization, OrgType
from app.models.user import User, GenderEnum, UserRoleEnum, UserStatusEnum
from app.models.learning_content import (
    ContentCategory,
    Tag,
    LearningContent,
    ContentTagMapping,
    ContentTypeEnum,
    ContentStatusEnum,
)
from app.models.learning_task import (
    LearningTask,
    TaskContentItem,
    TaskStatusEnum,
)
from app.models.learning_record import LearningRecord, RecordStatusEnum
from app.models.study_log import StudyLog
from app.models.teaching_followup import TeachingFollowup
from app.models.question import (
    QuestionCategory,
    Question,
    QuestionTypeEnum,
    DifficultyEnum,
    QuestionStatusEnum,
)
from app.models.exam_paper import (
    ExamPaper,
    PaperGroup,
    PaperQuestion,
    PaperStatusEnum,
)
from app.models.test import (
    Test,
    TestAssignment,
    TestTypeEnum,
    TestStatusEnum,
    AssigneeTypeEnum,
)
from app.models.test_result import (
    TestResult,
    TestAnswer,
    ResultStatusEnum,
)
from app.models.review_item import (
    ReviewItem, ReviewEvent,
    ReviewSourceTypeEnum,
    ReviewOriginEnum,
    ReviewStatusEnum,
)
from app.models.ai_log import (
    AiNlQueryLog,
    AiEvaluationLog,
    AiRecommendationLog,
    AiChatLog,
    TriggerTypeEnum,
    ChatSourceEnum,
)
from app.models.ai_eval_weight import AiEvalWeightConfig, DEFAULT_WEIGHTS
from app.models.knowledge import ContentChunk, ContentEmbedding

from app.models.adaptive import (
    ADAPTIVE_MODELS, AdaptiveRun, KnowledgePoint, PointQuestion, PointMaterial, PointPrerequisite,
    QuestionTransition,
)
from app.models.policy import PolicyRevision, QuestionRevision, RevisionStudy

__all__ = [
    *(model.__name__ for model in ADAPTIVE_MODELS),
    "PolicyRevision", "QuestionRevision", "RevisionStudy",
    # Organization
    "Organization",
    "OrgType",
    # User
    "User",
    "GenderEnum",
    "UserRoleEnum",
    "UserStatusEnum",
    # Learning Content
    "ContentCategory",
    "Tag",
    "LearningContent",
    "ContentTagMapping",
    "ContentTypeEnum",
    "ContentStatusEnum",
    # Learning Task
    "LearningTask",
    "TaskContentItem",
    "TaskStatusEnum",
    # Learning Record
    "LearningRecord",
    "RecordStatusEnum",
    "StudyLog",
    "TeachingFollowup",
    # Question
    "QuestionCategory",
    "Question",
    "QuestionTypeEnum",
    "DifficultyEnum",
    "QuestionStatusEnum",
    # Exam Paper
    "ExamPaper",
    "PaperGroup",
    "PaperQuestion",
    "PaperStatusEnum",
    # Test
    "Test",
    "TestAssignment",
    "TestTypeEnum",
    "TestStatusEnum",
    "AssigneeTypeEnum",
    # Test Result
    "TestResult",
    "TestAnswer",
    "ResultStatusEnum",
    # AI Log
    "AiNlQueryLog",
    "AiEvaluationLog",
    "AiRecommendationLog",
    "AiChatLog",
    "TriggerTypeEnum",
    "ChatSourceEnum",
    # AI 评价权重（单行配置）
    "AiEvalWeightConfig",
    "DEFAULT_WEIGHTS",
    # Review
    "ReviewItem", "ReviewEvent",
    "ReviewSourceTypeEnum",
    "ReviewOriginEnum",
    "ReviewStatusEnum",
    # RAG 知识库
    "ContentChunk",
    "ContentEmbedding",
]

# All table names for reference
ALL_TABLE_NAMES = [
    *(model.__tablename__ for model in ADAPTIVE_MODELS),
    "policy_revisions", "question_revisions", "revision_studies",
    "organizations",
    "users",
    "content_categories",
    "tags",
    "learning_contents",
    "content_tag_mapping",
    "learning_tasks",
    "task_content_items",
    "learning_records",
    "study_logs",
    "teaching_followups",
    "content_chunks",
    "content_embeddings",
    "question_categories",
    "questions",
    "exam_papers",
    "paper_groups",
    "paper_questions",
    "tests",
    "test_assignments",
    "test_results",
    "test_answers",
    "ai_nl_query_logs",
    "ai_evaluation_logs",
    "ai_recommendation_logs",
    "review_items", "review_events",
]
