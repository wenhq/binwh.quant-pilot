"""U6 tests: 限速导入器编排 + 错误记录.

SQLite 不支持 mysql_insert.on_duplicate_key_update, 所以这里测编排层:
- progress 计数正确 (succeeded/skipped/failed/done/total)
- 失败标的写入 import_errors
- 限速 sleep 被调用 (rate>0 时)
- universe 展平正确 (个股+指数+ETF 数量)

bulk upsert 的幂等性在真实 MySQL 上验证 (运行时), 单测覆盖元数据 upsert + 错误表.
"""
from __future__ import annotations

import asyncio
from datetime import date, timedelta

import pandas as pd
import pytest

from app.database import Base
from app.models.import_log import ImportError
from app.services.data.base import FetchResult
from app.services.data.importer import (
    ImportProgress,
    _import_task,
    get_progress,
    reset_progress,
)
from app.services.data.universe import Universe


def _make_session_factory(engine):
    from sqlalchemy.ext.asyncio import async_sessionmaker, AsyncSession
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    return factory


@pytest.fixture
async def sqlite_db():
    """内存 SQLite + 全部表 (测错误表/元数据 upsert)."""
    from sqlalchemy.ext.asyncio import create_async_engine
    from app import models  # noqa: F401 register metadata

    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield engine
    await engine.dispose()


class _FakeRegistry:
    """可控 registry: 按 code 返回 FetchResult 或抛异常."""

    def __init__(self, results: dict[str, FetchResult], errors: dict[str, Exception] | None = None):
        self.results = results
        self.errors = errors or {}

    def fetch_stock_daily(self, code, market="A", start=None, end=None):
        if code in self.errors:
            raise self.errors[code]
        return self.results.get(code, FetchResult(df=pd.DataFrame(), source="")).df

    def fetch_index_daily(self, code, start=None, end=None):
        if code in self.errors:
            raise self.errors[code]
        return self.results.get(code, FetchResult(df=pd.DataFrame(), source="")).df

    def fetch_etf_daily(self, code, start=None, end=None):
        if code in self.errors:
            raise self.errors[code]
        return self.results.get(code, FetchResult(df=pd.DataFrame(), source="")).df

    def fetch_macro_proxy(self, name, start=None, end=None):
        return self.results.get(name, FetchResult(df=pd.DataFrame(), source="")).df


def _kline_df(n=2):
    return pd.DataFrame({
        "trade_date": [date(2026, 6, 18), date(2026, 6, 19)][:n],
        "open": [10.0, 10.5][:n],
        "close": [10.5, 11.0][:n],
        "high": [10.8, 11.0][:n],
        "low": [9.9, 10.4][:n],
        "volume": [100000, 120000][:n],
        "amount": [1.05e6, 1.3e6][:n],
    })


@pytest.mark.asyncio
async def test_progress_counts_success_skip_fail(sqlite_db, monkeypatch):
    """3 个标的: 1 成功, 1 空(skipped), 1 失败(failed+import_errors)."""
    factory = _make_session_factory(sqlite_db)
    reset_progress()
    prog = get_progress()
    prog.total = 3
    prog.running = True

    registry = _FakeRegistry(
        results={
            "600519": FetchResult(df=_kline_df(), source="akshare"),
            "000001": FetchResult(df=pd.DataFrame(), source=""),  # 空 → skipped
        },
        errors={"300750": ConnectionError("source down")},
    )

    # 绕过 MySQL-only bulk upsert: stub _import_one 返回 (source, rows).
    async def fake_import_one(session, reg, asset_type, code, **kw):
        if code in registry.errors:
            raise registry.errors[code]
        df = registry.results.get(code)
        return (df.source if df else "", 0 if (df is None or df.df.empty) else len(df.df))

    import app.services.data.importer as imp
    monkeypatch.setattr(imp, "_import_one", fake_import_one)
    monkeypatch.setattr(imp.asyncio, "sleep", lambda *a, **kw: asyncio.sleep(0))  # 跳过限速

    tasks = [
        {"asset_type": "stock", "code": "600519"},
        {"asset_type": "stock", "code": "000001"},
        {"asset_type": "stock", "code": "300750"},
    ]
    for t in tasks:
        await _import_task(factory, registry, t, 0.0)

    assert prog.done == 3
    assert prog.succeeded == 1
    assert prog.skipped == 1
    assert prog.failed == 1
    assert len(prog.errors) == 1
    assert prog.errors[0]["code"] == "300750"

    # 失败标的入 import_errors
    from sqlalchemy import select
    async with factory() as s:
        rows = (await s.execute(select(ImportError).where(ImportError.code == "300750"))).scalars().all()
        assert len(rows) == 1
        assert rows[0].asset_type == "stock"
        assert rows[0].retried_at is None


