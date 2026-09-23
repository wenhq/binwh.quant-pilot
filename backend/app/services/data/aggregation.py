"""日/周/月线聚合 — 期末因子归一口径.

周/月线不是简单 resample：跨除权周期内 open（除权前）与 close（除权后）价格不连续，
直接聚合会导致周期线复权收益率差一个除权幅度。因此聚合前先把组内每行价格乘以
adj_factor_day / 组内期末 adj_factor（期末因子归一），使
"周期线复权 == 日线逐日复权后再重采样" 严格成立（forward/backward 皆然）。

存储语义：周期表存的是"期末因子归一 raw"——还原真实未复权价 = 存储值 ÷ ratio，
ratio = adj_factor_day / 期末 adj_factor，可由日线 adj_factor 重算，信息不丢。

口径细节：
- 聚合前过滤 volume > 0：停牌行 OHLC 为停牌参考价，会污染周 open/high/low；
  过滤后整周停牌自然无 bar（正确口径）。
- to_period 分桶而非 resample：只对实际交易日分桶，节假周自动无 bar。
- trade_date = 周期内最后"实际"交易日（非日历周五）；跨年周归其周五所在周。
"""
from __future__ import annotations

import pandas as pd

_PERIOD_RULE = {"W": "W-FRI", "M": "M"}


def aggregate_periods(df: pd.DataFrame, freq: str, *, group_col: str = "ticker") -> pd.DataFrame:
    """把日线 DataFrame 聚合为周线（freq='W'）或月线（freq='M'）。

    输入列: [group_col, date, open, high, low, close, volume, amount, adj_factor]
    （date 为 datetime64 或可解析日期；volume 单位股、amount 单位元，与库内一致）
    输出列: [group_col, trade_date, open, high, low, close, volume, amount, adj_factor]
    其中 trade_date 为该周期内最后一个有成交的交易日（date 类型）。
    """
    if freq not in _PERIOD_RULE:
        raise ValueError(f"freq must be one of {sorted(_PERIOD_RULE)}, got {freq!r}")
    required = [group_col, "date", "open", "high", "low", "close", "volume", "amount", "adj_factor"]
    missing = [c for c in required if c not in df.columns]
    if missing:
        raise ValueError(f"aggregate_periods: 输入缺少必需列 {missing}（契约见模块 docstring）")
    df = df[df["volume"] > 0].copy()
    if df.empty:
        return pd.DataFrame(
            columns=[group_col, "trade_date", "open", "high", "low", "close", "volume", "amount", "adj_factor"]
        )
    # 因子缺失会以 NaN ratio 静默污染 OHLC（first/last 跳空、amount 漏加）——显式失败优于静默污染
    if df["adj_factor"].isna().any():
        bad = df.loc[df["adj_factor"].isna(), group_col].unique()[:5]
        raise ValueError(f"aggregate_periods: adj_factor 含 NaN, 例: {list(bad)}")

    df["date"] = pd.to_datetime(df["date"])
    # first/last 依赖组内日期升序，mergesort 保持稳定
    df = df.sort_values([group_col, "date"], kind="mergesort")
    period = df["date"].dt.to_period(_PERIOD_RULE[freq])

    anchor_series = df.groupby([group_col, period.rename("__period")], sort=True)["adj_factor"].transform("last")
    ratio = df["adj_factor"] / anchor_series  # 期末因子归一：先乘再聚合（max(h_i*r_i) ≠ max(h_i)*max(r_i)）

    df = df.assign(
        open_a=df["open"] * ratio,
        high_a=df["high"] * ratio,
        low_a=df["low"] * ratio,
        close_a=df["close"] * ratio,
        amount_a=df["amount"] * ratio,
        __period=period,
    )
    g = df.groupby([group_col, "__period"], sort=True)
    out = g.agg(
        open=("open_a", "first"),
        high=("high_a", "max"),
        low=("low_a", "min"),
        close=("close_a", "last"),
        volume=("volume", "sum"),
        amount=("amount_a", "sum"),
        adj_factor=("adj_factor", "last"),
        trade_date=("date", "max"),
    ).reset_index().drop(columns="__period")
    out["trade_date"] = out["trade_date"].dt.normalize().dt.date
    out = out[[group_col, "trade_date", "open", "high", "low", "close", "volume", "amount", "adj_factor"]]
    return out.sort_values([group_col, "trade_date"], kind="mergesort").reset_index(drop=True)
