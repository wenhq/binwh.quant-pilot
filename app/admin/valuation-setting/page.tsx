import { redirect } from 'next/navigation'
import { getContext, config } from '@/.opensaas/context'
import { getSession } from '@/lib/auth'
import { signOutAction } from '@/lib/actions/auth'
import { buildBoard } from '@/lib/valuation-setting-admin'
import { AdminSidebar } from '@/app/admin/_components/admin-sidebar'
import { ValuationSettingPanel } from './valuation-setting-panel'

/**
 * 估值参数 (/admin/valuation-setting, 静态路由优先于 [[...admin]] catch-all)。
 *
 * 接管 opensaas.config.ts 的 ValuationSetting list 展示: 脚手架 AdminUI 为英文界面,
 * 此处按管理台「登记簿」设计语言重写 — 当前生效视图 + 组内版本历史 + 纯插入式登记/撤销。
 * 读写一律走 context.db (OpenSaaS list 铁律, 访问控制 isAdmin); 写入在 actions.ts。
 * 权限写法照抄 /admin/valuation: getSession → getContext → 非 admin redirect('/')。
 */
export const metadata = {
  title: '估值参数 · Quant Pilot 管理台',
}

export default async function AdminValuationSettingPage() {
  const session = await getSession()
  if (!session) redirect('/sign-in')

  const context = await getContext(session)
  const me = await context.db.user.findUnique({ where: { id: session.userId } })
  if (!me || me.role !== 'admin') redirect('/')

  // 访问控制为静默拒绝 (query: isAdmin), 拒绝时得到 []
  const rows = await context.db.valuationSetting.findMany({ orderBy: { validFrom: 'desc' } })
  const board = buildBoard(rows)

  const cfg = await config
  const listKeys = Object.keys(cfg.lists ?? {})

  return (
    <div className="qp-theme qp-monitor qp-register min-h-screen bg-background text-foreground">
      <div className="flex min-h-screen">
        <AdminSidebar
          listKeys={listKeys}
          currentPath="/valuation-setting"
          userName={String(session.name) || 'User'}
          userEmail={String(session.email) || ''}
          onSignOut={signOutAction}
        />
        <main className="min-w-0 flex-1 p-6 lg:p-8">
          <ValuationSettingPanel board={board} />
        </main>
      </div>
    </div>
  )
}
