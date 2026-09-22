"""管理员接口的请求模型."""
from pydantic import BaseModel, Field


class AdminUserUpdateRequest(BaseModel):
    """用户管理 PATCH:改角色与/或启停;两字段均可选,按组合结果判定最后管理员保护."""

    role: str | None = Field(default=None, pattern="^(admin|user)$")
    is_active: bool | None = None


class InvitationCreateRequest(BaseModel):
    """邀请创建:仅备注可自定义,有效期走全局配置(invitation_expire_days)."""

    note: str | None = Field(default=None, max_length=200)


class AdminSettingsUpdateRequest(BaseModel):
    """注册开关设置:仅此一键,其余键由 pydantic 忽略."""

    registration_open: bool
