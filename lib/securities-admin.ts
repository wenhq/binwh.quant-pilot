import 'server-only'
import { prisma } from '@/lib/prisma'
import { Prisma } from '@/.opensaas/prisma-client/client.ts'
import { inferBoard } from '@/lib/industry'

/**
 * 证券管理 (/admin/securities) 数据层 — 只读聚合, 只管证券代码与名称。
 *
 * 行情 K 线由其他系统负责, 这里不展示 K 线相关字段。
 * 三类主表 (stocks/etfs/indices) 均无 created_at 列 (见 prisma/legacy/schema.sql),
 * 「最近加入」按「首根日K日期在 30 天内」近似 (新注册进库的标的才有新K线)。
 */

export type AssetKind = 'stock' | 'etf' | 'index'

export interface KindStats {
  /** 主表总数 */
  total: number
  /** 最近 30 天新加入 (首根日K在 30 天内) */
  recent30: number
  /** 市场构成 (仅股票): SH/SZ/BJ 计数 */
  markets?: { market: string; count: number }[]
}

export interface SecuritiesOverview {
  stock: KindStats
  etf: KindStats
  index: KindStats
  fetchedAt: string
}

export interface SecRow {
  code: string
  name: string | null
  market: string | null
  board?: string
  tracks?: string | null
  /** 板块 (仅股票): 申万一级行业 + 概念板块列表 (在板成员, exit_date IS NULL) */
  boards?: { industry: string | null; concepts: string[] }
}

export interface SecuritiesPage {
  kind: AssetKind
  rows: SecRow[]
  total: number
  page: number
  pageSize: number
  q: string
  /** 筛选回显 (仅股票): 市场 SH/SZ/BJ、申万一级行业名、板块名模糊词 */
  mkt: string
  ind: string
  bd: string
}

const TABLE: Record<AssetKind, { table: string; key: string }> = {
  stock: { table: 'stock_daily_klines', key: 'stock_id' },
  etf: { table: 'etf_daily_klines', key: 'etf_id' },
  index: { table: 'index_daily_klines', key: 'index_id' },
}

async function kindStats(kind: AssetKind): Promise<KindStats> {
  const { table, key } = TABLE[kind]
  const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)
  const [total, recentRaw] = await Promise.all([
    kind === 'stock' ? prisma.stock.count() : kind === 'etf' ? prisma.etf.count() : prisma.index.count(),
    prisma.$queryRaw<{ c: bigint }[]>(
      Prisma.sql`SELECT COUNT(*) AS c FROM (SELECT ${Prisma.raw(key)} FROM ${Prisma.raw(table)} GROUP BY ${Prisma.raw(key)} HAVING MIN(trade_date) >= ${cutoff}) t`,
    ),
  ])
  const markets =
    kind === 'stock'
      ? await prisma.stock.groupBy({ by: ['market'], _count: { market: true } })
      : []
  return {
    total,
    recent30: Number(recentRaw[0]?.c ?? 0),
    markets: markets.map((m) => ({ market: m.market ?? '—', count: m._count.market })),
  }
}

export async function getSecuritiesOverview(): Promise<SecuritiesOverview> {
  const [stock, etf, index] = await Promise.all([kindStats('stock'), kindStats('etf'), kindStats('index')])
  return { stock, etf, index, fetchedAt: new Date().toISOString() }
}

/**
 * 板块批量装载 (仅股票) — bridge 同步的 boards / board_stocks 表, 按代码关联多对多。
 * 一股多板块: 申万一级行业取一个, 概念板块全部收集; 仅在板成员 (exit_date IS NULL)。
 * boards.type: sw_1/sw_2/sw_3/concept — 展示口径取 sw_1 + concept。
 */
async function loadBoards(codes: string[]): Promise<Map<string, { industry: string | null; concepts: string[] }>> {
  const out = new Map<string, { industry: string | null; concepts: string[] }>()
  if (codes.length === 0) return out
  const rows = await prisma.$queryRaw<{ stock_code: string; name: string; type: string }[]>(
    Prisma.sql`SELECT bs.stock_code, b.name, b.type FROM board_stocks bs
      JOIN boards b ON b.board_code = bs.board_code
      WHERE bs.exit_date IS NULL AND b.type IN ('sw_1', 'concept') AND bs.stock_code IN (${Prisma.join(codes)})`,
  )
  for (const r of rows) {
    const cur = out.get(r.stock_code) ?? { industry: null, concepts: [] }
    if (r.type === 'sw_1') {
      if (cur.industry === null) cur.industry = r.name
    } else if (cur.concepts.length < 30) {
      cur.concepts.push(r.name)
    }
    out.set(r.stock_code, cur)
  }
  return out
}

/**
 * 筛选项候选: 申万一级行业 (精确下拉) + 概念板块名 (模糊输入用 datalist 提示)。
 * boards 表由 bridge 同步, 5 分钟内存缓存避免每页重复拉全量。
 */
