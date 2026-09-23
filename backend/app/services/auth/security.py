from datetime import UTC, datetime

import jwt
from pwdlib import PasswordHash
from pwdlib.hashers.bcrypt import BcryptHasher

from app.config import settings

# pwdlib + BcryptHasher: 2026-09-23 替换休眠的 passlib(TD-03), 解除 bcrypt<4.1 钉版;
# 既有 $2b$ 哈希可直接验证, 格式不变(AC-01 兼容)。
_password_hasher = PasswordHash((BcryptHasher(),))


def hash_password(password: str) -> str:
    return _password_hasher.hash(password)


def verify_password(plain: str, hashed: str) -> bool:
    return _password_hasher.verify(plain, hashed)


def _encode(payload: dict) -> str:
    return jwt.encode(payload, settings.jwt_secret_key, algorithm=settings.jwt_algorithm)


def create_access_token(username: str) -> str:
    expire = datetime.now(UTC).timestamp() + settings.access_token_expire_minutes * 60
    return _encode({"sub": username, "exp": expire, "typ": "access"})


def create_refresh_token(username: str) -> str:
    expire = datetime.now(UTC).timestamp() + settings.refresh_token_expire_days * 86400
    return _encode({"sub": username, "exp": expire, "typ": "refresh"})


def decode_token(token: str, expected_typ: str = "access") -> dict:
    """解码并校验 JWT; 强制 token 类型(TD-02 修复: access/refresh 不再互换).

    过期/签名错误/类型不符统一抛 ValueError, 由调用方映射 401。
    """
    try:
        payload = jwt.decode(
            token, settings.jwt_secret_key, algorithms=[settings.jwt_algorithm]
        )
    except jwt.PyJWTError as exc:
        raise ValueError(str(exc)) from exc
    if payload.get("typ") != expected_typ:
        raise ValueError(f"token type mismatch: expected {expected_typ}")
    return payload
