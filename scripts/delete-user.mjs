// 删除指定用户名/邮箱前缀的账号及其 account/session 关联行 (用户明确要求时使用)
// 用法: node scripts/delete-user.mjs <username>
import 'dotenv/config'
import mariadb from 'mariadb'

const username = process.argv[2]
if (!username) {
  console.error('usage: node scripts/delete-user.mjs <username>')
  process.exit(1)
}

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
  const rows = await pool.query(
    `SELECT u.id, u.name, u.email, u.role FROM \`user\` u
     WHERE LOWER(u.name) = LOWER(?) OR LOWER(SUBSTRING_INDEX(u.email, '@', 1)) = LOWER(?)`,
    [username, username],
  )
  if (rows.length === 0) {
    console.error(`未找到用户: ${username}`)
    process.exit(1)
  }
  if (rows.length > 1) {
    console.error('匹配到多个用户, 拒绝删除')
    process.exit(1)
  }
  const u = rows[0]
  console.log('待删除:', JSON.stringify(u))

  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const s = await conn.query('DELETE FROM `session` WHERE `userId` = ?', [u.id])
    const a = await conn.query('DELETE FROM `account` WHERE `userId` = ?', [u.id])
    const d = await conn.query('DELETE FROM `user` WHERE `id` = ?', [u.id])
    await conn.commit()
    console.log(
      `已删除 user=${u.name}: session=${s.affectedRows} account=${a.affectedRows} user=${d.affectedRows}`,
    )
  } catch (e) {
    await conn.rollback()
    throw e
  } finally {
    conn.release()
  }
} finally {
  await pool.end()
}
