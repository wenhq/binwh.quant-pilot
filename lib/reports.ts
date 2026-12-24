import 'server-only'
import { prisma } from '@/lib/prisma'
import { MarketError } from '@/lib/market'
import {
  buildValuationCurve,
  buildDcfDetail,
  DEFAULT_VALUATION_PARAMS,
  parseTargetPrice,
  type DcfDetail,
  type ForecastRow,
  type ValuationParams,
} from '@/lib/valuation'
import { normalizeRating } from '@/lib/rating'
import { aggregateConsensus, type ConsensusResult } from '@/lib/consensus'

/**
 * 研报数据层 — 只读消费 binwh.report-crawler 产出的 reports / reports_forecast
 * (表定义归其文档管, 见 docs/database-design.md §3.19/§4.11)。
 * FCFF 估值变化曲线的装配: 研报预测 + 前复权月收盘 → lib/valuation 纯函数引擎。
 */

const nOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))
const iso = (d: Date): string => d.toISOString().slice(0, 10)

/** 月收盘的前复权: close × (adj / 最新adj)。全表无 adj 因子时原样返回。 */
function forwardAdjustedMonthlyCloses(
  rows: { tradeDate: Date; close: unknown; adjFactor: unknown }[],
): { month: string; close: number }[] {
  const latestAdj = rows.length > 0 ? nOrNull(rows[rows.length - 1].adjFactor) : null
  return rows
    .map((k) => {
      const adj = nOrNull(k.adjFactor)
      const close = nOrNull(k.close)
      if (close === null) return null
      const ratio =
        adj !== null && adj > 0 && latestAdj !== null && latestAdj > 0 ? adj / latestAdj : 1
      return { month: iso(k.tradeDate).slice(0, 7), close: close * ratio }
    })
    .filter((v): v is { month: string; close: number } => v !== null)
}

export interface ValuationOverview {
  stock_code: string
  name: string | null
  params: ValuationParams
  coverage: {
    reports: number
    withRating: number
    withTargetPrice: number
    firstReport: string | null
    lastReport: string | null
    targetPriceMedian: number | null
  }
  curve: ReturnType<typeof buildValuationCurve>['curve']
  latest: ReturnType<typeof buildValuationCurve>['latest']
  /** 价值估算明细 (DCF 法): 历史年度研报聚合净利 + 预测年度一致预期/近似 FCF */
  dcf: DcfDetail
}

export async function getValuationOverview(
  code: string,
  overrides?: Partial<ValuationParams>,
): Promise<ValuationOverview> {
  const stock = await prisma.stock.findUnique({ where: { code } })
  if (!stock) throw new MarketError(`股票代码不存在: ${code}`, 404)

  const params: ValuationParams = { ...DEFAULT_VALUATION_PARAMS, ...overrides }

  const reports = await prisma.report.findMany({
    where: { stockCode: code, analyzed: 1, publishDate: { not: null } },
    orderBy: { publishDate: 'asc' },
    select: { id: true, publishDate: true, broker: true, rating: true, targetPrice: true, title: true, sourceUrl: true },
  })

  const monthly = await prisma.stockMonthlyKline.findMany({
    where: { stockId: stock.id },
    orderBy: { tradeDate: 'asc' },
    select: { tradeDate: true, close: true, adjFactor: true },
  })

  if (reports.length === 0) {
    throw new MarketError(`该股票暂无已分析研报: ${code}`, 404)
  }

  const forecastsRaw = await prisma.reportForecast.findMany({
    where: { reportId: { in: reports.map((r) => r.id) } },
    select: { reportId: true, year: true, revenue: true, netProfit: true, eps: true },
  })
  const publishById = new Map(reports.map((r) => [r.id, r.publishDate as Date]))
  const brokerById = new Map(reports.map((r) => [r.id, r.broker]))
  const titleById = new Map(reports.map((r) => [r.id, r.title]))
  const urlById = new Map(reports.map((r) => [r.id, r.sourceUrl]))
  const forecasts: ForecastRow[] = forecastsRaw
    .map((f) => ({
      publishDate: iso(publishById.get(f.reportId) ?? new Date(0)),
      year: f.year,
      revenue: nOrNull(f.revenue),
      netProfit: nOrNull(f.netProfit),
      eps: nOrNull(f.eps),
      broker: brokerById.get(f.reportId) ?? null,
      title: titleById.get(f.reportId) ?? null,
      url: urlById.get(f.reportId) ?? null,
    }))
    .filter((f) => f.publishDate !== '1970-01-01')

  const { curve, latest } = buildValuationCurve(
    forecasts,
    forwardAdjustedMonthlyCloses(monthly),
    params,
  )
  const dcf = buildDcfDetail(forecasts, params)

  const targets = reports
    .map((r) => parseTargetPrice(r.targetPrice))
    .filter((v): v is number => v !== null)
  const withRating = reports.filter((r) => r.rating && r.rating.trim() !== '').length
  const sorted = [...targets].sort((a, b) => a - b)
  const targetMedian =
    sorted.length > 0
      ? Math.round(
          (sorted.length % 2 === 1
            ? sorted[sorted.length >> 1]
            : (sorted[sorted.length >> 1] - 1 + sorted[sorted.length >> 1]) / 2) * 100,
        ) / 100
      : null

  return {
    stock_code: stock.code,
    name: stock.name,
    params,
    coverage: {
      reports: reports.length,
      withRating,
      withTargetPrice: targets.length,
      firstReport: reports[0].publishDate ? iso(reports[0].publishDate) : null,
      lastReport: (() => {
        const last = reports[reports.length - 1].publishDate
        return last ? iso(last) : null
      })(),
      targetPriceMedian: targetMedian,
    },
    curve,
    latest,
    dcf,
  }
}

