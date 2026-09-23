"""aggregation.py 周/月线聚合口径测试（纯 pandas, 不触 DB）.

重点覆盖: 停牌行过滤、期末因子归一（跨除权周）、label=最后实际交易日、月线边界。
"""
from datetime import date

import pandas as pd
import pytest

from app.services.data.aggregation import aggregate_periods


def _daily(rows: list[tuple[str, str, float, float, float, float, float, float, float]]) -> pd.DataFrame:
    """(ticker, date, open, high, low, close, volume, amount, adj_factor) → 日线 df."""
    return pd.DataFrame(rows, columns=["ticker", "date", "open", "high", "low", "close",
                                       "volume", "amount", "adj_factor"])


def test_basic_weekly_aggregation():
    # 2024-01 前两周: 周一~周五
    df = _daily([
        ("000001.SZ", "2024-01-02", 10.0, 11.0, 9.5, 10.5, 100, 1000.0, 1.0),
        ("000001.SZ", "2024-01-03", 10.5, 12.0, 10.0, 11.0, 200, 2000.0, 1.0),
        ("000001.SZ", "2024-01-08", 11.0, 11.5, 10.5, 11.2, 300, 3000.0, 1.0),
    ])
    out = aggregate_periods(df, "W")
    assert len(out) == 2
    w1, w2 = out.iloc[0], out.iloc[1]
    # 第一周: open=首日 open, close=末日 close, high/low 跨日极值, trade_date=实际最后交易日
    assert w1["trade_date"] == date(2024, 1, 3)  # 周三, 非日历周五 01-05
    assert (w1["open"], w1["high"], w1["low"], w1["close"]) == (10.0, 12.0, 9.5, 11.0)
    assert w1["volume"] == 300 and w1["amount"] == 3000.0
    assert w2["trade_date"] == date(2024, 1, 8)
    assert w1["adj_factor"] == 1.0


def test_suspend_rows_excluded_and_silent_week_dropped():
    # 第一周周一~周三交易; 周四停牌行(参考价)不参与聚合; 第二周整周停牌 → 无 bar
    df = _daily([
        ("000001.SZ", "2024-01-08", 10.0, 10.0, 10.0, 10.0, 0, 0.0, 1.0),   # 停牌参考价
        ("000001.SZ", "2024-01-09", 10.2, 10.8, 10.1, 10.6, 100, 1000.0, 1.0),
        ("000001.SZ", "2024-01-10", 10.6, 10.9, 10.4, 10.7, 100, 1100.0, 1.0),
        ("000001.SZ", "2024-01-15", 10.7, 10.7, 10.7, 10.7, 0, 0.0, 1.0),   # 整周停牌
        ("000001.SZ", "2024-01-16", 10.7, 10.7, 10.7, 10.7, 0, 0.0, 1.0),
    ])
    out = aggregate_periods(df, "W")
    assert len(out) == 1
    row = out.iloc[0]
    # 停牌参考价 10.0 不得成为周 open/high
    assert row["trade_date"] == date(2024, 1, 10)
    assert (row["open"], row["high"], row["low"], row["close"]) == (10.2, 10.9, 10.1, 10.7)
    assert row["volume"] == 200


def test_period_anchor_normalization_across_ex_date():
    """跨除权周: 周三除权 factor 1.0→2.0, 周线须按期末因子 2.0 归一,
    使 周线复权 == 日线逐日复权后重采样."""
    df = _daily([
        ("000001.SZ", "2024-01-08", 10.0, 10.5, 9.8, 10.2, 100, 1000.0, 1.0),  # 除权前
        ("000001.SZ", "2024-01-09", 10.2, 10.6, 10.0, 10.4, 100, 1000.0, 1.0),  # 除权前
        ("000001.SZ", "2024-01-10", 5.4, 5.6, 5.2, 5.5, 200, 1100.0, 2.0),      # 除权日(参考价减半)
        ("000001.SZ", "2024-01-11", 5.5, 5.7, 5.3, 5.6, 200, 1100.0, 2.0),
    ])
    out = aggregate_periods(df, "W")
    assert len(out) == 1
    row = out.iloc[0]
    assert row["adj_factor"] == 2.0  # 期末因子
    # 归一后: 周一 open 10.0×(1/2)=5.0, 除权日 open 5.4×(2/2)=5.4 → 周 open=5.0
    assert row["open"] == pytest.approx(5.0)
    # close = 末日 5.6×1 = 5.6（真实未复权 close）
    assert row["close"] == pytest.approx(5.6)
    # high = max(10.5/2, 10.6/2, 5.6, 5.7) = 5.7; low = min(9.8/2, 10.0/2, 5.2, 5.3) = 4.9
    assert row["high"] == pytest.approx(5.7)
    assert row["low"] == pytest.approx(4.9)
    # 与"日线逐日后复权再重采样"一致: 后复权 close 序列 20.4, 20.8, 11.0, 11.2 → 末日 11.2
    # 周线后复权 close = 存储值 × 期末因子 = 5.6×2 = 11.2 ✓
    assert row["close"] * row["adj_factor"] == pytest.approx(11.2)
    # volume 不缩放
    assert row["volume"] == 600


