import { errorResponse, guard } from '@/lib/api-guard'
import { searchStocks } from '@/lib/market'

export async function GET(request: Request) {
  const { response } = await guard(request)
  if (response) return response
  try {
    const q = new URL(request.url).searchParams.get('q') ?? ''
    return Response.json(await searchStocks(q))
  } catch (e) {
    return errorResponse(e)
  }
}
