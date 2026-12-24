import { SignInForm } from '@opensaas/stack-auth/ui'
import { signInAction } from '@/lib/actions/auth'
import Link from 'next/link'

export default function SignInPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="w-full max-w-md">
        <div className="mb-8 flex flex-col items-center gap-3 text-center">
          <span
            aria-hidden
            className="qp-seal"
            style={{ width: 48, height: 48, fontSize: 24, borderRadius: 8 }}
          >
            量
          </span>
          <div>
            <h1 className="qp-serif text-2xl font-bold tracking-tight">Quant Pilot 量化系统</h1>
            <p className="mt-1.5 text-sm text-muted-foreground">行情查询 · 技术指标 · 市场状态</p>
          </div>
        </div>

        <div className="rounded-lg border border-border bg-card p-8 shadow-md">
          <SignInForm signInAction={signInAction} redirectTo="/" showSocialProviders={false} />

          <div className="mt-6 text-center text-sm">
            <Link href="/forgot-password" className="text-primary hover:underline">
              忘记密码？
            </Link>
          </div>

          <div className="mt-4 text-center text-sm text-muted-foreground">
            还没有账号？{' '}
            <Link href="/sign-up" className="font-medium text-primary hover:underline">
              注册新账号
            </Link>
          </div>
        </div>
      </div>
    </div>
  )
}
