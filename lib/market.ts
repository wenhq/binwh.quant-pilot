import 'server-only'
import { Decimal } from 'decimal.js'
import { prisma } from '@/lib/prisma'
import { atr, bollinger, keltner, macd, rsi } from '@/lib/indicators'

/**
 * 行情数据层 — 复刻旧后端 routers/data.py + services/data/kline_query.py +
 * routers/indicators.py + routers/market_regime.py 的读取语义。
 * 所有函数返回 JSON 安全的纯数字对象;调用方必须是已登录的服务端代码。
 */

export type KlinePeriod = 'daily' | 'weekly' | 'monthly'
export type AdjustMode = 'forward' | 'backward' | 'none'

export class MarketError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

export interface Kline {
  trade_date: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  amount: number | null
}

interface RawBar {
  date: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  amount: number | null
  adj: number | null
}

const n = (v: unknown): number => Number(v)
const nOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))
const iso = (d: Date): string => d.toISOString().slice(0, 10)
const r4 = (v: number): number => Math.round(v * 10000) / 10000
const r2 = (v: number): number => Math.round(v * 100) / 100

const toDate = (s: string): Date => new Date(`${s}T00:00:00.000Z`)

/** 前复权: ×(f/latest); 后复权: ×f。OHLC + amount 缩放, volume 不变。 */
function adjustBars(bars: RawBar[], mode: AdjustMode): RawBar[] {
  if (mode === 'none' || bars.length === 0) return bars
  const hasAdj = bars.some((b) => b.adj !== null)
  if (!hasAdj) return bars
  const latest = bars[bars.length - 1].adj
  if (latest === null || latest === 0) return bars
  return bars.map((b) => {
    if (b.adj === null) return b
    const ratio = mode === 'forward' ? b.adj / latest : b.adj
    return {
      ...b,
      open: b.open * ratio,
      high: b.high * ratio,
      low: b.low * ratio,
      close: b.close * ratio,
      amount: b.amount === null ? null : b.amount * ratio,
    }
  })
}

function toKlines(bars: RawBar[]): Kline[] {
  return bars.map((b) => ({
    trade_date: b.date,
    open: r4(b.open),
    high: r4(b.high),
    low: r4(b.low),
    close: r4(b.close),
    volume: b.volume,
    amount: b.amount === null ? null : r2(b.amount),
  }))
}

/** 按代码前缀搜索股票; 与旧后端一致: 仅数字、≤6 位, 否则空列表。 */
export async function searchStocks(q: string, limit = 20) {
  const query = (q || '').trim()
  if (!query || !/^\d+$/.test(query) || query.length > 6) return []
  const rows = await prisma.stock.findMany({
    where: { code: { startsWith: query } },
    orderBy: { code: 'asc' },
    take: limit,
    select: { code: true, name: true, market: true },
  })
  return rows
}

/** 三张 stock K 线表的公共行形状 (Decimal 来自 decimal.js, 与 Prisma 一致)。 */
interface Krow {
  tradeDate: Date
  open: Decimal
  close: Decimal
  high: Decimal
  low: Decimal
  volume: bigint
  amount: Decimal | null
  adjFactor: Decimal | null
}

async function loadStockRows(
  stockId: number,
  period: KlinePeriod,
  dateFilter: { gte?: Date; lte?: Date },
  order: 'asc' | 'desc',
  take?: number,
): Promise<Krow[]> {
  if (period === 'weekly') {
    return prisma.stockWeeklyKline.findMany({
      where: { stockId, tradeDate: dateFilter },
      orderBy: { tradeDate: order },
      take,
    })
  }
  if (period === 'monthly') {
    return prisma.stockMonthlyKline.findMany({
      where: { stockId, tradeDate: dateFilter },
      orderBy: { tradeDate: order },
      take,
    })
  }
  return prisma.stockDailyKline.findMany({
    where: { stockId, tradeDate: dateFilter },
    orderBy: { tradeDate: order },
    take,
  })
}

