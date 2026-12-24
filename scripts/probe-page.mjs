// 调试探针: 注册+登录一次性用户, 抓取 / 与 /stock 的实际 HTML, 看守卫是否放行。
import 'dotenv/config'
import mariadb from 'mariadb'

const BASE = process.argv[2] || 'http://localhost:3000'
const EMAIL = `probe-${Date.now()}@migrated.local`
const PASSWORD = process.env.E2E_TEST_PASSWORD || ('e2e-' + Date.now() + '-Aa1!')
let cookie = ''

async function req(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    redirect: 'manual',
    headers: { 'content-type': 'application/json', origin: BASE, ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  for (const sc of res.headers.getSetCookie?.() ?? []) {
    const [pair] = sc.split(';')
    const i = pair.indexOf('=')
    const jar = new Map(cookie ? cookie.split('; ').map((c) => [c.slice(0, c.indexOf('=')), c.slice(c.indexOf('=') + 1)]) : [])
    jar.set(pair.slice(0, i), pair.slice(i + 1))
    cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
  }
  return res
}

await req('POST', '/api/auth/sign-up/email', { name: 'probe', email: EMAIL, password: PASSWORD })
const si = await req('POST', '/api/auth/sign-in/email', { email: EMAIL, password: PASSWORD })
console.log('sign-in:', si.status, 'cookie keys:', cookie.split('; ').map((c) => c.slice(0, c.indexOf('='))).join(', '))

for (const p of ['/', '/stock', '/profile']) {
  const r = await req('GET', p)
  const html = await r.text()
  console.log(`\n== GET ${p} -> ${r.status} Location=${r.headers.get('location') ?? '-'} len=${html.length}`)
  console.log('包含 仪表盘:', html.includes('仪表盘'), '| Quant Pilot:', html.includes('Quant Pilot'), '| Welcome Back(登录页):', html.includes('Welcome Back'), '| 个股K线:', html.includes('个股K线'))
  const m = html.match(/<title[^>]*>([^<]*)<\/title>/)
  console.log('title:', m?.[1] ?? '(无)')
}

// 清理 probe 用户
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
    console.log(`\ncleanup: 已删除 probe 用户 ${EMAIL}`)
  }
} finally {
  await pool.end()
}
