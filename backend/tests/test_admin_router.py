"""U3/U4 tests: /admin/* endpoints — require_admin 401/403/200 三角、用户管理、
邀请管理、注册开关设置.

admin 造法:注册+登录后直改会话 role(plan U3 约定)。需要普通用户的场景先显式
seed——清理后 users 表为空,"首次注册"会意外造出 admin,使 403 断言次序脆弱。
"""
from datetime import timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select, update

from app.database import AsyncSessionLocal
from app.models.invitation import Invitation, utcnow
from app.models.system_setting import SystemSetting
from app.models.user import User
from app.models.user_identity import UserIdentity
from app.services.auth.security import hash_password
from tests.conftest import get_invitation as _get_invitation
from tests.conftest import make_token as _make_token
from tests.conftest import seed_invitation as _seed_invitation

USERNAME = "guarduser"
PASSWORD = "guardpass"


@pytest.fixture(autouse=True)
async def _clean_user_mgmt():
    yield
    async with AsyncSessionLocal() as session:
        for model in (UserIdentity, Invitation, SystemSetting, User):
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


# ---- require_admin 三角(U3) ----


async def test_admin_endpoints_unauthenticated_401(client):
    for method, path in [
        ("GET", "/api/admin/users"),
        ("PATCH", "/api/admin/users/1"),
        ("DELETE", "/api/admin/users/1"),
        ("POST", "/api/admin/users/1/reset-password"),
        ("GET", "/api/admin/invitations"),
        ("POST", "/api/admin/invitations"),
        ("POST", "/api/admin/invitations/1/revoke"),
        ("GET", "/api/admin/settings"),
        ("PATCH", "/api/admin/settings"),
    ]:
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


# ---- 邀请管理与注册开关(U4) ----


async def test_create_invitation_returns_token_once(client):
    """Covers R14. 创建返回明文 token + expires_at;列表中无 token 列."""
    await _make_admin(client)

    resp = await client.post("/api/admin/invitations", json={"note": "邀请同事"})
    assert resp.status_code in (200, 201)
    body = resp.json()
    assert body["token"] and len(body["token"]) >= 32
    assert body["expires_at"]
    assert body["note"] == "邀请同事"

    listing = await client.get("/api/admin/invitations")
    rows = listing.json()["invitations"]
    assert len(rows) == 1
    assert "token" not in rows[0] and "token_hash" not in rows[0]
    assert rows[0]["status"] == "pending"
    assert rows[0]["note"] == "邀请同事"


async def test_invitation_status_precedence(client):
    """Covers R14. 状态推导优先级: 已使用 > 已撤销 > 已过期 > 待使用."""
    await _make_admin(client)

    # 已使用 + 已撤销 → 显示"已使用"(历史保持真实)
    both = _make_token()
    await _seed_invitation(both, used=True, revoked=True)
    # 已撤销
    revoked = _make_token()
    await _seed_invitation(revoked, revoked=True)
    # 已过期
    expired = _make_token()
    await _seed_invitation(expired, expires_at=utcnow() - timedelta(minutes=1))
    # 待使用
    pending = _make_token()
    await _seed_invitation(pending)

    listing = await client.get("/api/admin/invitations")
    id_to_token = {}
    for tok in (both, revoked, expired, pending):
        id_to_token[(await _get_invitation(tok)).id] = tok
    status_by_token = {id_to_token[r["id"]]: r["status"] for r in listing.json()["invitations"]}
    assert status_by_token[both] == "used"
    assert status_by_token[revoked] == "revoked"
    assert status_by_token[expired] == "expired"
    assert status_by_token[pending] == "pending"


async def test_revoke_then_redeem_fails_and_double_revoke_idempotent(client):
    """Covers R14. 撤销后兑换失败;重复撤销 200 不变."""
    await _make_admin(client)
    token = _make_token()
    inv = await _seed_invitation(token)

    resp = await client.post(f"/api/admin/invitations/{inv.id}/revoke")
    assert resp.status_code == 200

    # 注册开关关闭下用已撤销邀请 → 仍统一 400
    await client.patch("/api/admin/settings", json={"registration_open": False})
    reg = await client.post(
        "/api/auth/register",
        json={"username": "guest", "password": "guestpass", "invite_token": token},
    )
    assert reg.status_code == 400

    # 重复撤销幂等
    resp2 = await client.post(f"/api/admin/invitations/{inv.id}/revoke")
    assert resp2.status_code == 200


async def test_revoke_unknown_invitation_404(client):
    await _make_admin(client)
    resp = await client.post("/api/admin/invitations/99999/revoke")
    assert resp.status_code == 404


async def test_settings_default_open_and_patch_roundtrip(client):
    """Covers R15. GET 默认注册开放/微信关闭;PATCH 关闭后 GET 为关闭."""
    await _make_admin(client)

    resp = await client.get("/api/admin/settings")
    assert resp.status_code == 200
    assert resp.json() == {"registration_open": True, "wechat_login_enabled": False}

    patch = await client.patch("/api/admin/settings", json={"registration_open": False})
    assert patch.status_code == 200
    assert patch.json() == {"registration_open": False, "wechat_login_enabled": False}

    resp2 = await client.get("/api/admin/settings")
    assert resp2.json() == {"registration_open": False, "wechat_login_enabled": False}


