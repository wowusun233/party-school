from datetime import datetime
from enum import Enum

from pydantic import BaseModel


class OrgType(str, Enum):
    party_committee = "party_committee"
    branch = "branch"


class OrgCreate(BaseModel):
    name: str
    org_code: str
    org_type: OrgType
    parent_id: int | None = None
    description: str | None = None
    sort_order: int = 0


class OrgUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    sort_order: int | None = None
    parent_id: int | None = None


class OrgResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    name: str
    org_code: str
    org_type: OrgType
    parent_id: int | None = None
    level: int
    sort_order: int
    description: str | None = None
    created_at: datetime
    updated_at: datetime


class OrgTreeResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    name: str
    org_code: str
    org_type: OrgType
    parent_id: int | None = None
    parent_name: str | None = None
    level: int
    sort_order: int
    description: str | None = None
    member_count: int = 0
    children: list["OrgTreeResponse"] = []
    created_at: datetime
    updated_at: datetime


class OrgStatisticsResponse(BaseModel):
    model_config = {"from_attributes": True}
    total_members: int
    active_members: int
    completion_rate: float
    avg_test_score: float | None
    pass_rate: float | None = None


class OrgMember(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    real_name: str
    username: str
    role: str
    status: str


class MemberTransfer(BaseModel):
    target_org_id: int
