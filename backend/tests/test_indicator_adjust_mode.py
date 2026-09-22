"""adjust_mode 分桶回归测试（2026-09-22 设计缺陷修复①，plan U1）。

背景缺陷：indicator_values 曾无 adjust_mode 列，缓存读取固定口径，与按请求参数
复权的 K 线可能错配（请求后复权 K 线却拿到前复权 MACD）。
本测试锁定：
- 缓存按请求口径过滤：forward 桶命中 → source=db
- 口径桶缺失 → 不回退到其他口径的缓存，走 realtime（与 K 线同口径现场计算）
- 四列唯一键 (asset_type, code, adjust_mode, trade_date) 生效：同口径同日不重复
"""
import math
from datetime import date, timedelta

import pytest
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from app.database import AsyncSessionLocal
from app.models.etf import Etf, EtfDailyKline
from app.models.indicator import IndicatorValue
from app.models.user import User
from app.routers.indicators import _load_indicators

USERNAME = "adjuser"
PASSWORD = "adjpass"
CODE = "159915"
N_KLINES = 40
SEEDED_DIF = 1.5  # forward 桶的标记值，用于区分缓存与实时计算


@pytest.fixture(autouse=True)
async def _clean():
    yield
    async with AsyncSessionLocal() as session:
        await session.execute(delete(IndicatorValue))
        await session.execute(delete(EtfDailyKline))
        await session.execute(delete(Etf))
        await session.execute(delete(User))
        await session.commit()


async def _seed_etf_klines():
    async with AsyncSessionLocal() as session:
        etf = Etf(code=CODE, name="创业板ETF", tracks="创业板指")
        session.add(etf)
        await session.flush()
        base = date(2026, 1, 5)
        for i in range(N_KLINES):
            close = 2.0 + 0.05 * math.sin(i / 5.0) + 0.01 * i
            session.add(EtfDailyKline(
                etf_id=etf.id,
                trade_date=base + timedelta(days=i),
                open=round(close - 0.02, 4),
                high=round(close + 0.05, 4),
                low=round(close - 0.05, 4),
                close=round(close, 4),
                volume=1_000_000 + 1000 * i,
                amount=None,
                adj_factor=None,
            ))
        await session.commit()


async def _seed_forward_bucket():
    """仅写 forward 口径的缓存桶（标记值），其他口径桶缺失。"""
    async with AsyncSessionLocal() as session:
        session.add(IndicatorValue(
            asset_type="etf", code=CODE, adjust_mode="forward",
            trade_date=date(2026, 1, 5),
            macd_dif=SEEDED_DIF, macd_dea=0.0, macd_hist=SEEDED_DIF,
            rsi=50.0, boll_upper=3.0, boll_mid=2.0, boll_lower=1.0,
            keltner_upper=None, keltner_mid=None, keltner_lower=None, atr=None,
        ))
        await session.commit()


async def _login(client):
    resp = await client.post("/api/auth/register", json={"username": USERNAME, "password": PASSWORD})
    assert resp.status_code == 201
    login = await client.post("/api/auth/login", json={"username": USERNAME, "password": PASSWORD})
    assert login.status_code == 200


async def test_cache_hit_same_adjust_mode(client):
    """Happy: forward 桶存在且请求 forward → source=db,返回桶内值."""
    await _login(client)
    await _seed_etf_klines()
    await _seed_forward_bucket()

    resp = await client.get(f"/api/indicators/etf/{CODE}/macd", params={"adjust_mode": "forward"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["source"] == "db"
    assert body["data"][0]["dif"] == SEEDED_DIF


async def test_cache_miss_other_mode_falls_back_realtime(client):
    """Edge: 仅 forward 桶时请求 backward → 不返回 forward 缓存,走 realtime."""
    await _login(client)
    await _seed_etf_klines()
    await _seed_forward_bucket()

    resp = await client.get(f"/api/indicators/etf/{CODE}/macd", params={"adjust_mode": "backward"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["source"] == "realtime"
    # 实时计算值必须与桶内标记值不同(证明没有错误命中 forward 桶)
    assert body["data"][-1]["dif"] != SEEDED_DIF


async def test_load_indicators_returns_none_on_missing_bucket():
    """Edge: 第三个口径(none)无桶 → _load_indicators 返回 None,交由调用方回退."""
    await _seed_forward_bucket()
    rows = await _load_indicators("etf", CODE, 120, "none")
    assert rows is None
    rows_fwd = await _load_indicators("etf", CODE, 120, "forward")
    assert rows_fwd is not None and rows_fwd[0]["macd_dif"] == SEEDED_DIF


async def test_unique_key_includes_adjust_mode():
    """Edge: 四列唯一键——同 (资产, 代码, 口径, 日期) 重复插入触发 IntegrityError."""
    await _seed_forward_bucket()
    async with AsyncSessionLocal() as session:
        session.add(IndicatorValue(
            asset_type="etf", code=CODE, adjust_mode="forward",
            trade_date=date(2026, 1, 5), macd_dif=9.9,
        ))
        with pytest.raises(IntegrityError):
            await session.commit()
