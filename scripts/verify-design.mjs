// 验证样式改造: 各页面状态 + 关键样式标记
const BASE = 'http://localhost:3000'
const email = process.argv[2]
const password = process.argv[3]

let cookie = ''
const signin = await fetch(`${BASE}/api/auth/sign-in/email`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: BASE },
  body: JSON.stringify({ email, password }),
})
for (const c of signin.headers.getSetCookie?.() ?? []) {
  cookie = cookie ? `${cookie}; ${c.split(';')[0]}` : c.split(';')[0]
}
console.log('sign-in:', signin.status)

// 1. 未登录的 sign-in 页应含朱印与中文标题
const anon = await fetch(`${BASE}/sign-in`)
const signinHtml = await anon.text()
console.log('/sign-in:', anon.status, '朱印=', signinHtml.includes('qp-seal'), '中文标题=', signinHtml.includes('Quant Pilot 量化系统'))

// 2. 登录后各页: 眉题标题 + theme.css 加载
for (const path of ['/', '/stock', '/indicators', '/etf', '/profile', '/admin', '/admin/reports']) {
  const page = await fetch(`${BASE}${path}`, { headers: { cookie }, redirect: 'manual' })
  const html = await page.text()
  const hasEyebrow = html.includes('qp-theme')
  const hasSeal = html.includes('qp-seal')
  const hasMonitor = html.includes('qp-monitor')
  console.log(`${path}: ${page.status}  qp-theme=${hasEyebrow}  seal=${hasSeal}  monitor=${hasMonitor}`)
}

// 3. theme.css 可访问且包含关键定义
const css = await fetch(`${BASE}/theme.css`)
const cssText = await css.text()
console.log(
  'theme.css:',
  css.status,
  'qp-theme=', cssText.includes('.qp-theme'),
  '红涨=', cssText.includes('--qp-up'),
  'seal=', cssText.includes('.qp-seal'),
)

await fetch(`${BASE}/api/auth/sign-out`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie, origin: BASE },
  body: '{}',
})
console.log('signed out')
