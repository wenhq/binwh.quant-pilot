import { errorResponse, guard } from '@/lib/api-guard'
import { MarketError } from '@/lib/market'
import { getReportConsensus } from '@/lib/reports'

const WINDOWS = new Set([0, 90, 180, 365])

/**
 * S2 一致预期聚合: /api/market/reports/[code]/consensus?window=180
 * window ∈ {0=全部, 90, 180, 365} 天, 非法值回退 180。
 */
export async function GET(request: Request, ctx: { params: Promise<{ code: string }> }) {
  const { response } = await guard(request)
  if (response) return response
  try {
    const { code } = await ctx.params
    const sp = new URL(request.url).searchParams
    const raw = Number(sp.get('window') ?? '180')
    const windowDays = Number.isFinite(raw) && WINDOWS.has(raw) ? raw : 180
    return Response.json(await getReportConsensus(code, windowDays))
  } catch (e) {
    if (e instanceof MarketError && e.status === 404) {
      return Response.json({ detail: e.message }, { status: 404 })
    }
    return errorResponse(e)
  }
}
