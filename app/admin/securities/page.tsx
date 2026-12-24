import { redirect } from 'next/navigation'
import { getContext, config } from '@/.opensaas/context'
import { getSession } from '@/lib/auth'
import { signOutAction } from '@/lib/actions/auth'
import { getFilterOptions, getSecuritiesOverview, getSecuritiesPage, type AssetKind } from '@/lib/securities-admin'
import { AdminSidebar } from '@/app/admin/_components/admin-sidebar'
import { SecuritiesPanel } from './securities-panel'

/**
 * 证券管理 (/admin/securities, 管理台默认页 — /admin 重定向到此)。
 * 展示股票/ETF/指数总量、近 30 天新增、分页列表, 并提供「刷新证券列表」
 * (新浪 hs_a 列表 → 新代码注册 + 空名回填, 见 lib/securities-sync.ts)。
 * 权限写法照抄 /admin/valuation: getSession → getContext → 非 admin redirect('/')。
 */
export const metadata = {
  title: '证券管理 · Quant Pilot 管理台',
}

const KINDS: AssetKind[] = ['stock', 'etf', 'index']

export default async function AdminSecuritiesPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; page?: string; q?: string; mkt?: string; ind?: string; bd?: string }>
}) {
  const session = await getSession()
  if (!session) redirect('/sign-in')

  const context = await getContext(session)
  const me = await context.db.user.findUnique({ where: { id: session.userId } })
  if (!me || me.role !== 'admin') redirect('/')

  const sp = await searchParams
  const tab: AssetKind = KINDS.includes(sp.tab as AssetKind) ? (sp.tab as AssetKind) : 'stock'
  const page = Math.max(1, Math.trunc(Number(sp.page ?? '1')) || 1)
  const q = sp.q ?? ''
  const mkt = ['SH', 'SZ', 'BJ'].includes(sp.mkt ?? '') ? sp.mkt! : ''
  const ind = sp.ind ?? ''
  const bd = sp.bd ?? ''

  const [overview, pageData, filterOptions, cfg] = await Promise.all([
    getSecuritiesOverview(),
    getSecuritiesPage(tab, { q, page, mkt, ind, bd }),
    getFilterOptions(),
    config,
  ])
  const listKeys = Object.keys(cfg.lists ?? {})

  return (
    <div className="qp-theme qp-monitor qp-register min-h-screen bg-background text-foreground">
      <div className="flex min-h-screen">
        <AdminSidebar
          listKeys={listKeys}
          currentPath="/securities"
          userName={String(session.name) || 'User'}
          userEmail={String(session.email) || ''}
          onSignOut={signOutAction}
        />
        <main className="min-w-0 flex-1 p-6 lg:p-8">
          <SecuritiesPanel overview={overview} pageData={pageData} filterOptions={filterOptions} />
        </main>
      </div>
    </div>
  )
}