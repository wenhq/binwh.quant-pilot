/**
 * 一致预期聚合 — 纯函数, 无 DB (消费层计划 S2)。
 * 输入已由 DB 层 (lib/reports.ts) 拉取并完成评级归一化 (lib/rating.ts),
 * 这里只做窗口过滤 + 统计: 目标价 / 评级分布 / 盈利预测 (按年份, EPS/净利/营收)。
 *
 * 时间参数全部用 ISO 日期字符串 (yyyy-mm-dd), 与 valuation.ts 一致; 无未来函数问题
 * (聚合的是"发布时间落在窗口内"的报告, 由调用方保证查询语义)。
 */
import { median } from './valuation'
import type { RatingTier } from './rating'

export interface ConsensusReportMeta {
  reportId: number
  publishDate: string
  broker: string | null
  /** 已解析的目标价 (元), 无则 null */
  targetPrice: number | null
  /** 归一化主档位 */
  tier: RatingTier
}

export interface ConsensusForecastRow {
  reportId: number
  year: number
  eps: number | null
  netProfit: number | null
  revenue: number | null
}

export interface StatBlock {
  count: number
  median: number
  mean: number
  min: number
  max: number
}

export interface ForecastYearConsensus {
  year: number
  reportCount: number
  eps: StatBlock | null
  netProfit: StatBlock | null
  revenue: StatBlock | null
}

export interface RatingDistributionEntry {
  tier: RatingTier
  count: number
  /** 占已评级报告的比例 (0-1, 两位小数) */
  share: number
}

export interface ConsensusResult {
  windowDays: number
  reportCount: number
  ratedCount: number
  brokerCount: number
  firstReport: string | null
  lastReport: string | null
  targetPrice: StatBlock | null
  ratingDistribution: RatingDistributionEntry[]
  forecasts: ForecastYearConsensus[]
}

const dayMs = 86_400_000
const r2 = (v: number): number => Math.round(v * 100) / 100

function statBlock(values: number[]): StatBlock | null {
  const vs = values.filter((v) => Number.isFinite(v))
  if (vs.length === 0) return null
  const sum = vs.reduce((a, b) => a + b, 0)
  const med = median(vs)
  return {
    count: vs.length,
    median: med === null ? 0 : r2(med),
    mean: r2(sum / vs.length),
    min: r2(Math.min(...vs)),
    max: r2(Math.max(...vs)),
  }
}

function inWindow(publishDate: string, cutoffTs: number): boolean {
  const ts = Date.parse(`${publishDate}T00:00:00Z`)
  return Number.isFinite(ts) && ts >= cutoffTs
}

export function aggregateConsensus(
  metas: ConsensusReportMeta[],
  forecasts: ConsensusForecastRow[],
  windowDays: number,
  now = new Date(),
): ConsensusResult {
  // windowDays <= 0 = 全部历史
  const cutoff = windowDays > 0 ? now.getTime() - windowDays * dayMs : -Infinity
  const windowReports = metas.filter((m) => inWindow(m.publishDate, cutoff))
  const reportIds = new Set(windowReports.map((m) => m.reportId))

  const brokers = new Set(windowReports.map((m) => m.broker).filter((b): b is string => b !== null && b.trim() !== ''))
  const dates = windowReports.map((m) => m.publishDate).sort()

  // 评级分布: 只统计已评级报告
  const rated = windowReports.filter((m) => m.tier !== 'unrated')
  const tierCounts = new Map<RatingTier, number>()
  for (const r of rated) tierCounts.set(r.tier, (tierCounts.get(r.tier) ?? 0) + 1)
  const ratingDistribution: RatingDistributionEntry[] = [...tierCounts.entries()]
    .map(([tier, count]) => ({ tier, count, share: r2(rated.length > 0 ? count / rated.length : 0) }))
    .sort((a, b) => b.count - a.count)

  // 盈利预测: 窗口内报告的预测行, 按 (年份, 指标) 聚中位/均值
  const byYear = new Map<number, { eps: number[]; netProfit: number[]; revenue: number[]; reports: Set<number> }>()
  for (const f of forecasts) {
    if (!reportIds.has(f.reportId)) continue
    if (f.year < 1990 || f.year > 2100) continue
    let bucket = byYear.get(f.year)
    if (!bucket) {
      bucket = { eps: [], netProfit: [], revenue: [], reports: new Set() }
      byYear.set(f.year, bucket)
    }
    bucket.reports.add(f.reportId)
    if (f.eps !== null && Number.isFinite(f.eps)) bucket.eps.push(f.eps)
    if (f.netProfit !== null && Number.isFinite(f.netProfit)) bucket.netProfit.push(f.netProfit)
    if (f.revenue !== null && Number.isFinite(f.revenue)) bucket.revenue.push(f.revenue)
  }
  const forecastConsensus: ForecastYearConsensus[] = [...byYear.entries()]
    .map(([year, b]) => ({
      year,
      reportCount: b.reports.size,
      eps: statBlock(b.eps),
      netProfit: statBlock(b.netProfit),
      revenue: statBlock(b.revenue),
    }))
    .sort((a, b) => a.year - b.year)

  return {
    windowDays,
    reportCount: windowReports.length,
    ratedCount: rated.length,
    brokerCount: brokers.size,
    firstReport: dates[0] ?? null,
    lastReport: dates.length > 0 ? dates[dates.length - 1] : null,
    targetPrice: statBlock(windowReports.map((m) => m.targetPrice ?? NaN)),
    ratingDistribution,
    forecasts: forecastConsensus,
  }
}
