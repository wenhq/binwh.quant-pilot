// 只读验证:确认 auth 新表已建、旧表行数与列结构未变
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

try {
  const tables = (await pool.query('SHOW TABLES')).map((r) => Object.values(r)[0])
  console.log('tables:', tables.sort().join(', '))

  const rows = await pool.query(
    `SELECT TABLE_NAME, TABLE_ROWS FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`,
    [url.pathname.slice(1)],
  )
  for (const r of rows) console.log(`${r.TABLE_NAME}: ~${r.TABLE_ROWS}`)

  const cols = await pool.query('SHOW COLUMNS FROM `stock_daily_klines`')
  console.log('stock_daily_klines columns:', cols.map((c) => c.Field).join(', '))
} finally {
  await pool.end()
}
