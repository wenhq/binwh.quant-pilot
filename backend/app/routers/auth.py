from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.config import settings
from app.core.dependencies import get_current_user
from app.database import AsyncSessionLocal
from app.models.system_setting import SystemSetting
from app.models.user import User
from app.schemas.auth import LoginRequest, RegisterRequest
from app.services.auth.config import ACCESS_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE, REGISTRATION_OPEN_KEY, registration_open_value
from app.services.auth.invitations import redeem_invitation
from app.services.auth.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    verify_password,
)

router = APIRouter(prefix="/auth", tags=["auth"])


def _set_cookie(response: Response, key: str, value: str, max_age_seconds: int) -> None:
    response.set_cookie(
        key=key,
        value=value,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        max_age=max_age_seconds,
    )


@router.post("/register", status_code=status.HTTP_201_CREATED)
async def register(request: Request, response: Response, body: RegisterRequest):
    """注册:开关关闭时仅凭有效邀请可注册(判定顺序见 plan 2026-09-21-001 HTD).

    事务边界:用户名预检、邀请兑换、用户插入同一事务,任何一步失败整体回滚
    (预检在兑换之前——重名失败不消耗邀请)。
    """
    async with AsyncSessionLocal() as session:
        # 1) 注册开关(键缺失=开放);邀请路径不受开关限制
        if not body.invite_token:
            setting = await session.get(SystemSetting, REGISTRATION_OPEN_KEY)
            if not registration_open_value(setting):
                raise HTTPException(status_code=403, detail="注册已关闭,请使用邀请链接")

        # 2) 用户名唯一性预检(优先于兑换,失败不烧邀请)
        existing = (
            await session.execute(select(User).where(User.username == body.username))
        ).scalar_one_or_none()
        if existing:
            raise HTTPException(status_code=400, detail="用户名已存在")

        # 3) 角色:首个注册用户为 admin(全新部署引导);邀请注册一律 user
        if body.invite_token:
            role = "user"
        else:
            total = (await session.execute(select(func.count()).select_from(User))).scalar_one()
            role = "admin" if total == 0 else "user"

        user = User(
            username=body.username,
            hashed_password=hash_password(body.password),
            role=role,
            is_active=True,
        )
        session.add(user)
        try:
            await session.flush()  # 取 id,未提交;撞 users.username 唯一索引在此暴露
            # 4) 邀请兑换(与插入同一事务;失败回滚,不残留半注册状态)
            if body.invite_token:
                redeemed = await redeem_invitation(session, body.invite_token, user.id)
                if not redeemed:
                    await session.rollback()
                    raise HTTPException(status_code=400, detail="邀请链接无效或已过期")
            await session.commit()
        except IntegrityError:
            # 并发注册同名:预检 SELECT 是快照读,唯一索引是最终防线,此处归一为业务 400
            await session.rollback()
            raise HTTPException(status_code=400, detail="用户名已存在") from None
        await session.refresh(user)
        return {"id": user.id, "username": user.username}


@router.post("/login")
async def login(request: Request, response: Response, body: LoginRequest):
    async with AsyncSessionLocal() as session:
        user = (
            await session.execute(select(User).where(User.username == body.username))
        ).scalar_one_or_none()
        if not user or not verify_password(body.password, user.hashed_password):
            raise HTTPException(status_code=400, detail="用户名或密码错误")
        if not user.is_active:
            # 密码验证之后再拒:不向未持凭证者泄露账号停用状态
            raise HTTPException(status_code=403, detail="账号已被禁用")
        access = create_access_token(user.username)
        refresh = create_refresh_token(user.username)
        _set_cookie(response, ACCESS_TOKEN_COOKIE, access, settings.access_token_expire_minutes * 60)
        _set_cookie(response, REFRESH_TOKEN_COOKIE, refresh, settings.refresh_token_expire_days * 86400)
        return {"username": user.username}


@router.post("/refresh")
async def refresh(request: Request, response: Response):
    refresh_token = request.cookies.get(REFRESH_TOKEN_COOKIE)
    if not refresh_token:
        raise HTTPException(status_code=401, detail="缺少 refresh token")
    try:
        payload = decode_token(refresh_token)
        username = payload.get("sub")
    except ValueError:
        raise HTTPException(status_code=401, detail="无效的 refresh token") from None
    async with AsyncSessionLocal() as session:
        user = (
            await session.execute(select(User).where(User.username == username))
        ).scalar_one_or_none()
        if not user or not user.is_active:
            raise HTTPException(status_code=401, detail="用户无效")
        access = create_access_token(user.username)
        _set_cookie(response, ACCESS_TOKEN_COOKIE, access, settings.access_token_expire_minutes * 60)
        return {"ok": True}


@router.post("/logout")
async def logout(response: Response):
    response.delete_cookie(ACCESS_TOKEN_COOKIE)
    response.delete_cookie(REFRESH_TOKEN_COOKIE)
    return {"ok": True}


@router.get("/me")
async def me(current_user: User = Depends(get_current_user)):
    return {
        "id": current_user.id,
        "username": current_user.username,
        "is_active": current_user.is_active,
        "role": current_user.role,
    }
