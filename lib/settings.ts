import { prisma } from '@/lib/prisma'

/** 系统配置键: 日志保留天数 */
export const LOG_RETENTION_KEY = 'log.retention.days'
/** 日志保留天数默认值 */
export const LOG_RETENTION_DEFAULT = 5
/** 系统配置键: 是否开放注册 (从 legacy system_settings.registration_open 迁移) */
export const REGISTRATION_OPEN_KEY = 'registration.open'

/** 读日志保留天数, 未配置/非法值回退默认 5 天 */
export async function getLogRetentionDays(): Promise<number> {
  const row = await prisma.systemSetting.findUnique({ where: { key: LOG_RETENTION_KEY } })
  const n = row ? Number(row.value) : NaN
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : LOG_RETENTION_DEFAULT
}

/** 写日志保留天数 (upsert, 供管理台系统配置页调用) */
export async function setLogRetentionDays(days: number): Promise<void> {
  const value = String(Math.floor(days))
  await prisma.systemSetting.upsert({
    where: { key: LOG_RETENTION_KEY },
    update: { value },
    create: {
      key: LOG_RETENTION_KEY,
      value,
      label: '日志保留天数',
      description: 'qp_log 中日志的保留天数, 超期日志在打开管理台日志页时自动清理',
    },
  })
}

/** 删除 cutoff 之前的全部日志, 返回删除条数 (供管理台打开日志页时与 bulkAction 调用) */
export async function purgeExpiredLogs(): Promise<number> {
  const days = await getLogRetentionDays()
  const cutoff = new Date(Date.now() - days * 86_400_000)
  const result = await prisma.apiLog.deleteMany({ where: { createdAt: { lt: cutoff } } })
  return result.count
}
