import { redirect } from 'next/navigation'
import { getContext } from '@/.opensaas/context'
import { getSession } from '@/lib/auth'
import { AppNav } from '@/components/app-nav'

/**
 * 登录保护布局: 未登录一律重定向到 /sign-in。
 * 用户信息走 context 访问控制读取 (而非裸查 Prisma)。
 * .qp-theme 包裹「行情纸面」主题 (app/theme.css), 不影响 /admin。
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession()
  if (!session) redirect('/sign-in')

  const context = await getContext(session)
  const user = await context.db.user.findUnique({ where: { id: session.userId } })
  if (!user) redirect('/sign-in')

  return (
    <div className="qp-theme min-h-screen bg-background text-foreground">
      <AppNav
        user={{
          email: user.email,
          name: user.name,
          nickname: user.nickname,
          role: user.role,
        }}
      />
      <main className="mx-auto max-w-7xl px-4 py-6">{children}</main>
    </div>
  )
}
