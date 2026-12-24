// 验证: /admin 为 AdminUI (英文全功能), /console 已下线, /profile 保留自建中文页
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

for (const [path, markers] of [
  ['/admin', ['Dashboard', 'User', 'Manage your application data']],
  ['/console', []],
  ['/profile', ['个人设置', '修改密码', '用户名']],
  ['/', ['仪表盘']],
]) {
  const page = await fetch(`${BASE}${path}`, { headers: { cookie }, redirect: 'manual' })
  const html = await page.text()
  const results = markers.map((m) => `${m}=${html.includes(m)}`).join('  ')
  console.log(`${path}: ${page.status}  ${results}`)
}

await fetch(`${BASE}/api/auth/sign-out`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie, origin: BASE },
  body: '{}',
})
console.log('signed out')