def test_monthly_label_is_last_trading_day():
    # 2 月春节收假晚: 月内最后交易日 02-28, label 须为 02-28 而非月末 02-29
    df = _daily([
        ("000001.SZ", "2024-02-01", 10.0, 10.5, 9.8, 10.2, 100, 1000.0, 1.0),
        ("000001.SZ", "2024-02-28", 10.2, 10.6, 10.0, 10.4, 100, 1000.0, 1.0),
    ])
    out = aggregate_periods(df, "M")
    assert len(out) == 1
    assert out.iloc[0]["trade_date"] == date(2024, 2, 28)
    assert out.iloc[0]["close"] == pytest.approx(10.4)


def test_empty_input_and_custom_group_col():
    assert aggregate_periods(_daily([]), "W").empty
    df = _daily([
        ("600519.SH", "2024-01-02", 1700.0, 1720.0, 1690.0, 1710.0, 10, 17000.0, 1.0),
    ])
    out = aggregate_periods(df.rename(columns={"ticker": "code"}), "W", group_col="code")
    assert out.iloc[0]["code"] == "600519.SH"


def test_cross_year_week_belongs_to_friday_week():
    # 2023-12-29(周五) 与 2024-01-01(周一+元旦): 分属两周, 跨年周不按自然年强切
    df = _daily([
        ("000001.SZ", "2023-12-29", 9.0, 9.1, 8.9, 9.0, 100, 900.0, 1.0),
        ("000001.SZ", "2024-01-02", 9.0, 9.2, 8.9, 9.1, 100, 910.0, 1.0),
    ])
    out = aggregate_periods(df, "W")
    assert list(out["trade_date"]) == [date(2023, 12, 29), date(2024, 1, 2)]


def test_missing_required_column_raises():
    df = _daily([("000001.SZ", "2024-01-02", 10.0, 10.5, 9.8, 10.2, 100, 1000.0, 1.0)])
    with pytest.raises(ValueError, match="缺少必需列"):
        aggregate_periods(df.drop(columns=["adj_factor"]), "W")
    with pytest.raises(ValueError, match="缺少必需列"):
        aggregate_periods(df.drop(columns=["volume"]), "M")


def test_nan_adj_factor_raises_instead_of_silent_pollution():
    # 因子缺失若静默降级会以 NaN ratio 污染 OHLC —— 必须显式失败
    df = _daily([
        ("000001.SZ", "2024-01-02", 10.0, 10.5, 9.8, 10.2, 100, 1000.0, 1.0),
        ("000001.SZ", "2024-01-03", 10.2, 10.6, 10.0, 10.4, 100, 1000.0, float("nan")),
    ])
    with pytest.raises(ValueError, match="adj_factor 含 NaN"):
        aggregate_periods(df, "W")


def test_unit_conversion_contract():
    """U1 回归: apply_unit_conversion 手/千元 → 股/元, aggregation 输出保持库内口径."""
    from scripts.import_stocks_from_parquet import apply_unit_conversion

    df = _daily([
        ("000001.SZ", "2024-01-02", 10.0, 10.5, 9.8, 10.2, 241922.76, 580249.4715, 1.0),
        ("000001.SZ", "2024-01-03", 10.2, 10.6, 10.0, 10.4, 121881.14, 162229.7839, 1.0),
    ])
    converted = apply_unit_conversion(df)
    # 精确整数: 手×100 无舍入漂移
    assert converted["volume"].tolist() == [24192276.0, 12188114.0]
    assert converted["amount"].tolist() == [580249471.5, 162229783.9]
    out = aggregate_periods(converted, "W")
    assert out.iloc[0]["volume"] == 24192276.0 + 12188114.0
    assert out.iloc[0]["amount"] == pytest.approx(580249471.5 + 162229783.9)
