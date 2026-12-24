import { errorResponse, guard, intParam } from '@/lib/api-guard'
import { getStockKlines, type AdjustMode, type KlinePeriod } from '@/lib/market'

const PERIODS: KlinePeriod[] = ['daily', 'weekly', 'monthly']
const ADJUSTS: AdjustMode[] = ['forward', 'backward', 'none']

export async function GET(request: Request, ctx: { params: Promise<{ code: string }> }) {
  const { response } = await guard(request)
  if (response) return response
  try {
    const { code } = await ctx.params
    const sp = new URL(request.url).searchParams
    const period = PERIODS.includes(sp.get('period') as KlinePeriod)
      ? (sp.get('period') as KlinePeriod)
      : 'daily'
    const adjustMode = ADJUSTS.includes(sp.get('adjust_mode') as AdjustMode)
      ? (sp.get('adjust_mode') as AdjustMode)
      : 'forward'
    const limit = intParam(sp.get('limit'), 250)
    const start = sp.get('start') || undefined
    const end = sp.get('end') || undefined
    return Response.json(
      await getStockKlines({ code, period, adjustMode, limit, start, end }),
    )
  } catch (e) {
    return errorResponse(e)
  }
}
