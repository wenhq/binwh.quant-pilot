'use server'

import { redirect } from 'next/navigation'
import { getContext } from '@/.opensaas/context'
import { getSession } from '@/lib/auth'
import { refreshSecurities, type SyncResult } from '@/lib/securities-sync'

/** 管理台「刷新证券列表」— admin 专用, 内部完成新浪拉取 + 增量写入 */
export async function refreshSecuritiesAction(): Promise<SyncResult> {
  const session = await getSession()
  if (!session) redirect('/sign-in')
  const context = await getContext(session)
  const me = await context.db.user.findUnique({ where: { id: session.userId } })
  if (!me || me.role !== 'admin') redirect('/')
  return refreshSecurities()
}