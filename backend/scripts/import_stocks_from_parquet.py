"""全市场 A 股行情一次性初始化: data/all_stocks_daily.parquet → MySQL.

数据源口径（已验证）:
- OHLC/preclose 为不复权原始价, preclose 为交易所口径（除权日=除权参考价）
- adjfactor 为累计复权因子（后复权=价×factor）, volume 单位手, amount 单位千元
- ticker '000001.SZ' 拆 code+market 入 stocks; return/vwap 可推导不入库
- suspend 行照常入库（status 列保真）

Runbook（停服窗口执行, 避开调度器 15:05 同步）:
    cd backend
    uv run alembic upgrade head                      # 先应用迁移（加列+两张周期线表+日线按年分区）
    uv run python -m scripts.import_stocks_from_parquet --phase stocks
    uv run python -m scripts.import_stocks_from_parquet --phase daily    # 1~2 小时
    uv run python -m scripts.import_stocks_from_parquet --phase periods  # 3~8 分钟
    uv run python -m scripts.import_stocks_from_parquet --phase validate

- 幂等: 全部写入走 INSERT ... ON DUPLICATE KEY UPDATE（uq_stock_date）, 中断后重跑同 phase 即可。
- 容量: 日线 ~3-4GB + 周月线 ~1GB + binlog 放大, RDS 预留 ≥15GB; 导入前记录基线:
    SELECT COUNT(*) FROM stock_daily_klines;   -- 存量 ~45.5 万(109 只沪深300, 股/元口径)
  全量校验完成后此数应变为 ~1490 万。
- 前置条件: 若在 U1 修复（2026-09-23）之前执行过 periods, 须重跑 --phase periods
  （ODKU 覆盖即修复当时的单位错误）。

⚠ 停服/旧路径警告（初始化后生效）:
- scheduler 每日同步只写 etf/index 表, 与本脚本无表级冲突; 停服窗口的真正目的是
  挡住两条旧口径个股写路径与 ODKU 竞争, 避免半导入状态下被读到不一致数据。
- 初始化之后, 在个股增量同步方案落地前, **不要**对个股使用以下旧路径:
  * POST /data/sync/{code} — akshare 源 volume 单位是手（违反库内股规范）, 且
    session.merge 会把该股已导入区间的 adj_factor 显式覆盖回 NULL、撞 uq_stock_date 报错;
  * POST /data/import/batch（run_import） — 同样不产 pre_close/status/adj_factor,
    会用 NULL 因子覆盖 K 线, 导致前复权静默失效。
  （存量 45.5 万行的 adj_factor 全 NULL 即旧路径历史行为所致, 本次导入会覆盖修复。）

- 回滚:
    DELETE FROM stock_weekly_klines;
    DELETE FROM stock_monthly_klines;
    DELETE FROM stock_daily_klines WHERE stock_id IN (
        SELECT id FROM stocks WHERE CONCAT(code, '.', market) IN (<本次 5830 个 ticker>));
  （stocks 元数据行保留无害, 无需回滚）
"""
from __future__ import annotations

import argparse
import logging
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pandas as pd
from sqlalchemy import func, select, text
from sqlalchemy.dialects.mysql import insert as mysql_insert

from app.database import AsyncSessionLocal, init_db
from app.models import Instrument
from app.models.kline import StockDailyKline, StockMonthlyKline, StockWeeklyKline
from app.models.stock import Stock
from app.services.data.aggregation import aggregate_periods

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger("import_stocks_from_parquet")

DEFAULT_PARQUET = Path(__file__).resolve().parents[2] / "data" / "all_stocks_daily.parquet"

# parquet 列 → 库列; 单位转换: volume 手→股(×100), amount 千元→元(×1000)
_RENAME = {"date": "trade_date", "preclose": "pre_close", "adjfactor": "adj_factor"}
DailyCols = ("stock_id", "trade_date", "open", "high", "low", "close", "pre_close",
             "volume", "amount", "adj_factor", "status")
PeriodCols = ("stock_id", "trade_date", "open", "high", "low", "close",
              "volume", "amount", "adj_factor")

DAILY_STMT_ROWS = 5_000    # 单条 ODKU 语句行数（max_allowed_packet 友好）
DAILY_COMMIT_ROWS = 50_000  # 事务粒度（undo log 友好）
PERIOD_CHUNK_TICKERS = 500  # 周月线按 ticker 分块聚合（内存峰值控制）


