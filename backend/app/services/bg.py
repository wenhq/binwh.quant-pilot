"""后台任务运行态工具(防重入守卫共用,2026-09-22 审查修复).

router 各自持有模块级 _bg_tasks dict;守卫语义(哪些 key 算"同类忙")必须
集中一处表达,避免多份手抄判据漂移——曾因 train_all 的 key 无人检查
导致重复触发两个全市场管线(见 docs/plans/2026-09-22-002 审查记录)。
"""
from __future__ import annotations


def first_running(store: dict, *keys: str) -> str | None:
    """返回 store 中第一个有未结束任务的 key;全部空闲返回 None."""
    for key in keys:
        task = store.get(key)
        if task is not None and not task.done():
            return key
    return None


def any_running(store: dict, *keys: str) -> bool:
    """store 中任一 key 有未结束任务即视为忙."""
    return first_running(store, *keys) is not None
