"""K 线查询服务 — 代码搜索 + 按资产/周期/复权/日期区间的 K 线读取.

定位: 读取期能力（区别于 importer 的写入口径），供前端 K 线页面使用。
数据已在库（全市场 14.5M 日线 + 369 万周/月线），本服务不依赖任何外部数据源。

口径约定（详见 docs/database-design.md）:
- 周期读专用表: daily→stock_daily_klines, weekly→stock_weekly_klines,
  monthly→stock_monthly_klines（周月线为"期末因子归一 raw"存储, §3.17）。
- 复权在现场计算, 不物化: 复用 services/indicators/adjust.py。对周/月线表同样适用——
  周期内最后交易日的归一比恰为 1, 故其收盘价即真实价, 乘期末因子得后复权、
  除以最新因子得前复权, 与"日线逐日复权后重采样"严格一致。
- 默认前复权(页面看图口径), 与指标表"股票缺省 none"（recalc.DEFAULT_MODE_BY_TYPE）
  是有意分歧: 前者服务趋势展示, 后者服务指标计算语义。
- volume/amount 已按库级规范存储（股/元, §5.3a），本层不再换算。
"""
from __future__ import annotations

from datetime import date

import pandas as pd
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.kline import StockDailyKline, StockMonthlyKline, StockWeeklyKline
from app.models.stock import Stock
from app.services.indicators import adjust

# 周期 → (表模型, 说明)。KTD-4: 按 asset_type 参数化留缝, 本期只实现 stock。
_PERIOD_TABLES = {
    "daily": StockDailyKline,
    "weekly": StockWeeklyKline,
    "monthly": StockMonthlyKline,
}

# 已支持的资产类型（etf/index 三类表结构同构, 后续页面复用无需改本层）
_SUPPORTED_ASSET_TYPES = ("stock",)

_ADJUST_MODES = ("forward", "backward", "none")


class KlineQueryError(Exception):
    """查询期可预期失败(路由层转 404/400), 区别于未预期的 500。"""


class CodeNotFound(KlineQueryError):
    """代码在库中不存在(标的行未注册)。"""


def _to_frame(rows) -> pd.DataFrame:
    """ORM 行 → DataFrame。MySQL 的 Numeric 列返回 Decimal, 统一 float() 化
    (与 services/indicators/recalc.py 的口径一致)。"""
    if not rows:
        return pd.DataFrame(columns=["trade_date", "open", "high", "low", "close",
                                     "volume", "amount", "adj_factor"])
    return pd.DataFrame([{
        "trade_date": r.trade_date,
        "open": float(r.open),
        "high": float(r.high),
        "low": float(r.low),
        "close": float(r.close),
        "volume": int(r.volume),
        "amount": float(r.amount) if r.amount is not None else None,
        "adj_factor": float(r.adj_factor) if r.adj_factor is not None else None,
    } for r in rows])


async def search_stocks(session: AsyncSession, prefix: str, limit: int = 20) -> list[dict]:
    """按代码前缀搜索股票（限量）。名称大面积为 NULL（parquet 导入未带名），
    故只按代码匹配, 不做名称/拼音维度。

    prefix 须为数字子串: 非数字字符直接返回空列表（输入框边打边搜时天然收敛,
    也避免把任意文本送进 LIKE）。
    """
    q = (prefix or "").strip()
    if not q or not q.isdigit() or len(q) > 6:
        return []
    rows = (
        await session.execute(
            select(Stock.code, Stock.name, Stock.market)
            .where(Stock.code.startswith(q))
            .order_by(Stock.code.asc())
            .limit(limit)
        )
    ).all()
    return [{"code": code, "name": name, "market": market} for code, name, market in rows]


async def get_klines(
    session: AsyncSession,
    asset_type: str,
    code: str,
    *,
    start: date | None = None,
    end: date | None = None,
    period: str = "daily",
    adjust_mode: str = "forward",
    limit: int | None = 250,
) -> dict:
    """查询单个标的的 K 线序列（按日期升序）。

    - start/end 给定时按闭区间过滤; 都不给时取最新 limit 根; limit <= 0 表示不限制(取全量);
      limit 为 None 时用默认 250 根。
    - period: daily/weekly/monthly; adjust_mode: forward/backward/none。
    - 代码不存在 → CodeNotFound; 代码存在但无任何 K 线 → KlineQueryError('该代码暂无行情数据')。
    - 资产类型未实现(当前仅 stock) → KlineQueryError。
    """
    if asset_type not in _SUPPORTED_ASSET_TYPES:
        raise KlineQueryError(f"资产类型 {asset_type!r} 暂未支持(当前: {_SUPPORTED_ASSET_TYPES})")
    if period not in _PERIOD_TABLES:
        raise KlineQueryError(f"未知周期 {period!r}(可选: {sorted(_PERIOD_TABLES)})")
    if adjust_mode not in _ADJUST_MODES:
        raise KlineQueryError(f"未知复权口径 {adjust_mode!r}(可选: {_ADJUST_MODES})")
    if start and end and start > end:
        raise KlineQueryError("起始日期晚于结束日期")

    meta = (await session.execute(select(Stock).where(Stock.code == code))).scalar_one_or_none()
    if meta is None:
        raise CodeNotFound(f"股票代码不存在: {code}")

    table = _PERIOD_TABLES[period]
    stmt = select(table).where(table.stock_id == meta.id)
    if start is not None:
        stmt = stmt.where(table.trade_date >= start)
    if end is not None:
        stmt = stmt.where(table.trade_date <= end)

    if start is None and end is None and limit and limit > 0:
        # 无区间约束: 取最新 limit 根(先倒序取再翻正, 保证升序返回)
        # limit <= 0 视为"不限制"(前端"全部历史"档位显式传 0; 路由层的 limit 默认值
        # 不会把该语义覆盖成限量)
        stmt = stmt.order_by(table.trade_date.desc()).limit(limit)
        rows = list(reversed((await session.execute(stmt)).scalars().all()))
    else:
        stmt = stmt.order_by(table.trade_date.asc())
        rows = (await session.execute(stmt)).scalars().all()

    if not rows:
        raise KlineQueryError(f"该代码暂无{period}行情数据: {code}")

    df = _to_frame(rows)
    if adjust_mode != "none" and df["adj_factor"].notna().any():
        df = adjust(df, adjust_mode)

    data = [{
        "trade_date": r["trade_date"].isoformat(),
        "open": round(r["open"], 4),
        "high": round(r["high"], 4),
        "low": round(r["low"], 4),
        "close": round(r["close"], 4),
        "volume": int(r["volume"]),
        "amount": round(r["amount"], 2) if pd.notna(r["amount"]) else None,
    } for _, r in df.iterrows()]

    return {
        "stock_code": meta.code,
        "name": meta.name,
        "market": meta.market,
        "period": period,
        "adjust_mode": adjust_mode,
        "data": data,
    }