def apply_unit_conversion(df: pd.DataFrame) -> pd.DataFrame:
    """parquet 原始单位 → 库内口径: volume 手→股(×100), amount 千元→元(×1000).

    日线(_transform_daily)与周月线(phase_periods)两条路径都必须经过本换算——
    aggregation.py 的输入契约是"股/元, 与库内一致"。
    """
    df = df.copy()
    df["volume"] = df["volume"] * 100
    df["amount"] = df["amount"] * 1000
    return df


# ----- 公共 -----


def parse_ticker(ticker: str) -> tuple[str, str]:
    code, _, market = ticker.partition(".")
    if not code or market not in ("SH", "SZ", "BJ"):
        raise ValueError(f"非法 ticker: {ticker!r}（后缀须为 SH/SZ/BJ）")
    return code, market


async def check_packet() -> None:
    async with AsyncSessionLocal() as session:
        packet = (await session.execute(text("SELECT @@max_allowed_packet"))).scalar()
    need = DAILY_STMT_ROWS * 300  # 11 列 ~300B/行 的保守估计
    logger.info("max_allowed_packet=%s, 单语句估算 ~%.1fMB", packet, need / 1e6)
    if packet < need * 4:
        raise RuntimeError(f"max_allowed_packet={packet} 不足（需 ≥ {need * 4}），调小 DAILY_STMT_ROWS 或调大参数")


async def build_ticker_map() -> dict[str, int]:
    """DB 内 (code.market → stock_id) 映射."""
    async with AsyncSessionLocal() as session:
        rows = (await session.execute(select(Stock.id, Stock.code, Stock.market))).all()
    return {f"{code}.{market}": sid for sid, code, market in rows}


# ----- phase 1: stocks 元数据 -----


async def phase_stocks(parquet: Path, with_names: bool) -> dict[str, int]:
    import pyarrow.parquet as pq

    tickers = pq.read_table(parquet, columns=["ticker"])["ticker"].unique().to_pylist()
    parsed = [parse_ticker(t) for t in tickers]
    records = [{"code": c, "market": m} for c, m in parsed]
    logger.info("parquet 共 %d 只股票", len(records))

    if with_names:
        try:
            import akshare as ak

            names = ak.stock_info_a_code_name()  # 沪深京全量, 退市股不在名单 → name 留 NULL
            name_map = dict(zip(names["code"].astype(str).str.zfill(6), names["name"]))
            for r in records:
                r["name"] = name_map.get(r["code"])
            logger.info("已合并股票名称（命中 %d/%d）", sum(1 for r in records if r.get("name")), len(records))
        except Exception as e:
            logger.warning("拉取股票名称失败, name 留空继续: %s", e)

    async with AsyncSessionLocal() as session:
        for i in range(0, len(records), 1000):
            stmt = mysql_insert(Stock.__table__).values(records[i:i + 1000])
            # 只更新 market; name 不覆盖（保留存量已知名称）
            stmt = stmt.on_duplicate_key_update(market=stmt.inserted.market)
            await session.execute(stmt)
        # 同步写 instruments 全局代码目录（跨资产类型分发的目录, 缺失会让按 code 查
        # 类型/市场的逻辑漏掉本次 5830 只股票）; code 主键 + asset_type/market 与既有导入同口径
        instr = [{"code": r["code"], "asset_type": "stock", "market": r["market"],
                  "name": r.get("name")} for r in records]
        for i in range(0, len(instr), 1000):
            stmt = mysql_insert(Instrument.__table__).values(instr[i:i + 1000])
            stmt = stmt.on_duplicate_key_update(
                market=stmt.inserted.market, name=stmt.inserted.name, asset_type=stmt.inserted.asset_type)
            await session.execute(stmt)
        await session.commit()

    mapping = await build_ticker_map()
    missing = [t for t in tickers if t not in mapping]
    if missing:
        raise RuntimeError(f"{len(missing)} 只股票未入库成功, 例: {missing[:5]}")
    logger.info("stocks 元数据就绪, ticker→stock_id 映射 %d 条", len(mapping))
    return dict(zip(tickers, [mapping[t] for t in tickers]))


