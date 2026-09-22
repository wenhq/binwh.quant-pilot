"""邀请注册:管理员生成一次性邀请链接,凭链接注册不受注册开关限制.

安全设计(见 docs/plans/user-lifecycle-plan.md KTD6):
- 数据库只存 SHA-256 哈希,明文 token 仅在创建响应中出现一次
- 时间列统一 naive UTC 由 Python 写入(KTD11),避免容器/RDS 时区漂移
"""
from datetime import UTC, datetime

from sqlalchemy import DateTime, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def utcnow() -> datetime:
    """naive UTC 当前时间,本表所有时间列的统一时钟."""
    return datetime.now(UTC).replace(tzinfo=None)


class Invitation(Base):
    """邀请记录:状态(待使用/已使用/已撤销/已过期)由各时间列推导,不落列."""

    __tablename__ = "invitations"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)  # SHA-256 hex
    note: Mapped[str | None] = mapped_column(String(200), nullable=True)  # 备注(邀请对象说明)
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, index=True)
    used_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    used_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
