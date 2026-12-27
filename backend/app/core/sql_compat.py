"""SQLite 和 MySQL 共用的查询工具。"""

from collections.abc import Iterable, Iterator
from itertools import islice

from sqlalchemy import case


def id_batches(ids: Iterable[int]) -> Iterator[list[int]]:
    """分批构造 IN 条件，为 SQLite 的绑定参数上限留出余量。"""
    iterator = iter(ids)
    while batch := list(islice(iterator, 500)):
        yield batch


def sql_if(condition, when_true, when_false):
    """用标准 CASE 表达式兼容 SQLite 和 MySQL。"""
    return case((condition, when_true), else_=when_false)
