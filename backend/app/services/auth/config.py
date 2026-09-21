from app.config import settings
from app.models.system_setting import SystemSetting

ACCESS_TOKEN_COOKIE = "access_token"
REFRESH_TOKEN_COOKIE = "refresh_token"

# 注册开关的 system_settings 键;读取语义全局唯一(键缺失=开放),勿在他处内联复制
REGISTRATION_OPEN_KEY = "registration_open"


def registration_open_value(row: SystemSetting | None) -> bool:
    """注册开关取值:键缺失视为开放(免 seed);非 "true" 一律视为关闭."""
    return row is None or row.setting_value == "true"
