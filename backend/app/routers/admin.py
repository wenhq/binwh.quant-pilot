"""管理员专用接口:用户管理 / 邀请管理 / 注册开关(docs/plans/2026-09-21-001).

router 级 require_admin 兜底全部端点;已认证非 admin 统一 403。
"""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select

from app.core.dependencies import require_admin
from app.database import AsyncSessionLocal
from app.models.system_setting import SystemSetting
from app.models.user import User
from app.schemas.admin import AdminSettingsUpdateRequest, AdminUserUpdateRequest, InvitationCreateRequest
from app.services.auth import invitations as invitation_service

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


# ---- 邀请管理 ----


@router.post("/invitations", status_code=201)
async def create_invitation(body: InvitationCreateRequest, current_user: User = Depends(require_admin)):
    """创建邀请;明文 token 仅在此响应中出现一次(数据库只存哈希)."""
    async with AsyncSessionLocal() as session:
        return await invitation_service.create_invitation(session, current_user.id, body.note)


@router.get("/invitations")
async def list_invitations():
    async with AsyncSessionLocal() as session:
        return {"invitations": await invitation_service.list_invitations(session)}


@router.post("/invitations/{invitation_id}/revoke")
async def revoke_invitation(invitation_id: int):
    """撤销邀请;对已使用/已撤销的邀请幂等返回 200(历史保持真实)."""
    async with AsyncSessionLocal() as session:
        inv = await invitation_service.revoke_invitation(session, invitation_id)
        if inv is None:
            raise HTTPException(status_code=404, detail="邀请不存在")
        return {"id": inv.id, "status": invitation_service.invitation_status(inv)}


# ---- 注册开关 ----


def _registration_open_value(row: SystemSetting | None) -> bool:
    return row is None or row.setting_value == "true"


@router.get("/settings")
async def get_settings():
    async with AsyncSessionLocal() as session:
        row = await session.get(SystemSetting, "registration_open")
        return {"registration_open": _registration_open_value(row)}


@router.patch("/settings")
async def update_settings(body: AdminSettingsUpdateRequest):
    """更新注册开关;请求模型仅声明 registration_open,其他键由 pydantic 忽略."""
    async with AsyncSessionLocal() as session:
        row = await session.get(SystemSetting, "registration_open")
        value = "true" if body.registration_open else "false"
        if row:
            row.setting_value = value
        else:
            session.add(SystemSetting(setting_key="registration_open", setting_value=value))
        await session.commit()
        return {"registration_open": body.registration_open}
