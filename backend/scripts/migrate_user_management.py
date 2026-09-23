"""一次性迁移:为用户管理功能补齐数据库结构(幂等,可重复执行).

步骤:
  1. create_all 建 invitations / system_settings 新表(老代码运行时执行也无害)
  2. users 表缺列时逐列 ALTER 补齐:
     - role: 补列并回填存量用户为 admin
     - email / nickname: 可空新列,直接补列(无回填需求)
     - email 唯一索引(ALTER 加列不带索引)
  3. 移除微信登录遗留表 user_identities(功能已下线,2026-09-22)

部署顺序(docs/deployment.md §5.2):先停服执行本脚本,再换新镜像重启。
顺序颠倒会因缺列导致新代码所有 User 查询失败(登录/注册全挂)。
回滚:加列对老代码向后兼容,回滚镜像即可,数据库无需回退。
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


def _users_column_names(sync_conn: Connection) -> set[str]:
    return {c["name"] for c in inspect(sync_conn).get_columns("users")}


async def ensure_users_role_column(conn: Connection) -> bool:
    """users 表补 role 列并回填 admin;返回是否执行了 ALTER(幂等)."""
    if "role" in await _columns(conn):
        logger.info("users.role 列已存在,跳过 ALTER")
        return False
    logger.info("为 users 表新增 role 列,并回填存量用户为 admin ...")
    await conn.execute(text("ALTER TABLE users ADD COLUMN role VARCHAR(16) NOT NULL DEFAULT 'user'"))
    await conn.execute(text("UPDATE users SET role = 'admin'"))
    logger.info("role 列已就绪")
    return True


async def ensure_users_profile_columns(conn: Connection) -> bool:
    """users 表补 email / nickname 列(可空,无回填);返回是否执行了 ALTER(幂等)."""
    cols = await _columns(conn)
    altered = False
    if "email" not in cols:
        logger.info("为 users 表新增 email 列 ...")
        await conn.execute(text("ALTER TABLE users ADD COLUMN email VARCHAR(320) NULL"))
        altered = True
    if "nickname" not in cols:
        logger.info("为 users 表新增 nickname 列 ...")
        await conn.execute(text("ALTER TABLE users ADD COLUMN nickname VARCHAR(64) NULL"))
        altered = True
    if not altered:
        logger.info("users.email / users.nickname 列已存在,跳过")
    return altered


async def ensure_users_email_index(conn: Connection) -> bool:
    """补 users.email 唯一索引(ALTER 加列不会带索引,须与模型 unique=True 对齐);幂等."""
    def _index_names(sync_conn: Connection) -> set[str]:
        return {i["name"] for i in inspect(sync_conn).get_indexes("users")}

    names = await conn.run_sync(_index_names)
    if "ix_users_email" in names:
        logger.info("users.email 唯一索引已存在,跳过")
        return False
    logger.info("为 users.email 创建唯一索引 ...")
    await conn.execute(text("CREATE UNIQUE INDEX ix_users_email ON users (email)"))
    return True


async def _columns(conn: Connection) -> set[str]:
    return await conn.run_sync(lambda c: _users_column_names(c))


async def migrate_user_management() -> None:
    logger.info("步骤 1/3: create_all 同步新表(invitations / system_settings) ...")
    await init_db()
    logger.info("步骤 2/3: 检查并补齐 users 新列(role / email / nickname)与索引 ...")
    async with engine.begin() as conn:
        await ensure_users_role_column(conn)
        await ensure_users_profile_columns(conn)
        await ensure_users_email_index(conn)
    logger.info("步骤 3/3: 移除微信登录遗留表 user_identities(功能已下线) ...")
    async with engine.begin() as conn:
        await conn.execute(text("DROP TABLE IF EXISTS user_identities"))
    logger.info("迁移完成")


if __name__ == "__main__":
    asyncio.run(migrate_user_management())
