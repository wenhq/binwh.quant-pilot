import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import get_current_user
from app.database import get_db, AsyncSessionLocal
from app.models import Stock, StockDailyKline, Index, IndexDailyKline, Etf, EtfDailyKline
from app.services.data.akshare_client import fetch_stock_daily, fetch_stock_info
from app.services.data.kline_query import CodeNotFound, KlineQueryError
from app.services.data.kline_query import search_stocks as search_stocks_service
from app.services.data.kline_query import get_klines
from app.services.data.normalizer import normalize_daily

# Router-level auth: every /data endpoint (incl. sync/import writes) requires login.
router = APIRouter(
    prefix="/data",
    tags=["data"],
    dependencies=[Depends(get_current_user)],
)
_executor = ThreadPoolExecutor(max_workers=2)


@router.post("/sync/{stock_code:str}")
async def sync_stock(stock_code: str):
    """
    Fetch daily kline from akshare and persist to MySQL.
    If stock not in DB, auto-register with basic info.
    """
    async with AsyncSessionLocal() as session:
        # Ensure stock exists
        result = await session.execute(select(Stock).where(Stock.code == stock_code))
        stock = result.scalar_one_or_none()
        if not stock:
            info = await asyncio.get_event_loop().run_in_executor(
                _executor, fetch_stock_info, stock_code
            )
            stock = Stock(code=stock_code, name=info.get("name"), market=info.get("market"))
            session.add(stock)
            await session.commit()
            await session.refresh(stock)

        # Fetch kline data in thread pool (akshare is synchronous)
        raw_df = await asyncio.get_event_loop().run_in_executor(
            _executor, fetch_stock_daily, stock_code
        )
        if raw_df.empty:
            return {"stock_code": stock_code, "synced": 0, "message": "No data returned"}

        df = normalize_daily(raw_df)

        # Upsert klines
        for _, row in df.iterrows():
            kline = StockDailyKline(
                stock_id=stock.id,
                trade_date=row["trade_date"],
                open=row["open"],
                close=row["close"],
                high=row["high"],
                low=row["low"],
                volume=int(row["volume"]),
                amount=row.get("amount"),
                adj_factor=None,  # original unadjusted
            )
            await session.merge(kline)

        await session.commit()

    return {"stock_code": stock_code, "synced": len(df)}


@router.get("/stocks/search")
async def search_stocks(q: str = "", limit: int = 20):
    """按代码前缀搜索股票（K 线页代码联想输入）。

    名称大面积为 NULL（全市场导入未带名），故只按代码匹配；q 非数字时返回空列表
    （输入框边打边搜时联想自然收敛）。限量默认 20。
    """
    async with AsyncSessionLocal() as session:
        stocks = await search_stocks_service(session, q, limit)
    return {"stocks": stocks}


@router.get("/stock/{stock_code:str}/daily")
async def get_daily_klines(
    stock_code: str,
    limit: int = 100,
    start: date | None = None,
    end: date | None = None,
    period: str = "daily",
    adjust_mode: str = "forward",
):
    """Return klines for a stock from MySQL (period: daily/weekly/monthly).

    start/end 为闭区间; 均不给时取最近 limit 根; 复权口径默认前复权(看图无除权跳空)。
    响应回显 period/adjust_mode, 调用方无需猜测当前口径。
    """
    async with AsyncSessionLocal() as session:
        try:
            return await get_klines(
                session, "stock", stock_code,
                start=start, end=end, period=period, adjust_mode=adjust_mode, limit=limit,
            )
        except CodeNotFound as e:
            raise HTTPException(status_code=404, detail=str(e))
        except KlineQueryError as e:
            raise HTTPException(status_code=400, detail=str(e))


# ----- U6: 批量导入 / 重试 / 进度 -----

_bg_tasks: dict[str, asyncio.Task] = {}


def _import_busy() -> bool:
    """batch 与 retry 共享运行态: 任一后台任务未结束或 progress 仍在跑即视为忙(防重入).

    同步模式(background=False)同样先过此闸——否则后台跑着一份、同步再起一份,
    两份任务池并发写库且 reset_progress 会互清进度(2026-09-22 审查修复)。
    """
    from app.services.bg import any_running
    from app.services.data.importer import get_progress
    return any_running(_bg_tasks, "batch", "retry") or get_progress().running


@router.post("/import/batch")
async def import_batch(background: bool = True):
    """限速并发导入整个 universe (沪深300个股 + 核心指数/ETF). 默认后台跑."""
    from app.services.data.importer import run_import
    if _import_busy():
        raise HTTPException(status_code=409, detail="import already running")
    if background:
        task = asyncio.create_task(run_import(AsyncSessionLocal))
        _bg_tasks["batch"] = task
        return {"status": "started", "background": True, "hint": "GET /data/import/progress"}
    prog = await run_import(AsyncSessionLocal)
    return prog.to_dict()


