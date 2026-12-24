// 验证: admin 登录后 /admin 页面是中文用户管理界面, 且非 admin 无法访问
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

const page = await fetch(`${BASE}/admin`, { headers: { cookie }, redirect: 'manual' })
const html = await page.text()
console.log('/admin:', page.status)
for (const marker of ['管理后台', '邮箱', '角色', '普通用户', '禁用', '删除', 'Manage your application data', 'Dashboard']) {
  console.log(`  contains "${marker}":`, html.includes(marker))
}

await fetch(`${BASE}/api/auth/sign-out`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie, origin: BASE },
  body: '{}',
})
console.log('signed out')
