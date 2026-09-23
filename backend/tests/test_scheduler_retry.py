"""调度器重试语义回归（TD-06 修复）。

旧缺陷：_scheduler_loop 的 except 分支 sleep 30 分钟后落到循环顶部重算
_next_sync_shanghai,结果跳到次日 15:05——单次失败耗掉整天同步。
修复后：失败按 market_sync_retry_minutes 间隔直接重试当日同步
(初次 + market_sync_max_retries 次),连续失败才放弃至下一交易日。
"""
import asyncio

import pytest

from app.services import scheduler as sched


@pytest.fixture
def no_wait(monkeypatch):
    """吞掉重试 sleep,记录调用间隔."""
    waits = []

    async def fake_sleep(seconds):
        waits.append(seconds)

    monkeypatch.setattr(sched.asyncio, "sleep", fake_sleep)
    return waits


@pytest.fixture
def sync_outcome(monkeypatch):
    """可控的 _run_daily_sync:按预设序列抛错/成功."""
    calls = []
    holder = {"outcomes": []}

    def configure(*results):
        holder["outcomes"] = list(results)

    async def fake_sync():
        idx = min(len(calls), len(holder["outcomes"]) - 1)
        calls.append(idx)
        result = holder["outcomes"][idx]
        if result == "fail":
            raise RuntimeError("rds down")
        return

    monkeypatch.setattr(sched, "_run_daily_sync", fake_sync)
    configure_ = configure
    configure_.calls = calls
    return configure_


async def test_retry_then_success(no_wait, sync_outcome):
    """Happy: 失败两次后第三次成功 → 共 3 次调用,两次失败各等 30 分钟."""
    sync_outcome("fail", "fail", "ok")

    ok = await sched._run_sync_with_retry()
    assert ok is True
    assert no_wait == [1800.0, 1800.0]


async def test_all_retries_exhausted_gives_up(no_wait, sync_outcome, monkeypatch):
    """Edge: 连续失败耗尽 max_retries → 放弃返回 False,尝试 1+max 次."""
    sync_outcome(*(["fail"] * 10))

    ok = await sched._run_sync_with_retry()
    assert ok is False
    # 初次 + market_sync_max_retries(3) 次重试 = 4 次尝试
    assert len(sync_outcome.calls) == 4


async def test_first_attempt_success_no_retry(no_wait, sync_outcome):
    """Happy: 初次成功 → 无重试无等待."""
    sync_outcome("ok")

    ok = await sched._run_sync_with_retry()
    assert ok is True
    assert no_wait == []


async def test_cancelled_error_propagates(no_wait, sync_outcome, monkeypatch):
    """CancelledError 不被重试逻辑吞掉,原样向上传播."""
    async def fake_sync():
        raise asyncio.CancelledError()

    monkeypatch.setattr(sched, "_run_daily_sync", fake_sync)

    with pytest.raises(asyncio.CancelledError):
        await sched._run_sync_with_retry()
    assert no_wait == []  # 失败立即抛出,未进入等待