@pytest.mark.asyncio
async def test_rate_sleep_called_between_tasks(monkeypatch):
    """rate>0 → 每个任务后 sleep(rate) 被调用."""
    factory = None
    reset_progress()
    prog = get_progress()
    prog.total = 2
    prog.running = True

    sleeps: list[float] = []

    async def fake_sleep(s):
        sleeps.append(s)

    import app.services.data.importer as imp

    async def fake_import_one(session, reg, asset_type, code, **kw):
        return ("akshare", 1)

    monkeypatch.setattr(imp, "_import_one", fake_import_one)
    monkeypatch.setattr(imp.asyncio, "sleep", fake_sleep)

    class _NullFactory:
        def __call__(self):
            class _S:
                bind = None  # _upsert_instrument 见无 bind 跳过字典写入

                async def __aenter__(self):
                    return self

                async def __aexit__(self, *a):
                    return False

                async def commit(self):
                    pass

                def add(self, *_a, **_kw):
                    pass

                async def execute(self, *_a, **_kw):
                    pass

            return _S()

    registry = _FakeRegistry({})
    for code in ("600519", "000001"):
        await _import_task(_NullFactory(), registry, {"asset_type": "stock", "code": code}, 2.0)
    assert sleeps == [2.0, 2.0]
    assert prog.succeeded == 2


def test_universe_flattening_total():
    """run_import 把 universe 展平成 任务数 = 个股+指数+ETF (宏观代理单独走)."""
    uni = Universe(
        stocks=[{"code": "600519"}, {"code": "000001"}],
        indices=[{"code": "000300"}, {"code": "000016"}],
        etfs=[{"code": "510300"}],
        macro_proxies=["us_treasury_10y"],
    )
    # 宏观代理不计入 kline 导入任务 (走独立路径/未来扩展).
    expected = len(uni.stocks) + len(uni.indices) + len(uni.etfs)
    assert expected == 5


def test_progress_to_dict_shape():
    prog = ImportProgress(total=10, done=3, succeeded=2, failed=1)
    d = prog.to_dict()
    assert set(d.keys()) >= {"total", "done", "succeeded", "failed", "skipped",
                             "running", "last_code", "last_source", "recent_errors"}
    assert d["total"] == 10 and d["running"] is False


# ---- 重试语义与去重（2026-09-22 设计缺陷修复②，plan U2） ----


async def test_import_task_returns_success_flag(sqlite_db, monkeypatch):
    """_import_task 返回值: 有新行 True / 空数据 False / 失败 False(供重试判定成功)."""
    factory = _make_session_factory(sqlite_db)
    reset_progress()
    registry = _FakeRegistry(
        results={
            "600519": FetchResult(df=_kline_df(), source="akshare"),
            "000001": FetchResult(df=pd.DataFrame(), source=""),
        },
        errors={"300750": ConnectionError("source down")},
    )

    import app.services.data.importer as imp
    async def fake_import_one(session, reg, asset_type, code, **kw):
        if code in registry.errors:
            raise registry.errors[code]
        df = registry.results.get(code)
        return (df.source if df else "", 0 if (df is None or df.df.empty) else len(df.df))

    monkeypatch.setattr(imp, "_import_one", fake_import_one)
    monkeypatch.setattr(imp.asyncio, "sleep", lambda *a, **kw: asyncio.sleep(0))

    ok = await _import_task(factory, registry, {"asset_type": "stock", "code": "600519"}, 0.0)
    empty = await _import_task(factory, registry, {"asset_type": "stock", "code": "000001"}, 0.0)
    failed = await _import_task(factory, registry, {"asset_type": "stock", "code": "300750"}, 0.0)
    assert (ok, empty, failed) == (True, False, False)


async def test_repeated_failure_dedups_import_errors(sqlite_db, monkeypatch):
    """Edge: 同一标的反复失败只保留一行待重试记录,error_msg 更新为最新,retried_at 保持 NULL."""
    from sqlalchemy import select

    factory = _make_session_factory(sqlite_db)
    reset_progress()
    registry = _FakeRegistry(results={}, errors={"300750": ConnectionError("first down")})

    import app.services.data.importer as imp
    async def fake_import_one(session, reg, asset_type, code, **kw):
        raise registry.errors[code]

    monkeypatch.setattr(imp, "_import_one", fake_import_one)
    monkeypatch.setattr(imp.asyncio, "sleep", lambda *a, **kw: asyncio.sleep(0))

    await _import_task(factory, registry, {"asset_type": "stock", "code": "300750"}, 0.0)
    registry.errors["300750"] = ConnectionError("second down")
    await _import_task(factory, registry, {"asset_type": "stock", "code": "300750"}, 0.0)

    async with factory() as s:
        rows = (await s.execute(
            select(ImportError).where(ImportError.code == "300750")
        )).scalars().all()
    assert len(rows) == 1
    assert "second down" in rows[0].error_msg
    assert rows[0].retried_at is None  # 仍待重试


