// 只读: 验证 user.name 列的排序规则 (大小写是否不敏感 -> 用户名唯一性能否依赖 DB)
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
  const cols = await pool.query('SHOW FULL COLUMNS FROM `user`')
  const nameCol = cols.find((c) => c.Field === 'name')
  console.log('name column:', nameCol?.Type, 'collation=', nameCol?.Collation)
  const ci = await pool.query('SELECT COUNT(*) AS n FROM `user` WHERE name = ?', ['ADMIN'])
  console.log("WHERE name = 'ADMIN' 匹配行数 (1=大小写不敏感):", ci[0].n)
} finally {
  await pool.end()
}
