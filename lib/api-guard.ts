import { getSession } from '@/lib/auth'
import { MarketError } from '@/lib/market'
import { writeApiLog } from '@/lib/logger'

function clientIp(request: Request): string | null {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || null
  )
}

/**
 * 所有 /api/market/* 路由共用的登录校验 + 错误映射 + API 调用日志。
 * 日志为 fire-and-forget (写失败不影响业务); 未登录调用也记一条, status=401 可见。
 */
export async function guard(request?: Request) {
  const session = await getSession()
  if (request) {
    const url = new URL(request.url)
    void writeApiLog({
      type: 'api',
      userId: session?.userId ?? null,
      userEmail: session?.email ?? null,
      method: request.method,
      path: url.pathname,
      status: session ? null : 401,
      ip: clientIp(request),
      userAgent: request.headers.get('user-agent'),
    })
  }
  if (!session) {
    return {
      session: null,
      response: Response.json({ detail: 'Not authenticated' }, { status: 401 }),
    }
  }
  return { session, response: null }
}

export function errorResponse(e: unknown) {
  if (e instanceof MarketError) {
    return Response.json({ detail: e.message }, { status: e.status })
  }
  console.error('[api/market]', e)
  return Response.json({ detail: 'Internal server error' }, { status: 500 })
}

export function intParam(v: string | null, fallback: number, max = 5000): number {
  if (!v) return fallback
  const parsed = Number.parseInt(v, 10)
  if (Number.isNaN(parsed)) return fallback
  return Math.min(Math.max(parsed, 0), max)
}