export async function getStockKlines({
  code,
  period = 'daily',
  adjustMode = 'forward',
  start,
  end,
  limit = 250,
}: {
  code: string
  period?: KlinePeriod
  adjustMode?: AdjustMode
  start?: string
  end?: string
  limit?: number
}) {
  const stock = await prisma.stock.findUnique({ where: { code } })
  if (!stock) throw new MarketError(`股票代码不存在: ${code}`, 404)

  const dateFilter: { gte?: Date; lte?: Date } = {}
  if (start) dateFilter.gte = toDate(start)
  if (end) dateFilter.lte = toDate(end)
  const hasRange = start !== undefined || end !== undefined

  // 与旧后端一致: 无区间时取最近 limit 根再正序; limit<=0 = 全部
  let rows: Krow[]
  if (!hasRange && limit > 0) {
    rows = (await loadStockRows(stock.id, period, dateFilter, 'desc', limit)).slice().reverse()
  } else {
    rows = await loadStockRows(stock.id, period, dateFilter, 'asc')
  }
  if (rows.length === 0) throw new MarketError(`该代码暂无${period}行情数据: ${code}`, 400)

  const bars: RawBar[] = rows.map((k) => ({
    date: iso(k.tradeDate),
    open: n(k.open),
    high: n(k.high),
    low: n(k.low),
    close: n(k.close),
    volume: n(k.volume),
    amount: nOrNull(k.amount),
    adj: nOrNull(k.adjFactor),
  }))

  return {
    stock_code: stock.code,
    name: stock.name,
    market: stock.market,
    period,
    adjust_mode: adjustMode,
    data: toKlines(adjustBars(bars, adjustMode)),
  }
}

export async function getIndexKlines(code: string, limit = 120) {
  const index = await prisma.index.findUnique({ where: { code } })
  if (!index) throw new MarketError('Index not found', 404)
  const rows = await prisma.indexDailyKline.findMany({
    where: { indexId: index.id },
    orderBy: { tradeDate: 'desc' },
    take: limit,
  })
  return {
    index_code: index.code,
    name: index.name,
    data: rows
      .map((k) => ({
        trade_date: iso(k.tradeDate),
        open: n(k.open),
        close: n(k.close),
        high: n(k.high),
        low: n(k.low),
        volume: n(k.volume),
        amount: nOrNull(k.amount),
      }))
      .reverse(),
  }
}

export async function getEtfKlines(code: string, limit = 120) {
  const etf = await prisma.etf.findUnique({ where: { code } })
  if (!etf) throw new MarketError('ETF not found', 404)
  const rows = await prisma.etfDailyKline.findMany({
    where: { etfId: etf.id },
    orderBy: { tradeDate: 'desc' },
    take: limit,
  })
  return {
    etf_code: etf.code,
    name: etf.name,
    tracks: etf.tracks,
    data: rows
      .map((k) => ({
        trade_date: iso(k.tradeDate),
        open: n(k.open),
        close: n(k.close),
        high: n(k.high),
        low: n(k.low),
        volume: n(k.volume),
        amount: nOrNull(k.amount),
      }))
      .reverse(),
  }
}

/** ETF 列表 + 最近收盘/涨跌幅 (窗口函数取每只 ETF 最近 2 根, 避免 N+1)。 */
export async function getEtfList() {
  const etfs = await prisma.etf.findMany({ orderBy: { code: 'asc' } })
  if (etfs.length === 0) return []
  // 与旧 /etfs 的窗口函数等价: 取每只 ETF 最近 2 根收盘算涨跌幅 (数量级 ~20, 逐只查询即可)
  const byEtf = new Map<number, number[]>()
  await Promise.all(
    etfs.map(async (etf) => {
      const rows = await prisma.etfDailyKline.findMany({
        where: { etfId: etf.id },
        orderBy: { tradeDate: 'desc' },
        take: 2,
        select: { close: true },
      })
      if (rows.length > 0) byEtf.set(etf.id, rows.map((r) => Number(r.close)))
    }),
  )

  const result = []
  for (const etf of etfs) {
    const closes = byEtf.get(etf.id)
    if (!closes?.length) continue
    const close = closes[0]
    const prev = closes.length > 1 ? closes[1] : close
    const changePct = prev ? ((close - prev) / prev) * 100 : 0
    result.push({
      code: etf.code,
      name: etf.name,
      tracks: etf.tracks,
      latest_close: close,
      change_pct: r2(changePct),
    })
  }
  return result
}

