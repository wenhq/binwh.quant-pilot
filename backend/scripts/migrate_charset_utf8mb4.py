"""一次性迁移: 数据库字符集 utf8mb3 → utf8mb4(幂等, 可重复执行).

背景(2026-09-22/23 字符集审计):
  存量 16 表实测全部 utf8mb3_general_ci(建库时继承库默认, 连接串也未带 charset 参数)。
  中文字段(BMP)不受影响; 仅 4 字节字符(emoji/部分生僻字)写入会报 Incorrect string value。
  经所有者确认执行本迁移: 表字符集与库默认统一为 utf8mb4, 排序规则取 utf8mb4_general_ci
  (与原 utf8mb3_general_ci 同族, 比较语义不变; 不用 8.0 默认的 0900_ai_ci 以免排序行为漂移)。

步骤:
  1. 逐表检查字符集, 非 utf8mb4 的执行 CONVERT TO CHARACTER SET
     (表重建, 转换期间该表写入阻塞; MySQL 8.0 DYNAMIC 行格式无索引长度障碍)
  2. ALTER DATABASE 调整库默认字符集(此后新建表自动继承 utf8mb4)

注意:
  - 转换期间对应表写入阻塞——建议低峰或停服窗口执行(server 先 docker compose down)
  - 幂等: 已是 utf8mb4 的表自动跳过, 重复执行无副作用
  - 与应用版本无关: 老镜像/新镜像均兼容 utf8mb4 表(读写字符按连接协商编码转换)
"""
from __future__ import annotations

import asyncio
import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # 使脚本可直接执行(python scripts/xxx.py)

import aiomysql

from app.config import Settings

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger(__name__)

TARGET_CHARSET = "utf8mb4"
TARGET_COLLATE = "utf8mb4_general_ci"  # 与原 utf8mb3_general_ci 同族, 比较语义不变


def _dsn_parts(url: str):
    rest = url.split("://", 1)[1]
    creds, hostpart = rest.split("@", 1)
    user, password = creds.split(":", 1)
    hostport, db = hostpart.split("/", 1)
    db = db.split("?", 1)[0]  # 剥离查询串(?charset=utf8mb4)
    host, port = hostport.split(":", 1)
    return user, password, host, int(port), db


async def main():
    s = Settings()
    user, password, host, port, db = _dsn_parts(s.database_url)
    conn = await aiomysql.connect(host=host, port=port, user=user, password=password, db=db,
                                  charset=TARGET_CHARSET, autocommit=True)
    cur = await conn.cursor()

    # 1) 逐表转换(非 utf8mb4 的表)
    await cur.execute(
        "SELECT TABLE_NAME, TABLE_COLLATION FROM information_schema.TABLES "
        "WHERE TABLE_SCHEMA = %s AND TABLE_TYPE = 'BASE TABLE'", (db,)
    )
    tables = await cur.fetchall()

    converted, skipped = [], []
    for table_name, collation in tables:
        charset = collation.split("_")[0] if collation else ""
        if charset == TARGET_CHARSET:
            skipped.append(table_name)
            continue
        logger.info("转换 %s (%s → %s) ...", table_name, collation, TARGET_COLLATE)
        await cur.execute(
            f"ALTER TABLE `{table_name}` CONVERT TO CHARACTER SET {TARGET_CHARSET} "
            f"COLLATE {TARGET_COLLATE}"
        )
        converted.append(table_name)
        logger.info("转换完成 %s", table_name)

    logger.info("表转换: %d 张转换 %s; %d 张已是 utf8mb4 跳过 %s",
                len(converted), converted or "无", len(skipped), skipped or "无")

    # 2) 库默认字符集(此后 create_all 新表自动继承 utf8mb4)
    await cur.execute(
        f"ALTER DATABASE `{db}` CHARACTER SET {TARGET_CHARSET} COLLATE {TARGET_COLLATE}"
    )
    logger.info("库默认字符集已调整: %s / %s", TARGET_CHARSET, TARGET_COLLATE)

    # 3) 验证: 剩余非 utf8mb4 表应为 0(LIKE 通配符经参数化传递,避免 % 被格式化解析)
    await cur.execute(
        "SELECT COUNT(*) FROM information_schema.TABLES "
        "WHERE TABLE_SCHEMA = %s AND TABLE_TYPE = 'BASE TABLE' "
        "AND TABLE_COLLATION NOT LIKE %s", (db, TARGET_CHARSET + "%")
    )
    remaining = (await cur.fetchone())[0]
    await cur.close()
    conn.close()

    if remaining:
        raise SystemExit(f"迁移未完成: 仍有 {remaining} 张表非 utf8mb4")
    logger.info("迁移完成: 全部表与库默认均为 utf8mb4")


if __name__ == "__main__":
    asyncio.run(main())