# ----- phase 2: 日线 -----


def _transform_daily(batch: pd.DataFrame, ticker_map: dict[str, int]) -> list[dict]:
    df = batch.rename(columns=_RENAME)
    df["stock_id"] = df["ticker"].map(ticker_map)
    if df["stock_id"].isna().any():
        bad = df.loc[df["stock_id"].isna(), "ticker"].unique()[:5]
        raise RuntimeError(f"未知 ticker（先跑 --phase stocks）: {bad}")
    df["volume"] = (df["volume"] * 100).round().astype("int64")  # 手 → 股
    df["amount"] = df["amount"] * 1000  # 千元 → 元
    df["trade_date"] = pd.to_datetime(df["trade_date"]).dt.date
    records = df[list(DailyCols)].to_dict("records")
    for r in records:  # numpy 标量 → Python 原生（驱动兼容）
        r["stock_id"] = int(r["stock_id"])
        r["volume"] = int(r["volume"])
    return records


async def phase_daily(parquet: Path, ticker_map: dict[str, int]) -> int:
    import pyarrow.parquet as pq

    await check_packet()
    pf = pq.ParquetFile(parquet)
    cols = ["ticker", "date", "preclose", "open", "high", "low", "close",
            "volume", "amount", "adjfactor", "status"]
    total = pf.metadata.num_rows
    done, since_log, started = 0, 0, time.time()
    async with AsyncSessionLocal() as session:
        for batch in pf.iter_batches(batch_size=1_000_000, columns=cols):
            pdf = batch.to_pandas()
            # 按 commit 粒度切片构造 records（整批 100 万 dict 常驻会推高峰值 ~1GB）
            for start in range(0, len(pdf), DAILY_COMMIT_ROWS):
                records = _transform_daily(pdf.iloc[start:start + DAILY_COMMIT_ROWS], ticker_map)
                for i in range(0, len(records), DAILY_STMT_ROWS):
                    stmt = mysql_insert(StockDailyKline.__table__).values(records[i:i + DAILY_STMT_ROWS])
                    stmt = stmt.on_duplicate_key_update(
                        {c: stmt.inserted[c] for c in DailyCols if c not in ("stock_id", "trade_date")}
                    )
                    await session.execute(stmt)
                await session.commit()  # 每 DAILY_COMMIT_ROWS 一个事务
                done += len(records)
                since_log += len(records)
                if since_log >= 500_000:
                    rate = done / max(time.time() - started, 1e-6)
                    eta = (total - done) / max(rate, 1e-6)
                    logger.info("日线 %d/%d 行 (%.0f 行/s, ETA %.0f 分钟)", done, total, rate, eta / 60)
                    since_log = 0
            del pdf
    logger.info("日线完成: %d 行, 耗时 %.1f 分钟", total, (time.time() - started) / 60)
    return total


# ----- phase 3: 周/月线 -----


async def _write_periods(df: pd.DataFrame, ticker_map: dict[str, int], table) -> int:
    df = df.copy()
    df["stock_id"] = df["ticker"].map(ticker_map)
    if df["stock_id"].isna().any():
        raise RuntimeError("聚合结果含未知 ticker")
    df["volume"] = df["volume"].round().astype("int64")
    records = df[list(PeriodCols)].to_dict("records")
    for r in records:
        r["stock_id"] = int(r["stock_id"])
        r["volume"] = int(r["volume"])
    async with AsyncSessionLocal() as session:
        for i in range(0, len(records), DAILY_STMT_ROWS):
            stmt = mysql_insert(table.__table__).values(records[i:i + DAILY_STMT_ROWS])
            stmt = stmt.on_duplicate_key_update(
                {c: stmt.inserted[c] for c in PeriodCols if c not in ("stock_id", "trade_date")}
            )
            await session.execute(stmt)
        await session.commit()
    return len(records)