// 指标缓存缺省口径: ETF=forward, 指数/个股=none (与旧 recalc.DEFAULT_MODE_BY_TYPE 一致)
const DEFAULT_MODE_BY_TYPE: Record<string, AdjustMode> = {
  etf: 'forward',
  index: 'none',
  stock: 'none',
}

export interface IndicatorBar {
  trade_date: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  amount: number | null
  macd_dif: number | null
  macd_dea: number | null
  macd_hist: number | null
  rsi: number | null
  boll_upper: number | null
  boll_mid: number | null
  boll_lower: number | null
  keltner_upper: number | null
  keltner_mid: number | null
  keltner_lower: number | null
  atr: number | null
}

async function loadIndicatorKlines(
  assetType: string,
  code: string,
  limit: number,
): Promise<{ name: string | null; bars: RawBar[] }> {
  if (assetType === 'etf') {
    const entity = await prisma.etf.findUnique({ where: { code } })
    if (!entity) throw new MarketError('ETF not found', 404)
    const rows = await prisma.etfDailyKline.findMany({
      where: { etfId: entity.id },
      orderBy: { tradeDate: 'desc' },
      take: limit,
    })
    return {
      name: entity.name,
      bars: rows
        .map((k) => ({
          date: iso(k.tradeDate),
          open: n(k.open),
          high: n(k.high),
          low: n(k.low),
          close: n(k.close),
          volume: n(k.volume),
          amount: nOrNull(k.amount),
          adj: nOrNull(k.adjFactor),
        }))
        .reverse(),
    }
  }
  if (assetType === 'index') {
    const entity = await prisma.index.findUnique({ where: { code } })
    if (!entity) throw new MarketError('Index not found', 404)
    const rows = await prisma.indexDailyKline.findMany({
      where: { indexId: entity.id },
      orderBy: { tradeDate: 'desc' },
      take: limit,
    })
    return {
      name: entity.name,
      bars: rows
        .map((k) => ({
          date: iso(k.tradeDate),
          open: n(k.open),
          high: n(k.high),
          low: n(k.low),
          close: n(k.close),
          volume: n(k.volume),
          amount: nOrNull(k.amount),
          adj: null,
        }))
        .reverse(),
    }
  }
  if (assetType === 'stock') {
    const entity = await prisma.stock.findUnique({ where: { code } })
    if (!entity) throw new MarketError('Stock not found', 404)
    const rows = await prisma.stockDailyKline.findMany({
      where: { stockId: entity.id },
      orderBy: { tradeDate: 'desc' },
      take: limit,
    })
    return {
      name: entity.name,
      bars: rows
        .map((k) => ({
          date: iso(k.tradeDate),
          open: n(k.open),
          high: n(k.high),
          low: n(k.low),
          close: n(k.close),
          volume: n(k.volume),
          amount: nOrNull(k.amount),
          adj: nOrNull(k.adjFactor),
        }))
        .reverse(),
    }
  }
  throw new MarketError('asset_type must be etf/index/stock', 400)
}

