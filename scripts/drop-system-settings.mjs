// 迁移 legacy system_settings: 备份全部行 -> prisma/legacy/system-settings-backup.json -> DROP TABLE
// 用户已确认: 旧表不再使用, 数据迁移进新 qp_setting (registration_open), 本脚本留档备份
import 'dotenv/config'
import { writeFileSync } from 'node:fs'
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
  const rows = await pool.query('SELECT * FROM `system_settings`')
  writeFileSync(
    'prisma/legacy/system-settings-backup.json',
    JSON.stringify({ backedUpAt: new Date().toISOString(), table: 'system_settings', rows }, null, 2),
    'utf8',
  )
  console.log(`已备份 ${rows.length} 行 -> prisma/legacy/system-settings-backup.json`)
  for (const r of rows) console.log('  ', JSON.stringify(r))

  await pool.query('DROP TABLE `system_settings`')
  console.log('已 DROP TABLE system_settings')
} finally {
  await pool.end()
}
