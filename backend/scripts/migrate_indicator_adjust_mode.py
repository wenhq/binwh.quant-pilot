"""一次性迁移:indicator_values 增加 adjust_mode 列并重建唯一键(幂等,可重复执行).

背景(2026-09-22 设计缺陷修复①):
  原 indicator_values 无复权口径信息,但调度器按 ETF=forward / 指数=none 硬编码写入;
  指标 API 读取缓存时不区分口径,导致同一请求中 K 线(按请求参数现场复权)与指标
  (固定口径缓存)可能不一致。修复:指标表按 adjust_mode 分桶,见 docs/database-design.md §3.11。

步骤:
  1. create_all 同步新表(新环境直建新结构,存量表不受 create_all 影响)
  2. indicator_values 缺 adjust_mode 列时补列:VARCHAR(8) NOT NULL DEFAULT 'forward'
  3. 按 asset_type 回填口径:etf → 'forward',index/stock → 'none'(与调度器写入规则一致)
  4. 旧唯一键 uq_indicator_asset_date (asset_type, code, trade_date) 存在则删除,
     重建为 (asset_type, code, adjust_mode, trade_date)

部署顺序(docs/deployment.md §5.2):先停服执行本脚本,再换新镜像重启。
顺序颠倒会因缺列导致指标写入失败(MacroDialect 会报 Unknown column 'adjust_mode')。
回滚:加列与回填对老代码向后兼容(老代码忽略新列);唯一键含新列后,老代码 delete
仍按 (asset_type, code) 匹配、insert 不带 adjust_mode 会因 NOT NULL 失败——回滚镜像前
无需回退数据库结构,但须确认不再运行老镜像写入指标。
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # 使脚本可直接执行(python scripts/xxx.py)

import asyncio
import logging

from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection

from app.database import engine, init_db

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger(__name__)

# 各 asset_type 的回填口径,与 scheduler._recalc_indicators 的调用约定一致
_BACKFILL_BY_TYPE = {"etf": "forward", "index": "none", "stock": "none"}


async def _indicator_columns(conn: Connection) -> set[str]:
    return await conn.run_sync(lambda c: {col["name"] for col in inspect(c).get_columns("indicator_values")})


async def _index_names(conn: Connection) -> set[str]:
    return await conn.run_sync(lambda c: {i["name"] for i in inspect(c).get_indexes("indicator_values")})


async def ensure_adjust_mode_column(conn: Connection) -> bool:
    """补 adjust_mode 列(带临时默认值以便存量行回填);返回是否执行了 ALTER(幂等)."""
    if "adjust_mode" in await _indicator_columns(conn):
        logger.info("indicator_values.adjust_mode 列已存在,跳过 ALTER")
        return False
    logger.info("为 indicator_values 新增 adjust_mode 列 ...")
    await conn.execute(
        text("ALTER TABLE indicator_values ADD COLUMN adjust_mode VARCHAR(8) NOT NULL DEFAULT 'forward'")
    )
    return True


async def backfill_adjust_mode(conn: Connection) -> None:
    """按 asset_type 回填口径(etf=forward, 其余=none);已正确回填的行不重写."""
    for asset_type, mode in _BACKFILL_BY_TYPE.items():
        result = await conn.execute(
            text(
                "UPDATE indicator_values SET adjust_mode = :mode "
                "WHERE asset_type = :asset_type AND adjust_mode <> :mode"
            ),
            {"mode": mode, "asset_type": asset_type},
        )
        if result.rowcount:
            logger.info("回填 %s → %s: %d 行", asset_type, mode, result.rowcount)
    logger.info("回填完成")


async def rebuild_unique_key(conn: Connection) -> None:
    """删旧唯一键(三列)建新唯一键(四列);两者均幂等."""
    names = await _index_names(conn)
    if "uq_indicator_asset_date" in names:
        logger.info("删除旧唯一键 uq_indicator_asset_date ...")
        await conn.execute(text("ALTER TABLE indicator_values DROP INDEX uq_indicator_asset_date"))
    else:
        logger.info("旧唯一键 uq_indicator_asset_date 不存在,跳过 DROP")

    names = await _index_names(conn)
    if "uq_indicator_asset_date" in names:
        logger.info("新唯一键已存在,跳过 CREATE")
        return
    logger.info("创建新唯一键 uq_indicator_asset_date (asset_type, code, adjust_mode, trade_date) ...")
    await conn.execute(
        text(
            "ALTER TABLE indicator_values ADD CONSTRAINT uq_indicator_asset_date "
            "UNIQUE (asset_type, code, adjust_mode, trade_date)"
        )
    )


async def migrate_indicator_adjust_mode() -> None:
    logger.info("步骤 1/2: create_all 同步新表 ...")
    await init_db()
    logger.info("步骤 2/2: indicator_values 补列 / 回填 / 重建唯一键 ...")
    async with engine.begin() as conn:
        await ensure_adjust_mode_column(conn)
        await backfill_adjust_mode(conn)
        await rebuild_unique_key(conn)
    logger.info("迁移完成")


if __name__ == "__main__":
    asyncio.run(migrate_indicator_adjust_mode())
