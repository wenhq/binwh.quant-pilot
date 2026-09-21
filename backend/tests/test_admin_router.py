"""U3/U4 tests: /admin/* endpoints — require_admin 401/403/200 三角、用户管理、
邀请管理、注册开关设置.

admin 造法:注册+登录后直改会话 role(plan U3 约定)。需要普通用户的场景先显式
seed——清理后 users 表为空,"首次注册"会意外造出 admin,使 403 断言次序脆弱。
"""
import hashlib
import secrets
from datetime import timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select

from app.database import AsyncSessionLocal
from app.models.invitation import Invitation, utcnow
from app.models.system_setting import SystemSetting
from app.models.user import User
from app.services.auth.security import hash_password

USERNAME = "guarduser"
PASSWORD = "guardpass"


@pytest.fixture(autouse=True)
async def _clean_user_mgmt():
    yield
    async with AsyncSessionLocal() as session:
        for model in (Invitation, SystemSetting, User):
            await session.execute(delete(model))
        await session.commit()


async def _seed_user(username=USERNAME, password=PASSWORD, *, role="user", is_active=True):
    async with AsyncSessionLocal() as session:
        user = User(
            username=username,
            hashed_password=hash_password(password),
            is_active=is_active,
            role=role,
        )
        session.add(user)
        await session.commit()
        await session.refresh(user)
        return user


