"""管理员专用接口:用户管理 / 邀请管理 / 注册开关(docs/plans/2026-09-21-001).

router 级 require_admin 兜底全部端点;已认证非 admin 统一 403。
"""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select

from app.core.dependencies import require_admin
from app.database import AsyncSessionLocal
from app.models.user import User
from app.schemas.admin import AdminUserUpdateRequest

router = APIRouter(prefix="/admin", tags=["admin"], dependencies=[Depends(require_admin)])


@router.get("/users")
async def list_users():
    async with AsyncSessionLocal() as session:
        users = (await session.execute(select(User).order_by(User.id))).scalars().all()
        return {
            "users": [
                {
                    "id": u.id,
                    "username": u.username,
                    "role": u.role,
                    "is_active": u.is_active,
                    "created_at": u.created_at.isoformat(),
                }
                for u in users
            ]
        }


@router.patch("/users/{user_id}")
async def update_user(user_id: int, body: AdminUserUpdateRequest):
    async with AsyncSessionLocal() as session:
        target = await session.get(User, user_id)
        if not target:
            raise HTTPException(status_code=404, detail="用户不存在")

        new_role = body.role if body.role is not None else target.role
        new_active = body.is_active if body.is_active is not None else target.is_active

        # 最后管理员保护:目标当前是 active admin 且修补后不再是 → 需存在其他 active admin
        if target.role == "admin" and target.is_active and not (new_role == "admin" and new_active):
            others = (
                await session.execute(
                    select(func.count())
                    .select_from(User)
                    .where(
                        User.role == "admin",
                        User.is_active.is_(True),
                        User.id != target.id,
                    )
                )
            ).scalar_one()
            if others == 0:
                raise HTTPException(status_code=400, detail="系统至少需要保留一名管理员")

        target.role = new_role
        target.is_active = new_active
        await session.commit()
        return {
            "id": target.id,
            "username": target.username,
            "role": target.role,
            "is_active": target.is_active,
        }
