"""U4 tests: 微信扫码登录——login-url/callback/bind/unbind + 开关与凭据.

微信 sns API 用 httpx MockTransport 打桩(不触外网);测试号 openid 与生产不互通的
现实由"身份绑定关系在库、凭据可热配"承接,不在测试层模拟。
"""
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from sqlalchemy import delete, select

from app.database import AsyncSessionLocal
from app.models.invitation import Invitation
from app.models.system_setting import SystemSetting
from app.models.user import User
from app.models.user_identity import UserIdentity
from app.services.auth import wechat as wechat_module
from app.services.auth.security import hash_password

APPID = "wx-test-appid"
SECRET = "test-secret"
BASE = "http://testserver"
OPENID = "oX-openid-abc123"


@pytest.fixture(autouse=True)
async def _clean_user_mgmt():
    yield
    async with AsyncSessionLocal() as session:
        for model in (UserIdentity, Invitation, SystemSetting, User):
            await session.execute(delete(model))
        await session.commit()


@pytest.fixture
def wechat_credentials(monkeypatch):
    """仅注入凭据(不动开关);与开关状态解耦,便于分别测试 403 的两种成因."""
    monkeypatch.setattr(wechat_module.settings, "wechat_open_app_id", APPID)
    monkeypatch.setattr(wechat_module.settings, "wechat_open_secret", SECRET)
    monkeypatch.setattr(wechat_module.settings, "wechat_callback_base_url", BASE)


async def _enable_wechat():
    async with AsyncSessionLocal() as session:
        row = await session.get(SystemSetting, "wechat_login_enabled")
        if row:
            row.setting_value = "true"
        else:
            session.add(SystemSetting(setting_key="wechat_login_enabled", setting_value="true"))
        await session.commit()


async def _enable_registration(open_):
    async with AsyncSessionLocal() as session:
        row = await session.get(SystemSetting, "registration_open")
        if row:
            row.setting_value = "true" if open_ else "false"
        else:
            session.add(SystemSetting(setting_key="registration_open", setting_value="true" if open_ else "false"))
        await session.commit()


def _stub_wechat(monkeypatch, *, openid=OPENID, nickname="微信用户", fail=False):
    """打桩 access_token / userinfo 两个端点;fail=True 时 access_token 返回 errcode."""

    def handler(request: httpx.Request) -> httpx.Response:
        if fail and request.url.path == "/sns/oauth2/access_token":
            return httpx.Response(200, json={"errcode": 40029, "errmsg": "invalid code"})
        if request.url.path == "/sns/oauth2/access_token":
            return httpx.Response(200, json={
                "access_token": "wx-at", "expires_in": 7200,
                "refresh_token": "wx-rt", "openid": openid, "scope": "snsapi_login",
            })
        return httpx.Response(200, json={"openid": openid, "nickname": nickname, "headimgurl": ""})

    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        wechat_module, "_http", lambda: httpx.AsyncClient(transport=transport, timeout=10)
    )


async def _prepare_callback(client, monkeypatch, *, intent="login", openid=OPENID, fail=False):
    """开启开关 + 打桩 + 取授权 URL,返回相对路径的回调 URL(与 login-url 同 cookie 域)."""
    await _enable_wechat()
    _stub_wechat(monkeypatch, openid=openid, fail=fail)

    login_url_resp = await client.get("/api/auth/wechat/login-url", params={"intent": intent})
    state = parse_qs(urlparse(login_url_resp.json()["url"]).query)["state"][0]
    return f"/api/auth/wechat/callback?code=codedemo123&state={state}"


async def _make_admin(client, username="owner", password="ownerpass"):
    await client.post("/api/auth/register", json={"username": username, "password": password})
    login = await client.post("/api/auth/login", json={"username": username, "password": password})
    assert login.status_code == 200
    async with AsyncSessionLocal() as session:
        user = (await session.execute(select(User).where(User.username == username))).scalar_one()
        user.role = "admin"
        await session.commit()
        await session.refresh(user)
        return user


# ---- login-url ----


async def test_login_url_unconfigured_then_disabled_403(client, wechat_credentials):
    """Covers R9. 凭据缺失 → 403;凭据全但开关关闭 → 403."""
    resp = await client.get("/api/auth/wechat/login-url")
    assert resp.status_code == 403  # 无凭据

    resp = await client.get("/api/auth/wechat/login-url")
    assert resp.status_code == 403  # 有凭据(credential fixture)但开关仍关


async def test_login_url_ok_sets_state_cookie(client, wechat_credentials):
    """Covers R10. 开关开+凭据全 → 200 返回 qrconnect URL 且 Set-Cookie state."""
    await _enable_wechat()

    resp = await client.get("/api/auth/wechat/login-url")
    assert resp.status_code == 200
    url = resp.json()["url"]
    assert url.startswith("https://open.weixin.qq.com/connect/qrconnect")
    assert f"appid={APPID}" in url and "state=" in url
    assert "wechat_state" in resp.cookies


# ---- callback ----


async def test_callback_state_mismatch_redirects_error(client, wechat_credentials, monkeypatch):
    """Covers R11. state 缺失/不匹配 → 302 error(防 CSRF)."""
    url = await _prepare_callback(client, monkeypatch)
    resp = await client.get(url.replace("state=", "state=wrong"), follow_redirects=False)
    assert resp.status_code == 302
    assert "status=error" in resp.headers["location"]


