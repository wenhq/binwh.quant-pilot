// 只读检查旧 users 表概况（不输出密码哈希）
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
  const users = await pool.query(
    'SELECT id, username, role, email, nickname, is_active, created_at FROM `users` ORDER BY id',
  )
  for (const u of users) {
    console.log(
      `#${u.id} ${u.username} role=${u.role} email=${u.email ?? '(null)'} nickname=${u.nickname ?? '(null)'} active=${u.is_active} created=${u.created_at?.toISOString?.() ?? u.created_at}`,
    )
  }
  const inv = await pool.query('SELECT COUNT(*) AS n FROM `invitations`')
  console.log('invitations rows:', inv[0].n)
} finally {
  await pool.end()
}
