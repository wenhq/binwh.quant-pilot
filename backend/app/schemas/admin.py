"""管理员接口的请求模型."""
from pydantic import BaseModel, Field


class AdminUserUpdateRequest(BaseModel):
    """用户管理 PATCH:改角色与/或启停;两字段均可选,按组合结果判定最后管理员保护."""

    role: str | None = Field(default=None, pattern="^(admin|user)$")
    is_active: bool | None = None
