"""系统运行时设置:键值对,管理端可改(如注册开关).

键缺失时由调用方按默认值处理(注册开关缺失=开放),免 seed 步骤。
时钟与 invitations 同一约定(naive UTC,见 invitation.utcnow),集中一处定义。
"""
from datetime import datetime

from sqlalchemy import DateTime, String
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.models.invitation import utcnow


class SystemSetting(Base):
    __tablename__ = "system_settings"

    setting_key: Mapped[str] = mapped_column(String(64), primary_key=True)
    setting_value: Mapped[str] = mapped_column(String(16), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=utcnow, onupdate=utcnow
    )
