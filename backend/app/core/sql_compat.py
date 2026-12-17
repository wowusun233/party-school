"""供 AI 服务等查询使用的跨数据库条件表达式。"""

from sqlalchemy import case


def sql_if(condition, when_true, when_false):
    """用标准 CASE 表达式兼容 SQLite 和 MySQL。"""
    return case((condition, when_true), else_=when_false)
