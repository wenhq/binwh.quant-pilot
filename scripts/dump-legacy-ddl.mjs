// 只读导出 stockdb 现有表的 DDL，作为 Prisma legacy 模型映射的依据。
// 用法: node scripts/dump-legacy-ddl.mjs
import 'dotenv/config'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import mariadb from 'mariadb'

const url = new URL(process.env.DATABASE_URL)
const pool = mariadb.createPool({
  host: url.hostname,
  port: Number(url.port) || 3306,
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: url.pathname.slice(1),
  connectionLimit: 2,
})

const tables = []
try {
  const rows = await pool.query('SHOW FULL TABLES WHERE Table_type = "BASE TABLE"')
  for (const row of rows) {
    const name = Object.values(row)[0]
    const ddl = await pool.query(`SHOW CREATE TABLE \`${name}\``)
    tables.push({ name, ddl: Object.values(ddl[0])[1], })
  }
} finally {
  await pool.end()
}

const out = tables
  .map(({ name, ddl }) => `-- ===== ${name} =====\n${ddl}\n`)
  .join('\n')

const outPath = join(process.cwd(), 'prisma', 'legacy', 'schema.sql')
mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, `-- DDL snapshot of stockdb (RDS), exported ${new Date().toISOString()}\n-- Reference for prisma/legacy-models.prisma.ts mapping. Read-only dump.\n\n${out}`)
console.log(`dumped ${tables.length} tables -> ${outPath}`)
