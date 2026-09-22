"""一次性诊断脚本(不入 git 亦可):比对 RDS 真实 schema 与文档 ORM 约定.

用法: backend/.venv/Scripts/python.exe scripts/inspect_rds_schema.py
只读:仅 SHOW CREATE TABLE / information_schema 查询,不写任何数据。
"""
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import aiomysql  # noqa: E402
from app.config import Settings  # noqa: E402


def _dsn_parts(url: str):
    # mysql+aiomysql://user:pass@host:port/db?charset=utf8mb4
    rest = url.split("://", 1)[1]
    creds, hostpart = rest.split("@", 1)
    user, password = creds.split(":", 1)
    hostport, db = hostpart.split("/", 1)
    db = db.split("?", 1)[0]
    host, port = hostport.split(":", 1)
    return user, password, host, int(port), db


async def main():
    s = Settings()
    user, password, host, port, db = _dsn_parts(s.database_url)
    conn = await aiomysql.connect(host=host, port=port, user=user, password=password, db=db)
    cur = await conn.cursor()
    try:
        await cur.execute("SELECT VERSION()")
        print("MySQL:", (await cur.fetchone())[0])

        await cur.execute(
            "SELECT TABLE_NAME, TABLE_ROWS, ENGINE, TABLE_COLLATION "
            "FROM information_schema.TABLES WHERE TABLE_SCHEMA=%s ORDER BY TABLE_NAME",
            (db,),
        )
        tables = await cur.fetchall()
        print("\n== 表清单 ==")
        for name, rows, engine, coll in tables:
            print(f"{name:24s} engine={engine:8s} coll={coll} rows~={rows}")

        for (name, *_rest) in tables:
            print(f"\n== {name} ==")
            await cur.execute(f"SHOW CREATE TABLE `{name}`")
            ddl = (await cur.fetchone())[1]
            print(ddl)
    finally:
        await cur.close()
        conn.close()


if __name__ == "__main__":
    asyncio.run(main())
