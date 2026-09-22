"""后台任务防重入回归测试（2026-09-22 设计缺陷修复④，plan U3）。

锁定：同一资源已有进行中的同类后台任务时，触发端点返回 409
（import batch/retry 共享运行态；train 按市场粒度；train_all 检查两市场），
任务结束后恢复可触发。

注意：200 路径会用 monkeypatch 替换真实任务体（挂起或立即返回），
避免启动真实导入/训练毁坏共享内存 SQLite。
"""
import asyncio
import importlib

import pytest
from sqlalchemy import delete

from app.database import AsyncSessionLocal
from app.models.user import User
from app.services.data.importer import get_progress, reset_progress

# routers/__init__ 把子模块名重导出为 router 对象(名字遮蔽),必须经 importlib 取真模块
data_router = importlib.import_module("app.routers.data")
regime_router = importlib.import_module("app.routers.market_regime")

USERNAME = "busyuser"
PASSWORD = "busypass"


@pytest.fixture(autouse=True)
async def _clean():
    reset_progress()
    yield
    # 清理本文件注入的占位任务,避免污染其他测试模块;清用户避免跨用例重名
    for store in (data_router._bg_tasks, regime_router._bg_tasks):
        for key in list(store):
            task = store.pop(key)
            if not task.done():
                task.cancel()
    async with AsyncSessionLocal() as session:
        await session.execute(delete(User))
        await session.commit()
    reset_progress()


async def _login(client):
    resp = await client.post("/api/auth/register", json={"username": USERNAME, "password": PASSWORD})
    assert resp.status_code == 201
    login = await client.post("/api/auth/login", json={"username": USERNAME, "password": PASSWORD})
    assert login.status_code == 200


async def _pending_task() -> asyncio.Task:
    """永不完成的占位任务(测试后由 fixture 取消)."""
    return asyncio.create_task(asyncio.Event().wait())


async def test_import_batch_busy_409(client):
    """batch 运行中再次触发 batch → 409."""
    await _login(client)
    data_router._bg_tasks["batch"] = await _pending_task()

    resp = await client.post("/api/data/import/batch")
    assert resp.status_code == 409
    assert "already running" in resp.json()["detail"]


async def test_import_retry_shares_busy_state_with_batch(client):
    """batch 运行中触发 retry → 409(共享运行态,plan KTD4 双检)."""
    await _login(client)
    data_router._bg_tasks["batch"] = await _pending_task()

    resp = await client.post("/api/data/import/retry")
    assert resp.status_code == 409


async def test_train_market_busy_409(client, monkeypatch):
    """A 市场训练运行中再次触发 A → 409;HK 不受影响(任务体已替换为挂起协程)."""
    async def _hang(market: str) -> None:
        await asyncio.Event().wait()

    monkeypatch.setattr(regime_router, "_run_bg", _hang)
    await _login(client)
    regime_router._bg_tasks["train_A"] = await _pending_task()

    resp_a = await client.post("/api/market_regime/train/A")
    assert resp_a.status_code == 409
    assert "market A" in resp_a.json()["detail"]

    resp_hk = await client.post("/api/market_regime/train/HK")
    assert resp_hk.status_code == 200  # 不同市场互不阻塞


async def test_train_all_busy_409_when_any_market_running(client):
    """任一市场训练运行中触发 train_all → 409."""
    await _login(client)
    regime_router._bg_tasks["train_HK"] = await _pending_task()

    resp = await client.post("/api/market_regime/train_all")
    assert resp.status_code == 409
    assert "market HK" in resp.json()["detail"]


async def test_import_startable_after_task_done(client, monkeypatch):
    """Edge: 任务结束后恢复可触发(占位任务取消至 done;任务体替换为立即返回)."""
    import app.services.data.importer as imp

    async def _noop(factory) -> None:
        return None

    monkeypatch.setattr(imp, "run_import", _noop)
    await _login(client)
    task = await _pending_task()
    data_router._bg_tasks["batch"] = task
    task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        pass

    resp = await client.post("/api/data/import/batch")
    assert resp.status_code == 200
    assert resp.json()["status"] == "started"


async def test_train_all_running_blocks_every_train_trigger(client):
    """train_all 运行中: train_all 自身与 A/HK 单市场触发全部 409.

    曾因守卫只查 train_A/train_HK(而 _run_all_bg 不注册分市场 key),
    train_all 可被重复触发出多个全市场管线(2026-09-22 审查修复)。
    """
    await _login(client)
    regime_router._bg_tasks["train_all"] = await _pending_task()

    resp_all = await client.post("/api/market_regime/train_all")
    assert resp_all.status_code == 409
    assert "train_all" in resp_all.json()["detail"]
    assert (await client.post("/api/market_regime/train/A")).status_code == 409
    assert (await client.post("/api/market_regime/train/HK")).status_code == 409


async def test_import_sync_path_also_guarded(client, monkeypatch):
    """background=False 同步路径同样过防重入闸.

    曾因 409 检查藏在 if background: 内,同步导入会与后台导入并发跑两份,
    且 reset_progress 互清进度(2026-09-22 审查修复)。
    """
    import app.services.data.importer as imp

    async def _noop(factory) -> None:
        return None

    monkeypatch.setattr(imp, "run_import", _noop)
    await _login(client)
    data_router._bg_tasks["batch"] = await _pending_task()

    resp = await client.post("/api/data/import/batch", params={"background": False})
    assert resp.status_code == 409
    resp_retry = await client.post("/api/data/import/retry", params={"background": False})
    assert resp_retry.status_code == 409


async def test_train_sync_path_also_guarded(client):
    """训练同步路径同样过防重入闸(防同市场并发双管线)."""
    await _login(client)
    regime_router._bg_tasks["train_A"] = await _pending_task()

    resp = await client.post("/api/market_regime/train/A", params={"background": False})
    assert resp.status_code == 409
