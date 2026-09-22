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
    from app.models.index import Index, IndexDailyKline

    yield
    async with AsyncSessionLocal() as session:
        await session.execute(delete(IndicatorValue))
        await session.execute(delete(EtfDailyKline))
        await session.execute(delete(Etf))
        await session.execute(delete(IndexDailyKline))
        await session.execute(delete(Index))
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


# ---- 默认口径按资产类型解析（2026-09-22 审查修复） ----


INDEX_CODE = "000300"
N_INDEX_KLINES = 40


async def _seed_index_klines():
    from app.models.index import Index, IndexDailyKline

    async with AsyncSessionLocal() as session:
        idx = Index(code=INDEX_CODE, name="沪深300", market="A")
        session.add(idx)
        await session.flush()
        base = date(2026, 1, 5)
        for i in range(N_INDEX_KLINES):
            close = 4000.0 + 5.0 * math.sin(i / 5.0) + 0.5 * i
            session.add(IndexDailyKline(
                index_id=idx.id,
                trade_date=base + timedelta(days=i),
                open=round(close - 2, 4),
                high=round(close + 6, 4),
                low=round(close - 6, 4),
                close=round(close, 4),
                volume=1_000_000 + 1000 * i,
            ))
        await session.commit()


async def _seed_none_bucket():
    """指数缓存桶(调度器写入口径 none),标记值区分实时计算."""
    async with AsyncSessionLocal() as session:
        session.add(IndicatorValue(
            asset_type="index", code=INDEX_CODE, adjust_mode="none",
            trade_date=date(2026, 1, 5),
            macd_dif=SEEDED_DIF, macd_dea=0.0, macd_hist=SEEDED_DIF,
            rsi=50.0, boll_upper=4200.0, boll_mid=4000.0, boll_lower=3800.0,
        ))
        await session.commit()


async def test_index_default_mode_hits_none_bucket(client):
    """Happy: 指数请求不带 adjust_mode → 缺省解析为 none,命中缓存(source=db).

    修复前默认 forward,而指数缓存写在 none 桶 → 每次请求都退实时计算。
    """
    await _login(client)
    await _seed_index_klines()
    await _seed_none_bucket()

    resp = await client.get(f"/api/indicators/index/{INDEX_CODE}/macd")
    assert resp.status_code == 200
    body = resp.json()
    assert body["source"] == "db"
    assert body["data"][0]["dif"] == SEEDED_DIF


async def test_index_explicit_forward_misses_to_realtime(client):
    """Edge: 指数显式请求 forward(无该桶) → 实时计算,不返回 none 桶缓存."""
    await _login(client)
    await _seed_index_klines()
    await _seed_none_bucket()

    resp = await client.get(
        f"/api/indicators/index/{INDEX_CODE}/macd", params={"adjust_mode": "forward"}
    )
    assert resp.status_code == 200
    assert resp.json()["source"] == "realtime"


async def test_migration_backfill_mapping_matches_scheduler():
    """迁移回归: 补列后按 asset_type 回填(etf=forward, index/stock=none),与调度器一致.

    该映射是最容易与 scheduler 写入规则漂移的一处(曾无任何测试覆盖)。
    """
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import create_async_engine

    from scripts.migrate_indicator_adjust_mode import (
        backfill_adjust_mode,
        ensure_adjust_mode_column,
    )

    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        # 模拟存量旧结构(无 adjust_mode 列)
        await conn.execute(text(
            "CREATE TABLE indicator_values ("
            " id INTEGER PRIMARY KEY AUTOINCREMENT,"
            " asset_type VARCHAR(8) NOT NULL,"
            " code VARCHAR(32) NOT NULL,"
            " trade_date DATE NOT NULL,"
            " macd_dif NUMERIC(14,6))"
        ))
        for at, code in [("etf", "510300"), ("index", "000300"), ("stock", "600519")]:
            await conn.execute(text(
                "INSERT INTO indicator_values (asset_type, code, trade_date, macd_dif) "
                "VALUES (:a, :c, '2026-01-05', 1.0)"
            ), {"a": at, "c": code})

        assert await ensure_adjust_mode_column(conn) is True
        assert await ensure_adjust_mode_column(conn) is False  # 幂等

        await backfill_adjust_mode(conn)

        def _rows(sync_conn):
            return sync_conn.execute(
                text("SELECT asset_type, adjust_mode FROM indicator_values ORDER BY asset_type")
            ).fetchall()

        assert [tuple(r) for r in await conn.run_sync(_rows)] == [
            ("etf", "forward"), ("index", "none"), ("stock", "none"),
        ]

        # 二次回放不改变已有口径(幂等)
        await backfill_adjust_mode(conn)
        assert [tuple(r) for r in await conn.run_sync(_rows)] == [
            ("etf", "forward"), ("index", "none"), ("stock", "none"),
        ]
    await engine.dispose()