async def test_callback_bound_identity_logs_in(client, wechat_credentials, monkeypatch):
    """Covers R11. 已绑定身份 + 有效 code → 302 ok 且双 JWT 会话可用."""
    await _enable_wechat()
    await _enable_registration(True)
    async with AsyncSessionLocal() as session:
        user = User(username="wxuser", hashed_password=hash_password("anypass1"))
        session.add(user)
        await session.commit()
        await session.refresh(user)
        session.add(UserIdentity(user_id=user.id, provider="wechat", openid=OPENID))
        await session.commit()

    url = await _prepare_callback(client, monkeypatch)
    resp = await client.get(url, follow_redirects=False)
    assert resp.status_code == 302
    assert "status=ok" in resp.headers["location"]
    assert "access_token" in resp.cookies

    me = await client.get("/api/auth/me")
    assert me.status_code == 200
    assert me.json()["username"] == "wxuser"


async def test_callback_unbound_open_creates_user(client, wechat_credentials, monkeypatch):
    """Covers R12. 未绑定 + 注册开放 → 302 created,自动建号(wx_ 前缀)并绑定."""
    await _enable_wechat()
    await _enable_registration(True)

    url = await _prepare_callback(client, monkeypatch)
    resp = await client.get(url, follow_redirects=False)
    assert resp.status_code == 302
    assert "status=created" in resp.headers["location"]

    async with AsyncSessionLocal() as session:
        ident = (
            await session.execute(select(UserIdentity).where(UserIdentity.openid == OPENID))
        ).scalar_one()
        user = await session.get(User, ident.user_id)
        assert user.username.startswith("wx_")
        assert user.role == "user"


async def test_callback_unbound_closed_rejects(client, wechat_credentials, monkeypatch):
    """Covers R12. 未绑定 + 注册关闭 → 302 closed,不建号."""
    await _enable_wechat()
    await _enable_registration(False)

    url = await _prepare_callback(client, monkeypatch)
    resp = await client.get(url, follow_redirects=False)
    assert resp.status_code == 302
    assert "status=closed" in resp.headers["location"]

    async with AsyncSessionLocal() as session:
        assert (await session.execute(select(User))).scalars().all() == []


async def test_callback_wechat_api_failure_redirects_error(client, wechat_credentials, monkeypatch):
    """Edge: 微信接口返回 errcode → 302 error,不落库."""
    await _enable_wechat()
    await _enable_registration(True)

    url = await _prepare_callback(client, monkeypatch, fail=True)
    resp = await client.get(url, follow_redirects=False)
    assert resp.status_code == 302
    assert "status=error" in resp.headers["location"]

    async with AsyncSessionLocal() as session:
        assert (await session.execute(select(User))).scalars().all() == []


# ---- bind / unbind ----


async def test_callback_bind_intent_binds_to_current_user(client, wechat_credentials, monkeypatch):
    """Covers R13. 已登录 + intent=bind → 扫码后绑定到当前账号;重复绑定幂等;解绑 404."""
    await _make_admin(client)
    await _enable_wechat()

    url = await _prepare_callback(client, monkeypatch, intent="bind")
    resp = await client.get(url, follow_redirects=False)
    assert resp.status_code == 302
    assert "status=ok" in resp.headers["location"]

    status = await client.get("/api/auth/wechat/bind-status")
    assert status.json() == {"bound": True, "wechat_nickname": "微信用户"}

    # 二次绑定同一微信(自己)幂等 ok
    url2 = await _prepare_callback(client, monkeypatch, intent="bind")
    resp2 = await client.get(url2, follow_redirects=False)
    assert "status=ok" in resp2.headers["location"]

    # 解绑需密码验证;解绑后再解绑 → 404
    wrong = await client.request("DELETE", "/api/auth/wechat/unbind", json={"password": "wrongpass1"})
    assert wrong.status_code == 400
    ok = await client.request("DELETE", "/api/auth/wechat/unbind", json={"password": "ownerpass"})
    assert ok.status_code == 200
    again = await client.request("DELETE", "/api/auth/wechat/unbind", json={"password": "ownerpass"})
    assert again.status_code == 404
    assert (await client.get("/api/auth/wechat/bind-status")).json()["bound"] is False


async def test_callback_bind_conflict_redirects_conflict(client, wechat_credentials, monkeypatch):
    """Covers R13. 该微信已绑定其他账号 → 302 conflict."""
    await _enable_wechat()
    async with AsyncSessionLocal() as session:
        other = User(username="other", hashed_password=hash_password("whatever"))
        session.add(other)
        await session.commit()
        await session.refresh(other)
        session.add(UserIdentity(user_id=other.id, provider="wechat", openid=OPENID))
        await session.commit()

    await _make_admin(client)

    url = await _prepare_callback(client, monkeypatch, intent="bind")
    resp = await client.get(url, follow_redirects=False)
    assert "status=conflict" in resp.headers["location"]


async def test_bind_status_unbound(client):
    """Happy: 未绑定时 bind-status 返回 bound=false."""
    await client.post("/api/auth/register", json={"username": "owner", "password": "ownerpass"})
    await client.post("/api/auth/login", json={"username": "owner", "password": "ownerpass"})
    resp = await client.get("/api/auth/wechat/bind-status")
    assert resp.status_code == 200
    assert resp.json() == {"bound": False, "wechat_nickname": None}
