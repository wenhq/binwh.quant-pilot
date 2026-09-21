from pydantic import BaseModel, EmailStr, Field


class LoginRequest(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=6, max_length=128)


class RegisterRequest(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=6, max_length=128)
    # 邀请链接中的明文 token;注册开关关闭时凭有效邀请仍可注册
    invite_token: str | None = Field(default=None, max_length=128)


class ChangePasswordRequest(BaseModel):
    old_password: str = Field(min_length=6, max_length=128)
    new_password: str = Field(min_length=6, max_length=128)


class ProfileUpdateRequest(BaseModel):
    """自助资料:两字段均可选;email 传 null 表示清除."""

    email: EmailStr | None = None
    nickname: str | None = Field(default=None, max_length=64)


class UserResponse(BaseModel):
    id: int
    username: str
    is_active: bool
