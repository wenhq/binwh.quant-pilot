// 阶段一:旧 users/invitations 数据备份到本地,并把用户迁移进 better-auth 的
// user/account 表(生成占位邮箱与临时密码)。旧表在阶段二(scripts/drop-legacy-auth-tables.mjs)删除。
// 用法: node scripts/migrate-legacy-auth.mjs
import 'dotenv/config'
import { writeFileSync } from 'node:fs'
import { randomUUID, randomBytes } from 'node:crypto'
import { hashPassword } from 'better-auth/crypto'
import mariadb from 'mariadb'

const DB = process.env.DATABASE_URL
const url = new URL(DB)
const pool = mariadb.createPool({
  host: url.hostname,
  port: Number(url.port) || 3306,
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: url.pathname.slice(1),
  connectionLimit: 2,
})

const col = (cols, want) => cols.find((c) => c.toLowerCase() === want.toLowerCase())

try {
  const userCols = (await pool.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'user'`,
    [url.pathname.slice(1)],
  )).map((r) => r.COLUMN_NAME)
  const accountCols = (await pool.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'account'`,
    [url.pathname.slice(1)],
  )).map((r) => r.COLUMN_NAME)

  const legacyUsers = await pool.query('SELECT * FROM `users` ORDER BY id')
  const legacyInvitations = await pool.query('SELECT * FROM `invitations` ORDER BY id')

  // 备份(含密码哈希,仅本地保留)
  const backup = {
    exportedAt: new Date().toISOString(),
    users: legacyUsers,
    invitations: legacyInvitations,
  }
  writeFileSync('prisma/legacy/legacy-auth-backup.json', JSON.stringify(backup, null, 2))
  console.log(`backup: prisma/legacy/legacy-auth-backup.json (${legacyUsers.length} users, ${legacyInvitations.length} invitations)`)

  const existing = await pool.query('SELECT email FROM `user`')
  const existingEmails = new Set(existing.map((r) => r.email.toLowerCase()))

  const creds = []
  for (const u of legacyUsers) {
    const email = (u.email ?? `${u.username}@migrated.local`).toLowerCase()
    if (existingEmails.has(email)) {
      console.log(`skip #${u.id} ${u.username}: email already exists in new user table`)
      continue
    }
    const id = randomUUID()
    const tempPassword = randomBytes(9).toString('base64url')
    const hash = await hashPassword(tempPassword)
    const now = new Date()

    await pool.query(
      `INSERT INTO \`user\` (\`${col(userCols, 'id')}\`, \`${col(userCols, 'name')}\`, \`${col(userCols, 'email')}\`, \`${col(userCols, 'emailVerified')}\`, ${col(userCols, 'image') ? '`image`,' : ''} \`${col(userCols, 'role')}\`, ${col(userCols, 'nickname') ? '`nickname`,' : ''} \`${col(userCols, 'isActive')}\`, \`${col(userCols, 'createdAt')}\`, \`${col(userCols, 'updatedAt')}\`) VALUES (?, ?, ?, ?, ${col(userCols, 'image') ? '?, ' : ''}?, ${col(userCols, 'nickname') ? '?, ' : ''}?, ?, ?)`,
      [
        id,
        u.nickname ?? u.username,
        email,
        true,
        ...(col(userCols, 'image') ? [null] : []),
        u.role ?? 'user',
        ...(col(userCols, 'nickname') ? [u.nickname ?? null] : []),
        u.is_active === 1,
        u.created_at ?? now,
        now,
      ],
    )
    await pool.query(
      `INSERT INTO \`account\` (\`${col(accountCols, 'id')}\`, \`${col(accountCols, 'accountId')}\`, \`${col(accountCols, 'providerId')}\`, \`${col(accountCols, 'password')}\`, \`${col(accountCols, 'userId')}\`, \`${col(accountCols, 'createdAt')}\`, \`${col(accountCols, 'updatedAt')}\`) VALUES (?, ?, 'credential', ?, ?, ?, ?)`,
      [randomUUID(), id, hash, id, now, now],
    )
    creds.push({ username: u.username, email, tempPassword })
    console.log(`migrated #${u.id} ${u.username} -> ${email} (role=${u.role})`)
  }

  console.log('\n=== 临时密码(仅此一次显示,请分发后修改) ===')
  for (const c of creds) console.log(`${c.email}  ${c.tempPassword}`)
} finally {
  await pool.end()
}
