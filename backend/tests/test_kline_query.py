"""K 线查询服务测试 — 代码搜索 + 周期/复权/区间/错误路径.

SQLite 内存库(conftest 已强制隔离生产 RDS)。ORM Numeric 列在 SQLite 下返回 float,
MySQL 下返回 Decimal —— 服务层统一 float() 化, 这里用 float 种子数据即可。
"""
from __future__ import annotations

from datetime import date

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.database import Base
from app.models.kline import StockDailyKline, StockMonthlyKline, StockWeeklyKline
from app.models.stock import Stock
from app.services.data.kline_query import CodeNotFound, KlineQueryError, get_klines, search_stocks


@pytest.fixture
async def db():
    from app import models  # noqa: F401  # register metadata

    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    yield factory
    await engine.dispose()


async def _seed_stock(factory, code, name=None, market="SH"):
    async with factory() as s:
        st = Stock(code=code, name=name, market=market)
        s.add(st)
        await s.flush()
        await s.commit()
        return st.id


async def _seed_daily(factory, stock_id, rows):
    """rows: [(date, open, high, low, close, volume, amount, adj_factor)]"""
    async with factory() as s:
        for d, o, h, l, c, v, a, adj in rows:
            s.add(StockDailyKline(stock_id=stock_id, trade_date=d, open=o, high=h, low=l,
                                  close=c, volume=v, amount=a, adj_factor=adj))
        await s.commit()


async def _seed_period(factory, model, stock_id, rows):
    async with factory() as s:
        for d, o, h, l, c, v, a, adj in rows:
            s.add(model(stock_id=stock_id, trade_date=d, open=o, high=h, low=l,
                        close=c, volume=v, amount=a, adj_factor=adj))
        await s.commit()


def _daily_rows(n=20, start=date(2024, 1, 2), base=10.0, adj=1.0):
    """生成 n 个连续(跳过周末)交易日的日线, adj_factor 全为 adj。"""
    rows, d, i = [], start, 0
    while len(rows) < n:
        if d.weekday() < 5:
            rows.append((d, base + i, base + i + 1, base + i - 1, base + i + 0.5,
                         1000 + i, 10000.0 + i, adj))
            i += 1
        d = date.fromordinal(d.toordinal() + 1)
    return rows


# ----- 代码搜索 -----

async def test_search_stocks_prefix_match(db):
    await _seed_stock(db, "600000", "浦发银行", "SH")
    await _seed_stock(db, "600519", "贵州茅台", "SH")
    await _seed_stock(db, "000001", "平安银行", "SZ")
    async with db() as s:
        hits = await search_stocks(s, "600")
        assert [h["code"] for h in hits] == ["600000", "600519"]
        assert hits[0]["name"] == "浦发银行" and hits[0]["market"] == "SH"
        # 名称 NULL 也正常返回(全市场 5717 只无名的股票)
        assert await search_stocks(s, "00") == [
            {"code": "000001", "name": "平安银行", "market": "SZ"}]
    sid = await _seed_stock(db, "300999", None, "SZ")
    async with db() as s:
        hits = await search_stocks(s, "300")
        assert hits == [{"code": "300999", "name": None, "market": "SZ"}]


async def test_search_stocks_limit_and_invalid_prefix(db):
    for i in range(5):
        await _seed_stock(db, f"60000{i}", None, "SH")
    async with db() as s:
        assert len(await search_stocks(s, "600", limit=3)) == 3
        # 非数字前缀 → 空列表(输入框边打边搜时自然收敛, 且不把文本送进 LIKE)
        assert await search_stocks(s, "abc") == []
        assert await search_stocks(s, "") == []
        assert await search_stocks(s, "6000000") == []  # 超过 6 位
        assert await search_stocks(s, "999") == []      # 无匹配


# ----- 日线: 区间与 limit -----

