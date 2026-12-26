"""User service — CRUD, batch import, role and password management."""

import csv
import io
import random
import string
from typing import Any, Optional

from sqlalchemy import case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import BadRequestException, ConflictException, NotFoundException
from app.core.pagination import PaginationParams, paginate
from app.core.security import hash_password
from app.models.organization import Organization
from app.models.user import User, UserRoleEnum, UserStatusEnum
from app.repositories.base import BaseRepository
from app.schemas.user import UserCreate, UserUpdate


def _generate_random_password(length: int = 10) -> str:
    """Generate a random alphanumeric password."""
    chars = string.ascii_letters + string.digits
    return "".join(random.choice(chars) for _ in range(length))


async def get_users(
    db: AsyncSession,
    params: PaginationParams,
    keyword: Optional[str] = None,
    org_id: Optional[int] = None,
    role: Optional[UserRoleEnum] = None,
    status: Optional[UserStatusEnum] = None,
    org_ids: Optional[list[int]] = None,
    exclude_admin: bool = False,
) -> dict[str, Any]:
    """Return a paginated list of users with org_name joined."""
    query = select(User)
    if exclude_admin:
        query = query.where(User.role.notin_([UserRoleEnum.super_admin, UserRoleEnum.admin]))

    if keyword:
        query = query.where(
            or_(
                User.username.like(f"%{keyword}%"),
                User.real_name.like(f"%{keyword}%"),
                User.phone.like(f"%{keyword}%"),
            )
        )
    if org_id is not None:
        query = query.where(User.org_id == org_id)
    if org_ids is not None:
        query = query.where(User.org_id.in_(org_ids))
    if role is not None:
        query = query.where(User.role == role)
    if status is not None:
        query = query.where(User.status == status)

    role_order = case(
        (User.role == UserRoleEnum.super_admin, 0),
        (User.role == UserRoleEnum.admin, 1),
        (User.role == UserRoleEnum.branch_secretary, 2),
        else_=3,
    )
    query = query.options(selectinload(User.organization)).order_by(role_order, User.id.desc())

    return await paginate(
        db=db,
        query=query,
        page=params.page,
        page_size=params.page_size,
    )


async def get_user(db: AsyncSession, user_id: int) -> User:
    """Return a single user with org_name or raise ``NotFoundException``."""
    result = await db.execute(
        select(User)
        .options(selectinload(User.organization))
        .where(User.id == user_id)
    )
    user = result.scalar_one_or_none()
    if user is None:
        raise NotFoundException("用户不存在")
    return user


async def create_user(db: AsyncSession, data: UserCreate) -> User:
    """Create a new user with hashed password, validating uniqueness."""
    # Username uniqueness
    existing = await db.execute(
        select(User).where(User.username == data.username)
    )
    if existing.scalar_one_or_none() is not None:
        raise ConflictException(f"用户名 '{data.username}' 已存在")

    # Phone uniqueness
    if data.phone:
        existing_phone = await db.execute(
            select(User).where(User.phone == data.phone)
        )
        if existing_phone.scalar_one_or_none() is not None:
            raise ConflictException(f"手机号 '{data.phone}' 已被使用")

    # Validate org exists
    if data.org_id:
        org = await BaseRepository.get_by_id(db, Organization, data.org_id)
        if org is None:
            raise BadRequestException("所属组织不存在")

    user = User(
        username=data.username,
        password_hash=hash_password(data.password),
        real_name=data.real_name,
        org_id=data.org_id,
        role=data.role,
        phone=data.phone,
        email=data.email,
        gender=data.gender,
        party_join_date=data.party_join_date,
        remark=data.remark,
        status=UserStatusEnum.active,
    )
    user = await BaseRepository.create(db, user)
    # Reload with eager-loaded organization for Pydantic serialization
    result = await db.execute(
        select(User)
        .options(selectinload(User.organization))
        .where(User.id == user.id)
    )
    return result.scalar_one()


