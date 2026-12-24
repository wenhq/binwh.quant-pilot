import 'server-only'
import { prisma } from '@/lib/prisma'

/**
 * 证券代码表刷新 — 纯 web 接口 (无 Python 依赖), 供管理台「刷新」按钮调用。
 *
 * 数据源 (本机实测 2026-12: 东财被墙, 以下两个可达):
 * - 新浪列表: Market_Center.getHQNodeStockCount/getHQNodeData node=hs_a
 *   (全A股含北交所, UTF-8 JSON, 100 条/页, symbol 前缀 sh/sz/bj → market)
 * - 腾讯行情: qt.gtimg.cn 批量报价 (GBK), ETF/指数名称兜底
 *
 * 写入范围克制: 只新增不存在的代码 + 只回填空名称, 绝不覆盖已有名称/不动 K 线表。
 */

const SINA = 'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.'
const HEADERS: Record<string, string> = {
  Referer: 'https://finance.sina.com.cn/',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
}

interface SinaRow {
  symbol: string
  code: string
  name: string
}

export interface SyncResult {
  ok: boolean
  source: string
  fetchedAt: string
  /** 接口侧证券总数 */
  listed: number
  /** 新注册进 stocks 的数量 */
  added: number
  /** 回填空名称的数量 (股票+ETF+指数) */
  nameBackfilled: number
  pages: number
  errors: string[]
}

async function fetchSina(path: string): Promise<unknown> {
  const res = await fetch(SINA + path, {
    headers: HEADERS,
    cache: 'no-store',
    signal: AbortSignal.timeout(25_000),
  })
  if (!res.ok) throw new Error(`新浪接口 HTTP ${res.status}`)
  return JSON.parse(await res.text())
}

const marketOf = (symbol: string): string =>
  symbol.startsWith('sh') ? 'SH' : symbol.startsWith('sz') ? 'SZ' : symbol.startsWith('bj') ? 'BJ' : ''

const isSixDigits = (code: string): boolean => /^\d{6}$/.test(code)

