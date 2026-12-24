/** 前端访问 /api/* 的通用 GET (客户端组件用)。非 2xx 抛出后端 detail 信息。 */
export async function apiGet<T>(url: string): Promise<T> {
  const res = await fetch(url)
  const body: unknown = await res.json().catch(() => null)
  if (!res.ok) {
    const detail =
      body !== null && typeof body === 'object' && 'detail' in body && typeof body.detail === 'string'
        ? body.detail
        : `请求失败 (${res.status})`
    throw new Error(detail)
  }
  return body as T
}

export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