async def update_user(
    db: AsyncSession,
    user_id: int,
    data: UserUpdate,
) -> User:
    """Update only provided fields on an existing user."""
    user = await BaseRepository.get_by_id(db, User, user_id)
    if user is None:
        raise NotFoundException("用户不存在")

    values: dict[str, Any] = {}

    if data.password is not None and data.password.strip():
        values["password_hash"] = hash_password(data.password)
    if data.real_name is not None:
        values["real_name"] = data.real_name
    if data.org_id is not None:
        org = await BaseRepository.get_by_id(db, Organization, data.org_id)
        if org is None:
            raise BadRequestException("所属组织不存在")
        values["org_id"] = data.org_id
    if data.phone is not None:
        # Normalise empty string → None (frontend often sends '' instead of null)
        phone_val = data.phone.strip() if data.phone else None
        if phone_val and phone_val != (user.phone or ''):
            existing = await db.execute(
                select(User).where(
                    User.phone == phone_val,
                    User.id != user_id,
                )
            )
            if existing.scalar_one_or_none() is not None:
                raise ConflictException(f"手机号 '{phone_val}' 已被使用")
        values["phone"] = phone_val
    if data.email is not None:
        email_val = data.email.strip() if data.email else None
        values["email"] = email_val
    if data.gender is not None:
        # Accept both Chinese ('男'/'女') and English ('male'/'female') values
        gender_map = {'男': 'male', '女': 'female', '其他': 'other'}
        gender_raw = data.gender if isinstance(data.gender, str) else str(data.gender)
        values["gender"] = gender_map.get(gender_raw, gender_raw)
    if data.party_join_date is not None:
        values["party_join_date"] = data.party_join_date
    if data.remark is not None:
        values["remark"] = data.remark
    if data.status is not None:
        values["status"] = data.status
    if data.role is not None:
        values["role"] = data.role

    if not values:
        return user

    rel = await BaseRepository.update(db, user, values)
    # Reload with eager-loaded organization
    result = await db.execute(
        select(User)
        .options(selectinload(User.organization))
        .where(User.id == rel.id)
    )
    return result.scalar_one()


async def delete_user(db: AsyncSession, user_id: int) -> dict:
    """Delete a user and their related records (learning records, test results).

    Super-admin only. For safety, users with extensive history should be
    deactivated via the update endpoint instead.
    """
    from sqlalchemy import delete as sa_delete

    from app.models.learning_record import LearningRecord
    from app.models.test_result import TestAnswer, TestResult

    user = await BaseRepository.get_by_id(db, User, user_id)
    if user is None:
        raise NotFoundException("用户不存在")

    # Prevent deleting the last super-admin
    if user.role == UserRoleEnum.super_admin:
        admin_count_result = await db.execute(
            select(func.count(User.id)).where(User.role == UserRoleEnum.super_admin)
        )
        admin_count = admin_count_result.scalar() or 0
        if admin_count <= 1:
            raise BadRequestException("不能删除最后一个超级管理员")

    from app.models.policy import PolicyRevision, QuestionRevision, RevisionStudy
    if await db.scalar(select(PolicyRevision.id).where(
        (PolicyRevision.created_by == user_id) | (PolicyRevision.confirmed_by == user_id)
    ).limit(1)) or await db.scalar(select(QuestionRevision.id).where(
        QuestionRevision.approved_by == user_id
    ).limit(1)):
        raise BadRequestException("请停用该账号，以保留修订审核记录")
    from app.models.adaptive import AdaptiveRun
    await db.execute(sa_delete(AdaptiveRun).where(AdaptiveRun.user_id == user_id))
    await db.execute(sa_delete(RevisionStudy).where(RevisionStudy.user_id == user_id))

    # Delete related records in order: answers → results → records → user
    test_result_ids_result = await db.execute(
        select(TestResult.id).where(TestResult.user_id == user_id)
    )
    test_result_ids = [row[0] for row in test_result_ids_result.fetchall()]

    if test_result_ids:
        await db.execute(
            sa_delete(TestAnswer).where(TestAnswer.result_id.in_(test_result_ids))
        )
        await db.execute(sa_delete(TestResult).where(TestResult.user_id == user_id))

    await db.execute(sa_delete(LearningRecord).where(LearningRecord.user_id == user_id))

    # Clean up AI-related logs
    from app.models.ai_log import AiEvaluationLog, AiNlQueryLog, AiRecommendationLog
    await db.execute(sa_delete(AiEvaluationLog).where(AiEvaluationLog.user_id == user_id))
    await db.execute(sa_delete(AiNlQueryLog).where(AiNlQueryLog.user_id == user_id))
    await db.execute(sa_delete(AiRecommendationLog).where(AiRecommendationLog.user_id == user_id))

    await db.delete(user)
    await db.commit()

    return {"message": "用户已删除"}


