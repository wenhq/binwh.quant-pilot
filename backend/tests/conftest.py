"""Global test isolation — this file MUST set the DB env var before any `app.*` import.

backend/.env points DATABASE_URL at the production Aliyun RDS. Without the override
below, any test that touches app.database (auth router, get_current_user, ...) would
read or even WRITE production data. pydantic-settings gives environment variables
precedence over the .env file, so an unconditional os.environ assignment here —
executed during conftest import, which happens before test modules are collected —
binds app.config.Settings / app.database.engine to an in-memory SQLite database for
the whole pytest session.

SQLAlchemy (>=2.0) automatically picks StaticPool for a bare `sqlite+aiosqlite://`
URL, so all sessions share one single in-memory database.
"""
import os

# Force (not setdefault): a developer shell may already export a real DATABASE_URL.
os.environ["DATABASE_URL"] = "sqlite+aiosqlite://"

import pytest  # noqa: E402
from httpx import ASGITransport, AsyncClient  # noqa: E402

from app.database import Base, engine  # noqa: E402

_tables_created = False


@pytest.fixture
async def _app_db_tables():
    """Create all app tables on the shared in-memory engine, once per session.

    Function-scoped (not session-scoped) on purpose: a session-scoped async fixture
    would need a session-scoped event loop, and keeping it lazy means test modules
    that never touch the app database stay completely unaffected.
    """
    global _tables_created
    if not _tables_created:
        from app import models  # noqa: F401  # register all models on Base.metadata

        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        _tables_created = True


@pytest.fixture
async def client(_app_db_tables):
    """HTTP client against the FastAPI app (tables guaranteed to exist)."""
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


# Imported late so that the env-var assignment above always runs first.
from app.main import app  # noqa: E402, F401

# ---- 用户管理测试共享助手(供 auth/admin 两个测试模块复用,避免手拷漂移) ----

import hashlib  # noqa: E402
import secrets  # noqa: E402
from datetime import timedelta  # noqa: E402

from sqlalchemy import select  # noqa: E402

from app.database import AsyncSessionLocal  # noqa: E402
from app.models.invitation import Invitation, utcnow  # noqa: E402
from app.models.user import User  # noqa: E402
from app.services.auth.security import hash_password  # noqa: E402


def make_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    """与生产实现一致的哈希方式: SHA-256 hex(见 services/auth/invitations.py)."""
    return hashlib.sha256(token.encode()).hexdigest()


async def seed_invitation(token, *, expires_at=None, used=False, revoked=False, note=None):
    """插入邀请记录(自建创建者用户),返回 Invitation 行.默认 1 天后过期."""
    async with AsyncSessionLocal() as session:
        creator = User(username=f"creator-{secrets.token_hex(4)}", hashed_password="x", role="admin")
        session.add(creator)
        await session.commit()
        await session.refresh(creator)

        inv = Invitation(
            token_hash=hash_token(token),
            note=note,
            created_by=creator.id,
            expires_at=expires_at or utcnow() + timedelta(days=1),
        )
        if used:
            inv.used_by = creator.id
            inv.used_at = utcnow()
        if revoked:
            inv.revoked_at = utcnow()
        session.add(inv)
        await session.commit()
        await session.refresh(inv)
        return inv


async def get_invitation(token):
    """按明文 token 查邀请行(测试断言用)."""
    async with AsyncSessionLocal() as session:
        return (
            await session.execute(
                select(Invitation).where(Invitation.token_hash == hash_token(token))
            )
        ).scalar_one_or_none()


async def seed_plain_user(username, password):
    """插入一名普通用户——清理 fixture 会清空 users 表,"首次注册"会意外造出 admin,
    需要普通用户的测试必须先显式 seed(plan U3 测试约定)."""
    async with AsyncSessionLocal() as session:
        user = User(username=username, hashed_password=hash_password(password), is_active=True)
        session.add(user)
        await session.commit()
        await session.refresh(user)
        return user