let filterCache: { industries: string[]; concepts: string[]; at: number } | null = null
export async function getFilterOptions(): Promise<{ industries: string[]; concepts: string[] }> {
  if (filterCache && Date.now() - filterCache.at < 5 * 60_000) {
    return { industries: filterCache.industries, concepts: filterCache.concepts }
  }
  const rows = await prisma.$queryRaw<{ name: string; type: string }[]>(
    Prisma.sql`SELECT name, type FROM boards WHERE type IN ('sw_1', 'concept') ORDER BY name`,
  )
  const industries: string[] = []
  const concepts: string[] = []
  for (const r of rows) (r.type === 'sw_1' ? industries : concepts).push(r.name)
  filterCache = { industries, concepts, at: Date.now() }
  return { industries, concepts }
}

/** 行业(精确)/板块(模糊) → 命中的股票代码集合; 两条件同时给则取交集 */
async function boardFilterCodes(ind: string, bd: string): Promise<string[] | null> {
  if (ind === '' && bd === '') return null
  const like = bd === '' ? null : `%${bd}%`
  const [indRows, bdRows] = await Promise.all([
    ind === ''
      ? Promise.resolve([])
      : prisma.$queryRaw<{ stock_code: string }[]>(
          Prisma.sql`SELECT bs.stock_code FROM board_stocks bs
            JOIN boards b ON b.board_code = bs.board_code
            WHERE bs.exit_date IS NULL AND b.type = 'sw_1' AND b.name = ${ind}`,
        ),
    like === null
      ? Promise.resolve([])
      : prisma.$queryRaw<{ stock_code: string }[]>(
          Prisma.sql`SELECT DISTINCT bs.stock_code FROM board_stocks bs
            JOIN boards b ON b.board_code = bs.board_code
            WHERE bs.exit_date IS NULL AND b.type = 'concept' AND b.name LIKE ${like}`,
        ),
  ])
  const bdSet = new Set(bdRows.map((r) => r.stock_code))
  const indCodes = indRows.map((r) => r.stock_code)
  const bdCodes = bdRows.map((r) => r.stock_code)
  const merged = ind === '' ? bdCodes : bd === '' ? indCodes : indCodes.filter((c) => bdSet.has(c))
  return merged
}

export async function getSecuritiesPage(
  kind: AssetKind,
  opts: { q?: string; page?: number; pageSize?: number; mkt?: string; ind?: string; bd?: string } = {},
): Promise<SecuritiesPage> {
  const q = (opts.q ?? '').trim()
  const mkt = (opts.mkt ?? '').trim()
  const ind = (opts.ind ?? '').trim()
  const bd = (opts.bd ?? '').trim()
  const pageSize = Math.min(Math.max(opts.pageSize ?? 50, 10), 200)
  const asked = Math.max(opts.page ?? 1, 1)
  const where = q === '' ? undefined : { OR: [{ code: { contains: q } }, { name: { contains: q } }] }

  if (kind === 'stock') {
    // 组合筛选: 市场(库内 SH/SZ/BJ) AND 行业/板块(board_stocks 命中集合) AND q 搜索
    const boardCodes = await boardFilterCodes(kind === 'stock' ? ind : '', kind === 'stock' ? bd : '')
    const filters: {
      OR?: { code?: { contains: string }; name?: { contains: string } }[]
      market?: string
      code?: { in: string[] }
    }[] = []
    if (q !== '') filters.push({ OR: [{ code: { contains: q } }, { name: { contains: q } }] })
    if (mkt !== '') filters.push({ market: mkt })
    if (boardCodes !== null) filters.push({ code: { in: boardCodes } })
    const stockWhere = filters.length > 0 ? { AND: filters } : undefined
    if (boardCodes !== null && boardCodes.length === 0) {
      return { kind, rows: [], total: 0, page: 1, pageSize, q, mkt, ind, bd }
    }
    const total = await prisma.stock.count({ where: stockWhere })
    const page = Math.min(asked, Math.max(Math.ceil(total / pageSize), 1))
    const items = await prisma.stock.findMany({
      where: stockWhere,
      orderBy: { code: 'asc' },
      take: pageSize,
      skip: (page - 1) * pageSize,
    })
    const boardsByCode = await loadBoards(items.map((s) => s.code))
    const rows: SecRow[] = items.map((s) => ({
      code: s.code,
      name: s.name,
      market: s.market,
      board: inferBoard(s.code),
      boards: boardsByCode.get(s.code),
    }))
    return { kind, rows, total, page, pageSize, q, mkt, ind, bd }
  }
  if (kind === 'etf') {
    const total = await prisma.etf.count({ where })
    const page = Math.min(asked, Math.max(Math.ceil(total / pageSize), 1))
    const items = await prisma.etf.findMany({
      where,
      orderBy: { code: 'asc' },
      take: pageSize,
      skip: (page - 1) * pageSize,
    })
    const rows: SecRow[] = items.map((e) => ({
      code: e.code,
      name: e.name,
      market: null,
      tracks: e.tracks,
    }))
    return { kind, rows, total, page, pageSize, q, mkt: '', ind: '', bd: '' }
  }
  const total = await prisma.index.count({ where })
  const page = Math.min(asked, Math.max(Math.ceil(total / pageSize), 1))
  const items = await prisma.index.findMany({
    where,
    orderBy: { code: 'asc' },
    take: pageSize,
    skip: (page - 1) * pageSize,
  })
  const rows: SecRow[] = items.map((i) => ({ code: i.code, name: i.name, market: i.market }))
  return { kind, rows, total, page, pageSize, q, mkt: '', ind: '', bd: '' }
}