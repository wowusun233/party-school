"""Reusable pagination utilities for list endpoints."""

import math
from typing import Any, Generic, TypeVar

from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import Select

# ── Request schema ────────────────────────────────────────────────────────────


class PaginationParams(BaseModel):
    """Query-string parameters accepted by every paginated endpoint."""

    page: int = Field(default=1, ge=1, description="Page number (1-indexed).")
    page_size: int = Field(
        default=20,
        ge=1,
        le=100,
        description="Number of items per page (max 100).",
    )


# ── Response schema ───────────────────────────────────────────────────────────

T = TypeVar("T")


class PaginatedResponse(BaseModel, Generic[T]):
    """Generic wrapper returned by every paginated endpoint."""

    items: list[T]
    total: int
    page: int
    page_size: int
    total_pages: int


# ── Helper ────────────────────────────────────────────────────────────────────


async def paginate(
    *,
    db: AsyncSession,
    query: Select[Any],
    page: int,
    page_size: int,
) -> dict[str, Any]:
    """Execute a paginated query and return a dict ready for ``PaginatedResponse``.

    Parameters
    ----------
    db:
        An open async SQLAlchemy session.
    query:
        A :class:`~sqlalchemy.sql.Select` statement whose result rows will be
        returned as *items*.
    page:
        1-indexed page number.
    page_size:
        Items per page.

    Returns
    -------
    dict
        Keyword arguments for ``PaginatedResponse(**result)``.
    """
    # Count total rows matched by the query (stripped of ORDER BY / LIMIT).
    count_query = select(func.count()).select_from(query.subquery())
    total: int = (await db.execute(count_query)).scalar_one()

    total_pages = max(1, math.ceil(total / page_size)) if total else 1

    # Ensure page does not exceed the last page.
    page = min(page, total_pages)

    # Apply offset / limit.
    offset = (page - 1) * page_size
    rows = (await db.execute(query.offset(offset).limit(page_size))).scalars().all()

    return {
        "items": list(rows),
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": total_pages,
    }