async def phase_periods(parquet: Path, ticker_map: dict[str, int]) -> tuple[int, int]:
    usecols = ["ticker", "date", "open", "high", "low", "close", "volume", "amount", "adjfactor"]
    df = pd.read_parquet(parquet, columns=usecols).rename(columns={"adjfactor": "adj_factor"})
    df = apply_unit_conversion(df)  # 手/千元 → 股/元, 契约与 aggregation/库内一致
    df["ticker"] = df["ticker"].astype("category")  # 14M 行字符串 → 5830 类目
    tickers = list(df["ticker"].unique())
    n_w = n_m = 0
    # 聚合按 ticker 分块: groupby 键含 ticker, 分块结果与整表等价, 中间态峰值从 ~2.5GB 降到单块几十 MB
    for i in range(0, len(tickers), PERIOD_CHUNK_TICKERS):
        part = tickers[i:i + PERIOD_CHUNK_TICKERS]
        chunk = df[df["ticker"].isin(part)]
        n_w += await _write_periods(aggregate_periods(chunk, "W"), ticker_map, StockWeeklyKline)
        n_m += await _write_periods(aggregate_periods(chunk, "M"), ticker_map, StockMonthlyKline)
        del chunk
        logger.info("周/月线聚合进度: %d/%d 只", min(i + PERIOD_CHUNK_TICKERS, len(tickers)), len(tickers))
    logger.info("周线完成: %d 行; 月线完成: %d 行", n_w, n_m)
    return n_w, n_m


# ----- phase 4: 校验 -----


def _daily_row_matches(k, row) -> bool:
    """DB ORM 行(Numeric 列为 Decimal) vs parquet 行逐字段对比 — 统一 float() 化.

    照 services/indicators/recalc.py 的既有写法; Decimal 与 float 直接混算会 TypeError.
    """
    try:
        return (
            abs(float(k.open) - float(row["open"])) < 1e-9
            and abs(float(k.high) - float(row["high"])) < 1e-9
            and abs(float(k.low) - float(row["low"])) < 1e-9
            and abs(float(k.close) - float(row["close"])) < 1e-9
            and abs(float(k.pre_close) - float(row["preclose"])) < 1e-9
            and abs(float(k.adj_factor) - float(row["adjfactor"])) < 1e-6
            and int(k.volume) == round(float(row["volume"]) * 100)
            and abs(float(k.amount) - float(row["amount"]) * 1000) < 0.001
            and k.status == row["status"]
        )
    except (TypeError, KeyError, AttributeError):
        return False


def _period_row_matches(r, e) -> bool:
    """DB 周期线行 vs 期望行(DB 日线复算) 对比. 容差覆盖 DECIMAL(12,3) 舍入半格."""
    return (
        r.trade_date == e.trade_date
        and abs(float(r.open) - float(e.open)) < 0.002
        and abs(float(r.high) - float(e.high)) < 0.002
        and abs(float(r.low) - float(e.low)) < 0.002
        and abs(float(r.close) - float(e.close)) < 0.002
        and int(r.volume) == round(float(e.volume))
        and abs(float(r.amount) - float(e.amount)) < 0.01
        and abs(float(r.adj_factor) - float(e.adj_factor)) < 1e-6
    )