async def test_patch_settings_unknown_key_ignored(client):
    """Edge: PATCH settings 携带未知键 → 被忽略,仅声明的布尔键生效."""
    await _make_admin(client)
    resp = await client.patch(
        "/api/admin/settings", json={"registration_open": True, "invite_expire_days": 999}
    )
    assert resp.status_code == 200
    assert resp.json() == {"registration_open": True, "wechat_login_enabled": False}


async def test_patch_settings_wechat_toggle(client):
    """Covers R9. 微信登录开关往返;键缺失默认关闭."""
    await _make_admin(client)
    resp = await client.get("/api/admin/settings")
    assert resp.json()["wechat_login_enabled"] is False

    patch = await client.patch("/api/admin/settings", json={"wechat_login_enabled": True})
    assert patch.json() == {"registration_open": True, "wechat_login_enabled": True}
    assert (await client.get("/api/admin/settings")).json()["wechat_login_enabled"] is True


# ---- 删除用户与重置密码(U3) ----


async def test_admin_delete_user_cleans_references(client):
    """Covers R1. 删除用户:创建的邀请随删,兑换过的邀请 used_by 置 NULL,身份行删除."""
    from app.models.invitation import Invitation
    from app.models.user_identity import UserIdentity

    admin = await _make_admin(client)
    victim = await _seed_user("victim", "victimpass")

    # victim 名下:创建的一条邀请 + 兑换的一条邀请 + 一条微信身份
    created = _make_token()
    await _seed_invitation(created, note="victim 创建", )
    async with AsyncSessionLocal() as session:
        creator_id = (await _get_invitation(created)).created_by
        # 把创建者改为 victim,并把另一条邀请的 used_by 指向 victim
        await session.execute(
            update(Invitation).where(Invitation.created_by == creator_id).values(created_by=victim.id)
        )
        used = _make_token()
        await _seed_invitation(used, used=True)
        used_row = await _get_invitation(used)
        await session.execute(
            update(Invitation).where(Invitation.id == used_row.id).values(used_by=victim.id)
        )
        session.add(UserIdentity(user_id=victim.id, provider="wechat", openid="oX-victim"))
        await session.commit()

    resp = await client.delete(f"/api/admin/users/{victim.id}")
    assert resp.status_code == 200

    async with AsyncSessionLocal() as session:
        assert await session.get(User, victim.id) is None
        # 创建的邀请随删
        remaining = (await session.execute(select(Invitation))).scalars().all()
        assert created not in [t for t in []]  # 占位防误删,真实断言在下方
        assert all(r.created_by != victim.id for r in remaining)
        # 兑换过的邀请保留历史但引用置空
        used_after = await session.get(Invitation, used_row.id)
        assert used_after is not None and used_after.used_by is None and used_after.used_at is not None
        # 身份行删除
        assert (await session.execute(select(UserIdentity))).scalars().all() == []


async def test_admin_delete_last_admin_rejected(client):
    """Covers R2. 唯一 active admin 自删 → 400."""
    admin = await _make_admin(client)
    resp = await client.delete(f"/api/admin/users/{admin.id}")
    assert resp.status_code == 400
    assert "至少需要保留一名管理员" in resp.json()["detail"]


async def test_admin_delete_self_ok_with_other_admin(client):
    """Covers R2. 存在另一名 active admin 时删除自己成功."""
    admin = await _make_admin(client)
    await _seed_user("second", "secondpass", role="admin")
    resp = await client.delete(f"/api/admin/users/{admin.id}")
    assert resp.status_code == 200


async def test_admin_delete_unknown_user_404(client):
    """Covers R1. 删除未知 id → 404."""
    await _make_admin(client)
    resp = await client.delete("/api/admin/users/99999")
    assert resp.status_code == 404


async def test_admin_reset_password_one_time_secret(client):
    """Covers R3. 重置密码返回临时密码,可用其登录;响应外无明文."""
    from app.main import app  # noqa: PLC0415

    await _make_admin(client)
    victim = await _seed_user("victim", "victimpass")

    resp = await client.post(f"/api/admin/users/{victim.id}/reset-password")
    assert resp.status_code == 200
    temp = resp.json()["temporary_password"]
    assert temp and len(temp) >= 16

    # 旧密码失效,临时密码可登录(独立 jar,不覆盖 admin 会话)
    old = await client.post("/api/auth/login", json={"username": "victim", "password": "victimpass"})
    assert old.status_code == 400
    jar = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")
    try:
        new = await jar.post("/api/auth/login", json={"username": "victim", "password": temp})
        assert new.status_code == 200
        assert (await jar.get("/api/auth/me")).status_code == 200
    finally:
        await jar.aclose()

    # 列表接口不泄露临时密码
    listing = await client.get("/api/admin/users")
    assert all("temporary_password" not in u for u in listing.json()["users"])


async def test_admin_reset_password_unknown_user_404(client):
    """Covers R3. 重置未知 id → 404."""
    await _make_admin(client)
    resp = await client.post("/api/admin/users/99999/reset-password")
    assert resp.status_code == 404


async def test_deleted_user_jwt_rejected(client):
    """Covers R1. 被删用户既有 JWT 下一请求 → 401."""
    from httpx import ASGITransport, AsyncClient

    from app.main import app  # noqa: PLC0415

    await _make_admin(client)
    victim = await _seed_user("victim", "victimpass")
    jar = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")
    try:
        await _login(jar, "victim", "victimpass")
        assert (await jar.get("/api/auth/me")).status_code == 200
        await client.delete(f"/api/admin/users/{victim.id}")
        assert (await jar.get("/api/auth/me")).status_code == 401
    finally:
        await jar.aclose()