// ===== 消费层计划 S2/S3: 一致预期聚合 + 个股观点时间线 =====

const SUMMARY_LIMIT = 300

async function loadStockOr404(code: string) {
  const stock = await prisma.stock.findUnique({ where: { code } })
  if (!stock) throw new MarketError(`股票代码不存在: ${code}`, 404)
  return stock
}

async function loadReportMetas(code: string) {
  const rows = await prisma.report.findMany({
    where: { stockCode: code, analyzed: 1, publishDate: { not: null } },
    orderBy: { publishDate: 'asc' },
    select: { id: true, publishDate: true, broker: true, rating: true, targetPrice: true },
  })
  return rows.flatMap((r) =>
    r.publishDate === null
      ? []
      : [{
          reportId: Number(r.id),
          publishDate: iso(r.publishDate),
          broker: r.broker,
          targetPrice: parseTargetPrice(r.targetPrice),
          tier: normalizeRating(r.rating).tier,
        }],
  )
}

/** S2: 一致预期聚合 (窗口内目标价统计 + 评级分布 + 盈利预测按年聚合) */
export async function getReportConsensus(code: string, windowDays = 180): Promise<
  { stock_code: string; name: string | null } & ConsensusResult
> {
  const stock = await loadStockOr404(code)
  const metas = await loadReportMetas(code)
  if (metas.length === 0) throw new MarketError(`该股票暂无已分析研报: ${code}`, 404)

  const forecastsRaw = await prisma.reportForecast.findMany({
    where: { reportId: { in: metas.map((m) => m.reportId) } },
    select: { reportId: true, year: true, eps: true, netProfit: true, revenue: true },
  })
  const forecasts = forecastsRaw.map((f) => ({
    reportId: Number(f.reportId),
    year: f.year,
    eps: f.eps === null ? null : Number(f.eps),
    netProfit: f.netProfit === null ? null : Number(f.netProfit),
    revenue: f.revenue === null ? null : Number(f.revenue),
  }))

  return {
    stock_code: stock.code,
    name: stock.name,
    ...aggregateConsensus(metas, forecasts, windowDays),
  }
}

export interface TimelineEntry {
  report_id: number
  publish_date: string
  broker: string | null
  analyst: string | null
  rating_raw: string | null
  tier: string
  confidence: string | null
  short_tier: string | null
  long_tier: string | null
  tier_a: string | null
  tier_h: string | null
  target_price: number | null
  /** 研报标题 (原始抓取) */
  title: string | null
  /** 原文链接 (新浪等来源页) */
  source_url: string | null
  summary: string | null
  key_events: string | null
}

/** S3: 个股观点时间线 (按发布日期倒序, 支持券商/时间范围过滤 + offset 翻页) */
export async function getReportTimeline(
  code: string,
  opts: { start?: string; end?: string; broker?: string; limit?: number; offset?: number; order?: 'asc' | 'desc' } = {},
): Promise<{ stock_code: string; name: string | null; total: number; entries: TimelineEntry[] }> {
  const stock = await loadStockOr404(code)
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500)
  const order = opts.order === 'asc' ? 'asc' : 'desc'

  const dateFilter: { gte?: Date; lte?: Date } = {}
  if (opts.start && /^\d{4}-\d{2}-\d{2}$/.test(opts.start)) {
    dateFilter.gte = new Date(`${opts.start}T00:00:00.000Z`)
  }
  if (opts.end && /^\d{4}-\d{2}-\d{2}$/.test(opts.end)) {
    dateFilter.lte = new Date(`${opts.end}T00:00:00.000Z`)
  }

  const where: { stockCode: string; analyzed: number; publishDate: { not: null; gte?: Date; lte?: Date }; broker?: { contains: string } } = {
    stockCode: code,
    analyzed: 1,
    publishDate: { not: null, ...dateFilter },
  }
  if (opts.broker && opts.broker.trim() !== '') {
    where.broker = { contains: opts.broker.trim() }
  }

  const [total, rows] = await Promise.all([
    prisma.report.count({ where }),
    prisma.report.findMany({
      where,
      orderBy: { publishDate: order },
      take: limit,
      skip: Math.max(opts.offset ?? 0, 0),
      select: {
        id: true,
        publishDate: true,
        title: true,
        sourceUrl: true,
        broker: true,
        analyst: true,
        rating: true,
        targetPrice: true,
        summary: true,
        keyEvents: true,
      },
    }),
  ])

  const entries: TimelineEntry[] = rows.map((r) => {
    const norm = normalizeRating(r.rating)
    const summary = r.summary === null ? null : r.summary.slice(0, SUMMARY_LIMIT)
    const keyEvents = r.keyEvents === null ? null : r.keyEvents
    return {
      report_id: Number(r.id),
      publish_date: r.publishDate ? iso(r.publishDate) : '',
      broker: r.broker,
      analyst: r.analyst,
      rating_raw: r.rating,
      tier: norm.tier,
      confidence: norm.confidence,
      short_tier: norm.shortTier,
      long_tier: norm.longTier,
      tier_a: norm.tierA,
      tier_h: norm.tierH,
      target_price: parseTargetPrice(r.targetPrice),
      title: r.title,
      source_url: r.sourceUrl,
      summary,
      key_events: keyEvents,
    }
  })

  return { stock_code: stock.code, name: stock.name, total, entries }
}
