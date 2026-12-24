/**
 * FCFF 估值引擎 — 纯函数, 无 DB/无状态 (风格对齐 lib/indicators.ts)。
 *
 * 数据现实 (reports_forecast, 单位: 净利/营收=亿元, EPS=元):
 * 研报常只写其中一两个字段。本引擎的推导链:
 *   1. 总股本 = 同报同年 (净利/EPS) 的中位数 —— 同一份报告内自洽;
 *   2. 缺净利 → EPS×股本; 缺 EPS → 净利/股本 (用窗口内跨报告股本中位数);
 *   3. 缺口年份 (两年都有值中间没值) → 几何插值;
 *   4. 超出报告显性期到折现视野末尾 → 最后显性增速线性衰减到永续增速 g;
 *   5. FCFF_t = 净利_t × (1 − 再投资率)  —— 无 D&A/CapEx/ΔNWC 数据,
 *      用再投资率近似 (CapEx+ΔNWC−D&A) 对净利的侵蚀, 属透明假设而非事实。
 *
 * 一致预期聚合 (A+B, 2026-12-09 拍板): 窗口内先按机构去重 (同机构同年只留最新,
 * brokerDedup=latest), 再按报告发布时间的距今天数软衰减加权取加权中位数
 * (90 天内 1 / 90~180 天 0.5 / 180~540 天 0.3), 窗口边界 540 天硬截断 (windowDays)。
 *
 * 估值变化曲线: 按月推进, 每月末只用「当时已发布」的预测 (回看窗口, 无未来函数),
 * 算一致预期 → 折现 → 每股内在价值; 与前复权月收盘价并排输出。
 */

export interface ForecastRow {
  /** 报告发布日 (ISO yyyy-mm-dd) */
  publishDate: string
  year: number
  /** 亿元 */
  revenue: number | null
  /** 亿元 */
  netProfit: number | null
  /** 元/股 */
  eps: number | null
  /** 可选展示元数据 — 仅 DCF 明细的机构溯源用, 引擎计算不读 */
  broker?: string | null
  title?: string | null
  url?: string | null
}

export interface ValuationParams {
  /** 折现率 r */
  discountRate: number
  /** 永续增长率 g */
  terminalGrowth: number
  /** 再投资率: (CapEx+ΔNWC−D&A)/净利 的近似 */
  reinvestRate: number
  /** 显性折现视野 (年) */
  horizonYears: number
  /** 一致预期回看窗口 (天) */
  windowDays: number
}

export const DEFAULT_VALUATION_PARAMS: ValuationParams = {
  discountRate: 0.09,
  terminalGrowth: 0.03,
  reinvestRate: 0.35,
  horizonYears: 5,
  windowDays: 540,
}

/** 合法预测年份范围 — 库内有 10/11/26/27 等两位数脏年份, 直接排除 */
export const MIN_FORECAST_YEAR = 1990
export const MAX_FORECAST_YEAR = 2100

export interface ValuationCurvePoint {
  /** YYYY-MM */
  month: string
  /** 前复权月收盘价; 无行情月为 null */
  price: number | null
  /** 每股内在价值; 窗口内无可用预测/推不出股本为 null */
  value: number | null
  /** 总市值 (亿元) = 月收盘价 × 推导股本; 行情或股本缺失为 null */
  marketCap: number | null
  /** 股权总价值 (亿元) = 每股内在价值 × 推导股本 */
  valuationTotal: number | null
  /** 窗口内进入聚合的预测行数 */
  reports: number
  /** 推导总股本 (亿股) */
  shares: number | null
}

export interface YearValuation {
  year: number
  /** 一致预期净利 (亿元), 含推导 */
  netProfit: number
  /** 净利来源: median=直接中位 / derived=EPS×股本 / interp=插值 / fade=显性期外衰减 / back=向前反推 */
  source: 'median' | 'derived' | 'interp' | 'fade' | 'back'
  fcff: number
  /** 折现因子后的现值 (亿元) */
  pv: number
}

export interface ValuationBreakdown {
  asOf: string
  shares: number
  years: YearValuation[]
  pvExplicit: number
  terminalValue: number
  pvTerminal: number
  equityValue: number
  perShare: number
  reportRows: number
}

