import { errorResponse, guard } from '@/lib/api-guard'
import { getLatestPublished, getPipelineTasks, getReportOverview } from '@/lib/reports-admin'

/**
 * 研报入库监控数据端点 (admin only, 只读):
 * GET /api/admin/reports/stats → { overview, recent, pipeline }
 * 未登录 401; 已登录非 admin 403。无任何写操作。
 */
export async function GET(request: Request) {
  const { session, response } = await guard(request)
  if (response) return response
  if (session.role !== 'admin') {
    return Response.json({ detail: '需要管理员权限' }, { status: 403 })
  }
  try {
    const [overview, recent, pipeline] = await Promise.all([
      getReportOverview(),
      getLatestPublished(50),
      getPipelineTasks(),
    ])
    return Response.json({ overview, recent, pipeline })
  } catch (e) {
    return errorResponse(e)
  }
}
