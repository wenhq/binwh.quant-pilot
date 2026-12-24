import { errorResponse, guard } from '@/lib/api-guard'
import { MarketError } from '@/lib/market'
import { getFinancialOverview } from '@/lib/financials'

/**
 * 财报数据: /api/market/financials/[code]?period=yyyy-mm-dd
 * period 缺省 = 最新报告期; 返回期次列表 + 当期三表分节明细 + 核心指标 (同比)。
 */
export async function GET(request: Request, ctx: { params: Promise<{ code: string }> }) {
  const { response } = await guard(request)
  if (response) return response
  try {
    const { code } = await ctx.params
    const raw = new URL(request.url).searchParams.get('period') ?? undefined
    const period = raw !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : undefined
    return Response.json(await getFinancialOverview(code, period))
  } catch (e) {
    if (e instanceof MarketError && e.status === 404) {
      return Response.json({ detail: e.message }, { status: 404 })
    }
    return errorResponse(e)
  }
}
