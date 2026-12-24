import { errorResponse, guard, intParam } from '@/lib/api-guard'
import { getEtfKlines } from '@/lib/market'

export async function GET(request: Request, ctx: { params: Promise<{ code: string }> }) {
  const { response } = await guard(request)
  if (response) return response
  try {
    const { code } = await ctx.params
    const limit = intParam(new URL(request.url).searchParams.get('limit'), 120)
    return Response.json(await getEtfKlines(code, limit))
  } catch (e) {
    return errorResponse(e)
  }
}
