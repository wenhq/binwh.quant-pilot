"""微信扫码登录端点(docs/plans/2026-09-22-001 R9-R13).

登录与绑定共用 qrconnect 回调:state Cookie 编码意图(login|bind),回调时拆开分派——
code 只能经微信顶层重定向送达,POST 直传无法承接扫码回调,故绑定走回调 intent 而非独立 POST。
"""
import logging

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from app.config import settings
from app.core.dependencies import get_current_user
from app.database import AsyncSessionLocal
from app.models.system_setting import SystemSetting
from app.models.user import User
from app.models.user_identity import UserIdentity
from app.services.auth import wechat
from app.services.auth.config import (
    ACCESS_TOKEN_COOKIE,
    REFRESH_TOKEN_COOKIE,
    REGISTRATION_OPEN_KEY,
    WECHAT_ENABLED_KEY,
    registration_open_value,
    set_auth_cookie,
    wechat_enabled_value,
)
from app.services.auth.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    verify_password,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth/wechat", tags=["wechat"])


def _result_redirect(status: str) -> RedirectResponse:
    """回调只能拿到 query,hash 由后端拼接回前端路由(见 plan KTD5);state Cookie 用后即清."""
    response = RedirectResponse(
        f"{settings.wechat_callback_base_url}/#/wechat-result?status={status}",
        status_code=302,
    )
    response.delete_cookie(wechat.WECHAT_STATE_COOKIE)
    return response


def _issue_session_cookies(response: Response, user: User) -> None:
    set_auth_cookie(response, ACCESS_TOKEN_COOKIE, create_access_token(user.username),
                    settings.access_token_expire_minutes * 60)
    set_auth_cookie(response, REFRESH_TOKEN_COOKIE, create_refresh_token(user.username),
                    settings.refresh_token_expire_days * 86400)


async def _user_via_access_or_refresh(request: Request) -> User | None:
    """绑定场景的会话恢复:access 过期时用 refresh Cookie 静默续期一次(扫码常超 access 15 分钟)."""
    try:
        return await get_current_user(request)
    except HTTPException:
        pass
    refresh_token = request.cookies.get(REFRESH_TOKEN_COOKIE)
    if not refresh_token:
        return None
    try:
        payload = decode_token(refresh_token)
        username = payload.get("sub")
        if username is None:
            return None
    except ValueError:
        return None
    async with AsyncSessionLocal() as session:
        user = (
            await session.execute(select(User).where(User.username == username))
        ).scalar_one_or_none()
        if not user or not user.is_active:
            return None
        return user


@router.get("/login-url")
async def get_login_url(response: Response, intent: str = "login"):
    """返回 qrconnect 授权 URL;state 写 httpOnly Lax Cookie(TTL 10 分钟)作 CSRF 防线."""
    if intent not in ("login", "bind"):
        raise HTTPException(status_code=422, detail="intent 必须是 login 或 bind")
    async with AsyncSessionLocal() as session:
        if not (wechat_enabled_value(
            await session.get(SystemSetting, WECHAT_ENABLED_KEY)
        ) and wechat.is_configured()):
            raise HTTPException(status_code=403, detail="微信登录未开启或凭据未配置")
    state = wechat.new_state()
    set_auth_cookie(
        response, wechat.WECHAT_STATE_COOKIE,
        wechat.pack_state_cookie(state, intent), wechat.STATE_TTL_SECONDS,
    )
    return {"url": wechat.build_login_url(state)}


@router.get("/callback")
async def wechat_callback(request: Request):
    """微信顶层重定向落点:校验 state → 换身份 → 登录/绑定/拒绝 → 302 回前端结果页."""
    code = request.query_params.get("code")
    state_query = request.query_params.get("state")
    cookie = request.cookies.get(wechat.WECHAT_STATE_COOKIE)
    if not code or not cookie:
        return _result_redirect("error")
    cookie_state, intent = wechat.unpack_state_cookie(cookie)
    if not state_query or state_query != cookie_state:
        return _result_redirect("error")

    async with AsyncSessionLocal() as session:
        if not (wechat_enabled_value(
            await session.get(SystemSetting, WECHAT_ENABLED_KEY)
        ) and wechat.is_configured()):
            return _result_redirect("closed")
        try:
            token = await wechat.exchange_code(code)
            userinfo = await wechat.fetch_userinfo(token["access_token"], token["openid"])
        except wechat.WechatError as exc:
            logger.warning("微信接口调用失败: errcode=%s errmsg=%s", exc.errcode, exc.errmsg)
            return _result_redirect("error")
        openid = token["openid"]
        identity = await wechat.find_identity(session, openid)

        try:
            if intent == "bind":
                current_user = await _user_via_access_or_refresh(request)
                if current_user is None:
                    return _result_redirect("session_expired")
                if identity is not None:
                    return _result_redirect("ok" if identity.user_id == current_user.id else "conflict")
                session.add(
                    UserIdentity(
                        user_id=current_user.id, provider="wechat",
                        openid=openid, nickname=userinfo.get("nickname"),
                    )
                )
                await session.commit()
                return _result_redirect("ok")

            # 登录意图:已绑定 → 登录;未绑定 → 遵循注册开关(plan KTD6)
            user: User | None = None
            created = False
            if identity is not None:
                user = await session.get(User, identity.user_id)
            elif registration_open_value(
                await session.get(SystemSetting, REGISTRATION_OPEN_KEY)
            ):
                user = await wechat.create_wechat_user(session, openid, userinfo.get("nickname"))
                created = True
            if user is None:
                return _result_redirect("closed")  # 未绑定且注册关闭
            if not user.is_active:
                return _result_redirect("error")

            response = _result_redirect("created" if created else "ok")
            _issue_session_cookies(response, user)
            await session.commit()
            return response
        except IntegrityError:
            # 并发首登/绑定撞 (provider, openid) 或 wx_ 用户名唯一索引:归一为可重试的错误页
            await session.rollback()
            return _result_redirect("error")


@router.delete("/unbind")
async def unbind_wechat(request: Request, current_user: User = Depends(get_current_user)):
    """解绑当前账号的微信身份;须验证登录密码(微信建号用户的密码为随机不可知值,验证不过即阻止解绑,
    防止失去唯一登录方式后锁死;忘记密码请联系管理员重置)."""
    body = await request.json() if request.headers.get("content-length", "0") not in ("", "0") else {}
    password = (body or {}).get("password", "")
    if not password or not verify_password(password, current_user.hashed_password):
        raise HTTPException(status_code=400, detail="密码验证失败,无法解绑")
    async with AsyncSessionLocal() as session:
        result = await session.execute(
            delete(UserIdentity).where(
                UserIdentity.user_id == current_user.id, UserIdentity.provider == "wechat"
            )
        )
        if result.rowcount == 0:
            raise HTTPException(status_code=404, detail="当前账号未绑定微信")
        await session.commit()
        return {"ok": True}


@router.get("/bind-status")
async def bind_status(current_user: User = Depends(get_current_user)):
    """当前账号的微信绑定状态(个人设置页展示)."""
    async with AsyncSessionLocal() as session:
        identity = (
            await session.execute(
                select(UserIdentity).where(
                    UserIdentity.user_id == current_user.id, UserIdentity.provider == "wechat"
                )
            )
        ).scalar_one_or_none()
        return {
            "bound": identity is not None,
            "wechat_nickname": identity.nickname if identity else None,
        }
