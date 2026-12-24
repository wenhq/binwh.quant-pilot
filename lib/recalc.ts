/**
 * indicator_values 重算 — 整桶替换 (移植旧 services/indicators/recalc.py)。
 *
 * 口径约定（与旧系统三处一致：调度器调用/迁移回填/端点缺省）：
 * - 缓存桶写入口径：etf=forward, index=none, stock=none (DEFAULT_MODE_BY_TYPE)
 * - 复权：mode != none 且日线有 adj_factor → adjustBars（唯一实现在 lib/adjust.ts，
 *   market.ts 路由侧持同语义副本；verify-recalc 以库内旧值回归兜底防漂移）
 * - 指标：复用 lib/indicators.ts（口径 = 旧 ta.py，已由 verify-valuation 验证）
 * - 整桶替换：delete 同 (asset_type, code, adjust_mode) 再批量插入（幂等）
 * - 全空指标行（五类全 null）剔除
 *
 * 本模块需被 scripts/*.mts 直接引用（tsx 无法解析 'server-only'），故不加该标记；
 * 仅限服务端代码/运维脚本调用，客户端组件不得 import。
 */
import { prisma } from '@/lib/prisma'
import { adjustBars, type AdjustMode, type RawBar } from '@/lib/adjust'
import { macd, rsi, bollinger, keltner, atr } from '@/lib/indicators'

/** 缓存桶写入口径（唯一规则来源） */
export const DEFAULT_MODE_BY_TYPE: Record<string, 'forward' | 'none'> = {
  etf: 'forward',
  index: 'none',
  stock: 'none',
}

/** 一标的的指标计算结果（与 indicator_values 列一一对应，null 表示该日无值） */
export interface IndicatorRow {
  tradeDate: Date
  macdDif: number | null
  macdDea: number | null
  macdHist: number | null
  rsi: number | null
  bollUpper: number | null
  bollMid: number | null
  bollLower: number | null
  keltnerUpper: number | null
  keltnerMid: number | null
  keltnerLower: number | null
  atr: number | null
}

const r6 = (v: number | null): number | null => (v === null ? null : Number(v.toFixed(6)))
const r4 = (v: number | null): number | null => (v === null ? null : Number(v.toFixed(4)))

/** 复权 + 计算全部指标（调度器/回填/脚本共用的唯一实现）。 */
export function composeIndicatorFrame(bars: RawBar[], adjustMode: AdjustMode): IndicatorRow[] {
  const adjusted =
    adjustMode !== 'none' && bars.some((b) => b.adj !== null) ? adjustBars(bars, adjustMode) : bars
  const closes = adjusted.map((b) => b.close)
  const highs = adjusted.map((b) => b.high)
  const lows = adjusted.map((b) => b.low)
  const m = macd(closes)
  const r = rsi(closes)
  const boll = bollinger(closes)
  const k = keltner(closes, highs, lows)
  const a = atr(highs, lows, closes)

  return adjusted.map((bar, i) => {
    const vals = [m.dif[i], m.dea[i], m.hist[i], r[i], boll.upper[i], boll.mid[i], boll.lower[i], k.upper[i], k.mid[i], k.lower[i], a[i]]
    // 五类全 null 的 warmup 行剔除（与 Python dropna(how='all') 一致）
    if (vals.every((v) => v === null)) {
      return {
        tradeDate: new Date(`${bar.date}T00:00:00Z`),
        macdDif: null, macdDea: null, macdHist: null, rsi: null,
        bollUpper: null, bollMid: null, bollLower: null,
        keltnerUpper: null, keltnerMid: null, keltnerLower: null,
        atr: null,
      }
    }
    return {
      tradeDate: new Date(`${bar.date}T00:00:00Z`),
      macdDif: r6(m.dif[i]),
      macdDea: r6(m.dea[i]),
      macdHist: r6(m.hist[i]),
      rsi: r4(r[i]),
      bollUpper: r6(boll.upper[i]),
      bollMid: r6(boll.mid[i]),
      bollLower: r6(boll.lower[i]),
      keltnerUpper: r6(k.upper[i]),
      keltnerMid: r6(k.mid[i]),
      keltnerLower: r6(k.lower[i]),
      atr: r6(a[i]),
    }
  })
}

const CHUNK = 500 // 批插分片，避免超长 SQL

/** 整桶替换某 (assetType, code, adjustMode) 的 indicator_values。返回写入行数。 */
export async function writeIndicatorBucket(
  assetType: 'etf' | 'index' | 'stock',
  code: string,
  adjustMode: AdjustMode,
  rows: IndicatorRow[],
): Promise<number> {
  const valid = rows.filter((row) =>
    row.macdDif !== null || row.rsi !== null || row.bollUpper !== null || row.keltnerUpper !== null || row.atr !== null,
  )
  await prisma.indicatorValue.deleteMany({
    where: { assetType, code, adjustMode },
  })
  for (let i = 0; i < valid.length; i += CHUNK) {
    await prisma.indicatorValue.createMany({
      data: valid.slice(i, i + CHUNK).map((row) => ({
        assetType,
        code,
        adjustMode,
        tradeDate: row.tradeDate,
        macdDif: row.macdDif,
        macdDea: row.macdDea,
        macdHist: row.macdHist,
        rsi: row.rsi,
        bollUpper: row.bollUpper,
        bollMid: row.bollMid,
        bollLower: row.bollLower,
        keltnerUpper: row.keltnerUpper,
        keltnerMid: row.keltnerMid,
        keltnerLower: row.keltnerLower,
        atr: row.atr,
      })),
    })
  }
  return valid.length
}

