import { errorResponse, guard } from '@/lib/api-guard'
import { getEtfList } from '@/lib/market'

export async function GET(request: Request) {
  const { response } = await guard(request)
  if (response) return response
  try {
    return Response.json(await getEtfList())
  } catch (e) {
    return errorResponse(e)
  }
}
