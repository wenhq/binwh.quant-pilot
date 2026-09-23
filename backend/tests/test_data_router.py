"""K 线查询路由测试 — 参数透传/复权生效/错误码/鉴权.

复用全局 conftest 的 `client`（内存 SQLite + FastAPI app）。鉴权走注册+登录
（同 test_protected_routes.py 的模式）。
"""
from __future__ import annotations

from datetime import date

import pytest
from sqlalchemy import delete

from app.database import AsyncSessionLocal
from app.models.kline import StockDailyKline, StockWeeklyKline
from app.models.stock import Stock

PASSWORD = "klinepass"


async def _seed(code, rows, name=None, market="SH"):
    async with AsyncSessionLocal() as s:
        st = Stock(code=code, name=name, market=market)
        s.add(st)
        await s.flush()
        for d, o, h, l, c, v, a, adj in rows:
            s.add(StockDailyKline(stock_id=st.id, trade_date=d, open=o, high=h, low=l,
                                  close=c, volume=v, amount=a, adj_factor=adj))
        await s.commit()
        return st.id


@pytest.fixture
async def seeded():
    """seed 3 只股票: 600519(20 根, 末日因子 2.0)、000001(3 根)、300750(无 K 线)。"""
    rows = []
    d, i = date(2024, 1, 2), 0
    while len(rows) < 20:
        if d.weekday() < 5:
            rows.append((d, 10.0 + i, 10.5 + i, 9.5 + i, 10.0 + i, 1000 + i, 10000.0 + i,
                         1.0 if len(rows) == 0 else 2.0))
            i += 1
        d = date.fromordinal(d.toordinal() + 1)
    await _seed("600519", rows, "贵州茅台", "SH")
    await _seed("000001", rows[:3], "平安银行", "SZ")
    await _seed("300750", [])
    yield
    async with AsyncSessionLocal() as s:
        await s.execute(delete(StockDailyKline))
        await s.execute(delete(Stock))
        await s.commit()


@pytest.fixture
async def auth_client(client, seeded):
    # 内存库在整个 pytest 会话内共享, 固定用户名会被其他模块/重复注册撞成 400 → 用随机名
    import secrets

    username = f"kline-{secrets.token_hex(4)}"
    resp = await client.post("/api/auth/register", json={"username": username, "password": PASSWORD})
    assert resp.status_code == 201, resp.text
    login = await client.post("/api/auth/login", json={"username": username, "password": PASSWORD})
    assert login.status_code == 200
    return client


# ----- 代码搜索 -----

async def test_stock_search_prefix(auth_client):
    resp = await auth_client.get("/api/data/stocks/search", params={"q": "600"})
    assert resp.status_code == 200
    stocks = resp.json()["stocks"]
    assert [s["code"] for s in stocks] == ["600519"]
    assert stocks[0]["market"] == "SH" and stocks[0]["name"] == "贵州茅台"


async def test_stock_search_empty_q_returns_empty_list(auth_client):
    """空 q / 非数字 q 返回 200+空列表而非 400(输入框边打边搜的语义)。"""
    for q in ("", "abc"):
        resp = await auth_client.get("/api/data/stocks/search", params={"q": q})
        assert resp.status_code == 200
        assert resp.json()["stocks"] == []


async def test_stock_search_requires_auth(client, seeded):
    resp = await client.get("/api/data/stocks/search", params={"q": "600"})
    assert resp.status_code == 401


# ----- 日线: 基本形状与参数 -----

async def test_stock_daily_limit_and_shape(auth_client):
    """无区间给 limit → 取最新 N 根且升序（与 service 层语义一致）。"""
    resp = await auth_client.get("/api/data/stock/600519/daily", params={"limit": 5})
    assert resp.status_code == 200
    body = resp.json()
    assert body["stock_code"] == "600519" and body["market"] == "SH"
    assert body["period"] == "daily" and body["adjust_mode"] == "forward"
    assert len(body["data"]) == 5
    dates = [b["trade_date"] for b in body["data"]]
    assert dates == sorted(dates)
    assert dates == ["2024-01-23", "2024-01-24", "2024-01-25", "2024-01-26", "2024-01-29"]
    bar = body["data"][0]
    assert bar["volume"] == 1015 and bar["amount"] == 10015.0


