// 临时验证: 用新密码登录 admin, 检查 get-session 的 role, 然后 sign-out 清理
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

const sess = await fetch(`${BASE}/api/auth/get-session`, {
  headers: { cookie, origin: BASE },
})
const s = await sess.json()
console.log('get-session:', sess.status, 'role=', s?.user?.role, 'nickname=', s?.user?.nickname)

await fetch(`${BASE}/api/auth/sign-out`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie, origin: BASE },
  body: '{}',
})
console.log('signed out')
