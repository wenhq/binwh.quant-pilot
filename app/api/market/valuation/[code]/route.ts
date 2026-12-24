import { errorResponse, guard } from '@/lib/api-guard'
import { MarketError } from '@/lib/market'
import { getValuationOverview } from '@/lib/reports'
import type { ValuationParams } from '@/lib/valuation'

/** 数字参数: 有限且在 [min,max] 内才覆盖默认值 */
function optFloat(sp: URLSearchParams, key: string, min: number, max: number): number | undefined {
  const raw = sp.get(key)
  if (raw === null) return undefined
  const v = Number(raw)
  if (!Number.isFinite(v) || v < min || v > max) return undefined
  return v
}

function pick(
  sp: URLSearchParams,
  queryKey: string,
  paramKey: keyof ValuationParams,
  min: number,
  max: number,
): Partial<ValuationParams> {
  const v = optFloat(sp, queryKey, min, max)
  const override: Partial<ValuationParams> = {}
  if (v !== undefined) override[paramKey] = v
  return override
}

/**
 * FCFF 估值变化曲线: /api/market/valuation/[code]
 * 可选覆盖 (query): r=折现率(0.05-0.2) g=永续增速(0-0.05) reinvest=再投资率(0-0.8)
 *                  horizon=显性年限(3-10) window=回看天数(90-1460)
 */
export async function GET(request: Request, ctx: { params: Promise<{ code: string }> }) {
  const { response } = await guard(request)
  if (response) return response
  try {
    const { code } = await ctx.params
    const sp = new URL(request.url).searchParams
    const horizon = optFloat(sp, 'horizon', 3, 10)
    const windowDays = optFloat(sp, 'window', 90, 1460)
    const overview = await getValuationOverview(code, {
      ...pick(sp, 'r', 'discountRate', 0.05, 0.2),
      ...pick(sp, 'g', 'terminalGrowth', 0, 0.05),
      ...pick(sp, 'reinvest', 'reinvestRate', 0, 0.8),
      ...(horizon === undefined ? {} : { horizonYears: Math.round(horizon) }),
      ...(windowDays === undefined ? {} : { windowDays: Math.round(windowDays) }),
    })
    return Response.json(overview)
  } catch (e) {
    if (e instanceof MarketError && e.status === 404) {
      return Response.json({ detail: e.message }, { status: 404 })
    }
    return errorResponse(e)
  }
}
