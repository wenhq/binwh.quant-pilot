import { errorResponse, guard, intParam } from '@/lib/api-guard'
import { getRegimeStates } from '@/lib/market'

export async function GET(request: Request, ctx: { params: Promise<{ market: string }> }) {
  const { response } = await guard(request)
  if (response) return response
  try {
    const { market } = await ctx.params
    const limit = intParam(new URL(request.url).searchParams.get('limit'), 100)
    return Response.json(await getRegimeStates(market, limit))
  } catch (e) {
    return errorResponse(e)
  }
}