async def _login(client, username=USERNAME, password=PASSWORD):
    resp = await client.post("/api/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200, f"login 失败: {resp.status_code} {resp.text}"


async def _make_admin(client, username=USERNAME, password=PASSWORD):
    """注册(可能已是首个用户而天然 admin)+登录+直改 role,cookie 留在 client jar."""
    await client.post("/api/auth/register", json={"username": username, "password": password})
    await _login(client, username, password)
    async with AsyncSessionLocal() as session:
        user = (await session.execute(select(User).where(User.username == username))).scalar_one()
        user.role = "admin"
        await session.commit()
        await session.refresh(user)
        return user


def _hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()


def _make_token():
    return secrets.token_urlsafe(32)


async def _seed_invitation(token, *, expires_at=None, used=False, revoked=False, note=None):
    async with AsyncSessionLocal() as session:
        creator = User(username=f"creator-{secrets.token_hex(4)}", hashed_password="x", role="admin")
        session.add(creator)
        await session.commit()
        await session.refresh(creator)

        inv = Invitation(
            token_hash=_hash_token(token),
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


async def _get_invitation(token):
    async with AsyncSessionLocal() as session:
        return (
            await session.execute(
                select(Invitation).where(Invitation.token_hash == _hash_token(token))
            )
        ).scalar_one_or_none()


# ---- require_admin 三角(U3) ----


async def test_admin_endpoints_unauthenticated_401(client):
    # U4 落地后在此补充 invitations / settings 端点的 401 断言
    for method, path in [("GET", "/api/admin/users"), ("PATCH", "/api/admin/users/1")]:
        resp = await client.request(method, path, json={})
        assert resp.status_code == 401, f"{method} {path} 应 401,得到 {resp.status_code}"


async def test_admin_endpoints_plain_user_403(client):
    await _seed_user()
    await _login(client)
    resp = await client.get("/api/admin/users")
    assert resp.status_code == 403
    assert resp.json()["detail"] == "需要管理员权限"


async def test_admin_users_admin_ok(client):
    await _make_admin(client)
    resp = await client.get("/api/admin/users")
    assert resp.status_code == 200


# ---- 用户列表与修改(U3) ----


async def test_admin_users_list_fields(client):
    admin = await _make_admin(client)
    plain = await _seed_user("plainuser", "plainpass")

    resp = await client.get("/api/admin/users")
    assert resp.status_code == 200
    rows = {u["username"]: u for u in resp.json()["users"]}
    assert set(rows) == {USERNAME, "plainuser"}
    row = rows["plainuser"]
    assert set(row) == {"id", "username", "role", "is_active", "created_at"}
    assert row["role"] == "user" and row["is_active"] is True
    assert rows[USERNAME]["role"] == "admin"
    assert all("hashed_password" not in u for u in rows.values())


async def test_admin_patch_role(client):
    await _make_admin(client)
    plain = await _seed_user("plainuser", "plainpass")

    resp = await client.patch(f"/api/admin/users/{plain.id}", json={"role": "admin"})
    assert resp.status_code == 200
    assert resp.json()["role"] == "admin"

    async with AsyncSessionLocal() as session:
        refreshed = await session.get(User, plain.id)
        assert refreshed.role == "admin"


async def test_admin_patch_disable(client):
    await _make_admin(client)
    plain = await _seed_user("plainuser", "plainpass")

    resp = await client.patch(f"/api/admin/users/{plain.id}", json={"is_active": False})
    assert resp.status_code == 200
    assert resp.json()["is_active"] is False


async def test_disabled_user_next_request_401(client):
    """Covers R5. 停用即时生效:被停用用户下一个请求 401."""
    from app.main import app  # noqa: PLC0415  与 conftest 一致的晚导入

    await _make_admin(client)
    plain_user = await _seed_user("plainuser", "plainpass")

    # plainuser 登录(cookie 入 jar)后被管理员停用
    jar = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")
    try:
        await _login(jar, "plainuser", "plainpass")
        assert (await jar.get("/api/auth/me")).status_code == 200
        await client.patch(f"/api/admin/users/{plain_user.id}", json={"is_active": False})
        resp = await jar.get("/api/auth/me")
        assert resp.status_code == 401
        assert "用户无效" in resp.json()["detail"]
    finally:
        await jar.aclose()


async def test_disabled_user_login_rejected_403(client):
    """Covers R5. 禁用用户登录 → 403 账号已被禁用(与 400 凭证错误区分)."""
    await _make_admin(client)
    await _seed_user("plainuser", "plainpass", is_active=False)

    resp = await client.post(
        "/api/auth/login", json={"username": "plainuser", "password": "plainpass"}
    )
    assert resp.status_code == 403
    assert "账号已被禁用" in resp.json()["detail"]


async def test_last_admin_self_demote_rejected(client):
    """Covers R13. 唯一 active admin 自我降级 → 400."""
    admin = await _make_admin(client)
    resp = await client.patch(f"/api/admin/users/{admin.id}", json={"role": "user"})
    assert resp.status_code == 400
    assert "至少需要保留一名管理员" in resp.json()["detail"]


async def test_last_admin_self_disable_rejected(client):
    """Covers R13. 唯一 active admin 自我停用 → 400."""
    admin = await _make_admin(client)
    resp = await client.patch(f"/api/admin/users/{admin.id}", json={"is_active": False})
    assert resp.status_code == 400


async def test_last_admin_combined_patch_rejected(client):
    """Covers R13. 组合修补 {role, is_active} 同样触发保护(按组合结果判定)."""
    admin = await _make_admin(client)
    resp = await client.patch(
        f"/api/admin/users/{admin.id}", json={"role": "user", "is_active": False}
    )
    assert resp.status_code == 400


async def test_self_demote_ok_with_other_admin(client):
    """Covers R13. 存在另一名 active admin 时自我降级成功."""
    admin = await _make_admin(client)
    await _seed_user("second", "secondpass", role="admin")

    resp = await client.patch(f"/api/admin/users/{admin.id}", json={"role": "user"})
    assert resp.status_code == 200
    assert resp.json()["role"] == "user"


async def test_admin_patch_unknown_user_404(client):
    await _make_admin(client)
    resp = await client.patch("/api/admin/users/99999", json={"is_active": False})
    assert resp.status_code == 404


async def test_admin_patch_empty_body_unchanged(client):
    await _make_admin(client)
    plain = await _seed_user("plainuser", "plainpass")

    resp = await client.patch(f"/api/admin/users/{plain.id}", json={})
    assert resp.status_code == 200
    assert resp.json()["role"] == "user" and resp.json()["is_active"] is True


async def test_me_returns_role(client):
    """Covers R4. /auth/me 返回 role."""
    await _make_admin(client)
    resp = await client.get("/api/auth/me")
    assert resp.status_code == 200
    assert resp.json()["role"] == "admin"