/** K 线 + 全指标单次返回; 优先读 indicator_values 缓存桶, 未命中退实时计算。 */
export async function getIndicatorPage(
  assetType: string,
  code: string,
  limit = 120,
  adjustModeParam?: AdjustMode | null,
) {
  const adjustMode = adjustModeParam || DEFAULT_MODE_BY_TYPE[assetType] || 'forward'
  const { name, bars: rawBars } = await loadIndicatorKlines(assetType, code, limit)
  const bars = adjustBars(rawBars, adjustMode)
  if (bars.length === 0) throw new MarketError('No kline data', 404)

  // 与旧 /indicators/{type}/{code}/all 一致: 缓存命中→纯用缓存值(缺失日期为 null);
  // 未命中→全量实时计算。source 标记数据来源。
  const cached = await prisma.indicatorValue.findMany({
    where: { assetType, code, adjustMode },
    orderBy: { tradeDate: 'desc' },
    take: limit,
  })
  const fromCache = cached.length > 0
  const cachedMap = new Map(
    cached.map((c) => [
      iso(c.tradeDate),
      {
        macd_dif: nOrNull(c.macdDif),
        macd_dea: nOrNull(c.macdDea),
        macd_hist: nOrNull(c.macdHist),
        rsi: nOrNull(c.rsi),
        boll_upper: nOrNull(c.bollUpper),
        boll_mid: nOrNull(c.bollMid),
        boll_lower: nOrNull(c.bollLower),
        keltner_upper: nOrNull(c.keltnerUpper),
        keltner_mid: nOrNull(c.keltnerMid),
        keltner_lower: nOrNull(c.keltnerLower),
        atr: nOrNull(c.atr),
      },
    ]),
  )

  const realtime = fromCache
    ? null
    : {
        macd: macd(bars.map((b) => b.close)),
        rsi: rsi(bars.map((b) => b.close)),
        boll: bollinger(bars.map((b) => b.close)),
        kelt: keltner(bars.map((b) => b.close), bars.map((b) => b.high), bars.map((b) => b.low)),
        atr: atr(bars.map((b) => b.high), bars.map((b) => b.low), bars.map((b) => b.close)),
      }

  const data: IndicatorBar[] = bars.map((bar, i): IndicatorBar => {
    const iv = cachedMap.get(bar.date)
    if (iv) {
      return {
        trade_date: bar.date,
        open: r4(bar.open),
        high: r4(bar.high),
        low: r4(bar.low),
        close: r4(bar.close),
        volume: bar.volume,
        amount: bar.amount === null ? null : r2(bar.amount),
        ...iv,
      }
    }
    if (realtime) {
      return {
        trade_date: bar.date,
        open: r4(bar.open),
        high: r4(bar.high),
        low: r4(bar.low),
        close: r4(bar.close),
        volume: bar.volume,
        amount: bar.amount === null ? null : r2(bar.amount),
        macd_dif: num(realtime.macd.dif[i], 4),
        macd_dea: num(realtime.macd.dea[i], 4),
        macd_hist: num(realtime.macd.hist[i], 4),
        rsi: num(realtime.rsi[i], 2),
        boll_upper: num(realtime.boll.upper[i], 4),
        boll_mid: num(realtime.boll.mid[i], 4),
        boll_lower: num(realtime.boll.lower[i], 4),
        keltner_upper: num(realtime.kelt.upper[i], 4),
        keltner_mid: num(realtime.kelt.mid[i], 4),
        keltner_lower: num(realtime.kelt.lower[i], 4),
        atr: num(realtime.atr[i], 4),
      }
    }
    // 缓存窗口内缺该日期 → 指标为 null (K 线仍在)
    return {
      trade_date: bar.date,
      open: r4(bar.open),
      high: r4(bar.high),
      low: r4(bar.low),
      close: r4(bar.close),
      volume: bar.volume,
      amount: bar.amount === null ? null : r2(bar.amount),
      macd_dif: null,
      macd_dea: null,
      macd_hist: null,
      rsi: null,
      boll_upper: null,
      boll_mid: null,
      boll_lower: null,
      keltner_upper: null,
      keltner_mid: null,
      keltner_lower: null,
      atr: null,
    }
  })

  return { code, name, adjust_mode: adjustMode, data, source: fromCache ? 'db' : 'realtime' }
}

function num(v: number | null, digits: number): number | null {
  if (v === null || Number.isNaN(v)) return null
  const f = 10 ** digits
  return Math.round(v * f) / f
}

export async function getRegimeStates(market: string, limit = 100) {
  const run = await prisma.regimeRun.findFirst({
    where: { market },
    orderBy: { trainedAt: 'desc' },
  })
  if (!run) throw new MarketError(`无 ${market} 的 run`, 404)
  const states = await prisma.regimeState.findMany({
    where: { runId: run.id },
    orderBy: { tradeDate: 'desc' },
    take: limit,
  })
  return {
    market,
    run_id: run.id,
    trained_at: run.trainedAt.toISOString(),
    algorithm: run.algorithm,
    metrics: run.metrics,
    states: states
      .map((s) => ({
        trade_date: iso(s.tradeDate),
        state_label: s.stateLabel,
        state_prob: nOrNull(s.stateProb),
      }))
      .reverse(),
  }
}
