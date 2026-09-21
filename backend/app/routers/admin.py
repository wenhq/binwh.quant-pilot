"""管理员专用接口:用户管理 / 邀请管理 / 注册开关(docs/plans/2026-09-21-001, 2026-09-22-001).

router 级 require_admin 兜底全部端点;已认证非 admin 统一 403。
"""
import secrets

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError

from app.core.dependencies import get_current_user, require_admin
from app.database import AsyncSessionLocal
from app.models.invitation import Invitation
from app.models.system_setting import SystemSetting
from app.models.user import User
from app.models.user_identity import UserIdentity
from app.schemas.admin import AdminSettingsUpdateRequest, AdminUserUpdateRequest, InvitationCreateRequest
from app.services.auth import invitations as invitation_service
from app.services.auth.config import REGISTRATION_OPEN_KEY, registration_open_value
from app.services.auth.security import hash_password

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

        # 最后管理员保护:目标当前是 active admin 且修补后不再是 → 需存在其他 active admin。
        # 计数用加锁读(当前读):并发"互降"时后到者能看到先到者已提交的降级结果,
        # 避免 REPEATABLE READ 快照读下双双通过检查、把 active admin 数清零(SQLite 测试库忽略 FOR UPDATE)。
        if target.role == "admin" and target.is_active and not (new_role == "admin" and new_active):
            admin_ids = (
                await session.execute(
                    select(User.id)
                    .where(User.role == "admin", User.is_active.is_(True))
                    .with_for_update()
                )
            ).scalars().all()
            if all(uid == target.id for uid in admin_ids):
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


@router.delete("/users/{user_id}")
async def delete_user(user_id: int):
    """物理删除用户(plan 2026-09-22-001 KTD2):同事务清理其创建的邀请、置空其兑换引用、删其身份行.

    最后管理员保护复用加锁读模式;被删用户既有 JWT 因无状态至过期前仍可携带,查库即 401。
    """
    async with AsyncSessionLocal() as session:
        target = await session.get(User, user_id)
        if not target:
            raise HTTPException(status_code=404, detail="用户不存在")

        # 最后管理员保护(加锁读,与 PATCH 同模式):不能删除最后一个 active admin
        if target.role == "admin" and target.is_active:
            admin_ids = (
                await session.execute(
                    select(User.id)
                    .where(User.role == "admin", User.is_active.is_(True))
                    .with_for_update()
                )
            ).scalars().all()
            if all(uid == target.id for uid in admin_ids):
                raise HTTPException(status_code=400, detail="系统至少需要保留一名管理员")

        # 引用清理:创建的邀请随删;兑换过的邀请保留历史但置空引用
        await session.execute(delete(Invitation).where(Invitation.created_by == user_id))
        await session.execute(
            update(Invitation).where(Invitation.used_by == user_id).values(used_by=None)
        )
        await session.execute(delete(UserIdentity).where(UserIdentity.user_id == user_id))
        await session.delete(target)
        await session.commit()
        return {"ok": True, "id": user_id}


@router.post("/users/{user_id}/reset-password")
async def reset_user_password(user_id: int):
    """管理员重置密码(plan 2026-09-22-001 KTD1):生成临时密码,明文仅此响应出现一次."""
    async with AsyncSessionLocal() as session:
        target = await session.get(User, user_id)
        if not target:
            raise HTTPException(status_code=404, detail="用户不存在")
        temporary = secrets.token_urlsafe(12)
        target.hashed_password = hash_password(temporary)
        await session.commit()
        return {"id": target.id, "username": target.username, "temporary_password": temporary}


# ---- 邀请管理 ----


@router.post("/invitations", status_code=201)
async def create_invitation(body: InvitationCreateRequest, current_user: User = Depends(get_current_user)):
    """创建邀请;明文 token 仅在此响应中出现一次(数据库只存哈希).

    admin 身份由 router 级守卫保证,此处参数仅需 get_current_user 取当前用户作 created_by。
    """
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


# ---- 注册开关与微信登录开关 ----

WECHAT_ENABLED_KEY = "wechat_login_enabled"  # 键缺失=关闭(新功能默认收,与注册开关相反)


def _wechat_enabled_value(row: SystemSetting | None) -> bool:
    return row is not None and row.setting_value == "true"


async def _upsert_bool_setting(session, key: str, value: bool) -> None:
    """布尔设置键 upsert;并发首建撞主键时回退为更新(get-then-insert 竞态兜底)."""
    setting_value = "true" if value else "false"
    row = await session.get(SystemSetting, key)
    if row:
        row.setting_value = setting_value
    else:
        session.add(SystemSetting(setting_key=key, setting_value=setting_value))
        try:
            await session.commit()
            return
        except IntegrityError:
            await session.rollback()
            row = await session.get(SystemSetting, key)
            row.setting_value = setting_value
    await session.commit()


@router.get("/settings")
async def get_settings():
    async with AsyncSessionLocal() as session:
        reg_row = await session.get(SystemSetting, REGISTRATION_OPEN_KEY)
        wx_row = await session.get(SystemSetting, WECHAT_ENABLED_KEY)
        return {
            "registration_open": registration_open_value(reg_row),
            "wechat_login_enabled": _wechat_enabled_value(wx_row),
        }


@router.patch("/settings")
async def update_settings(body: AdminSettingsUpdateRequest):
    """更新开关;请求模型仅声明两个布尔键,其余键由 pydantic 忽略."""
    async with AsyncSessionLocal() as session:
        if body.registration_open is not None:
            await _upsert_bool_setting(session, REGISTRATION_OPEN_KEY, body.registration_open)
        if body.wechat_login_enabled is not None:
            await _upsert_bool_setting(session, WECHAT_ENABLED_KEY, body.wechat_login_enabled)
        reg_row = await session.get(SystemSetting, REGISTRATION_OPEN_KEY)
        wx_row = await session.get(SystemSetting, WECHAT_ENABLED_KEY)
        return {
            "registration_open": registration_open_value(reg_row),
            "wechat_login_enabled": _wechat_enabled_value(wx_row),
        }
