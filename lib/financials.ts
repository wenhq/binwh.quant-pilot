import 'server-only'
import { prisma } from '@/lib/prisma'
import { MarketError } from '@/lib/market'
import {
  buildProfitFlow,
  type FlowSegmentInput,
  type ProfitFlow,
  type ProfitFlowInput,
} from '@/lib/profit-flow'
import {
  buildSectionRows,
  periodLabel,
  priorYearDate,
  STMT_SECTIONS,
  toYi,
  type StmtKind,
  type StmtSection,
} from '@/lib/statement-fields'

/**
 * 财报数据层 — 只读消费爬虫回填的 stmt_income / stmt_balance / stmt_cashflow。
 * 分节 JSON 键位与单位语义见 lib/statement-fields.ts (金额元→亿元, EPS 原值)。
 */

export interface FinancialPeriod {
  statDate: string
  label: string
  has: Record<StmtKind, boolean>
}

export interface FinMetric {
  key: string
  label: string
  /** 金额=亿元; 比率=%; EPS=元。null=当期未披露 */
  value: number | null
  unit: '亿' | '%' | '元'
  /** 同比: amount/元 → 增长%; ratio → 百分点差 */
  yoy: number | null
}

export interface FinancialOverview {
  stock_code: string
  name: string | null
  /** 全部报告期 (倒序, 截前 16 期) */
  periods: FinancialPeriod[]
  /** 当前查看期的三表与利润流向图; 某 null = 该表该期缺行 (回填中) */
  current: {
    statDate: string
    label: string
    income: StmtSection[] | null
    balance: StmtSection[] | null
    cashflow: StmtSection[] | null
    /** 利润流向图模型 (当期利润表 + 现金流量表 + 主营构成 + 已实施分红, 各项口径见图下注释); 该期科目不足以成图 → null */
    flow: ProfitFlow | null
  } | null
  metrics: FinMetric[]
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const num = (json: unknown, key: string): number | null => {
  if (!isObj(json)) return null
  const v = json[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

const yoyPct = (cur: number | null, prev: number | null): number | null => {
  if (cur === null || prev === null || prev === 0) return null
  return Math.round(((cur - prev) / Math.abs(prev)) * 10000) / 100
}

const yoyDiff = (cur: number | null, prev: number | null): number | null => {
  if (cur === null || prev === null) return null
  return Math.round((cur - prev) * 100) / 100
}

/** 分节行装配: row=该表该期 Prisma 行 (可 null), 按 STMT_SECTIONS 字典展开 */
function buildSections(row: unknown, kind: StmtKind): StmtSection[] {
  const rec = isObj(row) ? row : null
  return STMT_SECTIONS[kind].map((def) => {
    const json = rec === null ? null : rec[def.key]
    const rows = buildSectionRows(def.key, def.fields, json, row)
    return { key: def.key, label: def.label, rows, empty: rows.length === 0 }
  })
}

/** 利润流向图在利润表 / 现金流量表之外要用的数据 (只有通用企业才取) */
type FlowExtra = Pick<
  ProfitFlowInput,
  'segments' | 'segmentBasis' | 'segmentFallback' | 'dividendPaid' | 'dividendPlan'
>
type SegmentExtra = Pick<FlowExtra, 'segments' | 'segmentBasis' | 'segmentFallback'>
type DividendExtra = Pick<FlowExtra, 'dividendPaid' | 'dividendPlan'>

const NO_SEGMENTS: SegmentExtra = { segments: null, segmentBasis: null, segmentFallback: null }
const NO_DIVIDEND: DividendExtra = { dividendPaid: null, dividendPlan: null }

/** 金融企业不取主营构成与分红 (收入来源按利润表科目拆) */
const FIN_ORG = new Set(['银行', '证券', '保险'])
/** 主营构成的分类优先级: 按产品 > 按行业 > 按地区 (取有数据的一种) */
const SEG_BASIS: [string, string][] = [
  ['product', '按产品'],
  ['industry', '按行业'],
  ['region', '按地区'],
]
/** 主营构成里的合计行 (分项已含) 不进收入来源 */
const SEG_TOTAL = /^(合计|小计|总计)$/
/** 「其中：…」是上级分项的细分, 金额已含在上级里, 不单列 */
const SEG_SUB = /^其中[:：]/
/** 本身就是「其他」的分项 (其他 / 其他(补充) / 其他业务 等): 归入「其他」桶, 不具名、不占色序 */
const SEG_BUCKET = /^其他([(（].*[)）]|产品|业务|业务收入|主营业务|收入|类|服务|分部)?$/
/** 收入来源的色序数 (与 lib/profit-flow.ts 的 SOURCE_MAX 一致) */
const SEG_TONES = 4

const isGeneric = (meta: unknown): boolean => {
  const org = isObj(meta) ? meta.org_type : undefined
  return typeof org !== 'string' || !FIN_ORG.has(org)
}

/** 分红预案所属报告期的叫法: 年度 / 中期 / 一季度 / 前三季度 */
const planPeriod = (date: string): string => {
  const year = date.slice(0, 4)
  switch (date.slice(5)) {
    case '12-31':
      return `${year}年度`
    case '06-30':
      return `${year}中期`
    case '03-31':
      return `${year}年一季度`
    case '09-30':
      return `${year}年前三季度`
    default:
      return date
  }
}

/**
 * 主营构成 → 流向图左侧的收入来源。本期有数据用本期; 本期没有 (季报通常不披露) 就取最近一个有数据的
 * 更早报告期, 借它的构成折算到本期营业总收入 (估算, 图上标注)。色序按名称在各报告期的收入合计排名分配:
 * 同一家公司切换报告期时, 同一项始终是同一个颜色。
 */
async function loadSegments(code: string, target: string): Promise<SegmentExtra> {
  const rows = await prisma.stockMainBusiness.findMany({
    where: { symbol: code, reportDate: { lte: target } },
    select: { reportDate: true, segType: true, itemName: true, income: true },
    orderBy: [{ reportDate: 'desc' }, { segType: 'asc' }, { itemName: 'asc' }],
    take: 1500,
  })
  // 报告期 (新 → 旧) → 分类 → 分项 (只取收入为正的, 剔除合计行)
  const byDate = new Map<string, Map<string, FlowSegmentInput[]>>()
  for (const r of rows) {
    if (r.income === null || !(r.income > 0) || SEG_TOTAL.test(r.itemName) || SEG_SUB.test(r.itemName)) continue
    let byType = byDate.get(r.reportDate)
    if (byType === undefined) {
      byType = new Map<string, FlowSegmentInput[]>()
      byDate.set(r.reportDate, byType)
    }
    const item: FlowSegmentInput = { name: r.itemName, income: r.income, bucket: SEG_BUCKET.test(r.itemName) }
    const list = byType.get(r.segType)
    if (list === undefined) byType.set(r.segType, [item])
    else list.push(item)
  }
  /** 该报告期下按优先级第一种有数据的分类 */
  const pick = (date: string): [string, string] | null => {
    const byType = byDate.get(date)
    if (byType === undefined) return null
    for (const [type, label] of SEG_BASIS) {
      if ((byType.get(type)?.length ?? 0) > 0) return [type, label]
    }
    return null
  }
  const sumByName = new Map<string, number>()
  for (const byType of byDate.values()) {
    for (const items of byType.values()) {
      for (const it of items) sumByName.set(it.name, (sumByName.get(it.name) ?? 0) + it.income)
    }
  }
  const toneOf = new Map<string, number>()
  ;[...sumByName.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, SEG_TONES)
    .forEach(([name], i) => toneOf.set(name, i))
  const withTone = (items: FlowSegmentInput[]): FlowSegmentInput[] =>
    items.map((it) => ({ ...it, tone: toneOf.get(it.name) ?? null }))

  const own = pick(target)
  const ownItems = own === null ? undefined : byDate.get(target)?.get(own[0])
  if (own !== null && ownItems !== undefined && ownItems.length > 0) {
    return { segments: withTone(ownItems), segmentBasis: own[1], segmentFallback: null }
  }
  // 本期没有: 最近一个有数据的更早报告期
  for (const date of byDate.keys()) {
    const hit = pick(date)
    const items = hit === null ? undefined : byDate.get(date)?.get(hit[0])
    if (hit === null || items === undefined || items.length === 0) continue
    const ref = await prisma.stmtIncome.findUnique({
      where: { symbol_statDate: { symbol: code, statDate: date } },
      select: { revenue: true },
    })
    const refRevenue = num(ref?.revenue, 'overall_income')
    if (refRevenue === null || !(refRevenue > 0)) continue
    return {
      segments: null,
      segmentBasis: null,
      segmentFallback: { label: periodLabel(date), basis: hit[1], revenue: refRevenue, items: withTone(items) },
    }
  }
  return NO_SEGMENTS
}

/**
 * 报告期内已实施的现金分红: 除权除息日落在 (上年年末, 报告期] 内的方案合计, 与现金流量表
 * 「分配股利、利润或偿付利息支付的现金」同一窗口, 两者之差即利息。该股没有任何分红记录 → null (拆不开)。
 */
async function loadDividend(code: string, target: string): Promise<DividendExtra> {
  const since = `${Number(target.slice(0, 4)) - 1}-12-31`
  const rows = await prisma.stockDividend.findMany({
    where: { symbol: code },
    select: { reportDate: true, exDate: true, cashTotal: true, planText: true, progress: true },
    orderBy: { reportDate: 'desc' },
  })
  if (rows.length === 0) return NO_DIVIDEND
  const paid = rows.filter(
    (r) => r.exDate !== null && r.exDate > since && r.exDate <= target && r.cashTotal !== null && r.cashTotal > 0,
  )
  const plans = rows.filter((r) => r.reportDate === target && r.planText !== null)
  return {
    dividendPaid: {
      amount: paid.reduce((a, r) => a + (r.cashTotal ?? 0), 0),
      detail: paid.map((r) => `${planPeriod(r.reportDate)}${r.planText ?? ''}（除权除息日 ${r.exDate ?? ''}）`).join('；'),
    },
    dividendPlan:
      plans.length === 0 ? null : plans.map((r) => `${r.planText ?? ''}（${r.progress ?? '预案'}）`).join('；'),
  }
}

/** 纯函数模型 → 客户端渲染的利润流向图数据; 该期利润表缺行 → null */
function buildFlow(
  inc: { statDate: string; meta: unknown; revenue: unknown; financialSpecial: unknown; investmentIncome: unknown; profit: unknown } | null,
  cashflowFinancing: unknown,
  extra: FlowExtra,
): ProfitFlow | null {
  if (inc === null) return null
  return buildProfitFlow({
    statDate: inc.statDate,
    meta: inc.meta,
    revenue: inc.revenue,
    financialSpecial: inc.financialSpecial,
    investmentIncome: inc.investmentIncome,
    profit: inc.profit,
    cashflowFinancing,
    ...extra,
  })
}

export async function getFinancialOverview(code: string, period?: string): Promise<FinancialOverview> {
  const stock = await prisma.stock.findUnique({ where: { code } })
  if (!stock) throw new MarketError(`股票代码不存在: ${code}`, 404)

  const [incomeDates, balanceDates, cashflowDates] = await Promise.all([
    prisma.stmtIncome.findMany({ where: { symbol: code }, select: { statDate: true }, orderBy: { statDate: 'desc' } }),
    prisma.stmtBalance.findMany({ where: { symbol: code }, select: { statDate: true } }),
    prisma.stmtCashflow.findMany({ where: { symbol: code }, select: { statDate: true } }),
  ])

  const balanceSet = new Set(balanceDates.map((r) => r.statDate))
  const cashflowSet = new Set(cashflowDates.map((r) => r.statDate))
  const seen = new Set<string>()
  const periods: FinancialPeriod[] = []
  for (const r of incomeDates) {
    if (seen.has(r.statDate)) continue
    seen.add(r.statDate)
    periods.push({
      statDate: r.statDate,
      label: periodLabel(r.statDate),
      has: { income: true, balance: balanceSet.has(r.statDate), cashflow: cashflowSet.has(r.statDate) },
    })
  }
  // balance/cashflow 有而 income 缺的期 (罕见, 回填不齐)
  const extra = [...balanceSet, ...cashflowSet].filter((d) => !seen.has(d)).sort().reverse()
  for (const d of extra.slice(0, 16)) {
    periods.push({
      statDate: d,
      label: periodLabel(d),
      has: { income: incomeDates.some((r) => r.statDate === d), balance: balanceSet.has(d), cashflow: cashflowSet.has(d) },
    })
  }
  const limited = periods.slice(0, 16)

  if (limited.length === 0) {
    throw new MarketError(`该股票暂无财报数据: ${code}`, 404)
  }
  const target = period !== undefined && seen.has(period) ? period : limited[0].statDate
  const priorDate = priorYearDate(target)

  const [inc, bal, cf] = await Promise.all([
    prisma.stmtIncome.findUnique({ where: { symbol_statDate: { symbol: code, statDate: target } } }),
    prisma.stmtBalance.findUnique({ where: { symbol_statDate: { symbol: code, statDate: target } } }),
    prisma.stmtCashflow.findUnique({ where: { symbol_statDate: { symbol: code, statDate: target } } }),
  ])
  const [pInc, pBal, pCf] = priorDate
    ? await Promise.all([
        prisma.stmtIncome.findUnique({ where: { symbol_statDate: { symbol: code, statDate: priorDate } } }),
        prisma.stmtBalance.findUnique({ where: { symbol_statDate: { symbol: code, statDate: priorDate } } }),
        prisma.stmtCashflow.findUnique({ where: { symbol_statDate: { symbol: code, statDate: priorDate } } }),
      ])
    : [null, null, null]

  // ---- 利润流向图的补充数据 (通用企业): 主营构成 → 收入来源; 已实施的现金分红 → 分红 / 利息拆分 ----
  const generic = inc !== null && isGeneric(inc.meta)
  const [seg, div]: [SegmentExtra, DividendExtra] = generic
    ? await Promise.all([loadSegments(code, target), loadDividend(code, target)])
    : [NO_SEGMENTS, NO_DIVIDEND]

  // ---- 核心指标 (当期 vs 上年同期) ----
  const rev = num(inc?.revenue, 'overall_income') ?? num(inc?.revenue, 'operating_income')
  const opIncome = num(inc?.revenue, 'operating_income') ?? num(inc?.revenue, 'overall_income')
  const opCost = num(inc?.revenue, 'operations_costs')
  const np = num(inc?.profit, 'np_atsopc') ?? num(inc?.profit, 'net_profit')
  const eps = num(inc?.epsAndComprehensive, 'basic_eps')
  const ocf = num(cf?.operating, 'net_cash_flows_from_opt_act') ?? num(cf?.operating, 'net_cashflows_from_operating_act')
  const assets = num(bal?.totals, 'total_assets')

  const pRev = num(pInc?.revenue, 'overall_income') ?? num(pInc?.revenue, 'operating_income')
  const pOpIncome = num(pInc?.revenue, 'operating_income') ?? num(pInc?.revenue, 'overall_income')
  const pOpCost = num(pInc?.revenue, 'operations_costs')
  const pNp = num(pInc?.profit, 'np_atsopc') ?? num(pInc?.profit, 'net_profit')
  const pEps = num(pInc?.epsAndComprehensive, 'basic_eps')
  const pOcf = num(pCf?.operating, 'net_cash_flows_from_opt_act') ?? num(pCf?.operating, 'net_cashflows_from_operating_act')
  const pAssets = num(pBal?.totals, 'total_assets')

  const margin = (income: number | null, cost: number | null): number | null =>
    income !== null && cost !== null && income > 0 ? Math.round(((income - cost) / income) * 10000) / 100 : null
  const grossMargin = margin(opIncome, opCost)
  const pGrossMargin = margin(pOpIncome, pOpCost)
  const netMargin = margin(opIncome, np)
  const pNetMargin = margin(pOpIncome, pNp)

  const metrics: FinMetric[] = [
    { key: 'revenue', label: '营业总收入', value: rev === null ? null : toYi(rev), unit: '亿', yoy: yoyPct(rev, pRev) },
    { key: 'np', label: '归母净利', value: np === null ? null : toYi(np), unit: '亿', yoy: yoyPct(np, pNp) },
    { key: 'gross_margin', label: '毛利率', value: grossMargin, unit: '%', yoy: yoyDiff(grossMargin, pGrossMargin) },
    { key: 'net_margin', label: '净利率', value: netMargin, unit: '%', yoy: yoyDiff(netMargin, pNetMargin) },
    { key: 'eps', label: '基本EPS', value: eps, unit: '元', yoy: yoyPct(eps, pEps) },
    { key: 'ocf', label: '经营现金流净额', value: ocf === null ? null : toYi(ocf), unit: '亿', yoy: yoyPct(ocf, pOcf) },
    { key: 'total_assets', label: '总资产', value: assets === null ? null : toYi(assets), unit: '亿', yoy: yoyPct(assets, pAssets) },
  ]

  return {
    stock_code: stock.code,
    name: stock.name,
    periods: limited,
    current: {
      statDate: target,
      label: periodLabel(target),
      income: inc === null ? null : buildSections(inc, 'income'),
      balance: bal === null ? null : buildSections(bal, 'balance'),
      cashflow: cf === null ? null : buildSections(cf, 'cashflow'),
      flow: buildFlow(inc, cf === null ? null : cf.financing, { ...seg, ...div }),
    },
    metrics,
  }
}