/** 普通中位数 (权重=1 等权; 空返回 null) */
export function median(xs: number[]): number | null {
  if (xs.length === 0) return null
  const s = [...xs].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** 软时间衰减权重分档（A+B 方案，2026-12-09 拍板）：窗口内按报告发布距今天数分档降权,
 *  90 天内权重 1 / 90~180 天 0.5 / 180~540 天 0.3; 窗口边界 540 天硬截断 (windowDays) */
export const WEIGHT_TIERS: { maxAgeDays: number; weight: number }[] = [
  { maxAgeDays: 90, weight: 1 },
  { maxAgeDays: 180, weight: 0.5 },
  { maxAgeDays: 540, weight: 0.3 },
]

/** 按发布距今天数取软时间衰减权重 */
export function ageWeight(ageDays: number): number {
  for (const t of WEIGHT_TIERS) {
    if (ageDays <= t.maxAgeDays) return t.weight
  }
  return 0
}

/** 加权中位数 (权重>0 且和>0; 空/全零返回 null)
 *  实现: 按值排序后累积权重, 取累积权重首次达到 总权重/2 的值。 */
export function weightedMedian(xs: number[], ws: number[]): number | null {
  if (xs.length !== ws.length || xs.length === 0) return null
  const pairs = xs.map((x, i) => ({ x, w: ws[i] })).filter((p) => p.w > 0)
  if (pairs.length === 0) return null
  const total = pairs.reduce((s, p) => s + p.w, 0)
  if (!(total > 0)) return null
  pairs.sort((a, b) => a.x - b.x)
  let acc = 0
  for (const p of pairs) {
    acc += p.w
    if (acc >= total / 2) return p.x
  }
  return pairs[pairs.length - 1].x
}

/** 同一机构 (同 broker) 同年多条预测 → 只保留最新一条 (brokerDedup=latest, 2026-12-09 拍板实现)。
 *  broker 为空的行不去重 (原样保留)。ts 为发布时间戳。 */
export function dedupByBrokerLatest<T extends { broker?: string | null; ts: number; year: number }>(rows: T[]): T[] {
  const byKey = new Map<string, T>()
  const order: string[] = []
  for (const r of rows) {
    const b = (r.broker ?? '').trim()
    if (b === '') {
      byKey.set(`__nb_${order.length}`, r)
      order.push(`__nb_${order.length}`)
      continue
    }
    const k = `${b}__${r.year}`
    const prev = byKey.get(k)
    if (prev === undefined) {
      byKey.set(k, r)
      order.push(k)
    } else if (r.ts > prev.ts) {
      byKey.set(k, r)
    }
  }
  return order.map((k) => byKey.get(k)!)
}

/** 统计学习周期长度 (天): 取 WEIGHT_TIERS 最大档的 maxAgeDays (与 windowDays 对齐) */
export const TIME_DECAY_WINDOW_DAYS = WEIGHT_TIERS[WEIGHT_TIERS.length - 1].maxAgeDays

/** "23.94元" / "23.94" / "23.94-26.5元" → 首个数字; 解析不出为 null */
export function parseTargetPrice(raw: string | null | undefined): number | null {
  if (!raw) return null
  const m = raw.match(/\d+(?:\.\d+)?/)
  if (!m) return null
  const v = Number(m[0])
  return Number.isFinite(v) && v > 0 ? v : null
}

// ---- 内部: 排序后的行 + 滑动窗口 ----

interface SortedRow {
  ts: number
  year: number
  revenue: number | null
  netProfit: number | null
  eps: number | null
  /** 机构名 — 聚合去重用 (DCF 溯源共用) */
  broker: string | null
}

function toSortedRows(forecasts: ForecastRow[]): SortedRow[] {
  const rows: SortedRow[] = []
  for (const f of forecasts) {
    if (f.year < MIN_FORECAST_YEAR || f.year > MAX_FORECAST_YEAR) continue
    const ts = Date.parse(`${f.publishDate}T00:00:00Z`)
    if (Number.isNaN(ts)) continue
    if (f.netProfit === null && f.eps === null) continue
    rows.push({ ts, year: f.year, revenue: f.revenue, netProfit: f.netProfit, eps: f.eps, broker: f.broker?.trim() || null })
  }
  rows.sort((a, b) => a.ts - b.ts)
  return rows
}

const monthOf = (ts: number): string => new Date(ts).toISOString().slice(0, 7)
const dayMs = 86_400_000

/** 该月最后一刻 (下月 1 号 0 点减 1ms) — 点内一切"截至"判断都用它 */
function monthEndTs(month: string): number {
  const [y, m] = month.split('-').map(Number)
  return Date.UTC(y, m, 1) - 1
}

function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + n, 1))
  return d.toISOString().slice(0, 7)
}

