"""邀请链接服务:生成 / 哈希 / 原子兑换.

设计要点(docs/plans/2026-09-21-001 KTD6/KTD7/KTD11):
- token 用 secrets.token_urlsafe(32) 生成(256 bit 熵),数据库只存 SHA-256 哈希
- 兑换用条件 UPDATE 并检查影响行数,防 MySQL REPEATABLE READ 下并发双花
- 时间统一 naive UTC,与模型列的写入时钟一致
"""
import hashlib
import secrets

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.invitation import Invitation, utcnow


def generate_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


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
