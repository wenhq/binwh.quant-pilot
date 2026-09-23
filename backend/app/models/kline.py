from datetime import date

from sqlalchemy import BigInteger, Date, ForeignKey, Numeric, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class StockDailyKline(Base):
    __tablename__ = "stock_daily_klines"
    __table_args__ = (
        UniqueConstraint("stock_id", "trade_date", name="uq_stock_date"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    stock_id: Mapped[int] = mapped_column(
        ForeignKey("stocks.id", ondelete="CASCADE"), nullable=False, index=True
    )
    trade_date: Mapped[date] = mapped_column(Date, nullable=False)
    open: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    close: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    high: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    low: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    volume: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    amount: Mapped[float | None] = mapped_column(Numeric(20, 3), nullable=True)
    adj_factor: Mapped[float | None] = mapped_column(Numeric(12, 6), nullable=True)
    # 交易所口径昨收（除权日为除权参考价，不可由 OHLC 推导）
    pre_close: Mapped[float | None] = mapped_column(Numeric(12, 3), nullable=True)
    # 当日事件标记: trade/suspend/XD/XR/DR/N
    status: Mapped[str | None] = mapped_column(String(16), nullable=True)

    stock: Mapped["Stock"] = relationship(back_populates="klines")


class StockWeeklyKline(Base):
    """股票周线。OHLCV/amount 为"期末因子归一 raw"（见 services/data/aggregation.py），
    trade_date 为周内最后一个有成交的交易日。复权口径与日线统一：读取期乘
    adj_factor/latest 即前复权，乘 adj_factor 即后复权。"""

    __tablename__ = "stock_weekly_klines"
    __table_args__ = (
        UniqueConstraint("stock_id", "trade_date", name="uq_stock_date"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    stock_id: Mapped[int] = mapped_column(
        ForeignKey("stocks.id", ondelete="CASCADE"), nullable=False, index=True
    )
    trade_date: Mapped[date] = mapped_column(Date, nullable=False)
    open: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    close: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    high: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    low: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    volume: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    amount: Mapped[float | None] = mapped_column(Numeric(20, 3), nullable=True)
    adj_factor: Mapped[float | None] = mapped_column(Numeric(12, 6), nullable=True)


class StockMonthlyKline(Base):
    """股票月线。结构/口径与周线一致（trade_date 为月内最后一个有成交的交易日）。"""

    __tablename__ = "stock_monthly_klines"
    __table_args__ = (
        UniqueConstraint("stock_id", "trade_date", name="uq_stock_date"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    stock_id: Mapped[int] = mapped_column(
        ForeignKey("stocks.id", ondelete="CASCADE"), nullable=False, index=True
    )
    trade_date: Mapped[date] = mapped_column(Date, nullable=False)
    open: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    close: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    high: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    low: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    volume: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    amount: Mapped[float | None] = mapped_column(Numeric(20, 3), nullable=True)
    adj_factor: Mapped[float | None] = mapped_column(Numeric(12, 6), nullable=True)


from app.models.stock import Stock  # noqa: E402,F401