async def batch_import(db: AsyncSession, file: io.BytesIO) -> dict[str, Any]:
    """Parse an Excel/CSV file and bulk-create users with random passwords.

    Expected columns: username, real_name, org_id, role, phone, email, gender

    Returns a summary: ``{total, success, errors}``.
    """
    errors: list[dict] = []
    users_to_create: list[User] = []

    # Try parsing as Excel first, fallback to CSV
    try:
        import openpyxl

        wb = openpyxl.load_workbook(file, read_only=True)
        ws = wb.active
        rows = list(ws.iter_rows(min_row=2, values_only=True))
    except Exception:
        # Fallback to CSV
        file.seek(0)
        text = io.TextIOWrapper(io.BytesIO(file.read()), encoding="utf-8-sig")
        reader = csv.DictReader(text)
        rows = []
        for row in reader:
            rows.append([
                row.get("username") or row.get("用户名", ""),
                row.get("real_name") or row.get("姓名", ""),
                row.get("org_id") or row.get("所属组织ID") or row.get("所属组织", ""),
                row.get("role") or row.get("角色", "member"),
                row.get("phone") or row.get("手机号") or row.get("手机", ""),
                row.get("email") or row.get("邮箱", ""),
                row.get("gender") or row.get("性别", "other"),
            ])

    total = len(rows)

    # Pre-fetch existing usernames
    existing_usernames_result = await db.execute(select(User.username))
    existing_usernames = set(row[0] for row in existing_usernames_result.fetchall())

    for idx, row in enumerate(rows):
        row_num = idx + 2
        try:
            username = str(row[0]).strip() if row[0] else ""
            real_name = str(row[1]).strip() if row[1] else ""
            org_id_str = str(row[2]).strip() if row[2] else "0"
            # If org_id_str looks like a name (not numeric), look up org by name
            if org_id_str and not org_id_str.isdigit():
                org_result = await db.execute(
                    select(Organization.id).where(Organization.name == org_id_str)
                )
                org_id_found = org_result.scalar()
                org_id_str = str(org_id_found) if org_id_found else "0"
            role_str = str(row[3]).strip() if row[3] else "member"
            phone = str(row[4]).strip() if row[4] else ""
            email = str(row[5]).strip() if row[5] else ""
            gender_str = str(row[6]).strip() if row[6] else "other"
            # Map Chinese gender values to enum
            gender_map = {"男": "male", "女": "female", "其他": "other", "male": "male", "female": "female", "other": "other"}
            gender_str = gender_map.get(gender_str, "other")

            if not username or not real_name:
                errors.append({"row": row_num, "error": "用户名和姓名不能为空"})
                continue

            if username in existing_usernames:
                errors.append({"row": row_num, "error": f"用户名 '{username}' 已存在"})
                continue

            try:
                org_id = int(org_id_str) if org_id_str else 0
            except ValueError:
                org_id = 0

            # Map role
            role_map = {
                "super_admin": UserRoleEnum.super_admin,
                "admin": UserRoleEnum.admin,
                "branch_secretary": UserRoleEnum.branch_secretary,
                "member": UserRoleEnum.member,
            }
            role = role_map.get(role_str, UserRoleEnum.member)

            password = _generate_random_password()

            user = User(
                username=username,
                password_hash=hash_password(password),
                real_name=real_name,
                org_id=org_id if org_id > 0 else None,
                role=role,
                phone=phone or None,
                email=email or None,
                gender=gender_str,
                status=UserStatusEnum.active,
            )
            users_to_create.append(user)
            existing_usernames.add(username)

        except Exception as e:
            errors.append({"row": row_num, "error": str(e)})

    if users_to_create:
        db.add_all(users_to_create)
        await db.commit()

    return {
        "total": total,
        "success": len(users_to_create),
        "errors": errors,
    }


async def change_role(
    db: AsyncSession,
    user_id: int,
    new_role: UserRoleEnum,
) -> User:
    """Update a user's role."""
    user = await BaseRepository.get_by_id(db, User, user_id)
    if user is None:
        raise NotFoundException("用户不存在")

    user.role = new_role
    await db.commit()
    # Reload with eager-loaded organization
    result = await db.execute(
        select(User)
        .options(selectinload(User.organization))
        .where(User.id == user.id)
    )
    return result.scalar_one()


async def reset_password(db: AsyncSession, user_id: int) -> dict[str, str]:
    """Generate a new random password, hash it, persist, and return it."""
    user = await BaseRepository.get_by_id(db, User, user_id)
    if user is None:
        raise NotFoundException("用户不存在")

    new_password = _generate_random_password()
    user.password_hash = hash_password(new_password)
    await db.commit()
    await db.refresh(user)

    return {"new_password": new_password}