async def phase_validate(parquet: Path) -> bool:
    """校验口径全部限定在 parquet 覆盖范围(股票集 + 最大日期)内, 存量数据不参与."""
    import pyarrow.compute as pc
    import pyarrow.parquet as pq

    results: list[tuple[str, bool, str]] = []

    def report(name: str, passed: bool, detail: str = "") -> None:
        results.append((name, passed, detail))
        logger.info("[%s] %s%s", "PASS" if passed else "FAIL", name, f" — {detail}" if detail else "")

    async def step(name: str, fn) -> None:
        try:
            await fn()
        except Exception as e:  # 单步异常不毒化其余校验
            report(name, False, f"步骤异常 {type(e).__name__}: {e}")

    pf = pq.ParquetFile(parquet)
    n_src = pf.metadata.num_rows
    src_tickers = pq.read_table(parquet, columns=["ticker"])["ticker"].unique().to_pylist()
    max_date = pc.max(pq.read_table(parquet, columns=["date"])["date"]).as_py().date()
    # parquet 覆盖窗口的下界: 存量股票在窗口外的历史行（如 baostock 2000-2009）属合法
    # 既有数据, 不应计入"本次导入是否正确"的对比——校验范围须与 parquet 覆盖窗口对齐。
    min_date = pc.min(pq.read_table(parquet, columns=["date"])["date"]).as_py().date()

    full_map = await build_ticker_map()
    id_list = [full_map[t] for t in src_tickers if t in full_map]

    # 1. stocks 覆盖 + market 后缀一致
    async def check_stocks() -> None:
        async with AsyncSessionLocal() as session:
            rows = (await session.execute(
                select(Stock.id, Stock.code, Stock.market).where(Stock.code.in_(t.split(".")[0] for t in src_tickers))
            )).all()
        db_keys = {f"{code}.{market}" for _, code, market in rows}
        missing = [t for t in src_tickers if t not in db_keys]
        wrong_market = [t for t in src_tickers if t not in missing and t not in full_map]
        report("stocks 元数据覆盖+market", not missing and not wrong_market,
               f"缺失 {len(missing)} 市场错配 {len(wrong_market)}"
               + (f", 例: {missing[:3]}{wrong_market[:3]}" if missing or wrong_market else ""))

    await step("stocks 元数据覆盖+market", check_stocks)

    # 2. 日线行数 == parquet 行数（限定股票集 + 最大日期）
    async def check_daily_count() -> None:
        count = 0
        async with AsyncSessionLocal() as session:
            for i in range(0, len(id_list), 1000):
                count += (await session.execute(
                    select(func.count()).select_from(StockDailyKline).where(
                        StockDailyKline.stock_id.in_(id_list[i:i + 1000]),
                        StockDailyKline.trade_date >= min_date,
                        StockDailyKline.trade_date <= max_date)
                )).scalar()
        report("日线行数(限定口径)", count == n_src, f"DB {count} vs parquet {n_src}")

    await step("日线行数(限定口径)", check_daily_count)

    # 3. 抽样逐字段对比（强制含 600519.SH 验证存量覆盖）
    async def check_sample() -> None:
        forced = pq.read_table(parquet, filters=[("ticker", "=", "600519.SH")]).to_pandas().tail(1)
        tail_group = pf.read_row_group(pf.metadata.num_row_groups - 1).to_pandas()
        pool = pd.concat([tail_group.sample(n=min(99, len(tail_group)), random_state=42), forced])
        mismatches = 0
        async with AsyncSessionLocal() as session:
            for _, row in pool.iterrows():
                sid = full_map.get(row["ticker"])
                if sid is None:
                    mismatches += 1
                    continue
                k = (await session.execute(
                    select(StockDailyKline).where(
                        StockDailyKline.stock_id == sid, StockDailyKline.trade_date == row["date"].date())
                )).scalar_one_or_none()
                if k is None or not _daily_row_matches(k, row):
                    mismatches += 1
        report("抽样 100 行对比", mismatches == 0, f"{mismatches} 行不一致")

    await step("抽样 100 行对比", check_sample)

    # 4/5. 全量 SUM + MAX(adj_factor)（限定口径; pyarrow 列式求和免全表进内存）
    async def check_sums() -> None:
        va = pq.read_table(parquet, columns=["volume", "amount"])
        src_vol = round(pc.sum(va["volume"]).as_py() * 100)
        src_amt = round(pc.sum(va["amount"]).as_py() * 1000)  # float64 精度原因只比到元
        async with AsyncSessionLocal() as session:
            sums = (await session.execute(
                select(func.sum(StockDailyKline.volume), func.sum(StockDailyKline.amount),
                       func.max(StockDailyKline.adj_factor))
                .where(StockDailyKline.stock_id.in_(id_list),
                       StockDailyKline.trade_date >= min_date,
                       StockDailyKline.trade_date <= max_date)
            )).one()
        rel_vol = abs(float(sums[0]) - src_vol) / src_vol
        rel_amt = abs(float(sums[1]) - src_amt) / src_amt
        report("SUM(volume/amount)", rel_vol < 1e-9 and rel_amt < 1e-9,
               f"volume 相对误差 {rel_vol:.2e}, amount 相对误差 {rel_amt:.2e}")
        report("MAX(adj_factor)", sums[2] is not None and float(sums[2]) < 999999,
               f"max={sums[2]}（DECIMAL(12,6) 上限 999999）")

    await step("SUM(volume/amount)", check_sums)

    # 6/7. 周月线行数（两列复算）+ 跨源样本（DB 日线复算 vs DB 周线, 非 parquet 同源复算）
    async def check_period_counts() -> None:
        td = pq.read_table(parquet, columns=["ticker", "date", "volume"]).to_pandas()
        td["date"] = pd.to_datetime(td["date"])
        for freq, table in (("W", StockWeeklyKline), ("M", StockMonthlyKline)):
            tv = td[td["volume"] > 0]
            n_expect = tv.groupby([tv["ticker"], tv["date"].dt.to_period("W-FRI" if freq == "W" else "M")]).ngroups
            async with AsyncSessionLocal() as session:
                n_db = (await session.execute(select(func.count()).select_from(table))).scalar()
            report(f"{'周' if freq == 'W' else '月'}线行数", n_db == n_expect, f"DB {n_db} vs 复算 {n_expect}")

    async def check_period_sample() -> None:
        sid = full_map.get("000333.SZ")
        if sid is None:
            report("周/月线跨源样本(000333.SZ)", False, "stocks 无 000333.SZ")
            return
        for freq, table in (("W", StockWeeklyKline), ("M", StockMonthlyKline)):
            async with AsyncSessionLocal() as session:
                daily = (await session.execute(
                    select(StockDailyKline).where(StockDailyKline.stock_id == sid)
                    .order_by(StockDailyKline.trade_date)
                )).scalars().all()
                period_rows = (await session.execute(
                    select(table).where(table.stock_id == sid).order_by(table.trade_date.desc()).limit(3)
                )).scalars().all()
            src = pd.DataFrame([{
                "ticker": "000333.SZ", "date": d.trade_date, "open": float(d.open), "high": float(d.high),
                "low": float(d.low), "close": float(d.close), "volume": float(d.volume),
                "amount": float(d.amount or 0), "adj_factor": float(d.adj_factor or 0),
            } for d in daily])
            expect = aggregate_periods(src, freq).sort_values("trade_date").tail(3)
            good = len(period_rows) == len(expect) and all(
                _period_row_matches(r, e)
                for r, e in zip(period_rows, expect.iloc[::-1].itertuples())
            )
            report(f"{'周' if freq == 'W' else '月'}线跨源样本(000333.SZ 末3根, DB日线复算)", good)

    await step("周/月线行数", check_period_counts)
    await step("周/月线跨源样本", check_period_sample)

    # 8. 存量覆盖确认: 600519.SH 的 pre_close/status 已被 parquet 值填充
    async def check_overwrite() -> None:
        sid = full_map.get("600519.SH")
        if sid is None:
            report("存量数据已被覆盖(600519.SH)", False, "stocks 无 600519.SH")
            return
        async with AsyncSessionLocal() as session:
            filled = (await session.execute(
                select(func.count()).select_from(StockDailyKline)
                .where(StockDailyKline.stock_id == sid,
                       StockDailyKline.pre_close.isnot(None), StockDailyKline.status.isnot(None))
            )).scalar()
        report("存量数据已被覆盖(600519.SH)", filled > 0, f"{filled} 行带 pre_close/status")

    await step("存量数据已被覆盖", check_overwrite)

    failed = [name for name, passed, _ in results if not passed]
    logger.info("校验完成: %d 项, FAIL: %s", len(results), failed or "无")
    return not failed


# ----- 入口 -----


async def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--phase", choices=["stocks", "daily", "periods", "validate", "all"], default="all")
    ap.add_argument("--parquet", type=Path, default=DEFAULT_PARQUET)
    ap.add_argument("--with-names", action="store_true", help="stocks 阶段尝试用 akshare 补股票名称（失败不阻塞）")
    args = ap.parse_args()

    await init_db()
    if not args.parquet.exists():
        raise SystemExit(f"parquet 不存在: {args.parquet}")

    if args.phase in ("stocks", "all"):
        ticker_map = await phase_stocks(args.parquet, args.with_names)
    else:
        ticker_map = await build_ticker_map()
        if not ticker_map:
            raise SystemExit("stocks 表为空, 先跑 --phase stocks")
    if args.phase in ("daily", "all"):
        await phase_daily(args.parquet, ticker_map)
    if args.phase in ("periods", "all"):
        await phase_periods(args.parquet, ticker_map)
    if args.phase in ("validate", "all"):
        passed = await phase_validate(args.parquet)  # 口径限定在 parquet 覆盖范围, 不依赖外部映射
        sys.exit(0 if passed else 1)


if __name__ == "__main__":
    import asyncio

    asyncio.run(main())
