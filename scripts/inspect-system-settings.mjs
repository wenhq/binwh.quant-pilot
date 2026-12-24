// 只读: 查看 legacy system_settings 结构与全部行 (删除前备份判断用)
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
  const cols = await pool.query('SHOW FULL COLUMNS FROM `system_settings`')
  console.log('--- columns ---')
  for (const c of cols) console.log(`${c.Field} ${c.Type} null=${c.Null} default=${c.Default}`)
  const rows = await pool.query('SELECT * FROM `system_settings`')
  console.log(`--- rows (${rows.length}) ---`)
  for (const r of rows) console.log(JSON.stringify(r))
} finally {
  await pool.end()
}
