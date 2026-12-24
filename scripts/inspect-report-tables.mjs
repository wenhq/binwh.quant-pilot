// 研报表样例行 (BigInt 安全序列化) + FCFF 可用性统计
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
const j = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x), 1)

try {
  console.log('========== reports 样例 (有目标价) ==========')
  const r = await pool.query(
    'SELECT `id`,`stock_code`,`title`,`publish_date`,`broker`,`rating`,`target_price`,`analyzed` FROM `reports` WHERE `target_price` IS NOT NULL AND `target_price` != "" ORDER BY `publish_date` DESC LIMIT 2',
  )
  for (const row of r) console.log(j(row))

  console.log('\n========== reports_forecast 样例 ==========')
  const f = await pool.query(
    'SELECT rf.* FROM `reports_forecast` rf JOIN `reports` r ON r.id = rf.report_id WHERE r.stock_code = ? ORDER BY rf.`year` LIMIT 6',
    [r[0].stock_code],
  )
  for (const row of f) console.log(j(row))

  console.log('\n========== FCFF 可用性统计 ==========')
  const cov = await pool.query(
    'SELECT COUNT(DISTINCT r.`stock_code`) AS stocks, MIN(r.`publish_date`) AS minDate, MAX(r.`publish_date`) AS maxDate FROM `reports` r WHERE r.`analyzed` = 1',
  )
  console.log('已分析报告覆盖:', j(cov[0]))

  // 每年预测的完整度: 有净利/有EPS/两者都有 (估值引擎的燃料)
  const completeness = await pool.query(
    `SELECT rf.\`year\`, COUNT(*) AS total,
       SUM(rf.net_profit IS NOT NULL) AS w_profit,
       SUM(rf.eps IS NOT NULL) AS w_eps,
       SUM(rf.net_profit IS NOT NULL AND rf.eps IS NOT NULL) AS w_both,
       SUM(rf.revenue IS NOT NULL) AS w_rev
     FROM \`reports_forecast\` rf GROUP BY rf.\`year\` ORDER BY rf.\`year\``,
  )
  for (const row of completeness) console.log(j(row))

  // 净利/EPS 同报同年的组合 → 可推总股本; 看量纲
  const scale = await pool.query(
    `SELECT rf.report_id, rf.\`year\`, rf.revenue, rf.net_profit, rf.eps, rf.pe, r.stock_code, r.publish_date
     FROM \`reports_forecast\` rf JOIN \`reports\` r ON r.id = rf.report_id
     WHERE rf.net_profit IS NOT NULL AND rf.eps IS NOT NULL AND rf.eps > 0 AND rf.net_profit > 0
     ORDER BY r.publish_date DESC LIMIT 5`,
  )
  console.log('\n量纲参考 (净利/EPS → 推总股本):')
  for (const row of scale) {
    const shares = Number(row.net_profit) / Number(row.eps)
    console.log(j({ ...row, implied_shares_yi: shares / 1e8 }))
  }
} finally {
  await pool.end()
}