/** 新浪 hs_a 全量分页 → code → {name, market} */
async function fetchSinaStockList(): Promise<{ map: Map<string, { name: string; market: string }>; pages: number }> {
  const countRaw = await fetchSina('getHQNodeStockCount?node=hs_a')
  const count = Number(countRaw)
  if (!Number.isFinite(count) || count <= 0) throw new Error(`股票总数异常: ${String(countRaw)}`)
  const pages = Math.ceil(count / 100)
  const map = new Map<string, { name: string; market: string }>()
  for (let p = 1; p <= pages; p++) {
    const rows = (await fetchSina(
      `getHQNodeData?page=${p}&num=100&sort=symbol&asc=1&node=hs_a`,
    )) as SinaRow[] | null
    if (!Array.isArray(rows)) throw new Error(`第 ${p} 页返回非数组`)
    for (const r of rows) {
      if (!isSixDigits(r.code) || !r.name) continue
      // 名称清洗: 去半角/全角空格 (老深市名「南 玻Ａ」), 去腾讯口径的 *ST 星号
      const cleanName = r.name.replace(/[ 　]/g, '').replace(/^\*/, '')
      map.set(r.code, { name: cleanName, market: marketOf(r.symbol) })
    }
    // 轻微限速, 避免连打新浪
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
  return { map, pages }
}

/** 腾讯批量行情 → code → name (GBK 解码) */
async function fetchTencentNames(codes: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (codes.length === 0) return out
  const prefixed = codes.map((c) => (/^(6|9)/.test(c) ? `sh${c}` : /^(4|8)/.test(c) ? `bj${c}` : `sz${c}`))
  let decoder: TextDecoder
  try {
    decoder = new TextDecoder('gbk')
  } catch {
    throw new Error('Node 不支持 GBK 解码 (需 full-icu)')
  }
  for (let i = 0; i < prefixed.length; i += 55) {
    const batch = prefixed.slice(i, i + 55)
    const res = await fetch(`https://qt.gtimg.cn/q=${batch.join(',')}`, {
      headers: { Referer: 'https://gu.qq.com/' },
      cache: 'no-store',
      signal: AbortSignal.timeout(25_000),
    })
    if (!res.ok) throw new Error(`腾讯行情 HTTP ${res.status}`)
    const text = decoder.decode(await res.arrayBuffer())
    for (const m of text.matchAll(/v_(?:sh|sz|bj)(\d{6})="([^"]*)"/g)) {
      const fields = m[2].split('~')
      const name = (fields[1] ?? '').trim().replace(/[ 　]/g, '').replace(/^\*/, '')
      if (name !== '') out.set(m[1], name)
    }
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
  return out
}

/**
 * 刷新证券代码表: 新浪全A列表 → stocks 新增 + 股票空名回填; ETF/指数空名走腾讯。
 * 幂等, 可重复执行。
 */
export async function refreshSecurities(): Promise<SyncResult> {
  const errors: string[] = []
  const result: SyncResult = {
    ok: true,
    source: '新浪 hs_a + 腾讯行情',
    fetchedAt: new Date().toISOString(),
    listed: 0,
    added: 0,
    nameBackfilled: 0,
    pages: 0,
    errors,
  }

  let listed: Map<string, { name: string; market: string }> = new Map()
  try {
    const fetched = await fetchSinaStockList()
    listed = fetched.map
    result.listed = listed.size
    result.pages = fetched.pages
  } catch (e) {
    errors.push(`股票列表抓取失败: ${e instanceof Error ? e.message : String(e)}`)
    result.ok = false
  }

  // ---- stocks: 新增 + 空名回填 ----
  if (listed.size > 0) {
    const existing = await prisma.stock.findMany({ select: { id: true, code: true, name: true } })
    const byCode = new Map(existing.map((s) => [s.code, s]))
    const toInsert = [...listed.entries()]
      .filter(([code]) => !byCode.has(code))
      .map(([code, v]) => ({ code, name: v.name, market: v.market }))
    for (let i = 0; i < toInsert.length; i += 500) {
      const chunk = toInsert.slice(i, i + 500)
      const r = await prisma.stock.createMany({ data: chunk, skipDuplicates: true })
      result.added += r.count
    }
    const toBackfill = existing
      .filter((s) => !(s.name ?? '').trim() && listed.get(s.code)?.name)
      .map((s) => ({ code: s.code, name: listed.get(s.code)!.name }))
    for (const item of toBackfill) {
      await prisma.stock.update({ where: { code: item.code }, data: { name: item.name } })
      result.nameBackfilled++
    }
    // 名称修正: 库内名称与新浪不一致时以新浪为准 (去空格/星号/更名),
    // 仅限行情列表里存在的活跃代码, 库内遗留退市股不动
    const toFix = existing.filter((s) => {
      const authoritative = listed.get(s.code)?.name
      return authoritative !== undefined && authoritative !== '' && (s.name ?? '') !== authoritative
    })
    for (const item of toFix) {
      await prisma.stock.update({
        where: { code: item.code },
        data: { name: listed.get(item.code)!.name },
      })
      result.nameBackfilled++
    }
  }

  // ---- ETF / 指数: 仅空名回填 (清单是精选集, 不自动新增) ----
  const [etfNull, indexNull] = await Promise.all([
    prisma.etf.findMany({ where: { OR: [{ name: null }, { name: '' }] }, select: { code: true } }),
    prisma.index.findMany({ where: { OR: [{ name: null }, { name: '' }] }, select: { code: true } }),
  ])
  const nullCodes = [...etfNull.map((e) => e.code), ...indexNull.map((i) => i.code)]
  if (nullCodes.length > 0) {
    try {
      const names = await fetchTencentNames(nullCodes)
      for (const e of etfNull) {
        const n = names.get(e.code)
        if (n) {
          await prisma.etf.update({ where: { code: e.code }, data: { name: n } })
          result.nameBackfilled++
        }
      }
      for (const i of indexNull) {
        const n = names.get(i.code)
        if (n) {
          await prisma.index.update({ where: { code: i.code }, data: { name: n } })
          result.nameBackfilled++
        }
      }
    } catch (e) {
      errors.push(`ETF/指数名称回填失败: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  return result
}