// ---- 一致预期 → 折现 ----

interface ConsensusYear {
  year: number
  netProfit: number
  source: YearValuation['source']
}

/** 聚合输入: 某年各条预测的净利值/EPS 值及其软时间权重 */
interface AggregatedYear {
  npValues: number[]
  npWeights: number[]
  epsValues: number[]
  epsWeights: number[]
}

/** 对已去重且已入窗的行做软时间衰减加权聚合 → 按年分组。 */
function aggregateRows(rows: SortedRow[], tEnd: number, windowDays: number): Map<number, AggregatedYear> {
  const out = new Map<number, AggregatedYear>()
  const cutoff = tEnd - windowDays * dayMs
  for (const r of rows) {
    if (r.ts < cutoff || r.ts > tEnd) continue
    const w = ageWeight((tEnd - r.ts) / dayMs)
    if (w <= 0) continue
    const g = out.get(r.year) ?? { npValues: [], npWeights: [], epsValues: [], epsWeights: [] }
    if (r.netProfit !== null && r.netProfit > 0) {
      g.npValues.push(r.netProfit)
      g.npWeights.push(w)
    }
    if (r.eps !== null && r.eps > 0) {
      g.epsValues.push(r.eps)
      g.epsWeights.push(w)
    }
    out.set(r.year, g)
  }
  return out
}

/** 窗口内行 → 聚合 (机构去重 → 软时间衰减权重 → 按年分组)。 */
function aggregateForecasts(rows: SortedRow[], tEnd: number, windowDays: number): Map<number, AggregatedYear> {
  return aggregateRows(dedupByBrokerLatest(rows), tEnd, windowDays)
}

/**
 * 聚合后的年度净利 → [T.year .. T.year+horizon] 的年度净利序列。
 * 加权中位 → EPS×股本推导 → 缺口几何插值 → 显性期外线性衰减到 g → 期首缺失向前反推。
 */
function consensusNetProfits(
  byYear: Map<number, AggregatedYear>,
  firstYear: number,
  horizon: number,
  shares: number,
  g: number,
): ConsensusYear[] {
  const lastYear = firstYear + horizon - 1
  const out: ConsensusYear[] = []
  const g0 = Math.max(g, 0)
  for (let y = firstYear; y <= lastYear; y++) {
    const g1 = byYear.get(y)
    const med = g1 ? weightedMedian(g1.npValues, g1.npWeights) : null
    if (med !== null) {
      out.push({ year: y, netProfit: med, source: 'median' })
      continue
    }
    const medEps = g1 ? weightedMedian(g1.epsValues, g1.epsWeights) : null
    if (medEps !== null && shares > 0) {
      out.push({ year: y, netProfit: medEps * shares, source: 'derived' })
    }
  }
  if (out.length === 0) return []

  // 缺口几何插值 (在已有值之间)
  const filled: ConsensusYear[] = []
  for (let i = 0; i < out.length; i++) {
    filled.push(out[i])
    if (i + 1 < out.length) {
      const a = out[i]
      const b = out[i + 1]
      const gap = b.year - a.year
      if (gap > 1 && a.netProfit > 0 && b.netProfit > 0) {
        const growth = Math.pow(b.netProfit / a.netProfit, 1 / gap)
        for (let y = a.year + 1; y < b.year; y++) {
          filled.push({ year: y, netProfit: a.netProfit * Math.pow(growth, y - a.year), source: 'interp' })
        }
      }
    }
  }

  // 期首缺失 (firstYear 早于首个显性年) → 按 g 向前反推
  while (filled.length > 0 && filled[0].year > firstYear) {
    const first = filled[0]
    filled.unshift({
      year: first.year - 1,
      netProfit: first.netProfit / (1 + g0),
      source: 'back',
    })
  }
  // 显性期外 (最后显性年之后到 lastYear) → 最后增速线性衰减到 g
  const last = filled[filled.length - 1]
  const prev = filled.length > 1 ? filled[filled.length - 2] : null
  let lastGrowth = prev && prev.netProfit > 0 && last.netProfit > 0 ? last.netProfit / prev.netProfit - 1 : g0
  if (!Number.isFinite(lastGrowth)) lastGrowth = g0
  for (let y = last.year + 1; y <= lastYear; y++) {
    const span = lastYear - last.year
    const t = span > 0 ? (y - last.year) / span : 1
    const growth = lastGrowth + (g0 - lastGrowth) * t
    filled.push({
      year: y,
      netProfit: filled[filled.length - 1].netProfit * (1 + growth),
      source: 'fade',
    })
  }
  return filled.slice(0, horizon)
}

