// 只读验证: qp_log / qp_setting 两张新表已建好, 结构符合设计
import 'dotenv/config'
import mariadb from 'mariadb'

const url = new URL(process.env.DATABASE_URL)
const pool = mariadb.createPool({
  host: url.hostname,
  port: Number(url.port) || 3306,
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: url.pathname.slice(1),
  connectionLimit: 1,
})

try {
  const tables = await pool.query("SHOW TABLES LIKE 'qp\\_%'")
  console.log('--- qp_* tables ---')
  for (const t of Object.values(tables[0] ?? tables)) console.log(JSON.stringify(t))
  for (const name of ['qp_log', 'qp_setting']) {
    const ddl = await pool.query(`SHOW CREATE TABLE \`${name}\``)
    console.log(`\n--- ${name} ---`)
    console.log(ddl[0]['Create Table'])
  }
} finally {
  await pool.end()
}