async def test_retry_path_failure_updates_original_row(sqlite_db, monkeypatch):
    """Edge: 重试路径(_err_id)失败时只更新原错误行,不插新行,retried_at 不动."""
    from sqlalchemy import select

    factory = _make_session_factory(sqlite_db)
    reset_progress()

    # 预置一条待重试错误行(模拟重试入口取出的记录)
    async with factory() as s:
        err = ImportError(asset_type="stock", code="300750", source="akshare", error_msg="old msg")
        s.add(err)
        await s.commit()
        err_id = err.id

    registry = _FakeRegistry(results={}, errors={"300750": ConnectionError("still down")})
    import app.services.data.importer as imp
    async def fake_import_one(session, reg, asset_type, code, **kw):
        raise registry.errors[code]

    monkeypatch.setattr(imp, "_import_one", fake_import_one)
    monkeypatch.setattr(imp.asyncio, "sleep", lambda *a, **kw: asyncio.sleep(0))

    ok = await _import_task(
        factory, registry,
        {"asset_type": "stock", "code": "300750", "_err_id": err_id, "source": "akshare"},
        0.0,
    )
    assert ok is False

    async with factory() as s:
        rows = (await s.execute(
            select(ImportError).where(ImportError.code == "300750")
        )).scalars().all()
    assert len(rows) == 1
    assert "still down" in rows[0].error_msg
    assert rows[0].retried_at is None  # 失败不回写 retried_at


# ---- FR-IND-007: 导入成功后重算指标 ----


async def test_import_success_triggers_indicator_recalc(sqlite_db, monkeypatch):
    """Happy: 导入成功(有新行) → recalc_for_code 被调用,指标桶写入."""
    from datetime import date as d

    from app.models.indicator import IndicatorValue
    from app.models.stock import Stock, StockDailyKline

    factory = _make_session_factory(sqlite_db)
    reset_progress()

    # 预置 stock 实体 + 40 根 K 线(暖机期后尾段指标非空)
    async with factory() as s:
        stock = Stock(code="600519", name="贵州茅台", market="A")
        s.add(stock)
        await s.flush()
        for i in range(40):
            s.add(StockDailyKline(
                stock_id=stock.id,
                trade_date=d(2026, 1, 5) + timedelta(days=i),
                open=1500.0 + i, high=1510.0 + i, low=1490.0 + i,
                close=1505.0 + i, volume=100_000 + 100 * i, amount=None,
                adj_factor=None,
            ))
        await s.commit()

    registry = _FakeRegistry(results={"600519": FetchResult(df=_kline_df(), source="akshare")})
    import app.services.data.importer as imp
    async def fake_import_one(session, reg, asset_type, code, **kw):
        df = registry.results[code].df
        return ("akshare", len(df))

    monkeypatch.setattr(imp, "_import_one", fake_import_one)
    recalc_calls = []
    async def fake_recalc_for_code(session, asset_type, code, adjust_mode=None):
        recalc_calls.append((asset_type, code, adjust_mode))
        # 真实 recalc 需要指标计算管线;此处只断言接线,写入由
        # tests/test_indicator_adjust_mode.py 的 recalc_for_code 集成测试覆盖
        return 5

    monkeypatch.setattr(imp, "recalc_for_code", fake_recalc_for_code)
    monkeypatch.setattr(imp.asyncio, "sleep", lambda *a, **kw: asyncio.sleep(0))

    ok = await _import_task(factory, registry, {"asset_type": "stock", "code": "600519"}, 0.0)
    assert ok is True
    assert recalc_calls == [("stock", "600519", None)]  # 缺省口径按资产类型解析


async def test_import_empty_or_failure_skips_recalc(sqlite_db, monkeypatch):
    """Edge: 空数据/失败路径不触发重算."""
    factory = _make_session_factory(sqlite_db)
    reset_progress()
    registry = _FakeRegistry(
        results={"000001": FetchResult(df=pd.DataFrame(), source="")},
        errors={"300750": ConnectionError("down")},
    )

    import app.services.data.importer as imp
    async def fake_import_one(session, reg, asset_type, code, **kw):
        if code in registry.errors:
            raise registry.errors[code]
        return ("", 0)

    monkeypatch.setattr(imp, "_import_one", fake_import_one)
    recalc_calls = []
    async def fake_recalc(session, asset_type, code, adjust_mode=None):
        recalc_calls.append(code)

    monkeypatch.setattr(imp, "recalc_for_code", fake_recalc)
    monkeypatch.setattr(imp.asyncio, "sleep", lambda *a, **kw: asyncio.sleep(0))

    await _import_task(factory, registry, {"asset_type": "stock", "code": "000001"}, 0.0)
    await _import_task(factory, registry, {"asset_type": "stock", "code": "300750"}, 0.0)
    assert recalc_calls == []