async def test_stock_daily_date_range(auth_client):
    resp = await auth_client.get(
        "/api/data/stock/600519/daily",
        params={"start": "2024-01-08", "end": "2024-01-15", "limit": 100},
    )
    assert resp.status_code == 200
    dates = [b["trade_date"] for b in resp.json()["data"]]
    assert all("2024-01-08" <= d <= "2024-01-15" for d in dates)
    assert dates == sorted(dates)


async def test_stock_daily_adjust_none_vs_forward_differs(auth_client):
    """取首 3 根（首根因子 1.0、其余 2.0）:
    不复权首根 open = 10.0; 前复权首根 = 10.0 × (1.0/2.0) = 5.0 —— 证明复权真正生效。"""
    rng = {"start": "2024-01-02", "end": "2024-01-04"}
    none_resp = await auth_client.get(
        "/api/data/stock/600519/daily", params={**rng, "adjust_mode": "none"})
    fwd_resp = await auth_client.get(
        "/api/data/stock/600519/daily", params={**rng, "adjust_mode": "forward"})
    assert none_resp.status_code == fwd_resp.status_code == 200
    assert len(none_resp.json()["data"]) == 3
    assert none_resp.json()["data"][0]["open"] == 10.0
    assert fwd_resp.json()["data"][0]["open"] == 5.0
    assert none_resp.json()["adjust_mode"] == "none" and fwd_resp.json()["adjust_mode"] == "forward"


async def test_stock_daily_weekly_reads_weekly_table(auth_client):
    """周期参数穿透到周线表(种子周线值 100.5 与日线 10.x 明显不同)。"""
    from sqlalchemy import select

    async with AsyncSessionLocal() as s:
        sid = (await s.execute(select(Stock).where(Stock.code == "600519"))).scalar_one().id
        s.add(StockWeeklyKline(stock_id=sid, trade_date=date(2024, 1, 5),
                               open=100.0, high=101.0, low=99.0, close=100.5,
                               volume=5000, amount=50000.0, adj_factor=1.0))
        await s.commit()
    resp = await auth_client.get(
        "/api/data/stock/600519/daily", params={"period": "weekly", "limit": 2})
    assert resp.status_code == 200
    assert resp.json()["data"][0]["close"] == 100.5
    assert resp.json()["period"] == "weekly"


async def test_stock_daily_delisted_stock_ok(auth_client):
    """退市股(数据最大日期远早于今天)正常返回。"""
    resp = await auth_client.get("/api/data/stock/000001/daily", params={"limit": 10})
    assert resp.status_code == 200
    assert len(resp.json()["data"]) == 3


# ----- 错误路径 -----

async def test_stock_daily_unknown_code_404(auth_client):
    resp = await auth_client.get("/api/data/stock/999999/daily")
    assert resp.status_code == 404
    assert "不存在" in resp.json()["detail"]


async def test_stock_daily_no_kline_data_400(auth_client):
    """代码存在但无任何 K 线 → 明确 4xx, 不是 500 也不是空 data。"""
    resp = await auth_client.get("/api/data/stock/300750/daily")
    assert resp.status_code == 400
    assert "暂无" in resp.json()["detail"]


async def test_stock_daily_reversed_range_400(auth_client):
    resp = await auth_client.get(
        "/api/data/stock/600519/daily", params={"start": "2024-02-01", "end": "2024-01-01"})
    assert resp.status_code == 400


async def test_stock_daily_unknown_period_400(auth_client):
    resp = await auth_client.get("/api/data/stock/600519/daily", params={"period": "hourly"})
    assert resp.status_code == 400


async def test_stock_daily_unknown_adjust_mode_400(auth_client):
    resp = await auth_client.get("/api/data/stock/600519/daily", params={"adjust_mode": "qfq"})
    assert resp.status_code == 400


async def test_stock_daily_requires_auth(client, seeded):
    resp = await client.get("/api/data/stock/600519/daily")
    assert resp.status_code == 401