/** 按 assetType+code 找实体 id（etf/index/stock 三表 code 唯一）。缺 → null。 */
async function resolveEntityId(assetType: 'etf' | 'index' | 'stock', code: string): Promise<number | null> {
  if (assetType === 'etf') {
    const e = await prisma.etf.findUnique({ where: { code }, select: { id: true } })
    return e?.id ?? null
  }
  if (assetType === 'index') {
    const e = await prisma.index.findUnique({ where: { code }, select: { id: true } })
    return e?.id ?? null
  }
  const s = await prisma.stock.findUnique({ where: { code }, select: { id: true } })
  return s?.id ?? null
}

/** 加载标的全量日线（升序），转 RawBar（Decimal→number，BigInt→number）。 */
async function loadDailyBars(assetType: 'etf' | 'index' | 'stock', entityId: number): Promise<RawBar[]> {
  if (assetType === 'etf') {
    const rows = await prisma.etfDailyKline.findMany({
      where: { etfId: entityId },
      orderBy: { tradeDate: 'asc' },
      select: { tradeDate: true, open: true, high: true, low: true, close: true, volume: true, amount: true, adjFactor: true },
    })
    return rows.map((k) => ({
      date: k.tradeDate.toISOString().slice(0, 10),
      open: Number(k.open),
      high: Number(k.high),
      low: Number(k.low),
      close: Number(k.close),
      volume: Number(k.volume),
      amount: k.amount === null ? null : Number(k.amount),
      adj: k.adjFactor === null ? null : Number(k.adjFactor),
    }))
  }
  if (assetType === 'index') {
    const rows = await prisma.indexDailyKline.findMany({
      where: { indexId: entityId },
      orderBy: { tradeDate: 'asc' },
      select: { tradeDate: true, open: true, high: true, low: true, close: true, volume: true, amount: true },
    })
    return rows.map((k) => ({
      date: k.tradeDate.toISOString().slice(0, 10),
      open: Number(k.open),
      high: Number(k.high),
      low: Number(k.low),
      close: Number(k.close),
      volume: Number(k.volume),
      amount: k.amount === null ? null : Number(k.amount),
      adj: null, // 指数表无 adj_factor 列（旧 DDL）
    }))
  }
  const rows = await prisma.stockDailyKline.findMany({
    where: { stockId: entityId },
    orderBy: { tradeDate: 'asc' },
    select: { tradeDate: true, open: true, high: true, low: true, close: true, volume: true, amount: true, adjFactor: true },
  })
  return rows.map((k) => ({
    date: k.tradeDate.toISOString().slice(0, 10),
    open: Number(k.open),
    high: Number(k.high),
    low: Number(k.low),
    close: Number(k.close),
    volume: Number(k.volume),
    amount: k.amount === null ? null : Number(k.amount),
    adj: k.adjFactor === null ? null : Number(k.adjFactor),
  }))
}

/**
 * 按 code 重算一个标的（FR-IND-007 单一实现）。实体或 K 线缺失 → 0。
 * adjustMode 缺省取 DEFAULT_MODE_BY_TYPE（etf=forward, index/stock=none）。
 */
export async function recalcForCode(
  assetType: 'etf' | 'index' | 'stock',
  code: string,
  adjustMode?: AdjustMode,
): Promise<number> {
  const mode = adjustMode ?? DEFAULT_MODE_BY_TYPE[assetType]
  if (!mode) return 0
  const entityId = await resolveEntityId(assetType, code)
  if (entityId === null) return 0
  const bars = await loadDailyBars(assetType, entityId)
  if (bars.length === 0) return 0
  const rows = composeIndicatorFrame(bars, mode)
  return writeIndicatorBucket(assetType, code, mode, rows)
}

/** 全量回填：遍历库内全部 ETF（forward 桶）+ 指数（none 桶）。返回 {写行数, 失败列表}。 */
export async function backfillIndicators(
  kinds: ('etf' | 'index')[],
  onProgress?: (done: number, total: number, label: string) => void,
): Promise<{ written: number; failures: { code: string; error: string }[] }> {
  let written = 0
  const failures: { code: string; error: string }[] = []
  const etfs = kinds.includes('etf') ? await prisma.etf.findMany({ select: { code: true } }) : []
  const indices = kinds.includes('index') ? await prisma.index.findMany({ select: { code: true } }) : []
  const tasks: { kind: 'etf' | 'index'; code: string }[] = [
    ...etfs.map((e) => ({ kind: 'etf' as const, code: e.code })),
    ...indices.map((i) => ({ kind: 'index' as const, code: i.code })),
  ]
  let done = 0
  for (const t of tasks) {
    try {
      const n = await recalcForCode(t.kind, t.code)
      written += n
    } catch (e) {
      failures.push({ code: `${t.kind}:${t.code}`, error: e instanceof Error ? e.message : String(e) })
    }
    done++
    onProgress?.(done, tasks.length, `${t.kind}:${t.code}`)
  }
  return { written, failures }
}
