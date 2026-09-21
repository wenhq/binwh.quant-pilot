from pydantic import BaseModel, Field


class LoginRequest(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=6, max_length=128)


class RegisterRequest(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=6, max_length=128)
    # 邀请链接中的明文 token;注册开关关闭时凭有效邀请仍可注册
    invite_token: str | None = Field(default=None, max_length=128)


class UserResponse(BaseModel):
    id: int
    username: str
    is_active: bool
