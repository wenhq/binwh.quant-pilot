import { redirect } from 'next/navigation'
import { getContext, config } from '@/.opensaas/context'
import { getSession } from '@/lib/auth'
import { signOutAction } from '@/lib/actions/auth'
import { getValuationTable } from '@/lib/valuation-admin'
import { AdminSidebar } from '@/app/admin/_components/admin-sidebar'
import { ValuationTable } from './valuation-table'

/**
 * 估值计算表 (/admin/valuation, 静态路由天然优先于 [[...admin]] catch-all)。
 *
 * 对有研报覆盖的股票批量跑 FCFF 估值 (口径与 /stock 页估值卡片一致),
 * 按折价率 (内在价值 vs 最新月线价) 从低估到高估排序, 并展示行业/板块。
 *
 * 权限写法照抄 /admin/reports: getSession → getContext → 非 admin redirect('/')。
 * 只读铁律: 对 stocks / reports / report_forecast / stock_monthly_klines 无写操作。
 * 行业/板块数据源为东方财富公开接口, 首次访问自动抓取落盘 data/industry-map.json。
 */
export const metadata = {
  title: '估值计算 · Quant Pilot 管理台',
}

export default async function AdminValuationPage() {
  const session = await getSession()
  if (!session) redirect('/sign-in')

  const context = await getContext(session)
  const me = await context.db.user.findUnique({ where: { id: session.userId } })
  if (!me || me.role !== 'admin') redirect('/')

  const [table, cfg] = await Promise.all([getValuationTable(), config])
  const listKeys = Object.keys(cfg.lists ?? {})

  return (
    <div className="qp-theme qp-monitor qp-register min-h-screen bg-background text-foreground">
      <div className="flex min-h-screen">
        <AdminSidebar
          listKeys={listKeys}
          currentPath="/valuation"
          userName={String(session.name) || 'User'}
          userEmail={String(session.email) || ''}
          onSignOut={signOutAction}
        />
        <main className="min-w-0 flex-1 p-6 lg:p-8">
          <ValuationTable initial={table} />
        </main>
      </div>
    </div>
  )
}