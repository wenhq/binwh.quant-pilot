from fastapi import Depends, HTTPException, Request, status

from app.models.user import User
from app.services.auth.config import ACCESS_TOKEN_COOKIE
from app.services.auth.security import decode_token
from sqlalchemy import select

from app.database import AsyncSessionLocal


async def get_current_user(request: Request) -> User:
    token = request.cookies.get(ACCESS_TOKEN_COOKIE)
    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="未认证")
    try:
        payload = decode_token(token, "access")  # TD-02: access/refresh 不再互换
        username = payload.get("sub")
        if username is None:
            raise ValueError("missing sub")
    except ValueError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="无效凭证") from None

    async with AsyncSessionLocal() as session:
        user = (
            await session.execute(select(User).where(User.username == username))
        ).scalar_one_or_none()
        if not user or not user.is_active:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="用户无效")
        return user


async def require_admin(current_user: User = Depends(get_current_user)) -> User:
    """角色存 DB:每请求随 get_current_user 重新判定,降级/停用即时生效."""
    if current_user.role != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="需要管理员权限")
    return current_user
