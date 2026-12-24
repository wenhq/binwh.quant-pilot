import { errorResponse, guard, intParam } from '@/lib/api-guard'
import { getIndicatorPage, type AdjustMode } from '@/lib/market'

const ADJUSTS: AdjustMode[] = ['forward', 'backward', 'none']

export async function GET(
  request: Request,
  ctx: { params: Promise<{ assetType: string; code: string }> },
) {
  const { response } = await guard(request)
  if (response) return response
  try {
    const { assetType, code } = await ctx.params
    const sp = new URL(request.url).searchParams
    const limit = intParam(sp.get('limit'), 120)
    const adjustParam = sp.get('adjust_mode')
    const adjustMode =
      adjustParam && ADJUSTS.includes(adjustParam as AdjustMode) ? (adjustParam as AdjustMode) : null
    return Response.json(await getIndicatorPage(assetType, code, limit, adjustMode))
  } catch (e) {
    return errorResponse(e)
  }
}
