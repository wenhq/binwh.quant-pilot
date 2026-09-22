"""微信扫码登录服务(开放平台网站应用 qrconnect 流程).

设计要点(docs/plans/2026-09-22-001 KTD3-KTD7):
- state 存 httpOnly SameSite=Lax Cookie(TTL 10 分钟)作 CSRF 防线,值编码登录/绑定意图
- code 换 token 与 userinfo 全程服务端完成,微信 token 绝不回传前端/日志
- 身份落 user_identities 表,(provider, openid) 唯一;首登建号遵循注册开关
- 凭据未配置或开关关闭时功能不可用(测试号可联调,openid 与生产不互通)
"""
import logging
import secrets
from urllib.parse import quote

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.user import User
from app.models.user_identity import UserIdentity
from app.services.auth.security import hash_password

logger = logging.getLogger(__name__)

WECHAT_STATE_COOKIE = "wechat_state"
STATE_TTL_SECONDS = 600  # 微信 code 有效期 10 分钟,state 同寿命
QRCONNECT_URL = "https://open.weixin.qq.com/connect/qrconnect"

OPENID_PREFIX_MAX = 12


class WechatError(Exception):
    """微信接口调用失败(网络错误或 errcode 非零)."""

    def __init__(self, errcode: int | None, errmsg: str):
        self.errcode = errcode
        self.errmsg = errmsg
        super().__init__(f"wechat error {errcode}: {errmsg}")


def is_configured() -> bool:
    """凭据三项齐备才可用(开关另查 system_settings)."""
    return bool(
        settings.wechat_open_app_id
        and settings.wechat_open_secret
        and settings.wechat_callback_base_url
    )


def new_state() -> str:
    return secrets.token_urlsafe(24)


def pack_state_cookie(state: str, intent: str) -> str:
    """state Cookie 值:state|intent(login|bind),回调时拆开分派."""
    return f"{state}|{intent}"


def unpack_state_cookie(value: str) -> tuple[str, str]:
    state, _, intent = value.partition("|")
    return state, (intent or "login")


def build_login_url(state: str) -> str:
    """qrconnect 授权页 URL;redirect_uri 必须与开放平台后台'授权回调域'主机一致."""
    redirect_uri = quote(
        f"{settings.wechat_callback_base_url}/api/auth/wechat/callback", safe=""
    )
    return (
        f"{QRCONNECT_URL}?appid={settings.wechat_open_app_id}"
        f"&redirect_uri={redirect_uri}&response_type=code"
        f"&scope=snsapi_login&state={state}#wechat_redirect"
    )


def _http() -> httpx.AsyncClient:
    """独立工厂便于测试注入 MockTransport."""
    return httpx.AsyncClient(timeout=10)


async def exchange_code(code: str) -> dict:
    """code 换 access_token/openid(官方 sns/oauth2/access_token);网络/非 JSON/errcode 一律抛 WechatError."""
    try:
        async with _http() as client:
            resp = await client.get(
                "https://api.weixin.qq.com/sns/oauth2/access_token",
                params={
                    "appid": settings.wechat_open_app_id,
                    "secret": settings.wechat_open_secret,
                    "code": code,
                    "grant_type": "authorization_code",
                },
            )
        data = resp.json()
    except (httpx.HTTPError, ValueError) as exc:  # 网络错误 / 非 JSON 响应
        raise WechatError(None, f"request failed: {exc}") from exc
    if resp.status_code != 200 or data.get("errcode"):
        raise WechatError(data.get("errcode"), data.get("errmsg", "exchange failed"))
    return data  # access_token / openid / unionid(绑定开放平台后才有)


async def fetch_userinfo(access_token: str, openid: str) -> dict:
    """拉取扫码用户信息(nickname 等);网络/非 JSON/errcode 一律抛 WechatError."""
    try:
        async with _http() as client:
            resp = await client.get(
                "https://api.weixin.qq.com/sns/userinfo",
                params={"access_token": access_token, "openid": openid},
            )
        data = resp.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise WechatError(None, f"request failed: {exc}") from exc
    if resp.status_code != 200 or data.get("errcode"):
        raise WechatError(data.get("errcode"), data.get("errmsg", "userinfo failed"))
    return data


async def find_identity(session: AsyncSession, openid: str) -> UserIdentity | None:
    return (
        await session.execute(
            select(UserIdentity).where(
                UserIdentity.provider == "wechat", UserIdentity.openid == openid
            )
        )
    ).scalar_one_or_none()


async def create_wechat_user(session: AsyncSession, openid: str, nickname: str | None) -> User:
    """微信首登自动建号:wx_ 前缀用户名、随机不可登录密码哈希(登录走扫码,不依赖密码)."""
    base = f"wx_{openid[:OPENID_PREFIX_MAX]}"
    username = base
    while (
        await session.execute(select(User).where(User.username == username))
    ).scalar_one_or_none() is not None:
        username = f"{base}_{secrets.token_hex(2)}"
    user = User(
        username=username,
        hashed_password=hash_password(secrets.token_urlsafe(24)),
        role="user",
        is_active=True,
    )
    session.add(user)
    await session.flush()
    session.add(
        UserIdentity(user_id=user.id, provider="wechat", openid=openid, nickname=nickname)
    )
    return user