function push(m: Map<number, number[]>, k: number, v: number): void {
  const arr = m.get(k)
  if (arr) arr.push(v)
  else m.set(k, [v])
}

/** FCFF 折现核心: 年度净利序列 → 每股内在价值。r<=g 或非正股权价值返回 null。 */
export function discountFcff(
  years: ConsensusYear[],
  shares: number,
  params: ValuationParams,
): { perShare: number; years: YearValuation[]; pvExplicit: number; terminalValue: number; pvTerminal: number; equityValue: number } | null {
  const { discountRate: r, terminalGrowth: g, reinvestRate, horizonYears: H } = params
  if (r <= g) return null
  if (!(shares > 0)) return null

  const yv: YearValuation[] = []
  let pvExplicit = 0
  for (let i = 0; i < years.length; i++) {
    const t = i + 1
    const fcff = years[i].netProfit * (1 - reinvestRate)
    const pv = fcff / Math.pow(1 + r, t)
    pvExplicit += pv
    yv.push({ year: years[i].year, netProfit: years[i].netProfit, source: years[i].source, fcff, pv })
  }
  if (yv.length === 0) return null
  const lastFcff = yv[yv.length - 1].fcff
  if (lastFcff <= 0) return null
  const terminalValue = (lastFcff * (1 + g)) / (r - g)
  const pvTerminal = terminalValue / Math.pow(1 + r, Math.min(yv.length, H))
  const equityValue = pvExplicit + pvTerminal
  if (equityValue <= 0) return null
  return { perShare: equityValue / shares, years: yv, pvExplicit, terminalValue, pvTerminal, equityValue }
}

// ---- 曲线 ----

export interface ValuationCurveResult {
  curve: ValuationCurvePoint[]
  params: ValuationParams
  /** 最新一期的完整分解 (给前端展示明细); 无可用数据为 null */
  latest: ValuationBreakdown | null
}

