// 种子: qp_setting 初始配置
// - registration.open = 'false'  (从 legacy system_settings.registration_open 迁移, 2026-11-06)
// - log.retention.days = '5'     (代码默认也是 5, 显式落库方便管理台看到并调整)
import 'dotenv/config'
import { randomUUID } from 'node:crypto'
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

const ROWS = [
  {
    key: 'registration.open',
    value: 'false',
    label: '开放注册',
    description: '是否开放新用户自助注册 (true/false)',
  },
  {
    key: 'log.retention.days',
    value: '5',
    label: '日志保留天数',
    description: 'qp_log 中日志的保留天数, 超期日志在打开管理台日志页时自动清理',
  },
]

try {
  for (const r of ROWS) {
    await pool.query(
      'INSERT INTO `qp_setting` (`id`, `key`, `value`, `label`, `description`) VALUES (?, ?, ?, ?, ?) ' +
        'ON DUPLICATE KEY UPDATE `value` = VALUES(`value`), `label` = VALUES(`label`), `description` = VALUES(`description`)',
      [randomUUID(), r.key, r.value, r.label, r.description],
    )
    console.log(`已写入: ${r.key} = ${r.value}`)
  }
  const rows = await pool.query('SELECT `key`, `value`, `label` FROM `qp_setting` ORDER BY `key`')
  console.log('--- qp_setting 当前全部行 ---')
  for (const r of rows) console.log(JSON.stringify(r))
} finally {
  await pool.end()
}
