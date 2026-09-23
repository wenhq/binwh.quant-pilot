"""导入脚本转换/对比关键路径测试（纯函数, 不触 DB）.

覆盖: _transform_daily 单位换算与类型转换（U5）、_daily_row_matches 的 Decimal 兼容（U2）、
周/月线按 ticker 分块聚合与整表等价（U3）。
"""
from datetime import date, datetime
from decimal import Decimal
from types import SimpleNamespace

import pandas as pd
import pytest

from app.services.data.aggregation import aggregate_periods
from scripts.import_stocks_from_parquet import (
    _daily_row_matches,
    _period_row_matches,
    _transform_daily,
    apply_unit_conversion,
)


def _parquet_batch(rows: list[tuple], n: int = 1) -> pd.DataFrame:
    """构造 _transform_daily 的输入（parquet 原始列名/单位: 手、千元、datetime64）."""
    df = pd.DataFrame(rows * n, columns=[
        "ticker", "date", "preclose", "open", "high", "low", "close",
        "volume", "amount", "adjfactor", "status"])
    df["date"] = pd.to_datetime(df["date"])
    return df


def test_transform_daily_units_and_types():
    batch = _parquet_batch([("000001.SZ", "2010-01-04", 22.45, 22.5, 23.0, 22.2, 22.8,
                             241922.76, 580249.4715, 22.040431, "trade")])
    records = _transform_daily(batch, {"000001.SZ": 7})
    assert len(records) == 1
    r = records[0]
    # 换算精确: 手×100、千元×1000
    assert r["volume"] == 24192276 and isinstance(r["volume"], int)
    assert r["amount"] == 580249471.5
    assert r["pre_close"] == 22.45 and r["adj_factor"] == 22.040431
    assert r["status"] == "trade" and r["stock_id"] == 7
    # date 列转 datetime.date（驱动 DATE 绑定要求）
    assert r["trade_date"] == date(2010, 1, 4)
    # numpy 标量不外泄（aiomysql 驱动只接受 Python 原生标量）
    for v in r.values():
        assert type(v) in (int, float, str, date)


def test_transform_daily_unknown_ticker_raises():
    batch = _parquet_batch([("999999.XX", "2010-01-04", 1, 1, 1, 1, 1, 10, 10, 1, "trade")])
    with pytest.raises(RuntimeError, match="未知 ticker"):
        _transform_daily(batch, {"000001.SZ": 7})


def test_daily_row_matches_with_decimal_orm_row():
    """U2 回归: Numeric 列返回 Decimal, 与 float 直接混算会 TypeError."""
    k = SimpleNamespace(
        open=Decimal("22.500"), high=Decimal("23.000"), low=Decimal("22.200"),
        close=Decimal("22.800"), pre_close=Decimal("22.450"), adj_factor=Decimal("22.040431"),
        volume=24192276, amount=Decimal("580249471.500"), status="trade")
    row = {"open": 22.5, "high": 23.0, "low": 22.2, "close": 22.8, "preclose": 22.45,
           "adjfactor": 22.040431, "volume": 241922.76, "amount": 580249.4715, "status": "trade"}
    assert _daily_row_matches(k, row) is True
    assert _daily_row_matches(SimpleNamespace(**{**k.__dict__, "close": Decimal("9.9")}), row) is False
    assert _daily_row_matches(SimpleNamespace(**{**k.__dict__, "status": "suspend"}), row) is False


def test_period_row_matches_tolerance():
    e = SimpleNamespace(trade_date=date(2024, 1, 5), open=10.0, high=10.5, low=9.8,
                        close=10.2, volume=300, amount=3000.0, adj_factor=1.0)
    r = SimpleNamespace(trade_date=date(2024, 1, 5), open=Decimal("10.000"), high=Decimal("10.500"),
                        low=Decimal("9.800"), close=Decimal("10.200"), volume=300,
                        amount=Decimal("3000.000"), adj_factor=Decimal("1.000000"))
    assert _period_row_matches(r, e) is True
    # DECIMAL(12,3) 舍入半格(0.0005)内可容忍, 超过 0.002 判不一致
    r2 = SimpleNamespace(**{**r.__dict__, "open": Decimal("10.002")})
    assert _period_row_matches(r2, e) is False


def test_chunked_period_aggregation_equals_full():
    """U3 等价性: 按 ticker 分块调用 aggregate_periods == 整表聚合."""
    rows = []
    for i, tk in enumerate(["000001.SZ", "000333.SZ", "600519.SH"]):
        for d in ("2024-01-02", "2024-01-03", "2024-01-08"):
            rows.append((tk, d, 10.0 + i, 10.5 + i, 9.8 + i, 10.2 + i, 100 + i, 1000.0 + i, 1.0 + i * 0.1))
    src = pd.DataFrame(rows, columns=["ticker", "date", "open", "high", "low", "close",
                                      "volume", "amount", "adj_factor"])
    full = aggregate_periods(src, "W")
    parts = [
        aggregate_periods(src[src["ticker"].isin(["000001.SZ", "000333.SZ"])], "W"),
        aggregate_periods(src[src["ticker"].isin(["600519.SH"])], "W"),
    ]
    chunked = pd.concat(parts).sort_values(["ticker", "trade_date"]).reset_index(drop=True)
    pd.testing.assert_frame_equal(
        full.sort_values(["ticker", "trade_date"]).reset_index(drop=True), chunked)