async def test_get_klines_date_range(db):
    sid = await _seed_stock(db, "600519")
    await _seed_daily(db, sid, _daily_rows(20))
    async with db() as s:
        r = await get_klines(s, "stock", "600519", start=date(2024, 1, 8), end=date(2024, 1, 15))
    assert r["stock_code"] == "600519" and r["period"] == "daily"
    dates = [x["trade_date"] for x in r["data"]]
    assert dates == sorted(dates)                       # 升序
    assert all("2024-01-08" <= d <= "2024-01-15" for d in dates)
    assert all(d != "2024-01-06" and d != "2024-01-07" for d in dates)  # 周末不在种子中


async def test_get_klines_limit_without_range(db):
    sid = await _seed_stock(db, "600519")
    await _seed_daily(db, sid, _daily_rows(20))
    async with db() as s:
        r = await get_klines(s, "stock", "600519", limit=5)
    assert len(r["data"]) == 5
    assert r["data"][0]["trade_date"] < r["data"][-1]["trade_date"]   # 倒序取后翻正
    assert r["data"][-1]["trade_date"] == "2024-01-29"   # 2024-01-02 起第 20 个交易日(周一)


async def test_get_klines_full_history_when_no_limit(db):
    sid = await _seed_stock(db, "600519")
    await _seed_daily(db, sid, _daily_rows(20))
    async with db() as s:
        r = await get_klines(s, "stock", "600519", limit=None)
    assert len(r["data"]) == 20


async def test_get_klines_zero_limit_means_unlimited(db):
    """limit<=0 = 不限制。防回归: 路由层曾用 limit=100 默认值把"全量"意图
    覆盖成 100 根(浏览器验证发现), 故前端显式传 0。"""
    sid = await _seed_stock(db, "600519")
    await _seed_daily(db, sid, _daily_rows(20))
    async with db() as s:
        r = await get_klines(s, "stock", "600519", limit=0)
        r_neg = await get_klines(s, "stock", "600519", limit=-1)
    assert len(r["data"]) == 20
    assert len(r_neg["data"]) == 20


# ----- 周期映射 -----

async def test_get_klines_period_reads_period_table(db):
    sid = await _seed_stock(db, "600519")
    await _seed_daily(db, sid, _daily_rows(5, base=10.0))
    await _seed_period(db, StockWeeklyKline, sid,
                       [(date(2024, 1, 5), 100.0, 101.0, 99.0, 100.5, 5000, 50000.0, 1.0)])
    await _seed_period(db, StockMonthlyKline, sid,
                       [(date(2024, 1, 31), 200.0, 201.0, 199.0, 200.5, 9000, 90000.0, 1.0)])
    async with db() as s:
        w = await get_klines(s, "stock", "600519", period="weekly")
        m = await get_klines(s, "stock", "600519", period="monthly")
    assert w["period"] == "weekly" and w["data"][0]["close"] == 100.5   # 来自周线表, 非日线的 14.5
    assert m["period"] == "monthly" and m["data"][0]["volume"] == 9000


async def test_get_klines_unknown_period(db):
    sid = await _seed_stock(db, "600519")
    await _seed_daily(db, sid, _daily_rows(1))
    async with db() as s:
        with pytest.raises(KlineQueryError, match="未知周期"):
            await get_klines(s, "stock", "600519", period="hourly")


# ----- 复权 -----

async def test_get_klines_backward_and_forward(db):
    """因子末日 2.0 / 首日 1.0: 后复权首日=raw×1、末日=raw×2; 前复权反向。"""
    sid = await _seed_stock(db, "600519")
    await _seed_daily(db, sid, [(date(2024, 1, 2), 10.0, 10.5, 9.5, 10.0, 100, 1000.0, 1.0),
                                (date(2024, 1, 3), 11.0, 11.5, 10.5, 11.0, 100, 1100.0, 2.0)])
    async with db() as s:
        back = await get_klines(s, "stock", "600519", adjust_mode="backward")
        fwd = await get_klines(s, "stock", "600519", adjust_mode="forward")
        none = await get_klines(s, "stock", "600519", adjust_mode="none")
    assert [d["close"] for d in back["data"]] == [10.0, 22.0]     # 后复权
    assert [d["close"] for d in fwd["data"]] == [5.0, 11.0]       # 前复权(末日不变)
    assert [d["close"] for d in none["data"]] == [10.0, 11.0]     # 不复权
    assert back["adjust_mode"] == "backward" and fwd["adjust_mode"] == "forward"


