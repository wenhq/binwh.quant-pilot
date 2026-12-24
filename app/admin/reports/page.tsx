import { redirect } from 'next/navigation'
import { getContext, config } from '@/.opensaas/context'
import { getSession } from '@/lib/auth'
import { signOutAction } from '@/lib/actions/auth'
import { getLatestPublished, getPipelineTasks, getReportOverview } from '@/lib/reports-admin'
import { AdminSidebar } from '@/app/admin/_components/admin-sidebar'
import { ReportsDashboard } from './reports-dashboard'

/**
 * 研报入库监控 (/admin/reports, 静态路由天然优先于 [[...admin]] catch-all)。
 *
 * 权限写法照抄 admin catch-all 页: getSession → getContext → 非 admin redirect('/')。
 * 首屏数据在服务端直查 lib/reports-admin.ts 三个聚合函数 (不走 HTTP);
 * 过滤/折叠为纯客户端交互, 刷新由客户端组件走 GET /api/admin/reports/stats。
 * 只读铁律: 本页对 reports / reports_forecast / tasks / stocks 无任何写操作。
 */
export const metadata = {
  title: '研报数据 · Quant Pilot 管理台',
}

export default async function AdminReportsPage() {
  const session = await getSession()
  if (!session) redirect('/sign-in')

  const context = await getContext(session)
  const me = await context.db.user.findUnique({ where: { id: session.userId } })
  if (!me || me.role !== 'admin') redirect('/')

  const [overview, recent, pipeline] = await Promise.all([
    getReportOverview(),
    getLatestPublished(50),
    getPipelineTasks(),
  ])

  const cfg = await config
  const listKeys = Object.keys(cfg.lists ?? {})

  return (
    <div className="qp-theme qp-monitor qp-register min-h-screen bg-background text-foreground">
      <div className="flex min-h-screen">
        <AdminSidebar
          listKeys={listKeys}
          currentPath="/reports"
          userName={String(session.name) || 'User'}
          userEmail={String(session.email) || ''}
          onSignOut={signOutAction}
        />
        <main className="min-w-0 flex-1 p-6 lg:p-8">
          <ReportsDashboard initial={{ overview, recent, pipeline }} nowMs={Date.now()} />
        </main>
      </div>
    </div>
  )
}
