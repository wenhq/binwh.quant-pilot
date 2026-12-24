import { errorResponse, guard, intParam } from '@/lib/api-guard'
import { MarketError } from '@/lib/market'
import { getReportTimeline } from '@/lib/reports'

/**
 * S3 个股观点时间线: /api/market/reports/[code]/timeline
 *   ?start=yyyy-mm-dd&end=yyyy-mm-dd&broker=关键词&limit=100&offset=0&order=desc|asc
 * 评级已归一化 (tier + confidence/short/long/A/H 维度), 目标价已解析为数字,
 * 附标题与原文链接 (source_url) 供前端跳转。
 */
export async function GET(request: Request, ctx: { params: Promise<{ code: string }> }) {
  const { response } = await guard(request)
  if (response) return response
  try {
    const { code } = await ctx.params
    const sp = new URL(request.url).searchParams
    const order = sp.get('order') === 'asc' ? 'asc' : 'desc'
    return Response.json(
      await getReportTimeline(code, {
        start: sp.get('start') ?? undefined,
        end: sp.get('end') ?? undefined,
        broker: sp.get('broker') ?? undefined,
        limit: intParam(sp.get('limit'), 100, 500),
        offset: intParam(sp.get('offset'), 0, 1_000_000),
        order,
      }),
    )
  } catch (e) {
    if (e instanceof MarketError && e.status === 404) {
      return Response.json({ detail: e.message }, { status: 404 })
    }
    return errorResponse(e)
  }
}
