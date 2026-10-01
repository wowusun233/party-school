"""DeepSeek API client initialization."""

from openai import AsyncOpenAI

from .config import settings


def create_client() -> AsyncOpenAI:
    """Create an AsyncOpenAI client pointing to DeepSeek."""
    return AsyncOpenAI(
        api_key=settings.DEEPSEEK_API_KEY,
        base_url=settings.DEEPSEEK_BASE_URL,
    )


def get_model() -> str:
    """Return the configured model name."""
    return settings.DEEPSEEK_MODEL
