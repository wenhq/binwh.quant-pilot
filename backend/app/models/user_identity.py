"""第三方登录身份:扫码登录(如微信)与本地账号的绑定关系.

(provider, openid) 唯一判定一个外部身份;独立于 users 表以便未来接入其他提供商。
时钟沿用 invitation.utcnow 的 naive UTC 约定(KTD11)。
"""
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.models.invitation import utcnow


class UserIdentity(Base):
    __tablename__ = "user_identities"
    __table_args__ = (
        UniqueConstraint("provider", "openid", name="uq_identity_provider_openid"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)  # 无级联删除
    provider: Mapped[str] = mapped_column(String(16), nullable=False, default="wechat")  # wechat|...
    openid: Mapped[str] = mapped_column(String(64), nullable=False)
    unionid: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)  # 应用绑定开放平台后才有
    nickname: Mapped[str | None] = mapped_column(String(64), nullable=True)  # 微信昵称快照
    bound_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utcnow)
