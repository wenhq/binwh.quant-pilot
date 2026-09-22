"""邀请链接服务:生成 / 哈希 / 原子兑换 / 管理.

设计要点(docs/plans/user-lifecycle-plan.md KTD6/KTD7/KTD11):
- token 用 secrets.token_urlsafe(32) 生成(256 bit 熵),数据库只存 SHA-256 哈希
- 兑换用条件 UPDATE 并检查影响行数,防 MySQL REPEATABLE READ 下并发双花
- 时间统一 naive UTC,与模型列的写入时钟一致
- 明文 token 仅创建时返回一次;列表状态按 已使用>已撤销>已过期>待使用 推导
"""
import hashlib
import secrets
from datetime import datetime, timedelta

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.invitation import Invitation, utcnow


def generate_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _iso_utc(dt: datetime | None) -> str | None:
    """naive UTC 序列化为 ISO8601 带 Z 后缀——前端据此转本地时间展示(否则会当作本地时间,过期时间显得提前)."""
    return dt.isoformat() + "Z" if dt else None


async def create_invitation(session: AsyncSession, created_by: int, note: str | None) -> dict:
    """创建邀请;明文 token 仅在此返回值中出现一次."""
    token = generate_token()
    inv = Invitation(
        token_hash=hash_token(token),
        note=note,
        created_by=created_by,
        expires_at=utcnow() + timedelta(days=settings.invitation_expire_days),
    )
    session.add(inv)
    await session.commit()
    await session.refresh(inv)
    return {"id": inv.id, "token": token, "expires_at": _iso_utc(inv.expires_at), "note": inv.note}


def invitation_status(inv: Invitation, now=None) -> str:
    """展示状态推导: 已使用 > 已撤销 > 已过期 > 待使用."""
    now = now or utcnow()
    if inv.used_at is not None:
        return "used"
    if inv.revoked_at is not None:
        return "revoked"
    if inv.expires_at <= now:
        return "expired"
    return "pending"


async def list_invitations(session: AsyncSession) -> list[dict]:
    invs = (await session.execute(select(Invitation).order_by(Invitation.id.desc()))).scalars().all()
    return [
        {
            "id": inv.id,
            "note": inv.note,
            "status": invitation_status(inv),
            "created_at": _iso_utc(inv.created_at),
            "expires_at": _iso_utc(inv.expires_at),
        }
        for inv in invs
    ]


async def revoke_invitation(session: AsyncSession, invitation_id: int) -> Invitation | None:
    """撤销邀请;对已用/已撤销幂等(原样返回).返回 None 表示不存在."""
    inv = await session.get(Invitation, invitation_id)
    if inv is None:
        return None
    if inv.used_at is not None or inv.revoked_at is not None:
        return inv
    inv.revoked_at = utcnow()
    await session.commit()
    return inv


async def redeem_invitation(session: AsyncSession, token: str, user_id: int) -> bool:
    """原子兑换邀请并标记使用者;失败(过期/已用/已撤销/不存在)返回 False.

    须与用户 INSERT 同一事务调用:兑换失败时由调用方回滚整个事务,
    用户记录与邀请状态都不会残留。
    """
    result = await session.execute(
        update(Invitation)
        .where(
            Invitation.token_hash == hash_token(token),
            Invitation.used_at.is_(None),
            Invitation.revoked_at.is_(None),
            Invitation.expires_at > utcnow(),
        )
        .values(used_by=user_id, used_at=utcnow())
    )
    return result.rowcount == 1
