"""一次性迁移:为用户管理功能补齐数据库结构(幂等,可重复执行).

步骤:
  1. create_all 建 invitations / system_settings 新表(老代码运行时执行也无害)
  2. users 表缺 role 列时 ALTER 补列,并将存量用户回填为 admin

部署顺序(docs/deployment.md §5.2):先停服执行本脚本,再换新镜像重启。
顺序颠倒会因缺列导致新代码所有 User 查询失败(登录/注册全挂)。
回滚:ALTER 加列对老代码向后兼容,回滚镜像即可,数据库无需回退。
"""
from __future__ import annotations

import asyncio
import logging

from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection

from app.database import engine, init_db

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger(__name__)


def _users_has_role_column(sync_conn: Connection) -> bool:
    return "role" in {c["name"] for c in inspect(sync_conn).get_columns("users")}


async def ensure_users_role_column(conn: Connection) -> bool:
    """users 表补 role 列并回填 admin;返回是否执行了 ALTER(幂等)."""
    has_role = await conn.run_sync(_users_has_role_column)
    if has_role:
        logger.info("users.role 列已存在,跳过 ALTER")
        return False
    logger.info("为 users 表新增 role 列,并回填存量用户为 admin ...")
    await conn.execute(text("ALTER TABLE users ADD COLUMN role VARCHAR(16) NOT NULL DEFAULT 'user'"))
    await conn.execute(text("UPDATE users SET role = 'admin'"))
    logger.info("role 列已就绪")
    return True


async def migrate_user_management() -> None:
    logger.info("步骤 1/2: create_all 同步新表(invitations / system_settings) ...")
    await init_db()
    logger.info("步骤 2/2: 检查并补齐 users.role 列 ...")
    async with engine.begin() as conn:
        await ensure_users_role_column(conn)
    logger.info("迁移完成")


if __name__ == "__main__":
    asyncio.run(migrate_user_management())
