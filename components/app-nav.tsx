'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { signOutAction } from '@/lib/actions/auth'

export interface NavUser {
  email: string | null
  name: string | null
  nickname: string | null
  role: string | null
}

const LINKS = [
  { href: '/', label: '仪表盘' },
  { href: '/stock', label: '行情' },
  { href: '/financials', label: '财报' },
  { href: '/etf', label: 'ETF' },
  { href: '/profile', label: '个人设置' },
]

export function AppNav({ user }: { user: NavUser }) {
  const pathname = usePathname()
  const display = user.nickname || user.name || user.email || ''
  const links = [...LINKS]
  if (user.role === 'admin') links.push({ href: '/admin', label: '管理后台' })

  return (
    <header className="border-b border-border bg-card">
      <div className="mx-auto flex h-14 max-w-7xl items-center gap-6 px-4">
        <Link href="/" className="flex items-center gap-2.5">
          <span aria-hidden className="qp-seal">
            量
          </span>
          <span className="font-heading text-base font-bold tracking-tight">Quant Pilot</span>
        </Link>
        <nav className="flex flex-1 items-center gap-1">
          {links.map((l) => {
            const active = l.href === '/' ? pathname === '/' : pathname.startsWith(l.href)
            return (
              <Link
                key={l.href}
                href={l.href}
                className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
                  active
                    ? 'bg-primary/10 font-medium text-primary'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                {l.label}
              </Link>
            )
          })}
        </nav>
        <div className="flex items-center gap-3 text-sm">
          <span className="text-muted-foreground">{display}</span>
          <form action={signOutAction}>
            <button
              type="submit"
              className="rounded-md border border-border px-3 py-1 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              退出
            </button>
          </form>
        </div>
      </div>
    </header>
  )
}
