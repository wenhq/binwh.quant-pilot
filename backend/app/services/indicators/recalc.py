"""indicator_values 重算 — 调度器与手动导入共用的单一实现(FR-IND-007).

此前该逻辑只有调度器路径存在(scheduler._recalc_indicators),手动导入
(/data/import/batch、/import/retry)写完 K 线后不重算,指标缓存滞留旧值——
FR-IND-007/AC-06 名不副实。提取到此供两条链路共用。

时间口径约定: 指标行不带时间戳,trade_date 为上海交易日;缓存桶写入口径
与 adjust_mode 分桶规则见 docs/database-design.md §3.11。
"""
from __future__ import annotations

import pandas as pd
from sqlalchemy import delete, select

from app.models import Etf, EtfDailyKline, Index, IndexDailyKline, IndicatorValue, Stock, StockDailyKline
from app.services.indicators import adjust, atr, bollinger, keltner, macd, rsi

# 缓存桶写入口径(调度器调用/迁移回填/端点缺省三处一致的唯一规则来源)
DEFAULT_MODE_BY_TYPE = {"etf": "forward", "index": "none", "stock": "none"}


def compose_indicator_frame(df: pd.DataFrame, adjust_mode: str) -> pd.DataFrame:
    """复权 + 计算全部指标,返回带指标列的 DataFrame(调度器与回填共用)."""
    if adjust_mode != "none" and "adj_factor" in df.columns and df["adj_factor"].notna().any():
        df = adjust(df, adjust_mode)

    m = macd(df["close"])
    r = rsi(df["close"])
    b = bollinger(df["close"])
    k = keltner(df["close"], df["high"], df["low"])
    a = atr(df["high"], df["low"], df["close"])

    df = df.copy()
    df["macd_dif"] = m["dif"]
    df["macd_dea"] = m["dea"]
    df["macd_hist"] = m["hist"]
    df["rsi"] = r
    df["boll_upper"] = b["upper"]
    df["boll_mid"] = b["mid"]
    df["boll_lower"] = b["lower"]
    df["keltner_upper"] = k["upper"]
    df["keltner_mid"] = k["mid"]
    df["keltner_lower"] = k["lower"]
    df["atr"] = a
    return df


async def recalc_indicators(session, asset_type: str, entity_id: int, code: str, adjust_mode: str) -> int:
    """查询标的全量 K 线,重算指标并整桶替换 indicator_values(同口径).返回写入行数."""
    if asset_type == "etf":
        rows = (
            await session.execute(
                select(EtfDailyKline)
                .where(EtfDailyKline.etf_id == entity_id)
                .order_by(EtfDailyKline.trade_date.asc())
            )
        ).scalars().all()
    elif asset_type == "index":
        rows = (
            await session.execute(
                select(IndexDailyKline)
                .where(IndexDailyKline.index_id == entity_id)
                .order_by(IndexDailyKline.trade_date.asc())
            )
        ).scalars().all()
    elif asset_type == "stock":
        rows = (
            await session.execute(
                select(StockDailyKline)
                .where(StockDailyKline.stock_id == entity_id)
                .order_by(StockDailyKline.trade_date.asc())
            )
        ).scalars().all()
    else:
        return 0

    if not rows:
        return 0

    df = pd.DataFrame([{
        "trade_date": row.trade_date,
        "open": float(row.open),
        "high": float(row.high),
        "low": float(row.low),
        "close": float(row.close),
        "volume": int(row.volume),
        "amount": float(row.amount) if row.amount else None,
        "adj_factor": float(row.adj_factor) if getattr(row, "adj_factor", None) else None,
    } for row in rows])

    df = compose_indicator_frame(df, adjust_mode)
    df = df.dropna(subset=["macd_dif", "rsi", "boll_upper", "keltner_upper", "atr"], how="all")
    if df.empty:
        return 0

    # 仅替换同一复权口径的桶 (indicator_values 按 adjust_mode 分桶, 见 docs/database-design.md §3.11)
    await session.execute(delete(IndicatorValue).where(
        IndicatorValue.asset_type == asset_type,
        IndicatorValue.code == code,
        IndicatorValue.adjust_mode == adjust_mode,
    ))

    records = []
    for _, row in df.iterrows():
        records.append({
            "asset_type": asset_type,
            "code": code,
            "adjust_mode": adjust_mode,
            "trade_date": row["trade_date"],
            "macd_dif": round(row["macd_dif"], 6) if pd.notna(row.get("macd_dif")) else None,
            "macd_dea": round(row["macd_dea"], 6) if pd.notna(row.get("macd_dea")) else None,
            "macd_hist": round(row["macd_hist"], 6) if pd.notna(row.get("macd_hist")) else None,
            "rsi": round(row["rsi"], 4) if pd.notna(row.get("rsi")) else None,
            "boll_upper": round(row["boll_upper"], 6) if pd.notna(row.get("boll_upper")) else None,
            "boll_mid": round(row["boll_mid"], 6) if pd.notna(row.get("boll_mid")) else None,
            "boll_lower": round(row["boll_lower"], 6) if pd.notna(row.get("boll_lower")) else None,
            "keltner_upper": round(row["keltner_upper"], 6) if pd.notna(row.get("keltner_upper")) else None,
            "keltner_mid": round(row["keltner_mid"], 6) if pd.notna(row.get("keltner_mid")) else None,
            "keltner_lower": round(row["keltner_lower"], 6) if pd.notna(row.get("keltner_lower")) else None,
            "atr": round(row["atr"], 6) if pd.notna(row.get("atr")) else None,
        })

    session.add_all([IndicatorValue(**r) for r in records])
    return len(records)


async def recalc_for_code(session, asset_type: str, code: str, adjust_mode: str | None = None) -> int:
    """按 asset_type+code 解析实体并重算指标;实体或 K 线缺失时静默返回 0.

    缺省口径取该资产类型的缓存写入口径(DEFAULT_MODE_BY_TYPE),
    与调度器/迁移回填保持同一规则。
    """
    mode = adjust_mode or DEFAULT_MODE_BY_TYPE.get(asset_type)
    if not mode:
        return 0

    entity_id: int | None = None
    if asset_type == "etf":
        entity = (await session.execute(select(Etf).where(Etf.code == code))).scalar_one_or_none()
        entity_id = entity.id if entity else None
    elif asset_type == "index":
        entity = (await session.execute(select(Index).where(Index.code == code))).scalar_one_or_none()
        entity_id = entity.id if entity else None
    elif asset_type == "stock":
        entity = (await session.execute(select(Stock).where(Stock.code == code))).scalar_one_or_none()
        entity_id = entity.id if entity else None

    if entity_id is None:
        return 0
    return await recalc_indicators(session, asset_type, entity_id, code, mode)
