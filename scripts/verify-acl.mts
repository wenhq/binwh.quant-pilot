// ACL 回归: SystemSetting 不可删 / ApiLog 只能删不可改 (不碰任何 auth/凭据数据)。
// Part 1: 加载 opensaas.config, 断言 access 形状 — UI 的 SSR 门控由框架源码的
//   canDeleteList/checkAccess 决定 (undefined → 引擎拒绝 + 列表不渲染删除勾选)。
// Part 2: 走生成的 secured context 直接验证访问引擎的放行/拒绝。
import 'dotenv/config'
import { randomUUID } from 'node:crypto'
import { prisma } from '../lib/prisma.ts'
import { getContext } from '../.opensaas/context.ts'

// admin 邮箱不入库：从环境变量读取（ADMIN_EMAIL 或 E2E_ADMIN_EMAIL）
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || process.env.E2E_ADMIN_EMAIL || ''
if (!ADMIN_EMAIL) throw new Error('缺少环境变量 ADMIN_EMAIL（admin 登录邮箱）')

const results = []
function check(label, ok, detail = '') {
  results.push({ label, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
}

// 框架 ListView.js canDeleteList (dist 源码): undefined → false (隐藏删除 UI); 函数 → true
function canDeleteList(deleteAccess) {
  if (deleteAccess === undefined) return false
  if (typeof deleteAccess === 'boolean') return deleteAccess
  return true
}

// 框架 engine.js checkAccess: 无规则 (!accessControl) → 默认拒绝
try {
  // ===== Part 1: 配置形状 (决定 SSR 渲染) =====
  const mod = await import('../opensaas.config.ts')
  let cfg = mod.default
  // tsx CJS interop: default 可能是 module namespace, 真配置嵌在 .default
  if (cfg && typeof cfg === 'object' && !('lists' in cfg) && cfg.default) cfg = cfg.default
  cfg = await cfg // config() 在有插件时返回 Promise

  const ss = cfg.lists.SystemSetting.access.operation
  const al = cfg.lists.ApiLog.access.operation
  check('C1 SystemSetting 无 delete 规则 (引擎默认拒绝)', ss.delete === undefined)
  check('C2 SystemSetting update/create 仍开放 (可改配置)', typeof ss.update === 'function' && typeof ss.create === 'function')
  check('C3 ApiLog 无 update 规则 (不可编辑)', al.update === undefined)
  check('C4 ApiLog 无 create 规则 (日志只能系统写入)', al.create === undefined)
  check('C5 ApiLog delete = isAdmin (可删)', typeof al.delete === 'function')
  check('U1 框架渲染判定: SystemSetting 不显示删除勾选', canDeleteList(ss.delete) === false)
  check('U2 框架渲染判定: ApiLog 显示删除勾选/批量删除', canDeleteList(al.delete) === true)

  // ===== Part 2: 访问引擎 (secured context) =====
  const admin = await prisma.user.findUnique({ where: { email: ADMIN_EMAIL } })
  if (!admin) throw new Error('未找到 admin 用户')
  const adminSession = {
    id: 'acl-probe-session',
    userId: admin.id,
    email: ADMIN_EMAIL,
    name: admin.name,
    role: 'admin',
    sessionToken: randomUUID(),
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 3_600_000),
    ipAddress: null,
    userAgent: 'acl-probe',
  }
  const context = await getContext(adminSession)

  // -- SystemSetting: 只可增/改, 不可删 --
  const setting = await prisma.systemSetting.findFirst({ where: { key: 'log.retention.days' } })
  const s1 = await context.db.systemSetting.delete({ where: { id: setting.id } })
  const s1Still = await prisma.systemSetting.findUnique({ where: { id: setting.id } })
  check('S1 SystemSetting delete 被引擎拒绝 (null 且行还在)', s1 === null && !!s1Still)

  const s2 = await context.db.systemSetting.update({ where: { id: setting.id }, data: { value: '5' } })
  check('S2 SystemSetting update 仍可用 (改配置)', !!s2 && s2.value === '5', s2?.value)

  const probeKey = `acl.probe.${randomUUID()}`
  const s3 = await context.db.systemSetting.create({
    data: { key: probeKey, value: '1', label: 'ACL 探针' },
  })
  check('S3 SystemSetting create 仍可用', !!s3?.id)
  await prisma.systemSetting.delete({ where: { key: probeKey } }) // delete 已禁, 探针用 raw 清理

  // -- ApiLog: 只可查/删, 不可改/造 --
  const marker = `acl-deny-${randomUUID()}`
  const row = await prisma.apiLog.create({
    data: { type: 'api', path: '/acl/probe', detail: marker, userEmail: ADMIN_EMAIL, count: 1 },
  })
  const a1 = await context.db.apiLog.update({ where: { id: row.id }, data: { detail: 'MUTATED' } })
  const after = await prisma.apiLog.findUnique({ where: { id: row.id } })
  check('A1 ApiLog update 被引擎拒绝 (null 且行未变)', a1 === null && after?.detail === marker)

  const a2 = await context.db.apiLog.create({ data: { type: 'api', path: '/acl/deny-probe' } })
  const probeCount = await prisma.apiLog.count({ where: { path: '/acl/deny-probe' } })
  check('A2 ApiLog create 被引擎拒绝 (null 且无新行)', a2 === null && probeCount === 0)

  const a3 = await context.db.apiLog.delete({ where: { id: row.id } })
  const gone = await prisma.apiLog.findUnique({ where: { id: row.id } })
  check('A3 ApiLog delete 允许 (行被删)', !!a3 && a3.id === row.id && gone === null)

  // -- 匿名静默拒绝 --
  const anonContext = await getContext(undefined)
  const n1 = await anonContext.db.systemSetting.findMany({})
  check('N1 匿名查询 SystemSetting 静默拒绝 ([])', Array.isArray(n1) && n1.length === 0)

  console.log('\n==== 汇总 ====')
  const failed = results.filter((r) => !r.ok)
  console.log(`${results.length - failed.length}/${results.length} 项通过`)
  if (failed.length > 0) {
    console.log('未通过:', failed.map((f) => f.label).join(' | '))
    process.exitCode = 1
  }
} finally {
  await prisma.$disconnect()
}
