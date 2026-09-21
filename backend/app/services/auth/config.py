from fastapi import Response

from app.config import settings
from app.models.system_setting import SystemSetting

ACCESS_TOKEN_COOKIE = "access_token"
REFRESH_TOKEN_COOKIE = "refresh_token"

# 注册开关的 system_settings 键;读取语义全局唯一(键缺失=开放),勿在他处内联复制
REGISTRATION_OPEN_KEY = "registration_open"


def registration_open_value(row: SystemSetting | None) -> bool:
    """注册开关取值:键缺失视为开放(免 seed);非 "true" 一律视为关闭."""
    return row is None or row.setting_value == "true"


def set_auth_cookie(response: Response, key: str, value: str, max_age_seconds: int) -> None:
    """认证 Cookie 统一写出口(httponly + Lax + secure 走配置);auth 与 wechat 路由共用."""
    response.set_cookie(
        key=key,
        value=value,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        max_age=max_age_seconds,
    )
