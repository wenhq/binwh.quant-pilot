"""Router-level auth protection: /data, /indicators, /market_regime all require login.

App DB isolation comes from the global conftest (in-memory SQLite + `client`).
"""
import pytest
from sqlalchemy import delete

from app.database import AsyncSessionLocal
from app.models.user import User

USERNAME = "guarduser"
PASSWORD = "guardpass"


@pytest.fixture(autouse=True)
async def _clean_users():
    yield
    async with AsyncSessionLocal() as session:
        await session.execute(delete(User))
        await session.commit()


async def _register_and_login(client):
    resp = await client.post(
        "/api/auth/register", json={"username": USERNAME, "password": PASSWORD}
    )
    assert resp.status_code == 201
    login = await client.post(
        "/api/auth/login", json={"username": USERNAME, "password": PASSWORD}
    )
    assert login.status_code == 200
    # login set the auth cookies in the client jar -> subsequent requests authenticated


async def test_data_etfs_requires_auth(client):
    resp = await client.get("/api/data/etfs")
    assert resp.status_code == 401


async def test_data_sync_requires_auth(client):
    resp = await client.post("/api/data/sync/510300")
    assert resp.status_code == 401


async def test_market_regime_train_requires_auth(client):
    resp = await client.post("/api/market_regime/train/A")
    assert resp.status_code == 401


async def test_indicators_requires_auth(client):
    resp = await client.get("/api/indicators/etf/510300/macd")
    assert resp.status_code == 401


async def test_authenticated_data_etfs_ok(client):
    await _register_and_login(client)
    # cookies persisted in the client jar after login
    resp = await client.get("/api/data/etfs")
    assert resp.status_code == 200
    assert resp.json() == {"etfs": []}


async def test_health_is_public(client):
    resp = await client.get("/api/health")
    assert resp.status_code == 200


# ---- list_etfs 数据语义回归(TD-05 N+1 修复伴随) ----


async def test_data_etfs_latest_close_and_change_pct(client):
    """有 K 线的 ETF 返回最新收盘与涨跌幅; 无 K 线的 ETF 不出现在列表."""
    from datetime import date, timedelta

    from app.models.etf import Etf, EtfDailyKline

    async with AsyncSessionLocal() as session:
        etf1 = Etf(code="510300", name="沪深300ETF", tracks="沪深300")
        etf2 = Etf(code="511260", name="国债ETF", tracks="国债指数")
        session.add_all([etf1, etf2])
        await session.flush()
        base = date(2026, 9, 18)
        for i, close in enumerate([3.90, 3.95, 4.00]):  # 3 根,取最近 2 根算涨跌
            session.add(EtfDailyKline(
                etf_id=etf1.id, trade_date=base + timedelta(days=i),
                open=close, high=close, low=close, close=close, volume=1000,
            ))
        # etf2 无 K 线
        await session.commit()
        etf1_id, etf2_id = etf1.id, etf2.id

    await _register_and_login(client)
    resp = await client.get("/api/data/etfs")
    assert resp.status_code == 200
    rows = {r["code"]: r for r in resp.json()["etfs"]}
    assert set(rows) == {"510300"}  # etf2 无 K 线 → 不出现
    row = rows["510300"]
    assert row["latest_close"] == 4.0
    assert row["change_pct"] == round((4.00 - 3.95) / 3.95 * 100, 2)

    # 清理
    async with AsyncSessionLocal() as session:
        from app.models.etf import EtfDailyKline as K
        await session.execute(K.__table__.delete().where(K.etf_id.in_([etf1_id, etf2_id])))
        from app.models.etf import Etf as E
        await session.execute(E.__table__.delete().where(E.id.in_([etf1_id, etf2_id])))
        await session.commit()
