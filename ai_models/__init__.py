"""AI Models — DeepSeek-powered evaluation, recommendations, and NL query.

Configuration is loaded from ai-models/.env
"""

from .config import settings
from .client import create_client, get_model
from .service import (
    # NL Query
    SCHEMA_CONTEXT,
    NL_QUERY_FEW_SHOT,
    ALLOWED_TABLES,
    generate_sql,
    validate_sql,
    generate_answer,
    filter_suggestions,
    parse_suggestions,
    template_suggestions,
    generate_suggestions,
    # Recommendations
    get_recommendations_from_api,
    # Evaluation
    call_evaluation_api,
    compute_local_evaluation,
    EVALUATION_PROMPT_TEMPLATE,
    # Question Analysis（AI 解析）
    generate_question_analysis,
    generate_question_analysis_stream,
    # AI 助教对话
    chat_with_context,
    chat_with_context_stream,
    generate_followups,
    # AI 助手对话(查询型:读学员数据 + 页面清单,不是读材料)
    ASSISTANT_SYSTEM_TEMPLATE,
    chat_with_assistant,
    chat_with_assistant_stream,
    # 动作按钮:独立的结构化调用(不在正文里放标记)
    ACTION_SYSTEM_PROMPT,
    generate_actions,
)

# 本地 embedding（RAG 知识检索用）
from . import embedding