@router.post("/import/retry")
async def import_retry(background: bool = True):
    """重试 import_errors 中 retried_at IS NULL 的标的 (仅成功时回写 retried_at)."""
    from app.services.data.importer import retry_errors
    if _import_busy():
        raise HTTPException(status_code=409, detail="import already running")
    if background:
        task = asyncio.create_task(retry_errors(AsyncSessionLocal))
        _bg_tasks["retry"] = task
        return {"status": "started", "background": True}
    prog = await retry_errors(AsyncSessionLocal)
    return prog.to_dict()


@router.get("/import/progress")
async def import_progress():
    """轮询导入进度 (含最近失败列表)."""
    from app.services.data.importer import get_progress
    return get_progress().to_dict()


# ----- U7: 指数 / ETF 查询接口 -----


@router.get("/index/{index_code:str}/daily")
async def get_index_klines(index_code: str, limit: int = 120):
    """Return daily klines for an index from MySQL."""
    async with AsyncSessionLocal() as session:
        result = await session.execute(select(Index).where(Index.code == index_code))
        index = result.scalar_one_or_none()
        if not index:
            raise HTTPException(status_code=404, detail="Index not found")
        klines = await session.execute(
            select(IndexDailyKline)
            .where(IndexDailyKline.index_id == index.id)
            .order_by(IndexDailyKline.trade_date.desc())
            .limit(limit)
        )
        data = [
            {
                "trade_date": str(k.trade_date),
                "open": float(k.open),
                "close": float(k.close),
                "high": float(k.high),
                "low": float(k.low),
                "volume": k.volume,
                "amount": float(k.amount) if k.amount else None,
            }
            for k in klines.scalars().all()
        ]
        return {"index_code": index.code, "name": index.name, "data": data[::-1]}


@router.get("/etf/{etf_code:str}/daily")
async def get_etf_klines(etf_code: str, limit: int = 120):
    """Return daily klines for an ETF from MySQL."""
    async with AsyncSessionLocal() as session:
        result = await session.execute(select(Etf).where(Etf.code == etf_code))
        etf = result.scalar_one_or_none()
        if not etf:
            raise HTTPException(status_code=404, detail="ETF not found")
        klines = await session.execute(
            select(EtfDailyKline)
            .where(EtfDailyKline.etf_id == etf.id)
            .order_by(EtfDailyKline.trade_date.desc())
            .limit(limit)
        )
        data = [
            {
                "trade_date": str(k.trade_date),
                "open": float(k.open),
                "close": float(k.close),
                "high": float(k.high),
                "low": float(k.low),
                "volume": k.volume,
                "amount": float(k.amount) if k.amount else None,
                "adj_factor": float(k.adj_factor) if k.adj_factor else None,
            }
            for k in klines.scalars().all()
        ]
        return {"etf_code": etf.code, "name": etf.name, "tracks": etf.tracks, "data": data[::-1]}


@router.get("/etfs")
async def list_etfs():
    """List all ETFs with latest close and change."""
    async with AsyncSessionLocal() as session:
        etfs = (await session.execute(select(Etf))).scalars().all()
        if not etfs:
            return {"etfs": []}

        # 单查询取每只 ETF 最近 2 根 K 线(MySQL 8 窗口函数),消除逐 ETF 的 N+1 查询(TD-05)
        etf_ids = [e.id for e in etfs]
        rn = func.row_number().over(
            partition_by=EtfDailyKline.etf_id,
            order_by=EtfDailyKline.trade_date.desc(),
        ).label("rn")
        top2 = (
            select(EtfDailyKline, rn)
            .where(EtfDailyKline.etf_id.in_(etf_ids))
            .subquery()
        )
        rows = (
            await session.execute(
                select(top2).where(top2.c.rn <= 2).order_by(top2.c.etf_id, top2.c.trade_date.desc())
            )
        ).all()

        by_etf: dict[int, list] = {}
        for row in rows:
            by_etf.setdefault(row.etf_id, []).append(row)

        result = []
        for etf in etfs:
            latest = by_etf.get(etf.id, [])
            if not latest:
                continue
            close = float(latest[0].close)
            prev = float(latest[1].close) if len(latest) > 1 else close
            change_pct = ((close - prev) / prev * 100) if prev else 0
            result.append({
                "code": etf.code,
                "name": etf.name,
                "tracks": etf.tracks,
                "latest_close": close,
                "change_pct": round(change_pct, 2),
            })
        return {"etfs": result}
