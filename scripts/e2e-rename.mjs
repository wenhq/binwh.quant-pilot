// e2e: 注册临时用户 -> 模拟"改用户名"的唯一性检查 (大写同名应被拒, 未用过的名字应放行) -> 清理
// 说明: 服务端 action 是 TS + 路径别名, 不能在裸 node 里跑; 这里用与 action 完全一致的
// SQL 语义 (WHERE name = ? AND id != ?) 验证, 唯一性判定只看这条查询的结果。
import 'dotenv/config'
import mariadb from 'mariadb'

const BASE = 'http://localhost:3000'
const name = 'renametest' + Math.random().toString(36).slice(2, 8)
const email = `${name}@example.com`
const password = process.env.E2E_TEST_PASSWORD || ('e2e-' + Date.now() + '-Aa1!')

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
  const signup = await fetch(`${BASE}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ name, email, password }),
  })
  if (!signup.ok) {
    console.error('sign-up failed', signup.status, await signup.text())
    process.exit(1)
  }
  console.log('sign-up ok:', name, email)

  const [self] = await pool.query('SELECT id, name FROM `user` WHERE email = ?', [email])
  const [admin] = await pool.query('SELECT id, name FROM `user` WHERE role = ?', ['admin'])

  // 与 updateUsernameAction/renameUserAction 中的唯一性检查同语义
  const taken = await pool.query('SELECT id FROM `user` WHERE name = ? AND id != ?', [
    admin.name.toUpperCase(), // 改成"别人"的名字(大写) -> 应被拒
    self.id,
  ])
  console.log('唯一性检查 (占用别人的名字, 大写):', taken.length ? '被拒绝(正确)' : '未被拒绝(错误)')

  const same = await pool.query('SELECT id FROM `user` WHERE name = ? AND id != ?', [
    self.name.toUpperCase(), // 保持自己当前的名字 -> 应放行
    self.id,
  ])
  console.log('唯一性检查 (保持自己的名字):', same.length ? '被拒绝(错误)' : '可修改(正确)')

  const free = await pool.query('SELECT id FROM `user` WHERE name = ? AND id != ?', [
    name.toUpperCase() + 'x',
    self.id,
  ])
  console.log('唯一性检查 (未用过的名字):', free.length ? '被拒绝(错误)' : '可修改(正确)')

  const [fresh] = await pool.query('SELECT id FROM `user` WHERE email = ?', [email])
  await pool.query('DELETE FROM `session` WHERE `userId` = ?', [fresh.id])
  await pool.query('DELETE FROM `account` WHERE `userId` = ?', [fresh.id])
  await pool.query('DELETE FROM `user` WHERE `id` = ?', [fresh.id])
  console.log('cleaned up')
} finally {
  await pool.end()
}
