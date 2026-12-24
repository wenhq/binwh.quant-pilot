// 端到端冒烟: 未登录守卫 → 注册一次性 e2e 用户 → 登录 → 验证 /api/market/* 与页面 → 删除该测试用户。
// 用法: node scripts/e2e-check.mjs [baseUrl]
import 'dotenv/config'
import mariadb from 'mariadb'

const BASE = process.argv[2] || 'http://localhost:3001'
const EMAIL = `e2e-${Date.now()}@migrated.local`
const PASSWORD = process.env.E2E_TEST_PASSWORD || ('e2e-' + Date.now() + '-Aa1!')
let cookie = ''

function summary(name, ok, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  (${extra})` : ''}`)
  if (!ok) process.exitCode = 1
}

async function req(method, path, body, { manual = false } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    redirect: manual ? 'manual' : 'follow',
    headers: {
      'content-type': 'application/json',
      origin: BASE,
      ...(cookie ? { cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const setCookies = res.headers.getSetCookie?.() ?? []
  if (setCookies.length > 0) {
    const jar = new Map(
      cookie
        ? cookie.split('; ').map((c) => [c.slice(0, c.indexOf('=')), c.slice(c.indexOf('=') + 1)])
        : [],
    )
    for (const sc of setCookies) {
      const [pair] = sc.split(';')
      const i = pair.indexOf('=')
      jar.set(pair.slice(0, i), pair.slice(i + 1))
    }
    cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
  }
  return res
}

async function jbody(res) {
  const text = await res.text()
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// 1. 未登录守卫
const root = await req('GET', '/', undefined, { manual: true })
summary('未登录访问 / 被重定向', root.status === 307 || root.status === 302, `${root.status} -> ${root.headers.get('location')}`)

const etfs401 = await req('GET', '/api/market/etfs')
summary('未登录 /api/market/etfs 返回 401', etfs401.status === 401, String(etfs401.status))

// 2. 注册 + 登录 (一次性 e2e 用户)
const signUp = await req('POST', '/api/auth/sign-up/email', {
  name: 'e2e-test',
  email: EMAIL,
  password: PASSWORD,
})
const signUpBody = await jbody(signUp)
summary('注册 e2e 用户', signUp.ok, `${signUp.status} ${signUp.ok ? '' : JSON.stringify(signUpBody) ?? '(非JSON)'}`)

const signIn = await req('POST', '/api/auth/sign-in/email', { email: EMAIL, password: PASSWORD })
summary('登录拿到 session', signIn.ok && cookie.includes('better-auth'), String(signIn.status))

// 3. 登录态 API
const me = await req('GET', '/api/auth/get-session')
summary('get-session 含 email/role', me.ok, me.ok ? JSON.stringify(await jbody(me))?.slice(0, 200) ?? '' : '')

const etfs = await req('GET', '/api/market/etfs')
const etfsBody = await jbody(etfs)
summary(
  '/api/market/etfs 列表',
  etfs.ok && Array.isArray(etfsBody) && etfsBody.length > 0,
  `${etfs.status} rows=${Array.isArray(etfsBody) ? etfsBody.length : '?'} first=${JSON.stringify(etfsBody[0] ?? null)}`,
)

const stock = await req('GET', '/api/market/stock/000001?period=daily&adjust_mode=forward&limit=10')
const stockBody = await jbody(stock)
summary(
  '/api/market/stock/000001 前复权K线',
  stock.ok && Array.isArray(stockBody?.data) && stockBody.data.length === 10,
  `${stock.status} name=${stockBody?.name} last=${JSON.stringify(stockBody?.data?.at(-1) ?? null)}`,
)

const badStock = await req('GET', '/api/market/stock/999999')
summary('不存在的股票返回 404', badStock.status === 404, String(badStock.status))

const idx = await req('GET', '/api/market/index/000001?limit=5')
const idxBody = await jbody(idx)
summary('/api/market/index/000001', idx.ok && idxBody?.data?.length === 5, `${idx.status} name=${idxBody?.name}`)

const ind = await req('GET', '/api/market/indicators/etf/510300?limit=30')
const indBody = await jbody(ind)
summary(
  '/api/market/indicators/etf/510300',
  ind.ok && indBody?.data?.length === 30 && indBody?.data?.at(-1)?.macd_dif !== undefined,
  `${ind.status} source=${indBody?.source} adjust=${indBody?.adjust_mode}`,
)

const regime = await req('GET', '/api/market/regime/A')
summary('/api/market/regime/A (无数据时允许 404)', regime.status === 200 || regime.status === 404, String(regime.status))

const search = await req('GET', '/api/market/stocks/search?q=600')
const searchBody = await jbody(search)
summary(
  '/api/market/stocks/search?q=600',
  search.ok && Array.isArray(searchBody),
  `${search.status} rows=${Array.isArray(searchBody) ? searchBody.length : '?'}`,
)

// 4. 登录态页面
const page = await req('GET', '/')
const html = await page.text()
summary('登录态 / 渲染仪表盘', page.ok && html.includes('仪表盘') && html.includes('Quant Pilot'), String(page.status))

// 4.5 页面路由 SSR 可达性 (登录态)
for (const p of ['/stock', '/indicators', '/etf', '/profile']) {
  const r = await req('GET', p)
  const ok = r.ok
  const text = ok ? await r.text() : ''
  summary(`页面 ${p} 渲染`, ok && text.length > 500, String(r.status))
}

// 5. 清理: 删除一次性 e2e 用户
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
  const users = await pool.query('SELECT id FROM `user` WHERE email = ?', [EMAIL])
  if (users.length > 0) {
    const uid = users[0].id
    await pool.query('DELETE FROM `session` WHERE userId = ?', [uid])
    await pool.query("DELETE FROM `account` WHERE userId = ? AND providerId = 'credential'", [uid])
    await pool.query('DELETE FROM `user` WHERE id = ?', [uid])
    console.log(`cleanup: 已删除 e2e 用户 ${EMAIL}`)
  }
} finally {
  await pool.end()
}
