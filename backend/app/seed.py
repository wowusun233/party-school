"""Seed data: create default org and admin user on first startup."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import hash_password
from app.models.organization import Organization, OrgType
from app.models.user import User, UserRoleEnum, UserStatusEnum


async def seed_data(db: AsyncSession) -> None:
    """Create default data if not already present."""

    # ── Default Organization ─────────────────────────────────────────────────
    existing_org = await db.execute(
        select(Organization).where(Organization.org_code == "HQ")
    )
    if existing_org.scalar_one_or_none() is None:
        org = Organization(
            name="党委",
            org_code="HQ",
            org_type=OrgType.party_committee,
            level=1,
            description="系统默认党委组织",
        )
        db.add(org)
        await db.flush()
        print("   [OK]已创建默认组织: 党委")

        # ── Sub orgs ─────────────────────────────────────────────────────────
        branches = [
            Organization(name="一支部", org_code="BR001", org_type=OrgType.branch, parent_id=org.id, level=2),
            Organization(name="二支部", org_code="BR002", org_type=OrgType.branch, parent_id=org.id, level=2),
            Organization(name="三支部", org_code="BR003", org_type=OrgType.branch, parent_id=org.id, level=2),
        ]
        for b in branches:
            db.add(b)
        await db.flush()
        print("   [OK]已创建 3 个支部")

    # ── Default Super Admin ──────────────────────────────────────────────────
    existing_admin = await db.execute(
        select(User).where(User.username == "admin")
    )
    if existing_admin.scalar_one_or_none() is None:
        # Look up the org
        org_result = await db.execute(
            select(Organization).where(Organization.org_code == "HQ")
        )
        hq = org_result.scalar_one()

        admin_user = User(
            username="admin",
            password_hash=hash_password("admin123"),
            real_name="系统管理员",
            org_id=hq.id,
            role=UserRoleEnum.super_admin,
            status=UserStatusEnum.active,
        )
        db.add(admin_user)
        await db.flush()
        print("   [OK]已创建默认管理员: admin / admin123")

        # ── Demo branch secretary ────────────────────────────────────────────
        br_result = await db.execute(
            select(Organization).where(Organization.org_code == "BR001")
        )
        br1 = br_result.scalar_one()

        secretary = User(
            username="secretary1",
            password_hash=hash_password("admin123"),
            real_name="张书记",
            org_id=br1.id,
            role=UserRoleEnum.branch_secretary,
            status=UserStatusEnum.active,
        )
        db.add(secretary)

        # ── Demo member ──────────────────────────────────────────────────────
        member = User(
            username="member1",
            password_hash=hash_password("admin123"),
            real_name="李学员",
            org_id=br1.id,
            role=UserRoleEnum.member,
            status=UserStatusEnum.active,
        )
        db.add(member)
        await db.flush()
        print("   [OK]已创建演示账号: secretary1 / admin123 (支部书记)")
        print("   [OK]已创建演示账号: member1 / admin123 (党员)")

    # ── Default Content Categories ─────────────────────────────────────────
    from app.models.learning_content import ContentCategory, Tag

    # Content categories — full list, use upsert to handle both new DB and existing DB
    category_names = [
        ("理论学习", 1),
        ("党史学习", 2),
        ("政策解读", 3),
        ("党建实务", 4),
        ("廉政教育", 5),
        ("党章党规", 6),
        ("宪法法规", 7),
        ("先进典型", 8),
        ("形势政策", 9),
        ("国防教育", 10),
    ]
    existing_names_result = await db.execute(select(ContentCategory.name))
    existing_names = {r[0] for r in existing_names_result.all()}
    added = 0
    for name, order in category_names:
        if name not in existing_names:
            db.add(ContentCategory(name=name, sort_order=order))
            added += 1
    if added > 0:
        await db.flush()
        print(f"   [OK]已新增 {added} 个内容分类（共 {len(category_names)} 个）")

    # ── Default Tags ────────────────────────────────────────────────────────
    existing_tag = await db.execute(select(Tag).limit(1))
    if existing_tag.scalar_one_or_none() is None:
        tags = [
            Tag(name="必修"), Tag(name="选修"), Tag(name="热门"),
            Tag(name="新思想"), Tag(name="二十大"), Tag(name="党章"),
        ]
        for t in tags:
            db.add(t)
        await db.flush()
        print("   [OK]已创建 6 个标签")

    # ── Default Question Categories ─────────────────────────────────────────
    from app.models.question import QuestionCategory

    existing_qc = await db.execute(select(QuestionCategory).limit(1))
    if existing_qc.scalar_one_or_none() is None:
        qcats = [
            QuestionCategory(name="党章党规", sort_order=1),
            QuestionCategory(name="二十大精神", sort_order=2),
            QuestionCategory(name="党史知识", sort_order=3),
            QuestionCategory(name="时政热点", sort_order=4),
            QuestionCategory(name="党建基础", sort_order=5),
        ]
        for qc in qcats:
            db.add(qc)
        await db.flush()
        print("   [OK]已创建 5 个题库分类")

    await db.commit()

    # ── Sample Questions (题库为空时生成 165 道示例题) ────────────────────────
    from app.seed_questions import seed_questions

    await seed_questions(db)
