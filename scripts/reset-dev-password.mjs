// 开发辅助: 重置某个已迁移账号的密码 (better-auth credential account)。
// 用法: node scripts/reset-dev-password.mjs <username> <newPassword>
// 仅修改 account.providerId='credential' 的 password 字段, 不动其他数据。
import 'dotenv/config'
import { hashPassword } from 'better-auth/crypto'
import mariadb from 'mariadb'

const [username, newPassword] = process.argv.slice(2)
if (!username || !newPassword || newPassword.length < 8) {
  console.error('usage: node scripts/reset-dev-password.mjs <username> <newPassword>=8+')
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
    `SELECT u.id, u.email FROM \`user\` u
     JOIN \`account\` a ON a.userId = u.id AND a.providerId = 'credential'
     WHERE LOWER(u.name) = LOWER(?) OR LOWER(SUBSTRING_INDEX(u.email, '@', 1)) = LOWER(?)`,
    [username, username],
  )
  if (rows.length === 0) {
    console.error(`未找到用户: ${username}`)
    process.exit(1)
  }
  const u = rows[0]
  const hash = await hashPassword(newPassword)
  const now = new Date()
  await pool.query(
    "UPDATE `account` SET password = ?, updatedAt = ? WHERE userId = ? AND providerId = 'credential'",
    [hash, now, u.id],
  )
  console.log(`已重置 ${u.email} 的密码`)
} finally {
  await pool.end()
}