export function buildValuationCurve(
  forecasts: ForecastRow[],
  monthlyCloses: { month: string; close: number }[],
  params: ValuationParams = DEFAULT_VALUATION_PARAMS,
  now = new Date(),
): ValuationCurveResult {
  const rows = toSortedRows(forecasts)
  const priceMap = new Map(monthlyCloses.map((m) => [m.month, m.close]))

  if (rows.length === 0) return { curve: [], params, latest: null }

  const nowMonth = now.toISOString().slice(0, 7)
  // 曲线起点 = max(首条预测发布月, 首个月线月); 终点 = min(最后月线月, 当前月)。'YYYY-MM' 字典序即时间序
  const firstReportMonth = monthOf(rows[0].ts)
  const firstPriceMonth = monthlyCloses[0]?.month ?? ''
  const firstMonth = firstPriceMonth > firstReportMonth ? firstPriceMonth : firstReportMonth
  const lastMonth = monthlyCloses.length > 0 ? monthlyCloses[monthlyCloses.length - 1].month : nowMonth
  const endMonth = lastMonth > nowMonth ? nowMonth : lastMonth

  const curve: ValuationCurvePoint[] = []
  let left = 0
  let latestBreakdown: ValuationBreakdown | null = null
  // 机构去重后的行 (聚合前只去重一次, 窗口滑动按 ts 推进)
  const deduped = dedupByBrokerLatest(rows)

  for (let m = firstMonth; m <= endMonth; m = addMonths(m, 1)) {
    const tEnd = monthEndTs(m)
    while (left < deduped.length && deduped[left].ts < tEnd - params.windowDays * dayMs) left++
    let right = left
    while (right < deduped.length && deduped[right].ts <= tEnd) right++
    const windowRows = deduped.slice(left, right)

    const price = priceMap.get(m) ?? null
    let valuationTotal: number | null = null
    let marketCap: number | null = null
    if (windowRows.length === 0) {
      if (price !== null) curve.push({ month: m, price, value: null, marketCap: null, valuationTotal: null, reports: 0, shares: null })
      continue
    }

    // 股本: 窗口内去重后所有 (净利/EPS) 双全行 → 跨报告中位
    const shareCands: number[] = []
    for (const r of windowRows) {
      if (r.netProfit !== null && r.netProfit > 0 && r.eps !== null && r.eps > 0) {
        shareCands.push(r.netProfit / r.eps)
      }
    }
    const shares = median(shareCands)
    const firstYear = Number(m.slice(0, 4))
    let value: number | null = null
    if (shares !== null && shares > 0) {
      const byYear = aggregateRows(windowRows, tEnd, params.windowDays)
      const years = consensusNetProfits(byYear, firstYear, params.horizonYears, shares, params.terminalGrowth)
      const d = discountFcff(years, shares, params)
      if (d) {
        value = Math.round(d.perShare * 100) / 100
        valuationTotal = Math.round(d.equityValue * 100) / 100
        latestBreakdown = {
          asOf: m,
          shares: Math.round(shares * 1000) / 1000,
          years: d.years.map((y) => ({
            ...y,
            netProfit: Math.round(y.netProfit * 100) / 100,
            fcff: Math.round(y.fcff * 100) / 100,
            pv: Math.round(y.pv * 100) / 100,
          })),
          pvExplicit: Math.round(d.pvExplicit * 100) / 100,
          terminalValue: Math.round(d.terminalValue * 100) / 100,
          pvTerminal: Math.round(d.pvTerminal * 100) / 100,
          equityValue: Math.round(d.equityValue * 100) / 100,
          perShare: value,
          reportRows: windowRows.length,
        }
      }
    }
    // 总市值 = 月收盘价 × 推导股本 (与估值总量同股本口径, 送转后两线连续无断层)
    if (shares !== null && shares > 0 && price !== null && Number.isFinite(price)) {
      marketCap = Math.round(price * shares * 100) / 100
    }
    curve.push({
      month: m,
      price: price === null ? null : Math.round(price * 100) / 100,
      value,
      marketCap,
      valuationTotal,
      reports: windowRows.length,
      shares: shares === null ? null : Math.round(shares * 1000) / 1000,
    })
  }

  return { curve, params, latest: latestBreakdown }
}

/**
 * 最新一期估值分解 — 与 buildValuationCurve 最后一月的 latest 口径完全一致,
 * 但只取回看窗口内的预测行, 不构建月度曲线。用于批量估值表 (1000+ 只)。
 */
export function computeLatestValuation(
  forecasts: ForecastRow[],
  latestMonth: string,
  params: ValuationParams = DEFAULT_VALUATION_PARAMS,
): ValuationBreakdown | null {
  const rows = toSortedRows(forecasts)
  if (rows.length === 0) return null

  const tEnd = monthEndTs(latestMonth)
  // 机构去重 → 窗口 [tEnd - windowDays, tEnd]
  const windowRows = dedupByBrokerLatest(rows).filter((r) => r.ts >= tEnd - params.windowDays * dayMs && r.ts <= tEnd)
  if (windowRows.length === 0) return null

  const shareCands: number[] = []
  for (const r of windowRows) {
    if (r.netProfit !== null && r.netProfit > 0 && r.eps !== null && r.eps > 0) {
      shareCands.push(r.netProfit / r.eps)
    }
  }
  const shares = median(shareCands)
  if (shares === null || shares <= 0) return null

  const firstYear = Number(latestMonth.slice(0, 4))
  const byYear = aggregateRows(windowRows, tEnd, params.windowDays)
  const years = consensusNetProfits(byYear, firstYear, params.horizonYears, shares, params.terminalGrowth)
  const d = discountFcff(years, shares, params)
  if (!d) return null

  return {
    asOf: latestMonth,
    shares: Math.round(shares * 1000) / 1000,
    years: d.years.map((y) => ({
      ...y,
      netProfit: Math.round(y.netProfit * 100) / 100,
      fcff: Math.round(y.fcff * 100) / 100,
      pv: Math.round(y.pv * 100) / 100,
    })),
    pvExplicit: Math.round(d.pvExplicit * 100) / 100,
    terminalValue: Math.round(d.terminalValue * 100) / 100,
    pvTerminal: Math.round(d.pvTerminal * 100) / 100,
    equityValue: Math.round(d.equityValue * 100) / 100,
    perShare: Math.round(d.perShare * 100) / 100,
    reportRows: windowRows.length,
  }
}

