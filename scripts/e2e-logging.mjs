// 端到端验证: 日志四类 (api/login/login_failed/logout) + 防刷聚合 + 打开日志页顺带清理 + 管理台页面
// 会临时改 admin 密码 (结束后恢复原 hash), 通过 HTTP 打真实接口, 直接查 qp_log 断言。
import 'dotenv/config'
import { hashPassword } from 'better-auth/crypto'
import { randomUUID } from 'node:crypto'
import mariadb from 'mariadb'

const BASE = 'http://localhost:3000'
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || process.env.E2E_ADMIN_EMAIL || ''
const TEMP_PASSWORD = process.env.E2E_TEMP_PASSWORD || ('tmp-' + Date.now() + '-Aa1!')

const url = new URL(process.env.DATABASE_URL)
const pool = mariadb.createPool({
  host: url.hostname,
  port: Number(url.port) || 3306,
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: url.pathname.slice(1),
  connectionLimit: 2,
})

let originalHash = null
let adminUserId = null

const results = []
function check(label, ok, detail = '') {
  results.push({ label, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
}

// getUrlKey: PascalCase → kebab-case (ApiLog → api-log)
const urlKey = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()

// 注意时区: Prisma 向 DATETIME 写 UTC 墙钟字符串; mariadb 驱动会把 Date 参数序列化成本地时间。
// 因此统一用 UTC 字符串参数, 避免窗口查询被 8 小时偏移吞掉。
function utcString(msAgo) {
  return new Date(Date.now() - msAgo).toISOString().slice(0, 23).replace('T', ' ')
}

async function recentLogs(where, seconds = 120, params = []) {
  return pool.query('SELECT * FROM `qp_log` WHERE `createdAt` >= ? AND ' + where, [
    utcString(seconds * 1000),
    ...params,
  ])
}

async function fetchWithCookie(path, { method = 'GET', cookie, body } = {}) {
  return fetch(`${BASE}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: BASE,
      ...(cookie ? { cookie } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

function collectCookie(response) {
  let cookie = ''
  for (const c of response.headers.getSetCookie?.() ?? []) {
    cookie = cookie ? `${cookie}; ${c.split(';')[0]}` : c.split(';')[0]
  }
  return cookie
}

try {
  if (!ADMIN_EMAIL) throw new Error('缺少环境变量 ADMIN_EMAIL（admin 登录邮箱）')
  // ---- 准备: 临时改 admin 密码, 结束后恢复原 hash ----
  const acct = await pool.query(
    "SELECT a.userId, a.password FROM `account` a JOIN `user` u ON u.id = a.userId WHERE u.email = ? AND a.providerId = 'credential'",
    [ADMIN_EMAIL],
  )
  if (acct.length === 0) throw new Error(`未找到 ${ADMIN_EMAIL} 的 credential 账号`)
  adminUserId = acct[0].userId
  originalHash = acct[0].password
  await pool.query("UPDATE `account` SET `password` = ? WHERE `userId` = ? AND providerId = 'credential'", [
    await hashPassword(TEMP_PASSWORD),
    adminUserId,
  ])
  console.log('已临时修改 admin 密码 (结束恢复)')

  // ---- 等服务就绪 ----
  let ready = false
  for (let i = 0; i < 30 && !ready; i++) {
    try {
      const r = await fetch(`${BASE}/sign-in`)
      ready = r.ok
    } catch {
      /* not ready yet */
    }
    if (!ready) await new Promise((r) => setTimeout(r, 1000))
  }
  if (!ready) throw new Error('dev 服务器未就绪')
  console.log('dev 服务器就绪')

  // ---- A. 登录失败 ×2 → 聚合为一条 login_failed (count=2) ----
  // 清掉本 email 近 15 分钟的失败聚合行, 保证 count 从 1 开始
  await pool.query('DELETE FROM `qp_log` WHERE `type` = ? AND `userEmail` = ? AND `createdAt` >= ?', [
    'login_failed',
    ADMIN_EMAIL,
    utcString(15 * 60 * 1000),
  ])
  const bad1 = await fetchWithCookie('/api/auth/sign-in/email', {
    method: 'POST',
    body: { email: ADMIN_EMAIL, password: ('wrong-' + Date.now() + '-Aa1!') },
  })
  const bad2 = await fetchWithCookie('/api/auth/sign-in/email', {
    method: 'POST',
    body: { email: ADMIN_EMAIL, password: ('wrong-' + Date.now() + '-Aa1!') },
  })
  check('A1 两次错误密码登录都被拒', !bad1.ok && !bad2.ok, `status ${bad1.status}/${bad2.status}`)
  await new Promise((r) => setTimeout(r, 800))
  const failedRows = await recentLogs("`type` = 'login_failed' AND `userEmail` = ?", 120, [ADMIN_EMAIL])
  check(
    'A2 登录失败聚合为 1 条 (10 分钟窗口)',
    failedRows.length === 1,
    `rows=${failedRows.length}`,
  )
  check(
    'A3 聚合行 count=2',
    failedRows.length === 1 && failedRows[0].count === 2,
    failedRows.length === 1 ? `count=${failedRows[0].count}` : '',
  )

  // ---- B. 正确登录 → login 行 ----
  const signin = await fetchWithCookie('/api/auth/sign-in/email', {
    method: 'POST',
    body: { email: ADMIN_EMAIL, password: TEMP_PASSWORD },
  })
  const cookie = collectCookie(signin)
  check('B1 正确密码登录成功', signin.ok, `status ${signin.status}`)
  await new Promise((r) => setTimeout(r, 800))
  const loginRows = await recentLogs("`type` = 'login' AND `userEmail` = ?", 120, [ADMIN_EMAIL])
  check('B2 记录了 login 日志', loginRows.length >= 1, `rows=${loginRows.length}`)
  if (loginRows.length > 0) {
    check('B3 login 行带 userId', !!loginRows[0].userId, `userId=${String(loginRows[0].userId).slice(0, 8)}…`)
  }

  // ---- C. 带 cookie 调行情 API → api 行 ----
  const apiResp = await fetchWithCookie('/api/market/etfs', { cookie })
  check('C1 行情 API 调用成功', apiResp.ok, `status ${apiResp.status}`)
  await new Promise((r) => setTimeout(r, 1200))
  const apiRows = await recentLogs("`type` = 'api' AND `path` = '/api/market/etfs' AND `userEmail` = ?", 120, [ADMIN_EMAIL])
  check('C2 记录了 api 日志 (带用户)', apiRows.length >= 1, `rows=${apiRows.length}`)
  if (apiRows.length > 0) {
    check('C3 api 行 method=GET', apiRows[0].method === 'GET', `method=${apiRows[0].method}`)
  }

  // ---- D. 未登录调行情 API → 401 的 api 行也记录 ----
  const anon = await fetch(`${BASE}/api/market/etfs`)
  check('D1 未登录 API 返回 401', anon.status === 401, `status ${anon.status}`)
  await new Promise((r) => setTimeout(r, 1200))
  const anonRows = await pool.query(
    "SELECT * FROM `qp_log` WHERE `type` = 'api' AND `path` = '/api/market/etfs' AND `userEmail` IS NULL AND `createdAt` >= ?",
    [utcString(120000)],
  )
  check(
    'D2 未登录调用也有 api 日志 (status=401)',
    anonRows.length >= 1 && anonRows[anonRows.length - 1].status === 401,
    `rows=${anonRows.length}`,
  )

  // ---- E. 插入过期 (6 天前) 与存活 (1 小时前) 日志 → 打开日志页触发清理 ----
  const markerOld = `purge-old-${randomUUID()}`
  const markerKeep = `purge-keep-${randomUUID()}`
  for (const [marker, daysAgo] of [
    [markerOld, 6],
    [markerKeep, 0.04],
  ]) {
    await pool.query(
      'INSERT INTO `qp_log` (`id`, `type`, `createdAt`, `userEmail`, `method`, `path`, `ip`, `detail`, `count`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)',
      [
        randomUUID(),
        'api',
        new Date(Date.now() - daysAgo * 86400000),
        'purge-test@example.com',
        'GET',
        `/api/market/stock/${marker}`,
        'unknown',
        marker,
      ],
    )
  }
  const adminPage = await fetchWithCookie(`/admin/${urlKey('ApiLog')}`, { cookie })
  const adminHtml = await adminPage.text()
  check('E1 /admin/api-log 返回 200', adminPage.ok, `status ${adminPage.status}`)
  check('E2 侧栏含「日志」「系统」分组', adminHtml.includes('日志') && adminHtml.includes('系统'), '')
  const ths = [...adminHtml.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim()).filter(Boolean)
  console.log('  日志列表表头:', ths.join(' | '))
  check(
    'E2b 日志列表列渲染 (表头 + 行数据)',
    ths.length >= 5 && adminHtml.includes('/api/market/'),
    `cols=${ths.length}`,
  )
  check('E2c 日志列表有数据行 (td 存在)', adminHtml.includes('<td'), '')
  const oldAfter = await pool.query('SELECT COUNT(*) AS n FROM `qp_log` WHERE `detail` = ?', [markerOld])
  const keepAfter = await pool.query('SELECT COUNT(*) AS n FROM `qp_log` WHERE `detail` = ?', [markerKeep])
  check('E3 过期日志 (6 天) 被清理', Number(oldAfter[0].n) === 0, `left=${oldAfter[0].n}`)
  check('E4 保留期内日志 (1 小时) 未被清', Number(keepAfter[0].n) === 1, `left=${keepAfter[0].n}`)

  // ---- F. 系统配置页 ----
  const settingPage = await fetchWithCookie(`/admin/${urlKey('SystemSetting')}`, { cookie })
  const settingHtml = await settingPage.text()
  check('F1 /admin/system-setting 返回 200', settingPage.ok, `status ${settingPage.status}`)
  check('F2 侧栏含「系统配置」', settingHtml.includes('系统配置'), '')
  check(
    'F2b 配置列表渲染 (Key / Label / Value 列 + 种子行)',
    settingHtml.includes('Key') && settingHtml.includes('Label') && settingHtml.includes('log.retention.days'),
    '',
  )
  const seeded = await pool.query('SELECT `value` FROM `qp_setting` WHERE `key` = ?', ['log.retention.days'])
  check('F3 log.retention.days = 5 已入库', seeded.length === 1 && seeded[0].value === '5', seeded[0]?.value)

  // ---- G. 登出 → logout 行 ----
  const signout = await fetchWithCookie('/api/auth/sign-out', { method: 'POST', cookie, body: {} })
  check('G1 登出成功', signout.ok, `status ${signout.status}`)
  await new Promise((r) => setTimeout(r, 800))
  const logoutRows = await recentLogs("`type` = 'logout'", 120)
  check('G2 记录了 logout 日志', logoutRows.length >= 1, `rows=${logoutRows.length}`)

  console.log('\n==== 汇总 ====')
  const failed = results.filter((r) => !r.ok)
  console.log(`${results.length - failed.length}/${results.length} 项通过`)
  if (failed.length > 0) {
    console.log('未通过:', failed.map((f) => f.label).join(' | '))
    process.exitCode = 1
  }
} finally {
  // ---- 恢复 admin 原密码 ----
  if (adminUserId && originalHash) {
    await pool.query("UPDATE `account` SET `password` = ? WHERE `userId` = ? AND providerId = 'credential'", [
      originalHash,
      adminUserId,
    ])
    console.log('已恢复 admin 原密码')
  }
  await pool.end()
}
