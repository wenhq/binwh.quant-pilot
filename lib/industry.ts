import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

/**
 * 个股行业/板块映射 — 数据源: 东方财富公开行情聚合接口 (clist 的 f100 行业字段)。
 * 首次访问管理台估值表时自动抓取并落盘 data/industry-map.json, 之后读缓存;
 * 也可手动执行 node scripts/fetch-industry.mjs 刷新。
 *
 * 本模块只跑在服务端 (管理页服务端渲染时调用)。
 */

export interface IndustryEntry {
  code: string
  name: string | null
  industry: string | null
}

interface IndustryCache {
  source: string
  fetchedAt: string
  count: number
  stocks: IndustryEntry[]
}

const CACHE_PATH = resolve(process.cwd(), 'data/industry-map.json')
const UA = 'Mozilla/5.0 (quant-pilot-next industry-fetch)'
const PAGE_SIZE = 100
// 东财 clist 单页上限为 100 (请求更大值会被截断)

let cache: { data: IndustryCache; loadedAt: number } | null = null
let inflight: Promise<IndustryCache> | null = null

function readCache(): IndustryCache | null {
  if (!existsSync(CACHE_PATH)) return null
  try {
    const parsed = JSON.parse(readFileSync(CACHE_PATH, 'utf8')) as IndustryCache
    if (Array.isArray(parsed.stocks) && parsed.stocks.length > 0) return parsed
  } catch {
    /* 缓存损坏时忽略, 走抓取 */
  }
  return null
}

function writeCache(data: IndustryCache): void {
  try {
    mkdirSync(dirname(CACHE_PATH), { recursive: true })
    writeFileSync(CACHE_PATH, JSON.stringify(data, null, 2))
  } catch (e) {
    // 落盘失败 (权限/磁盘) 不致命: 内存缓存仍可用, 下次访问再试
    console.error('[industry] 写缓存失败:', e)
  }
}

async function fetchPage(fs: string, pn: number) {
  const url = new URL('https://push2.eastmoney.com/api/qt/clist/get')
  url.searchParams.set('pn', String(pn))
  url.searchParams.set('pz', String(PAGE_SIZE))
  url.searchParams.set('po', '1')
  url.searchParams.set('np', '1')
  url.searchParams.set('fltt', '2')
  url.searchParams.set('invt', '2')
  url.searchParams.set('fid', 'f12')
  url.searchParams.set('fs', fs)
  url.searchParams.set('fields', 'f12,f14,f100')
  const res = await fetch(url, { headers: { 'User-Agent': UA } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const json = (await res.json()) as { data?: { total?: number; diff?: unknown[] } }
  const data = json?.data ?? {}
  return { total: data.total ?? 0, diff: data.diff ?? [] }
}

/** 全量抓取 (沪深主板/创业板 + 北交所), 带总时限, 失败抛错 */
async function fetchAll(): Promise<IndustryCache> {
  const stocks = new Map<string, IndustryEntry>()
  for (const fs of ['m:1+t:2,m:0+t:6', 'm:0+t:81,m:1+t:81']) {
    let pn = 1
    for (;;) {
      const { total, diff } = await fetchPage(fs, pn)
      if (diff.length === 0) break
      for (const row of diff) {
        const r = row as Record<string, unknown>
        const code = String(r.f12 ?? '').trim()
        if (!code) continue
        stocks.set(code, {
          code,
          name: (r.f14 as string | undefined) ?? null,
          industry: (r.f100 as string | undefined) ?? null,
        })
      }
      if (stocks.size >= total || diff.length < PAGE_SIZE) break
      pn += 1
    }
  }
  return {
    source: 'eastmoney push2.eastmoney.com clist f100',
    fetchedAt: new Date().toISOString(),
    count: stocks.size,
    stocks: [...stocks.values()].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)),
  }
}

async function loadWithFetch(): Promise<IndustryCache> {
  try {
    const data = await fetchAll()
    writeCache(data)
    return data
  } catch (e) {
    // 抓取失败: 退用磁盘缓存 (可能过期, 但能出表)
    const stale = readCache()
    if (stale) {
      console.warn('[industry] 在线抓取失败, 退用缓存:', (e as Error).message)
      return stale
    }
    throw e
  }
}

/** 获取行业映射 (带内存缓存 + 并发合并 + 4 小时过期重抓) */
export async function getIndustryMap(): Promise<IndustryCache> {
  const now = Date.now()
  if (cache && now - cache.loadedAt < 4 * 3600_000) return cache.data
  inflight ??= (async () => {
    const data = await loadWithFetch()
    cache = { data, loadedAt: Date.now() }
    inflight = null
    return data
  })()
  return inflight
}

/** 代码前缀推断板块: 600/601/603/605 沪主板, 688 科创板, 000/001/002/003 深主板/中小板, 300/301 创业板, 8/4/92 北交所 */
export function inferBoard(code: string): string {
  if (code.startsWith('688')) return '科创板'
  if (code.startsWith('600') || code.startsWith('601') || code.startsWith('603') || code.startsWith('605'))
    return '沪主板'
  if (code.startsWith('300') || code.startsWith('301')) return '创业板'
  if (code.startsWith('000') || code.startsWith('001') || code.startsWith('002') || code.startsWith('003'))
    return '深主板'
  if (code.startsWith('92') || code.startsWith('8') || code.startsWith('4')) return '北交所'
  return '其他'
}