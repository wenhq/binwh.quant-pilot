import { prisma } from '@/lib/prisma'

/** 日志类型: api=接口调用 login=登录成功 login_failed=登录失败 logout=登出 */
export type ApiLogType = 'api' | 'login' | 'login_failed' | 'logout'

export interface ApiLogEntry {
  type: ApiLogType
  userId?: string | null
  userEmail?: string | null
  method?: string | null
  path?: string | null
  status?: number | null
  ip?: string | null
  userAgent?: string | null
  detail?: string | null
}

/**
 * 登录失败聚合窗口: 同 email+ip 在窗口内只保留一条, 重复失败累加 count 并刷新时间。
 * 这样攻击者高频试错也不会刷爆日志表 (每 email+ip 最多 1 行/10分钟)。
 */
const LOGIN_FAIL_WINDOW_MS = 10 * 60 * 1000

/**
 * 写一条日志 (raw prisma, 仅限服务端代码调用 — 故意绕过 opensaas 访问控制,
 * 因为普通用户的 API 请求也需要记日志)。写失败只打日志, 不影响业务流程。
 */
export async function writeApiLog(entry: ApiLogEntry): Promise<void> {
  try {
    if (entry.type === 'login_failed' && entry.userEmail && entry.ip) {
      const since = new Date(Date.now() - LOGIN_FAIL_WINDOW_MS)
      const existing = await prisma.apiLog.findFirst({
        where: {
          type: 'login_failed',
          userEmail: entry.userEmail,
          ip: entry.ip,
          createdAt: { gte: since },
        },
        orderBy: { createdAt: 'desc' },
      })
      if (existing) {
        await prisma.apiLog.update({
          where: { id: existing.id },
          data: {
            count: { increment: 1 },
            createdAt: new Date(),
            detail: entry.detail ?? existing.detail,
          },
        })
        return
      }
    }
    await prisma.apiLog.create({ data: { ...entry } })
  } catch (e) {
    console.error('[logger] 写日志失败:', e)
  }
}
