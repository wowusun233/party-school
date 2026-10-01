"""AI Models configuration — loaded from ai-models/.env"""

import os
from pathlib import Path
from pydantic_settings import BaseSettings


class AISettings(BaseSettings):
    """DeepSeek AI configuration, loaded from ai-models/.env"""

    DEEPSEEK_API_KEY: str = ""
    DEEPSEEK_BASE_URL: str = "https://api.deepseek.com/v1"
    DEEPSEEK_MODEL: str = "deepseek-chat"

    model_config = {
        "env_file": str(Path(__file__).parent / ".env"),
        "case_sensitive": True,
        # 允许 .env 里存在与本模块无关的变量。
        # pydantic-settings v2 默认 extra="forbid":只要这个文件里多一行
        # 别处的配置(例如腾讯云 ASR 密钥),导入 ai_models 就会直接抛
        # ValidationError,把整个后端一起带崩。与 app/config.py 保持一致。
        "extra": "ignore",
    }


settings = AISettings()
