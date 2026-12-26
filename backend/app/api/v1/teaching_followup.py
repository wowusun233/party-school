"""周报中的复查。只在经过单独确认的发布或结束跟进操作中写入。"""
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_db
from app.services import teaching_followup as service


def private_response(response: Response):
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(prefix="/admin/teaching-followups", tags=["教学安排复查"],
                   dependencies=[Depends(private_response)])


class Confirm(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confirmed: StrictBool

    @field_validator("confirmed")
    @classmethod
    def must_confirm(cls, value):
        if not value:
            raise ValueError("请先确认操作")
        return value


class Preview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str
    ids: list[int] = Field(min_length=1)
    start: str
    end: str
    description: str = ""
    mandatory: StrictBool | None = None
    paper_id: int | None = None
    minutes: int | None = None


class Publish(Confirm):
    track: StrictBool
    expected_audience: str = Field(pattern=r"^[a-f0-9]{64}$")
    preview: Preview
    kind: Literal["task", "exam"]
    activity_id: int = Field(gt=0)
    org_id: int = Field(gt=0)
    expected_members: int = Field(gt=0)
    topic_id: str | None = Field(None, pattern=r"^(point|category|rule):[0-9]{1,12}$")


@router.get("/summary")
async def summary(org_id: int | None = None, db: AsyncSession = Depends(get_db),
                  user=Depends(get_current_admin)):
    return await service.summary(db, user, org_id)


@router.get("")
async def list_open(org_id: int | None = None, page: int = Query(1, ge=1),
                    db: AsyncSession = Depends(get_db), user=Depends(get_current_admin)):
    return await service.list_open(db, user, org_id, page)


@router.post("/publish")
async def publish(body: Publish, db: AsyncSession = Depends(get_db), user=Depends(get_current_admin)):
    return await service.publish(db, user, body)


@router.post("/{followup_id}/close")
async def close(followup_id: int, body: Confirm, db: AsyncSession = Depends(get_db),
                user=Depends(get_current_admin)):
    return await service.close(db, user, followup_id)
