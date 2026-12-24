// 调研 RDS 实例上的 freedb 库: 是否存在、表清单、规模
import 'dotenv/config'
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
const j = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x), 1)

try {
  const dbs = await pool.query('SHOW DATABASES')
  console.log('实例上的数据库:', dbs.map((d) => d.Database).join(', '))

  const exists = dbs.some((d) => d.Database === 'freedb')
  if (!exists) {
    console.log('freedb 不存在于该实例')
    process.exit(0)
  }

  const tables = await pool.query(
    "SELECT TABLE_NAME AS t, TABLE_ROWS AS rows_, ROUND((DATA_LENGTH+INDEX_LENGTH)/1048576,1) AS mb, UPDATE_TIME AS upd FROM information_schema.TABLES WHERE TABLE_SCHEMA='freedb' ORDER BY TABLE_NAME",
  )
  console.log(`\nfreedb 共 ${tables.length} 张表:`)
  for (const t of tables) console.log(j(t))

  // 每张表取样 2 行 + 列结构 (只取前 25 张防溢出)
  for (const t of tables.slice(0, 25)) {
    const cols = await pool.query(
      "SELECT COLUMN_NAME AS c, COLUMN_TYPE AS ty FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='freedb' AND TABLE_NAME=? ORDER BY ORDINAL_POSITION",
      [t.t],
    )
    console.log(`\n==== ${t.t} 列 (${cols.length}) ====`)
    console.log(cols.map((c) => `${c.c}:${c.ty}`).join(' | '))
    const sample = await pool.query(`SELECT * FROM \`freedb\`.\`${t.t}\` LIMIT 2`)
    for (const row of sample) console.log('样例:', j(row))
  }
} finally {
  await pool.end()
}