async def test_get_klines_no_adj_factor_falls_back_to_raw(db):
    """adj_factor 全 NULL 时三种口径都不抛错且返回原始价(FR-IND-006 语义)。"""
    sid = await _seed_stock(db, "600519")
    await _seed_daily(db, sid, [(date(2024, 1, 2), 10.0, 10.5, 9.5, 10.0, 100, 1000.0, None),
                                (date(2024, 1, 3), 11.0, 11.5, 10.5, 11.0, 100, 1100.0, None)])
    async with db() as s:
        for mode in ("forward", "backward", "none"):
            r = await get_klines(s, "stock", "600519", adjust_mode=mode)
            assert [d["close"] for d in r["data"]] == [10.0, 11.0]


async def test_get_klines_weekly_adjust_matches_daily_resample(db):
    """周/月线(期末因子归一)直接套 adjust() 合法: 末日归一比为 1, 后复权末日=raw×期末因子。"""
    sid = await _seed_stock(db, "600519")
    # 周一 raw 10(因子 1.0), 周五 raw 11(期末因子 2.0) → 归一后周一存 5.0, 周五存 11.0
    await _seed_period(db, StockWeeklyKline, sid,
                       [(date(2024, 1, 5), 5.0, 5.2, 4.9, 11.0, 200, 2000.0, 2.0)])
    async with db() as s:
        back = await get_klines(s, "stock", "600519", period="weekly", adjust_mode="backward")
    assert back["data"][0]["close"] == 22.0   # 11.0 × 2.0 = 真实周末收盘的后复权价


async def test_get_klines_unknown_adjust_mode(db):
    sid = await _seed_stock(db, "600519")
    await _seed_daily(db, sid, _daily_rows(1))
    async with db() as s:
        with pytest.raises(KlineQueryError, match="未知复权口径"):
            await get_klines(s, "stock", "600519", adjust_mode="qfq")


# ----- 错误路径与边界 -----

async def test_get_klines_code_not_found(db):
    async with db() as s:
        with pytest.raises(CodeNotFound, match="股票代码不存在"):
            await get_klines(s, "stock", "999999")


async def test_get_klines_no_data_for_code(db):
    await _seed_stock(db, "600519")   # 元数据在但无任何 K 线
    async with db() as s:
        with pytest.raises(KlineQueryError, match="暂无"):
            await get_klines(s, "stock", "600519")


async def test_get_klines_delisted_stock_still_works(db):
    """退市股最大日期远早于今天, 不应因"无最新数据"失败(R8)。"""
    sid = await _seed_stock(db, "000002")
    await _seed_daily(db, sid, [(date(2019, 6, 3), 5.0, 5.2, 4.8, 5.1, 100, 500.0, 1.0)])
    async with db() as s:
        r = await get_klines(s, "stock", "000002", limit=10)
    assert len(r["data"]) == 1 and r["data"][0]["trade_date"] == "2019-06-03"


async def test_get_klines_reversed_range_raises(db):
    sid = await _seed_stock(db, "600519")
    await _seed_daily(db, sid, _daily_rows(5))
    async with db() as s:
        with pytest.raises(KlineQueryError, match="起始日期晚于结束日期"):
            await get_klines(s, "stock", "600519", start=date(2024, 2, 1), end=date(2024, 1, 1))


async def test_get_klines_unsupported_asset_type(db):
    sid = await _seed_stock(db, "600519")
    await _seed_daily(db, sid, _daily_rows(1))
    async with db() as s:
        with pytest.raises(KlineQueryError, match="暂未支持"):
            await get_klines(s, "etf", "510300")


async def test_get_klines_amount_none_serializes_null(db):
    sid = await _seed_stock(db, "600519")
    await _seed_daily(db, sid, [(date(2024, 1, 2), 10.0, 10.5, 9.5, 10.0, 100, None, 1.0)])
    async with db() as s:
        r = await get_klines(s, "stock", "600519")
    assert r["data"][0]["amount"] is None and r["data"][0]["volume"] == 100
