"""market_regime API — 训练触发 + 状态查询.

仿 routers/data.py 的后台任务模式 (asyncio.create_task + AsyncSessionLocal).

注意：pipeline 的 import 延迟到训练函数内执行 —— 查询接口不依赖 hmmlearn，
未安装 C++ Build Tools 的环境也能正常查询历史状态。
"""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select

from app.core.dependencies import get_current_user
from app.database import AsyncSessionLocal
from app.models import RegimeRun, RegimeState

# Router-level auth: training (POST) and history queries (GET) all require login.
# Note: the hmmlearn pipeline imports stay lazy inside the handlers — the
# dependency only guards the HTTP layer and does not affect optional loading.
router = APIRouter(
    prefix="/market_regime",
    tags=["market_regime"],
    dependencies=[Depends(get_current_user)],
)
_bg_tasks: dict[str, asyncio.Task] = {}


async def _run_bg(market: str) -> None:
    from app.services.market_regime.pipeline import run_pipeline

    async with AsyncSessionLocal() as s:
        await run_pipeline(s, market)


async def _run_all_bg() -> None:
    from app.services.market_regime.pipeline import run_all_markets

    await run_all_markets(AsyncSessionLocal)


@router.post("/train/{market}")
async def train_market(market: str, background: bool = True):
    """触发单市场训练. 默认后台跑; background=False 同步等结果."""
    if market not in ("A", "HK"):
        raise HTTPException(status_code=400, detail="market 必须是 A 或 HK")
    if background:
        running = _bg_tasks.get(f"train_{market}")
        if running is not None and not running.done():
            raise HTTPException(status_code=409, detail=f"train already running for market {market}")
        _bg_tasks[f"train_{market}"] = asyncio.create_task(_run_bg(market))
        return {
            "status": "started",
            "market": market,
            "hint": f"GET /api/market_regime/runs/{market}",
        }
    async with AsyncSessionLocal() as s:
        from app.services.market_regime.pipeline import run_pipeline

        res = await run_pipeline(s, market)
    if not res.success:
        raise HTTPException(status_code=500, detail=res.error)
    return {
        "market": market,
        "success": True,
        "run_id": res.run_id,
        "rows": res.n_rows,
        "metrics": res.metrics,
    }


@router.post("/train_all")
async def train_all(background: bool = True):
    """触发 A + HK 两市场训练 (各自独立, 某市场失败不影响另一市场)."""
    if background:
        for market in ("A", "HK"):
            running = _bg_tasks.get(f"train_{market}")
            if running is not None and not running.done():
                raise HTTPException(status_code=409, detail=f"train already running for market {market}")
        _bg_tasks["train_all"] = asyncio.create_task(_run_all_bg())
        return {"status": "started", "hint": "GET /api/market_regime/runs/A"}
    from app.services.market_regime.pipeline import run_all_markets

    results = await run_all_markets(AsyncSessionLocal)
    return [
        {
            "market": r.market,
            "success": r.success,
            "run_id": r.run_id,
            "rows": r.n_rows,
            "metrics": r.metrics,
            "error": r.error,
        }
        for r in results
    ]


@router.get("/states/{market}")
async def get_states(market: str, limit: int = 100):
    """查某市场最新 run 的状态序列 (供人工对照历史 + 前端)."""
    async with AsyncSessionLocal() as s:
        run = (
            await s.execute(
                select(RegimeRun)
                .where(RegimeRun.market == market)
                .order_by(RegimeRun.trained_at.desc())
                .limit(1)
            )
        ).scalars().first()
        if not run:
            raise HTTPException(status_code=404, detail=f"无 {market} 的 run")
        states = (
            await s.execute(
                select(RegimeState)
                .where(RegimeState.run_id == run.id)
                .order_by(RegimeState.trade_date.desc())
                .limit(limit)
            )
        ).scalars().all()
        return {
            "market": market,
            "run_id": run.id,
            "trained_at": str(run.trained_at),
            "algorithm": run.algorithm,
            "metrics": run.metrics,
            "states": [
                {
                    "trade_date": str(st.trade_date),
                    "state_label": st.state_label,
                    "state_prob": st.state_prob,
                }
                for st in reversed(states)
            ],
        }


@router.get("/runs/{market}")
async def get_runs(market: str, limit: int = 10):
    """查某市场的 run 元数据列表 (metrics/params)."""
    async with AsyncSessionLocal() as s:
        runs = (
            await s.execute(
                select(RegimeRun)
                .where(RegimeRun.market == market)
                .order_by(RegimeRun.trained_at.desc())
                .limit(limit)
            )
        ).scalars().all()
        return {
            "market": market,
            "runs": [
                {
                    "id": r.id,
                    "trained_at": str(r.trained_at),
                    "algorithm": r.algorithm,
                    "classifier": r.classifier,
                    "metrics": r.metrics,
                }
                for r in runs
            ],
        }
