// 阶段二(破坏性,请先确认 migrate-legacy-auth.mjs 已执行且数据已备份):
// 删除旧 users/invitations 表(invitations 有 FK 指向 users,先拆 FK)。
// 用法: node scripts/drop-legacy-auth-tables.mjs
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
  const fks = await pool.query(
    `SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'invitations' AND CONSTRAINT_TYPE = 'FOREIGN KEY'`,
    [url.pathname.slice(1)],
  )
  for (const fk of fks) {
    await pool.query(`ALTER TABLE \`invitations\` DROP FOREIGN KEY \`${fk.CONSTRAINT_NAME}\``)
    console.log(`dropped FK ${fk.CONSTRAINT_NAME}`)
  }
  await pool.query('DROP TABLE `invitations`')
  console.log('dropped table invitations')
  await pool.query('DROP TABLE `users`')
  console.log('dropped table users')
} finally {
  await pool.end()
}