// ---- 价值估算明细 (DCF 法) ----

/** 单年净利的贡献来源: 一家机构的一条研报 (np=直接净利披露 / eps=仅 EPS 披露推净利) */
export interface DcfContributor {
  broker: string
  /** kind=np 时为净利 (亿元); kind=eps 时为 EPS (元/股) */
  value: number
  kind: 'np' | 'eps'
  /** 报告发布日 (ISO yyyy-mm-dd) */
  publishDate: string
  title: string | null
  /** 原文链接 (新浪等来源页) */
  url: string | null
}

export interface DcfYearRow {
  /** 完整年份, 如 2026 */
  year: number
  /** 列标签: 历史年为 '2024', 预测年为 '2026E' */
  label: string
  /** 是否预测列 (2026E 起) */
  forecast: boolean
  /** 一致净利 (亿元): 同年全部已分析研报披露的中位数; 缺净利时 EPS×中位股本推导; 无值 null */
  netProfit: number | null
  /** 同比增长率 (%): 对上一历史年; 首年或上年无值 null */
  growth: number | null
  /** 自由现金流 (亿元): 仅预测列按 净利×(1−再投率) 近似; 历史列 null (库内无三表明细) */
  fcf: number | null
  /** 企业自由现金流 (亿元): 预测列与 FCF 同近似口径; 历史列 null */
  fcff: number | null
  /** 去重预测机构数; 该年无披露 null */
  brokerCount: number | null
  /** 逐机构贡献明细 (悬停/点击展示) */
  contributors: DcfContributor[]
}

export interface DcfDetail {
  /** 历史段: 最近 HIST_YEARS 年 (不含今年) */
  history: DcfYearRow[]
  /** 预测段: 今年起 FORECAST_YEARS 年 */
  forecast: DcfYearRow[]
}

/** 历史段长度 (年) — 对应「最近 10 个完整年度」 */
export const DCF_HIST_YEARS = 10
/** 预测段长度 (年) — 对应「当年 + 后两年」 */
export const DCF_FORECAST_YEARS = 3

/**
 * 价值估算明细 (DCF 法) — 纯函数。
 * 历史段净利 = 各年研报披露值中位数 (研报会披露过去年度实际净利);
 * 预测段净利 = 机构一致预期中位数, FCF/FCFF 按 净利×(1−再投率) 近似
 * (库内无折旧/资本支出/营运资本三表明细, 历史 FCF/FCFF 无源, 返回 null 展示「—」)。
 */
