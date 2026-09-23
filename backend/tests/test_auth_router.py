"""U2 tests: /auth/* endpoints + get_current_user dependency.

DB isolation comes from the global conftest: app.database binds to a shared
in-memory SQLite database, `client` guarantees the tables exist, and the autouse
cleanup below empties the user-management tables after every test so each case
starts clean.
"""
import pytest
from sqlalchemy import delete, select

from app.database import AsyncSessionLocal
from app.models.invitation import Invitation
from app.models.system_setting import SystemSetting
from app.models.user import User
from app.services.auth.security import hash_password
from tests.conftest import get_invitation as _get_invitation
from tests.conftest import hash_token as _hash_token
from tests.conftest import make_token as _make_token
from tests.conftest import seed_invitation as _seed_invitation


@pytest.fixture(autouse=True)
async def _clean_users():
    yield
    async with AsyncSessionLocal() as session:
        for model in (Invitation, SystemSetting, User):
            await session.execute(delete(model))
        await session.commit()


async def _seed_user(username="testuser", password="testpass", role="user"):
    async with AsyncSessionLocal() as session:
        user = User(username=username, hashed_password=hash_password(password), is_active=True, role=role)
        session.add(user)
        await session.commit()
        await session.refresh(user)
        return user


async def _login(client, username, password):
    resp = await client.post("/api/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200, f"login 失败: {resp.status_code} {resp.text}"


async def _get_user(username):
    async with AsyncSessionLocal() as session:
        return (
            await session.execute(select(User).where(User.username == username))
        ).scalar_one_or_none()


async def _set_registration_open(open_):
    async with AsyncSessionLocal() as session:
        value = "true" if open_ else "false"
        row = await session.get(SystemSetting, "registration_open")
        if row:
            row.setting_value = value
        else:
            session.add(SystemSetting(setting_key="registration_open", setting_value=value))
        await session.commit()


async def test_register_success(client):
    await _seed_user("existing")
    resp = await client.post("/api/auth/register", json={"username": "newuser", "password": "newpass"})
    assert resp.status_code == 201
    body = resp.json()
    assert body["username"] == "newuser"
    assert "id" in body


async def test_register_duplicate_username(client):
    await _seed_user("testuser")
    resp = await client.post("/api/auth/register", json={"username": "testuser", "password": "testpass"})
    assert resp.status_code == 400
    assert "用户名已存在" in resp.json()["detail"]


async def test_login_success(client):
    await _seed_user()
    resp = await client.post("/api/auth/login", json={"username": "testuser", "password": "testpass"})
    assert resp.status_code == 200
    assert "access_token" in resp.cookies
    assert "refresh_token" in resp.cookies


async def test_login_wrong_password(client):
    await _seed_user()
    resp = await client.post("/api/auth/login", json={"username": "testuser", "password": "wrongpass"})
    assert resp.status_code == 400


async def test_login_nonexistent_user(client):
    resp = await client.post("/api/auth/login", json={"username": "nobody", "password": "nopasswd"})
    assert resp.status_code == 400


async def test_me_with_valid_cookie(client):
    await _seed_user()
    login = await client.post("/api/auth/login", json={"username": "testuser", "password": "testpass"})
    cookies = login.cookies
    resp = await client.get("/api/auth/me", cookies=cookies)
    assert resp.status_code == 200
    assert resp.json()["username"] == "testuser"


async def test_me_without_cookie(client):
    resp = await client.get("/api/auth/me")
    assert resp.status_code == 401


async def test_refresh_success(client):
    await _seed_user()
    login = await client.post("/api/auth/login", json={"username": "testuser", "password": "testpass"})
    cookies = login.cookies
    resp = await client.post("/api/auth/refresh", cookies=cookies)
    assert resp.status_code == 200
    assert "access_token" in resp.cookies


async def test_refresh_without_cookie(client):
    resp = await client.post("/api/auth/refresh")
    assert resp.status_code == 401


async def test_logout(client):
    await _seed_user()
    login = await client.post("/api/auth/login", json={"username": "testuser", "password": "testpass"})
    assert login.status_code == 200
    resp = await client.post("/api/auth/logout")
    assert resp.status_code == 200
    # Logout only clears the client-side cookies (stateless JWTs cannot be revoked
    # server-side), so the browser-like flow is: jar emptied -> /me unauthenticated.
    assert "access_token" not in client.cookies
    assert "refresh_token" not in client.cookies
    me = await client.get("/api/auth/me")
    assert me.status_code == 401


# ---- 注册门控与邀请兑换(U2) ----


async def test_registration_status_public_defaults_open(client):
    """公开端点:键缺失(无记录) → 默认开放,且无需登录."""
    resp = await client.get("/api/auth/registration-status")
    assert resp.status_code == 200
    assert resp.json() == {"registration_open": True}


async def test_registration_status_reflects_closed(client):
    """公开端点:开关关闭 → false,登录页据此隐藏注册入口."""
    await _set_registration_open(False)
    resp = await client.get("/api/auth/registration-status")
    assert resp.status_code == 200
    assert resp.json() == {"registration_open": False}


async def test_registration_status_public_reopen(client):
    """公开端点:重新开放 → true(往返覆盖 upsert 两条路径)."""
    await _set_registration_open(False)
    await _set_registration_open(True)
    resp = await client.get("/api/auth/registration-status")
    assert resp.status_code == 200
    assert resp.json() == {"registration_open": True}


async def test_register_closed_rejected_without_token(client):
    """Covers R7. 注册开关关闭、无邀请 → 403."""
    await _seed_user("existing")
    await _set_registration_open(False)
    resp = await client.post("/api/auth/register", json={"username": "newuser", "password": "newpass"})
    assert resp.status_code == 403
    assert "注册已关闭" in resp.json()["detail"]


async def test_register_first_user_becomes_admin(client):
    """Covers R2. users 表为空时注册 → role=admin."""
    resp = await client.post("/api/auth/register", json={"username": "owner", "password": "ownerpass"})
    assert resp.status_code == 201
    user = await _get_user("owner")
    assert user.role == "admin"


async def test_register_open_creates_plain_user(client):
    """Happy: 开放状态下注册(非首用户) → role=user."""
    await _seed_user("existing")
    resp = await client.post("/api/auth/register", json={"username": "plain", "password": "plainpass"})
    assert resp.status_code == 201
    user = await _get_user("plain")
    assert user.role == "user"


async def test_register_with_valid_invitation_when_closed(client):
    """Covers R8. 开关关闭 + 有效邀请 → 201,邀请变已使用,新用户 role=user."""
    await _seed_user("existing")
    token = _make_token()
    await _seed_invitation(token)
    await _set_registration_open(False)

    resp = await client.post(
        "/api/auth/register",
        json={"username": "guest", "password": "guestpass", "invite_token": token},
    )
    assert resp.status_code == 201
    user = await _get_user("guest")
    assert user.role == "user"
    inv = await _get_invitation(token)
    assert inv.used_by == user.id and inv.used_at is not None


async def test_register_duplicate_username_does_not_consume_invitation(client):
    """Covers R10. 重名预检优先于兑换:400 用户名已存在,邀请仍待使用."""
    await _seed_user("dupuser")
    token = _make_token()
    await _seed_invitation(token)

    resp = await client.post(
        "/api/auth/register",
        json={"username": "dupuser", "password": "whatever", "invite_token": token},
    )
    assert resp.status_code == 400
    assert "用户名已存在" in resp.json()["detail"]
    inv = await _get_invitation(token)
    assert inv.used_by is None and inv.used_at is None


async def test_register_invalid_invitation_generic_error(client):
    """Edge: 过期/已用/已撤销/不存在的邀请 → 统一 400,不泄露具体原因."""
    from app.models.invitation import utcnow
    from datetime import timedelta

    await _seed_user("existing")
    expired = _make_token()
    await _seed_invitation(expired, expires_at=utcnow() - timedelta(minutes=1))
    used = _make_token()
    await _seed_invitation(used, used=True)
    revoked = _make_token()
    await _seed_invitation(revoked, revoked=True)

    for i, token in enumerate([expired, used, revoked, "totally-unknown-token"]):
        resp = await client.post(
            "/api/auth/register",
            json={"username": f"guest{i}", "password": "guestpass", "invite_token": token},
        )
        assert resp.status_code == 400, f"token#{i} 应统一 400"
        assert resp.json()["detail"] == "邀请链接无效或已过期"


async def test_register_role_field_ignored(client):
    """Edge: 请求体携带 role 字段 → 被忽略,落库 user(防提权)."""
    await _seed_user("existing")
    resp = await client.post(
        "/api/auth/register",
        json={"username": "escalator", "password": "esccalate", "role": "admin"},
    )
    assert resp.status_code == 201
    user = await _get_user("escalator")
    assert user.role == "user"


async def test_register_missing_setting_defaults_open(client):
    """Edge: system_settings 无记录(键缺失) → 视为开放.清理 fixture 已保证无记录."""
    await _seed_user("existing")
    resp = await client.post("/api/auth/register", json={"username": "openguest", "password": "openpass"})
    assert resp.status_code == 201


# ---- 自助改密码与资料(U2) ----


async def test_change_password_success_and_relogin(client):
    """Happy: 正确原密码改密 → 新密码可登录、旧密码不可."""
    from httpx import ASGITransport, AsyncClient

    from app.main import app  # noqa: PLC0415

    await _seed_user("pwuser", "oldpass1")
    jar = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")
    try:
        await _login(jar, "pwuser", "oldpass1")
        resp = await jar.post(
            "/api/auth/change-password",
            json={"old_password": "oldpass1", "new_password": "newpass1"},
        )
        assert resp.status_code == 200
    finally:
        await jar.aclose()

    ok = await client.post("/api/auth/login", json={"username": "pwuser", "password": "newpass1"})
    assert ok.status_code == 200
    old = await client.post("/api/auth/login", json={"username": "pwuser", "password": "oldpass1"})
    assert old.status_code == 400


async def test_change_password_wrong_old(client):
    """Edge: 原密码错误 → 400 原密码错误."""
    await _seed_user("pwuser", "oldpass1")
    login = await client.post("/api/auth/login", json={"username": "pwuser", "password": "oldpass1"})
    assert login.status_code == 200
    resp = await client.post(
        "/api/auth/change-password",
        json={"old_password": "wrongpass", "new_password": "newpass1"},
    )
    assert resp.status_code == 400
    assert "原密码错误" in resp.json()["detail"]


async def test_change_password_too_short_new(client):
    """Edge: 新密码过短 → 422."""
    await _seed_user("pwuser", "oldpass1")
    login = await client.post("/api/auth/login", json={"username": "pwuser", "password": "oldpass1"})
    assert login.status_code == 200
    resp = await client.post(
        "/api/auth/change-password",
        json={"old_password": "oldpass1", "new_password": "123"},
    )
    assert resp.status_code == 422


async def test_profile_update_and_read(client):
    """Happy: PATCH 资料 → GET /auth/me 回读一致."""
    await _seed_user("prof", "profpass")
    login = await client.post("/api/auth/login", json={"username": "prof", "password": "profpass"})
    assert login.status_code == 200

    resp = await client.patch(
        "/api/auth/profile", json={"email": "prof@example.com", "nickname": "小明"}
    )
    assert resp.status_code == 200
    assert resp.json() == {"username": "prof", "email": "prof@example.com", "nickname": "小明"}

    me = await client.get("/api/auth/me")
    assert me.json()["email"] == "prof@example.com"
    assert me.json()["nickname"] == "小明"


async def test_profile_email_taken_by_other(client):
    """Edge: email 被他人占用 → 400 邮箱已被使用."""
    await _seed_user("other", "otherpass", )
    async with AsyncSessionLocal() as session:
        row = await session.get(User, (await _get_user("other")).id)
        row.email = "taken@example.com"
        await session.commit()

    await _seed_user("me2", "mepass2")
    login = await client.post("/api/auth/login", json={"username": "me2", "password": "mepass2"})
    assert login.status_code == 200
    resp = await client.patch("/api/auth/profile", json={"email": "taken@example.com"})
    assert resp.status_code == 400
    assert "邮箱已被使用" in resp.json()["detail"]


async def test_profile_email_clear_then_reusable(client):
    """Edge: email 置 null 清除后,他人可使用同一邮箱."""
    await _seed_user("u1", "u1pass1")
    login = await client.post("/api/auth/login", json={"username": "u1", "password": "u1pass1"})
    assert login.status_code == 200
    assert (await client.patch("/api/auth/profile", json={"email": "x@example.com"})).status_code == 200
    assert (await client.patch("/api/auth/profile", json={"email": None})).status_code == 200

    await _seed_user("u2", "u2pass2")
    login2 = await client.post("/api/auth/login", json={"username": "u2", "password": "u2pass2"})
    assert login2.status_code == 200
    resp = await client.patch("/api/auth/profile", json={"email": "x@example.com"})
    assert resp.status_code == 200
    assert resp.json()["email"] == "x@example.com"


async def test_refresh_token_rejected_as_access_credential(client):
    """TD-02 回归: refresh token 不能当 access 凭证访问业务端点."""
    from app.services.auth.security import create_refresh_token

    await _seed_user()
    resp = await client.get(
        "/api/auth/me", cookies={"access_token": create_refresh_token("testuser")}
    )
    assert resp.status_code == 401


async def test_access_token_rejected_at_refresh_endpoint(client):
    """TD-02 回归: access token 不能当 refresh 凭证换取新会话."""
    from app.services.auth.security import create_access_token

    access = create_access_token("testuser")
    resp = await client.post(
        "/api/auth/refresh", cookies={"refresh_token": access}
    )
    assert resp.status_code == 401
