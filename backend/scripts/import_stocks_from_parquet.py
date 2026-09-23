"""全市场 A 股行情一次性初始化: data/all_stocks_daily.parquet → MySQL.

数据源口径（已验证）:
- OHLC/preclose 为不复权原始价, preclose 为交易所口径（除权日=除权参考价）
- adjfactor 为累计复权因子（后复权=价×factor）, volume 单位手, amount 单位千元
- ticker '000001.SZ' 拆 code+market 入 stocks; return/vwap 可推导不入库
- suspend 行照常入库（status 列保真）

Runbook（停服窗口执行, 避开调度器 15:05 同步）:
    cd backend
    uv run alembic upgrade head                      # 先应用迁移（加列+两张周期表）
    uv run python -m scripts.import_stocks_from_parquet --phase stocks
    uv run python -m scripts.import_stocks_from_parquet --phase daily    # 1~2 小时
    uv run python -m scripts.import_stocks_from_parquet --phase periods  # 3~8 分钟
    uv run python -m scripts.import_stocks_from_parquet --phase validate

- 幂等: 全部写入走 INSERT ... ON DUPLICATE KEY UPDATE（uq_stock_date）, 中断后重跑同 phase 即可。
- 容量: 日线 ~3-4GB + 周月线 ~1GB + binlog 放大, RDS 预留 ≥15GB。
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
    done, pending, started = 0, 0, time.time()
    async with AsyncSessionLocal() as session:
        for batch in pf.iter_batches(batch_size=1_000_000, columns=cols):
            records = _transform_daily(batch.to_pandas(), ticker_map)
            for i in range(0, len(records), DAILY_STMT_ROWS):
                stmt = mysql_insert(StockDailyKline.__table__).values(records[i:i + DAILY_STMT_ROWS])
                stmt = stmt.on_duplicate_key_update(
                    {c: stmt.inserted[c] for c in DailyCols if c not in ("stock_id", "trade_date")}
                )
                await session.execute(stmt)
                pending += min(DAILY_STMT_ROWS, len(records) - i)
                if pending >= DAILY_COMMIT_ROWS:
                    await session.commit()
                    done += pending
                    pending = 0
                    rate = done / max(time.time() - started, 1e-6)
                    eta = (total - done) / max(rate, 1e-6)
                    logger.info("日线 %d/%d 行 (%.0f 行/s, ETA %.0f 分钟)", done, total, rate, eta / 60)
        await session.commit()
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
    n_w = await _write_periods(aggregate_periods(df, "W"), ticker_map, StockWeeklyKline)
    logger.info("周线完成: %d 行", n_w)
    n_m = await _write_periods(aggregate_periods(df, "M"), ticker_map, StockMonthlyKline)
    logger.info("月线完成: %d 行", n_m)
    return n_w, n_m


# ----- phase 4: 校验 -----


async def phase_validate(parquet: Path, ticker_map: dict[str, int]) -> bool:
    import pyarrow.parquet as pq

    ok = True

    def report(name: str, passed: bool, detail: str = "") -> None:
        nonlocal ok
        ok &= passed
        logger.info("[%s] %s%s", "PASS" if passed else "FAIL", name, f" — {detail}" if detail else "")

    pf = pq.ParquetFile(parquet)
    n_src = pf.metadata.num_rows
    tickers = list(ticker_map)
    id_list = list(ticker_map.values())

    # 1. stocks 覆盖
    async with AsyncSessionLocal() as session:
        n_stocks = (await session.execute(
            select(func.count()).select_from(Stock).where(Stock.code.in_(t.split(".")[0] for t in tickers))
        )).scalar()
    report("stocks 元数据", n_stocks >= len(tickers), f"DB {n_stocks} ≥ parquet {len(tickers)}（DB 可能含存量多出股票）")

    # 2. 日线行数（分批 IN 累加, 顺带 4/5 的聚合）
    count = 0
    for i in range(0, len(id_list), 1000):
        chunk = id_list[i:i + 1000]
        async with AsyncSessionLocal() as session:
            count += (await session.execute(
                select(func.count()).select_from(StockDailyKline).where(StockDailyKline.stock_id.in_(chunk))
            )).scalar()
    extra = count - n_src
    report("日线行数", count >= n_src,
           f"DB {count} vs parquet {n_src}" + (f"（多 {extra} 行: 可能是导入窗口后新交易日残留）" if extra else ""))

    # 3. 抽样 100 行逐字段对比（强制含 600519.SH 验证存量覆盖）
    forced = pq.read_table(parquet, filters=[("ticker", "=", "600519.SH")]).to_pandas().tail(1)
    pool = pd.concat([
        pf.read_row_group(pf.metadata.num_row_groups - 1).to_pandas().sample(n=99, random_state=42),
        forced,
    ])
    mismatches = 0
    async with AsyncSessionLocal() as session:
        for _, row in pool.iterrows():
            sid = ticker_map[row["ticker"]]
            k = (await session.execute(
                select(StockDailyKline).where(
                    StockDailyKline.stock_id == sid, StockDailyKline.trade_date == row["date"].date())
            )).scalar_one_or_none()
            if k is None:
                mismatches += 1
                continue
            good = (
                abs(k.open - row["open"]) < 1e-9 and abs(k.close - row["close"]) < 1e-9
                and abs(k.high - row["high"]) < 1e-9 and abs(k.low - row["low"]) < 1e-9
                and abs(k.pre_close - row["preclose"]) < 1e-9 and abs(k.adj_factor - row["adjfactor"]) < 1e-6
                and k.volume == round(row["volume"] * 100) and abs(k.amount - row["amount"] * 1000) < 0.001
                and k.status == row["status"]
            )
            mismatches += 0 if good else 1
    report("抽样 100 行对比", mismatches == 0, f"{mismatches} 行不一致")

    # 4/5. 全量聚合 sum + MAX(adj_factor)（pyarrow 列式求和, 免全表进内存）
    import pyarrow.compute as pc

    va = pq.read_table(parquet, columns=["volume", "amount"])
    src_vol = round(pc.sum(va["volume"]).as_py() * 100)
    src_amt = round(pc.sum(va["amount"]).as_py() * 1000)  # float64 精度原因只比到元
    async with AsyncSessionLocal() as session:
        sums = (await session.execute(
            select(func.sum(StockDailyKline.volume), func.sum(StockDailyKline.amount),
                   func.max(StockDailyKline.adj_factor))
        )).one()
    rel_vol = abs(sums[0] - src_vol) / src_vol
    rel_amt = abs(float(sums[1]) - src_amt) / src_amt
    report("SUM(volume/amount)", rel_vol < 1e-9 and rel_amt < 1e-9,
           f"volume 相对误差 {rel_vol:.2e}, amount 相对误差 {rel_amt:.2e}")
    report("MAX(adj_factor)", sums[2] is not None and float(sums[2]) < 999999, f"max={sums[2]}（DECIMAL(12,6) 上限 999999）")

    # 6/7. 周月线行数 + 样本值对比（复算聚合对比 DB）
    usecols = ["ticker", "date", "open", "high", "low", "close", "volume", "amount", "adjfactor"]
    agg_src = pd.read_parquet(parquet, columns=usecols).rename(columns={"adjfactor": "adj_factor"})
    for freq, table, n_expect in (("W", StockWeeklyKline, None), ("M", StockMonthlyKline, None)):
        expect = aggregate_periods(agg_src, freq)
        async with AsyncSessionLocal() as session:
            n_db = (await session.execute(select(func.count()).select_from(table))).scalar()
        report(f"{'周' if freq == 'W' else '月'}线行数", n_db == len(expect), f"DB {n_db} vs 复算 {len(expect)}")

        # 样本: 000333.SZ（多次除权）最后 3 根 bar 逐字段对比
        sid = ticker_map["000333.SZ"]
        exp = expect[expect["ticker"] == "000333.SZ"].sort_values("trade_date").tail(3)
        async with AsyncSessionLocal() as session:
            rows = (await session.execute(
                select(table).where(table.stock_id == sid).order_by(table.trade_date.desc()).limit(3)
            )).scalars().all()
        good = len(rows) == len(exp) and all(
            r.trade_date == e.trade_date and abs(r.open - e.open) < 1e-9 and abs(r.close - e.close) < 1e-9
            and abs(r.high - e.high) < 1e-9 and abs(r.low - e.low) < 1e-9
            and r.volume == round(e.volume) and abs(r.amount - e.amount) < 0.001
            and abs(r.adj_factor - e.adj_factor) < 1e-6
            for r, e in zip(rows, exp.iloc[::-1].itertuples())
        )
        report(f"{'周' if freq == 'W' else '月'}线样本对比(000333.SZ 末 3 根)", good)

    # 8. 存量覆盖确认: 600519.SH 的 pre_close/status 已被 parquet 值填充
    async with AsyncSessionLocal() as session:
        filled = (await session.execute(
            select(func.count()).select_from(StockDailyKline)
            .where(StockDailyKline.stock_id == ticker_map["600519.SH"],
                   StockDailyKline.pre_close.isnot(None), StockDailyKline.status.isnot(None))
        )).scalar()
    report("存量数据已被覆盖(600519.SH)", filled > 0, f"{filled} 行带 pre_close/status")

    logger.info("校验%s", "全部通过" if ok else "存在 FAIL 项")
    return ok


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
        passed = await phase_validate(args.parquet, ticker_map)
        sys.exit(0 if passed else 1)


if __name__ == "__main__":
    import asyncio

    asyncio.run(main())
