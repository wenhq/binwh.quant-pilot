import { redirect } from 'next/navigation'
import { getContext } from '@/.opensaas/context'
import { getSession } from '@/lib/auth'
import { NicknameForm, PasswordForm, UsernameForm } from '@/components/profile-forms'
import { PageHeader } from '@/components/page-header'

export default async function ProfilePage() {
  const session = await getSession()
  if (!session) redirect('/sign-in')

  const context = await getContext(session)
  const user = await context.db.user.findUnique({ where: { id: session.userId } })
  if (!user) redirect('/sign-in')

  const info: { label: string; value: string }[] = [
    { label: '邮箱', value: user.email ?? '-' },
    { label: '用户名', value: user.name ?? '-' },
    { label: '角色', value: user.role === 'admin' ? '管理员' : '普通用户' },
  ]

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <PageHeader title="个人设置" description={user.email ?? undefined} />

      <div className="rounded-lg border border-border bg-card p-5">
        <h2 className="mb-4 text-sm font-medium">账号信息</h2>
        <dl className="space-y-2 text-sm">
          {info.map((row) => (
            <div key={row.label} className="flex">
              <dt className="w-20 shrink-0 text-muted-foreground">{row.label}</dt>
              <dd className="break-all">{row.value}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="rounded-lg border border-border bg-card p-5">
        <h2 className="mb-4 text-sm font-medium">用户名</h2>
        <UsernameForm username={user.name} />
        <p className="mt-2 text-xs text-muted-foreground">
          登录使用邮箱，用户名仅作展示；全站唯一，不能与他人重复。
        </p>
      </div>

      <div className="rounded-lg border border-border bg-card p-5">
        <h2 className="mb-4 text-sm font-medium">昵称</h2>
        <NicknameForm nickname={user.nickname} />
      </div>

      <div className="rounded-lg border border-border bg-card p-5">
        <h2 className="mb-4 text-sm font-medium">修改密码</h2>
        <PasswordForm />
      </div>
    </div>
  )
}
