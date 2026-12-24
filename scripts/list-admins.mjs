// 只读查询:列出 user 表账号与 credential 登录方式(找回登录邮箱用)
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
  const users = await pool.query('SELECT * FROM `user` ORDER BY `createdAt`')
  console.log('--- users ---')
  for (const u of users) {
    console.log(
      `name=${u.name}  email=${u.email}  role=${u.role}  nickname=${u.nickname}  emailVerified=${u.emailVerified}`,
    )
  }
  const accounts = await pool.query(
    `SELECT u.name AS uname, a.providerId, a.password IS NOT NULL AS has_pwd
     FROM \`account\` a JOIN \`user\` u ON u.id = a."userId"
     ORDER BY u."createdAt"`.replaceAll('"', '`'),
  )
  console.log('--- credential accounts ---')
  for (const a of accounts) {
    console.log(`user=${a.uname}  provider=${a.providerId}  has_password=${a.has_pwd}`)
  }
} finally {
  await pool.end()
}
