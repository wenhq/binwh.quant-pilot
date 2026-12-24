import { AdminUI, deriveCurrentPath } from '@opensaas/stack-ui'
import type { ServerActionInput } from '@opensaas/stack-ui/server'
import { getContext, config } from '@/.opensaas/context'
import { getSession } from '@/lib/auth'
import { signOutAction } from '@/lib/actions/auth'
import { purgeExpiredLogs } from '@/lib/settings'
import { redirect } from 'next/navigation'
import { getUrlKey } from '@opensaas/stack-core'
import { AdminSidebar } from '@/app/admin/_components/admin-sidebar'

/**
 * 管理后台: 脚手架 <AdminUI> 挂载 (对 auth 表的带权限 CRUD 界面)。
 * - 仅 admin 角色可进; 新增 list 自动获得列表/表单/批量操作等能力。
 * - 用 navigation 槽替换内置英文侧栏 (ADR-0021 chrome slot): 中文菜单 + 朱印品牌,
 *   侧栏本体抽到 app/admin/_components/admin-sidebar.tsx (与 /admin/reports 共用)。
 * - /admin 根路径重定向到第一个列表, 跳过英文 Dashboard 首页。
 * - 打开日志页时顺带清理过期日志 (按 qp_setting 的保留天数, 1 小时节流)。
 */

/** 打开日志页顺带清理的节流间隔 */
const LOG_PURGE_INTERVAL_MS = 3_600_000
let lastLogPurgeAt = 0

// User-defined wrapper function for server actions
async function serverAction(props: ServerActionInput) {
  'use server'
  const session = await getSession()
  const context = await getContext(session ?? undefined)
  const result = await context.serverAction(props)

  // Redirect after successful operations
  if (result && typeof result === 'object' && 'success' in result && result.success) {
    const listUrl = `/admin/${getUrlKey(props.listKey)}`
    redirect(listUrl)
  }

  return result
}

interface AdminPageProps {
  // 必选 catch-all ([...admin]): /admin 根路径由 app/admin/page.tsx 静态页接管
  // (重定向 /admin/securities), 此处 params.admin 恒非空
  params: Promise<{ admin: string[] }>
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}

export default async function AdminPage({ params, searchParams }: AdminPageProps) {
  const resolvedParams = await params
  const resolvedSearchParams = await searchParams
  const session = await getSession()
  if (!session) redirect('/sign-in')

  const context = await getContext(session)
  const me = await context.db.user.findUnique({ where: { id: session.userId } })
  if (!me || me.role !== 'admin') redirect('/')

  const cfg = await config
  const listKeys = Object.keys(cfg.lists ?? {})
  if (listKeys.length === 0) redirect('/')

  const currentPath = deriveCurrentPath(resolvedParams.admin)

  // 打开日志页顺带清理过期日志 (模块级节流: 每 1 小时至多跑一次)
  const logsUrlKey = getUrlKey('ApiLog')
  if (currentPath.startsWith(`/${logsUrlKey}`) && Date.now() - lastLogPurgeAt > LOG_PURGE_INTERVAL_MS) {
    lastLogPurgeAt = Date.now()
    try {
      const removed = await purgeExpiredLogs()
      if (removed > 0) console.log(`[admin] 已清理 ${removed} 条过期日志`)
    } catch (e) {
      console.error('[admin] 清理过期日志失败:', e)
    }
  }

  const navigation = (
    <AdminSidebar
      listKeys={listKeys}
      currentPath={currentPath}
      userName={String(session.name) || 'User'}
      userEmail={String(session.email) || ''}
      onSignOut={signOutAction}
    />
  )

  return (
    <div className="qp-theme qp-monitor qp-register min-h-screen bg-background text-foreground">
      <AdminUI
        context={context}
        config={cfg}
        params={resolvedParams.admin}
        searchParams={resolvedSearchParams}
        basePath="/admin"
        serverAction={serverAction}
        navigation={navigation}
      />
    </div>
  )
}