export function buildDcfDetail(
  forecasts: ForecastRow[],
  params: ValuationParams = DEFAULT_VALUATION_PARAMS,
  now = new Date(),
): DcfDetail {
  const curYear = now.getUTCFullYear()

  // 与 toSortedRows 同一套校验, 但保留 broker/title/url 元数据供逐机构溯源
  // broker 保持原始值 (空为 null); 聚合去重只作用于有机构名的行, 展示时无机构行标注「未知」
  const valid: {
    year: number
    netProfit: number | null
    eps: number | null
    ts: number
    broker: string | null
    title: string | null
    url: string | null
    publishDate: string
  }[] = []
  for (const f of forecasts) {
    if (f.year < MIN_FORECAST_YEAR || f.year > MAX_FORECAST_YEAR) continue
    const ts = Date.parse(`${f.publishDate}T00:00:00Z`)
    if (Number.isNaN(ts)) continue
    if (f.netProfit === null && f.eps === null) continue
    valid.push({
      year: f.year,
      netProfit: f.netProfit,
      eps: f.eps,
      ts,
      broker: f.broker?.trim() || null,
      title: f.title ?? null,
      url: f.url ?? null,
      publishDate: f.publishDate,
    })
  }
  valid.sort((a, b) => a.ts - b.ts)
  // 机构去重: 同机构同年只留最新一条 (无机构名的行不去重)
  const deduped = dedupByBrokerLatest(valid)

  // 全局推导股本: 去重后全部双全 (净利/EPS) 行中位数, 仅用于缺净利年份的 EPS 反推
  const tEnd = monthEndTs(now.toISOString().slice(0, 7))
  const shareCands: number[] = []
  const profitsByYear = new Map<number, number[]>()
  const epsByYear = new Map<number, number[]>()
  const npWeightsByYear = new Map<number, number[]>()
  const epsWeightsByYear = new Map<number, number[]>()
  for (const r of deduped) {
    if (r.netProfit !== null) {
      push(profitsByYear, r.year, r.netProfit)
      push(npWeightsByYear, r.year, ageWeight((tEnd - r.ts) / dayMs))
    }
    if (r.eps !== null && r.eps > 0) {
      push(epsByYear, r.year, r.eps)
      push(epsWeightsByYear, r.year, ageWeight((tEnd - r.ts) / dayMs))
    }
    if (r.netProfit !== null && r.netProfit > 0 && r.eps !== null && r.eps > 0) {
      shareCands.push(r.netProfit / r.eps)
    }
  }
  const shares = median(shareCands)

  // 逐年一致净利: 加权中位披露值 → EPS×股本推导
  const netProfitOf = (year: number): number | null => {
    const med = weightedMedian(profitsByYear.get(year) ?? [], npWeightsByYear.get(year) ?? [])
    if (med !== null) return med
    const medEps = weightedMedian(epsByYear.get(year) ?? [], epsWeightsByYear.get(year) ?? [])
    if (medEps !== null && shares !== null && shares > 0) return medEps * shares
    return null
  }

  const makeRow = (year: number, forecast: boolean): DcfYearRow => {
    const np = netProfitOf(year)
    // 贡献来源与净利取值通道一致: 有净利披露 → 各报告净利值; 否则 EPS 行推净利
    const hasNp = (profitsByYear.get(year) ?? []).length > 0
    const src = hasNp
      ? deduped.filter((r) => r.year === year && r.netProfit !== null)
      : shares !== null && shares > 0
        ? deduped.filter((r) => r.year === year && r.eps !== null && r.eps > 0)
        : []
    const contributors: DcfContributor[] = src.map((r) => ({
      broker: r.broker ?? '未知',
      value: round2(hasNp ? (r.netProfit ?? 0) : (r.eps ?? 0)),
      kind: hasNp ? 'np' : 'eps',
      publishDate: r.publishDate,
      title: r.title,
      url: r.url,
    }))
    const brokers = new Set(contributors.map((c) => c.broker))
    return {
      year,
      label: `${year}${forecast ? 'E' : ''}`,
      forecast,
      netProfit: np === null ? null : round2(np),
      growth: null,
      fcf: null,
      fcff: null,
      brokerCount: brokers.size === 0 ? null : brokers.size,
      contributors,
    }
  }

  const history: DcfYearRow[] = []
  for (let y = curYear - DCF_HIST_YEARS; y < curYear; y++) history.push(makeRow(y, false))
  const forecastRows: DcfYearRow[] = []
  for (let i = 0; i < DCF_FORECAST_YEARS; i++) forecastRows.push(makeRow(curYear + i, true))

  // 增长率: 历史年对上一历史年; 预测年对前一预测年 (首年预测无上年值时 null)
  for (let i = 1; i < history.length; i++) {
    history[i].growth = pctGrowth(history[i - 1].netProfit, history[i].netProfit)
  }
  for (let i = 1; i < forecastRows.length; i++) {
    forecastRows[i].growth = pctGrowth(forecastRows[i - 1].netProfit, forecastRows[i].netProfit)
  }
  // 首个预测年对最后一个实际年度 (上表 2026E 对 2025) 的同比
  if (forecastRows.length > 0 && history.length > 0) {
    forecastRows[0].growth = pctGrowth(history[history.length - 1].netProfit, forecastRows[0].netProfit)
  }

  // 预测段 FCF/FCFF: 净利×(1−再投率) 近似 (库内无三表明细, 与估值卡 FCFF 口径一致)
  for (const r of forecastRows) {
    if (r.netProfit !== null) {
      const v = round2(r.netProfit * (1 - params.reinvestRate))
      r.fcf = v
      r.fcff = v
    }
  }

  return { history, forecast: forecastRows }
}

/** YoY 增长率 (%): 上年为 0/无值时 null; 保留 2 位 */
function pctGrowth(prev: number | null, cur: number | null): number | null {
  if (prev === null || cur === null || prev === 0) return null
  return Math.round(((cur - prev) / Math.abs(prev)) * 10000) / 100
}

/** 2 位舍入 */
function round2(v: number): number {
  return Math.round(v * 100) / 100
}