/**
 * 利润流向图模型 — 纯函数, 无 DB 无状态 (服务端按报告期构建, 结果随 API 下发, 前端只负责画)。
 *
 * 版式参照「How X Makes Money」信息图:
 *   左侧收入来源 ─→ 营业总收入 ─营业成本─→ 毛利 ─费用与减值 (+其他收益等)─→ 营业利润
 *   ─营业外支出与所得税 (+营业外收入)─→ 净利润 ─少数股东损益─→ 归母净利润 ─分红·利息─→ 留存收益
 *   · 利润主干 (spine) 自左向右逐级变细; 每一级的支出项 (cost) 从上一级的下方流出, 落到主干下方的支出节点
 *   · 流入项 (inflow) 是该级小计之外的增项 (其他收益、投资收益、营业外收入…), 自下方汇入小计; 亏损缺口也在这一侧;
 *     上一小计独自盖不住本级支出时, 流入项按自上而下的顺序先补足支出 (挂在上一小计下方, 向右流进支出项, 不回流),
 *     没用上的才汇入小计 (见 supplementPlan)
 *   · 金融企业 (银行/证券/保险) 没有毛利级, 收入来源改按利润表科目拆 (利息净收入/手续费净收入/已赚保费/投资收益)
 *
 * 口径纪律:
 *   · 小计一律取报表原值; 逐段配平后的差额进「其他」, 不摊进具名科目
 *   · null ≠ 0: 小计缺失即在此截断, 其后小计列成文字 (tail)
 *   · 某段小计为负: 上一小计与流入项全部流向支出项, 缺口由「亏损」节点补足, 然后截断
 *   · 金额亿元 (两位小数); 不足上游小计 1% 的具名项并入「其他」(全部过小时保留最大一项具名)
 *   · 标签至少要有数: 具名项 ≥ 0.01 亿元, 更小的零头并入「其他」; 连「其他」也不足 0.01 亿元时标签写作 <0.01
 *   · 毛利 = 营业总收入 − 营业成本 (仅通用企业; 毛利非正、或营业成本不足营业总收入 1% 时不单独成级)
 *   · 收入来源: 主营构成 (按产品 > 按行业 > 按地区, 取有数据的一种), 前四大具名, 其余并入「其他」;
 *     本期没有主营构成时, 按最近一个有数据的更早报告期的构成折算 (estimated)
 *   · 分红 = 报告期内已实施 (除权除息日落在报告期内) 的现金分红; 利息 = 现金流量表「分配股利、利润或
 *     偿付利息支付的现金」减分红
 *   · 本模块可被客户端组件 import (类型与金额格式化), 不得引入 server-only / prisma
 */

export type FlowOrgType = 'generic' | 'bank' | 'broker' | 'insurer'
/** source=收入来源; spine=利润主干 (小计); cost=流出项; inflow=流入项 (含亏损缺口) */
export type FlowRole = 'source' | 'spine' | 'cost' | 'inflow'
export type FlowNodeKind = 'profit' | 'cost' | 'loss'
/** 流带着色: 亏损缺口 → loss; 流向支出项 → cost; 收入来源 → source; 其余 (留在利润主干或汇入小计) → profit */
export type FlowLinkKind = 'profit' | 'cost' | 'loss' | 'source'
/** 收入来源的口径 */
export type FlowSourceKind = 'segment' | 'estimate' | 'statement' | 'none'

export interface FlowNode {
  id: string
  label: string
  /** 亿元, > 0 */
  value: number
  column: number
  role: FlowRole
  /** profit=利润与流入; cost=成本支出; loss=亏损缺口 */
  kind: FlowNodeKind
  /** 同列同角色内自上而下的序号 */
  seq: number
  /** 标签第三行 (占营收 / 利润率小字); null = 不显示 */
  sub: string | null
  /** tooltip 占比的基数节点; null = 不显示占比 */
  baseId: string | null
  /** tooltip 补充说明 */
  detail: string | null
  /** 收入来源的色序 0–3 (仅具名来源); null = 「其他」/ 非来源 */
  tone: number | null
  /** 收入来源系估算 (结构取自更早的报告期) */
  estimated?: boolean
}

export interface FlowLink {
  source: string
  target: string
  /** 亿元 */
  value: number
  kind: FlowLinkKind
  /** 收入来源的色序 (kind=source); null = 「其他」/ 其他种类 */
  tone: number | null
}

export interface FlowTailLine {
  label: string
  /** 亿元; null = 未披露 */
  value: number | null
}

export interface FlowSource {
  kind: FlowSourceKind
  /** 主营构成的分类名 (kind=segment/estimate): 按产品 / 按行业 / 按地区 */
  basis: string | null
  /** kind=estimate: 结构取自的报告期名 */
  refLabel: string | null
}

export interface ProfitFlow {
  orgType: FlowOrgType
  columns: number
  nodes: FlowNode[]
  links: FlowLink[]
  /** 截断处及其后的小计 (文字列出); 完整画出时为空 */
  tail: FlowTailLine[]
  /** 是否因某段小计为负 (亏损) 截断 */
  deficit: boolean
  /** 图下注释 */
  notes: string[]
  source: FlowSource
  /** 营业总收入 (亿元), 占比的统一基数 */
  revenue: number
}

/** 主营构成的一项 (金额元) */
export interface FlowSegmentInput {
  name: string
  income: number
  /** 色序 0–3 (按名称在各报告期稳定分配); 缺省由模型按本期排名补 */
  tone?: number | null
  /** 本身就是「其他」的分项 (如「其他(补充)」「其他业务」): 归入「其他」桶, 不具名、不占色序 */
  bucket?: boolean
}

/** 估算收入来源时参照的更早报告期 */
export interface FlowSegmentFallback {
  /** 该报告期名 (如「2025年报」) */
  label: string
  /** 该报告期主营构成的分类名 */
  basis: string
  /** 该报告期的营业总收入 (元) */
  revenue: number
  items: FlowSegmentInput[]
}

export interface ProfitFlowInput {
  /** 报告期 'YYYY-MM-DD' (判定减值科目的报表格式); 缺省按新格式 */
  statDate?: unknown
  /** stmt_income.meta */
  meta: unknown
  revenue: unknown
  financialSpecial: unknown
  investmentIncome: unknown
  profit: unknown
  /** stmt_cashflow.financing */
  cashflowFinancing: unknown
  /** 本期主营构成 (已按 按产品 > 按行业 > 按地区 选定一种); null = 本期没有 */
  segments?: FlowSegmentInput[] | null
  /** 本期主营构成的分类名 */
  segmentBasis?: string | null
  /** 本期没有主营构成时: 最近一个有数据的更早报告期 */
  segmentFallback?: FlowSegmentFallback | null
  /** 报告期内已实施的现金分红 (元) 与明细; null = 无数据 */
  dividendPaid?: { amount: number; detail: string } | null
  /** 本期利润分配方案 (注释用); null = 无 */
  dividendPlan?: string | null
}

const YI = 1e8
/** 两位小数的半个末位 (亿元 = 50 万元): 具名项至少这么大, 标签才有数 */
const EPS = 0.005
/** 具名项下限: 上游小计的 1% */
const MIN_SHARE = 0.01
/** 浮点配平容差 (亿元) */
const TOL = 1e-9
/** 配平收尾可吞的零头上限 (亿元): fold 省略的小「其他」桶并回最后一条已画线, 两位小数显示不变 */
const SMOOTH_CAP = 0.01
/**
 * 配平精度 (亿元): 省略的零头合计不超过它。默认取 EPS; 营业收入不足 2 亿元时按收入等比收紧 ——
 * 版式的定标上限是营业总收入条 440px 高, 即 1px 最多代表收入的 1/400, 零头若仍按 50 万元计,
 * 小体量公司会被放大成几十像素的缺口 (收入越小越明显)。
 */
const SCALE_CAP = 440
const floorOf = (revenue: number): number => Math.min(EPS, revenue / SCALE_CAP)
/**
 * 通用企业的减值科目自 2018 年半年报起以带符号形式 (负=损失) 列在营业总成本之外 (东财数据实测;
 * 一季报仍有新旧混用, 所以另配本行勾稽作反证)。此前的旧格式: 正=损失, 列在营业总成本之内。
 */
const NEW_FORMAT_DATE = '2018-04-01'
/** 收入来源: 最多几个具名来源 (其余并入「其他」) */
const SOURCE_MAX = 4
/** 具名收入来源的下限: 营业总收入的 1% */
const SOURCE_MIN_SHARE = 0.01

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** 候选键回退链取数 (元 → 亿元); 全缺 → null */
function read(json: unknown, ...keys: string[]): number | null {
  if (!isObj(json)) return null
  for (const k of keys) {
    const v = json[k]
    if (typeof v === 'number' && Number.isFinite(v)) return v / YI
  }
  return null
}

function readText(json: unknown, key: string): string | null {
  if (!isObj(json)) return null
  const v = json[key]
  return typeof v === 'string' && v !== '' ? v : null
}

const total = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)

/** 百分比文字 (两位小数); 不足 0.01% 写作 <0.01 */
const fmtPct = (v: number): string => (v > 0 && v < 0.01 ? '<0.01' : v.toFixed(2))

/** 一条已定向的流: value > 0 */
interface Line {
  label: string
  value: number
  detail: string | null
}

/** 报表科目: sign='cost' 正数=减项; sign='gain' 正数=增项; flip = 符号相反时的展示名 */
interface Item {
  label: string
  value: number | null
  sign: 'cost' | 'gain'
  flip?: string
  detail?: string
  /** 固定在营业总成本内, 配平时不撤 */
  fixed?: boolean
  /** 归类后的展示顺序 (报表顺序) */
  order?: number
}

const cost = (label: string, value: number | null, flip?: string, detail?: string): Item => ({
  label,
  value,
  sign: 'cost',
  flip,
  detail,
})

const gain = (label: string, value: number | null, flip?: string, detail?: string): Item => ({
  label,
  value,
  sign: 'gain',
  flip,
  detail,
})

const fixedCost = (label: string, value: number | null, flip?: string, detail?: string): Item => ({
  ...cost(label, value, flip, detail),
  fixed: true,
})

/** 说明只在科目为负、翻转到对侧时才成立 (例: 财务费用为负是利润增项); 为正时是普通支出, 不带说明 */
const signedCost = (label: string, value: number | null, flip: string, flippedDetail: string): Item =>
  value !== null && value < 0 ? fixedCost(label, value, flip, flippedDetail) : fixedCost(label, value, flip)

/** 科目按符号拆成流出 / 流入 (保持报表顺序); |值| 不足 eps 的按 0 处理 */
function split(items: Item[], eps: number): { out: Line[]; inn: Line[] } {
  const out: Line[] = []
  const inn: Line[] = []
  for (const it of items) {
    if (it.value === null || Math.abs(it.value) < eps) continue
    const flipped = it.value < 0
    const line: Line = {
      label: flipped ? (it.flip ?? it.label) : it.label,
      value: Math.abs(it.value),
      detail: it.detail ?? null,
    }
    const isOut = flipped ? it.sign === 'gain' : it.sign === 'cost'
    if (isOut) out.push(line)
    else inn.push(line)
  }
  return { out, inn }
}

interface Folded {
  named: Line[]
  bucket: Line | null
}

/**
 * 不足上游小计 1% 的具名项并入「其他」桶, 桶里同时装着配平差额 extra (≥ 0)。
 * 具名项全部过小时保留最大的一条具名, 免得「其他」成为唯一节点。
 * 具名项的门槛不低于 EPS (标签要有数); 「其他」桶不足 eps 时整个省略。
 */
function fold(lines: Line[], extra: number, base: number, bucketLabel: string, eps: number): Folded {
  const min = Math.max(base * MIN_SHARE, EPS)
  const named = lines.filter((l) => l.value >= min)
  const small = lines.filter((l) => l.value < min)
  let biggest: Line | undefined
  if (named.length === 0 && small.length > 0) {
    biggest = small[0]
    for (const l of small) if (l.value > (biggest?.value ?? 0)) biggest = l
  }
  if (biggest !== undefined) {
    named.push(biggest)
    small.splice(small.indexOf(biggest), 1)
  }
  const value = total(small.map((l) => l.value)) + extra
  const bucket: Line | null =
    value >= eps
      ? {
          label: bucketLabel,
          value,
          detail: small.length > 0 ? `含：${small.map((l) => l.label).join('、')}` : null,
        }
      : null
  return { named, bucket }
}

/**
 * 具名成本必须装得进总额 (营业总成本): 装不下说明有候选项其实不在总额内,
 * 自末项起撤掉未固定的候选。返回留下的科目与总额中未被具名解释的部分 (≥ 0)。
 */
function fitCosts(items: Item[], totalCost: number | null, eps: number): { items: Item[]; hidden: number } {
  if (totalCost === null) return { items, hidden: 0 }
  const kept = [...items]
  for (;;) {
    const signed = total(kept.map((it) => it.value ?? 0))
    if (totalCost - signed >= -eps) return { items: kept, hidden: Math.max(totalCost - signed, 0) }
    let at = -1
    for (let i = kept.length - 1; i >= 0; i--) {
      if (kept[i]?.fixed !== true) {
        at = i
        break
      }
    }
    if (at < 0) return { items: kept, hidden: 0 }
    kept.splice(at, 1)
  }
}

/** 留空残差: 小计 − (总收入 − 具名支出 − 总成本未解释部分 + 流入); room = 总成本里尚未被具名解释的部分 */
function leftover(
  revenue: number,
  toc: number | null,
  subtotal: number,
  costs: Item[],
  gains: Item[],
  eps: number,
): { left: number; room: number } {
  const fitted = fitCosts(costs, toc, eps)
  const { out, inn } = split([...fitted.items, ...gains], eps)
  return {
    left: subtotal - (revenue - total(out.map((l) => l.value)) - fitted.hidden + total(inn.map((l) => l.value))),
    room: fitted.hidden,
  }
}

/** 旧格式减值键 (正=损失) 的归类: in=营业总成本内; loss=总成本外的损失; rev=总成本外的转回 */
type Placement = 'in' | 'loss' | 'rev'

/**
 * 减值旧键在不同报告期的位置与正负号都不同。按报告期先验归类, 只在「留空残差明确指向损失」时改判:
 * 尚未采集的其他收益只会把残差抬高、不会压低, 所以负向证据可靠, 正向残差不能当作转回的证据。
 */
function placeOldKey(v: number, left: number | null, room: number, newFormat: boolean): Placement {
  const L = Math.abs(v)
  if (left !== null && left < -0.5 * L) return 'loss'
  if (newFormat) {
    if (v < 0) return 'loss'
    return left !== null && left < 0.5 * L ? 'in' : 'rev'
  }
  if (v < 0) return 'in'
  if (room >= L) return 'in'
  return left !== null && left > 0.5 * L ? 'rev' : 'loss'
}

interface OldKey {
  /** 报表顺序 */
  order: number
  label: string
  flip: string
  value: number
}

const isOldKey = (k: OldKey | null): k is OldKey => k !== null

const placedItem = (k: OldKey, p: Placement): Item => {
  const base: Item =
    p === 'in'
      ? cost(k.label, k.value, k.flip)
      : p === 'loss'
        ? gain(k.flip, -Math.abs(k.value), k.label)
        : gain(k.flip, Math.abs(k.value), k.label)
  return { ...base, order: k.order }
}

/** 一条收入来源 (亿元) */
interface SourceLine {
  label: string
  value: number
  detail: string | null
  tone: number | null
}

/**
 * 主营构成 → 收入来源行。分项只取正数 (分项间的抵销为负, 不画), 合计折算到营业总收入:
 * 分项合计大于营业总收入时等比缩小; 不足的部分是「其他业务收入」, 连同前四大以外的分项进「其他」。
 * 没有可用的分项 → null。
 */
function segmentSources(items: FlowSegmentInput[], revenue: number, eps: number, notes: string[]): SourceLine[] | null {
  const pos: SourceLine[] = []
  // 本身就是「其他」的分项 (其他(补充) 等): 直接归入「其他」桶, 不参与具名与色序
  const seeds: SourceLine[] = []
  for (const it of items) {
    if (!Number.isFinite(it.income) || it.income <= 0) continue
    const tone = it.tone
    const line: SourceLine = {
      label: it.name,
      value: it.income / YI,
      detail: null,
      tone: typeof tone === 'number' && tone >= 0 && tone < SOURCE_MAX ? Math.floor(tone) : null,
    }
    if (it.bucket === true) seeds.push(line)
    else pos.push(line)
  }
  const sum = total(pos.map((l) => l.value)) + total(seeds.map((l) => l.value))
  if (sum <= eps) return null
  let k = 1
  if (sum > revenue + eps) {
    k = revenue / sum
    notes.push('主营构成各分项合计大于营业总收入，收入来源已按比例折算。')
  }
  for (const l of pos) l.value *= k
  for (const l of seeds) l.value *= k
  const rest = revenue - k * sum
  pos.sort((a, b) => b.value - a.value)
  const min = Math.max(revenue * SOURCE_MIN_SHARE, EPS)
  const named: SourceLine[] = pos.filter((l) => l.value >= min).slice(0, SOURCE_MAX)
  // 全部不足 1% 时仍保留最大的一项具名, 免得只剩一个「其他」
  const first = pos[0]
  if (named.length === 0 && first !== undefined) named.push(first)
  const small = pos.filter((l) => !named.includes(l))
  const bucket = total(small.map((l) => l.value)) + total(seeds.map((l) => l.value)) + Math.max(rest, 0)
  const parts = small.map((l) => l.label)
  if (rest >= eps) parts.push('其他业务收入')
  // 色序补位: 没有稳定色序的具名来源, 用本期尚未占用的最小色序
  const used = new Set<number>()
  for (const l of named) if (l.tone !== null) used.add(l.tone)
  for (const l of named) {
    if (l.tone !== null) continue
    for (let t = 0; t < SOURCE_MAX; t++) {
      if (!used.has(t)) {
        l.tone = t
        used.add(t)
        break
      }
    }
  }
  const lines = [...named]
  if (bucket >= eps) {
    lines.push({ label: '其他', value: bucket, tone: null, detail: parts.length > 0 ? `含：${parts.join('、')}` : null })
  }
  return lines.length > 0 ? lines : null
}

/** 本期没有主营构成: 按更早报告期的构成折算到本期营业总收入 (只借结构, 不借金额) */
function estimateSources(fb: FlowSegmentFallback, revenue: number, eps: number): SourceLine[] | null {
  const refRevenue = fb.revenue / YI
  if (!(refRevenue > 0)) return null
  const ref = segmentSources(fb.items, refRevenue, eps, [])
  if (ref === null) return null
  const k = revenue / refRevenue
  const lines: SourceLine[] = []
  // 「其他」桶: value / detail 显式累积, 避免 bucket 在自身初始化式里被推断成 never
  let bucketValue = 0
  const bucketDetails: string[] = []
  for (const l of ref) {
    const value = l.value * k
    if (l.tone !== null && value >= eps) {
      lines.push({ ...l, value })
      continue
    }
    // 具名线过小的并回「其他」
    bucketValue += value
    if (l.detail !== null) bucketDetails.push(l.detail)
  }
  if (bucketValue > 0) {
    lines.push({ label: '其他', value: bucketValue, tone: null, detail: bucketDetails.join('；') })
  }
  return lines.length > 0 ? lines : null
}

interface Ctx {
  nodes: FlowNode[]
  links: FlowLink[]
  orgType: FlowOrgType
  /** 营业总收入 (亿元) */
  revenue: number
}

interface Trunk {
  id: string
  label: string
  value: number
}

interface StageSpec {
  trunk: {
    id: string
    label: string
    value: number | null
    /** 标签第三行: 利润率 */
    margin: string | null
    detail: string | null
  }
  costs: Item[]
  gains: Item[]
  /** 总额 (营业总成本) 中未被具名成本解释的部分, 直接进支出侧「其他」 */
  hiddenCost: number
  costBucket: string
  gainBucket: string
}

/**
 * 顺序配平: 供给 = [上一小计, 流入项…, (亏损)], 需求 = [支出项 (自上而下), 本小计]。
 * 支出项自最上一条起依次由供给方供给 — 供给方与需求方都自上而下对应, 常规情形下流带互不交叉;
 * 本小计拿供给的余数, 保证每个节点进出严格相等。
 * 上一小计独自盖不住本级支出的情形先经 supplementPlan 分配 (补足支出的流入项改挂到上一小计下方), 再回到这里配平。
 */
function fill(ctx: Ctx, supplies: FlowNode[], sinks: FlowNode[], trunk: FlowNode | null): void {
  const left = supplies.map((n) => n.value)
  let i = 0
  for (const sink of sinks) {
    let need = sink.value
    while (need > TOL && i < supplies.length) {
      const v = Math.min(need, left[i] ?? 0)
      const from = supplies[i]
      if (v > TOL && from !== undefined) {
        ctx.links.push({
          source: from.id,
          target: sink.id,
          value: v,
          kind: from.kind === 'loss' ? 'loss' : 'cost',
          tone: null,
        })
      }
      need -= v
      left[i] = (left[i] ?? 0) - v
      if ((left[i] ?? 0) <= TOL) i++
    }
  }
  if (trunk === null) return
  for (; i < supplies.length; i++) {
    const v = left[i] ?? 0
    const from = supplies[i]
    if (v > TOL && from !== undefined) {
      ctx.links.push({ source: from.id, target: trunk.id, value: v, kind: 'profit', tone: null })
    }
  }
}

const withDetail = (base: string | null, more: string): string => (base === null ? more : `${base}；${more}`)

/** 上一小计独自盖不住本级支出时, 流入项的去向 */
interface Supplement {
  /** 流进支出项的流入项 (已改挂到上一小计下方) */
  toCosts: FlowNode[]
  /** 汇入本小计的流入项 */
  toTrunk: FlowNode[]
}

/**
 * 上一小计独自盖不住本级支出 (支出合计 > 上一小计) 时流入项的去向。
 * 流入项按自上而下的顺序累加, 取到「支出合计 − 上一小计」够为止: 取到的流入项挂在上一小计下方, 向右流进支出项的下半段
 * (流带不回流、不穿标签); 上一小计只支付支出项的上半段, 余额留在主干上; 没取到的流入项照常汇入本小计底部。
 * 照此取到的流入项合计会超出支出项装得下的部分时 (没有恰好对齐的累加点), 最后一条拆成「补足支出」与「汇入小计」两段。
 * 返回 null = 上一小计独自盖得住 (或没有流入项可用), 照常规配平。
 */
function supplementPlan(
  prev: FlowNode,
  costs: FlowNode[],
  inflows: FlowNode[],
  trunk: string,
  revenue: number,
  eps: number,
): Supplement | null {
  const costTotal = total(costs.map((n) => n.value))
  const need = costTotal - prev.value
  if (need <= eps || inflows.length === 0) return null
  const toCosts: FlowNode[] = []
  const toTrunk: FlowNode[] = []
  let paid = 0
  for (const g of inflows) {
    if (paid >= need - TOL) {
      toTrunk.push(g)
    } else if (paid + g.value <= costTotal + TOL) {
      toCosts.push({
        ...g,
        column: prev.column,
        baseId: prev.id,
        detail: withDetail(g.detail, `本级支出超出${prev.label}，此项流入用于补足支出`),
      })
      paid += g.value
    } else {
      // 拆成两段: 补足支出的部分挂在上一小计下方, 其余汇入本小计
      const part = need - paid
      const rest = g.value - part
      toCosts.push({
        ...g,
        id: `${g.id}c`,
        value: part,
        column: prev.column,
        baseId: prev.id,
        sub: `占营收 ${fmtPct((part / revenue) * 100)}%`,
        detail: withDetail(g.detail, `本级支出超出${prev.label}，其中 ${fmtFlowAmount(part)} 亿元用于补足支出，其余汇入${trunk}`),
      })
      toTrunk.push({
        ...g,
        value: rest,
        sub: `占营收 ${fmtPct((rest / revenue) * 100)}%`,
        detail: withDetail(g.detail, `其中 ${fmtFlowAmount(part)} 亿元已用于补足支出`),
      })
      paid = need
    }
  }
  return { toCosts, toTrunk }
}

/**
 * 画一段: prev → (支出项落在主干带下方 / 流入项汇入小计底部) → trunk。
 * 小计缺失 → 这一段整体不画; 小计为负 → 画成「全部流向支出 + 亏损缺口」后截断。
 */
function emitStage(ctx: Ctx, prev: FlowNode, s: StageSpec, eps: number): { trunk: Trunk | null; deficit: boolean } {
  const T = s.trunk.value
  if (T === null) return { trunk: null, deficit: false }
  const hidden = s.hiddenCost
  const { out, inn } = split([...s.costs, ...s.gains], eps)
  const residual = T - (prev.value - total(out.map((l) => l.value)) - hidden + total(inn.map((l) => l.value)))
  const fOut = fold(out, hidden + (residual < 0 ? -residual : 0), prev.value, s.costBucket, eps)
  const fIn = fold(inn, residual > 0 ? residual : 0, prev.value, s.gainBucket, eps)
  const R = ctx.revenue
  const alive = T > TOL
  // 支出项独占一列 (紧挨上一小计右侧), 列号先于小计
  // 支出项独占一列: 上一小计(k) → 支出项(k+1) → 本小计(k+2), 与版式的「支出列与主干交替」对应
  const side = prev.column + 1

  const costs: FlowNode[] = [...fOut.named, ...(fOut.bucket ? [fOut.bucket] : [])].map((l, i) => ({
    id: `c${side}:${i}`,
    label: l.label,
    value: l.value,
    column: side,
    role: 'cost',
    kind: 'cost',
    seq: i,
    sub: `占营收 ${fmtPct((l.value / R) * 100)}%`,
    baseId: prev.id,
    detail: l.detail,
    tone: null,
  }))
  // 没有支出项时小计直接占用支出列, 列号保持稠密 (版式按列号索引)
  const trunkCol = costs.length > 0 ? side + 1 : side
  // 小计为负时占比基数退回上一小计 (小计节点不存在)
  const inBase = alive ? s.trunk.id : prev.id
  const inflows: FlowNode[] = [...fIn.named, ...(fIn.bucket ? [fIn.bucket] : [])].map((l, i) => ({
    id: `i${side}:${i}`,
    label: l.label,
    value: l.value,
    // 流入项挂在它汇入的小计正下方; 亏损截断 (没有小计) 时挂在上一小计正下方
    column: alive ? trunkCol : prev.column,
    role: 'inflow',
    kind: 'profit',
    seq: i,
    sub: `占营收 ${fmtPct((l.value / R) * 100)}%`,
    baseId: inBase,
    detail: l.detail,
    tone: null,
  }))

  // 小计 > 0 哪怕很小也照画 (细条), 主干得以延续; 为负才走「全部流向支出 + 亏损缺口」后截断
  if (!alive) {
    // 亏损: 上一小计与流入项全部流向支出项, 缺口由「亏损」节点补足
    let gap = total(costs.map((n) => n.value)) - prev.value - total(inflows.map((n) => n.value))
    if (gap > eps) {
      inflows.push({
        id: `i${side}:${inflows.length}`,
        label: '亏损',
        value: gap,
        column: prev.column,
        role: 'inflow',
        kind: 'loss',
        seq: inflows.length,
        sub: `占营收 ${fmtPct((gap / R) * 100)}%`,
        baseId: prev.id,
        detail: '上一小计与各项流入不足以覆盖右侧支出，差额即亏损',
        tone: null,
      })
    } else if (Math.abs(gap) > TOL && Math.abs(gap) <= SMOOTH_CAP && costs.length > 0) {
      // 不值得单画一个节点的取整缺口 (正缺口), 或上一小计多于支出项、被省略的小「其他」桶 (负缺口):
      // 都并回最下面的一条支出, 上一小计才恰好流完
      const last = costs[costs.length - 1]
      if (last !== undefined) costs[costs.length - 1] = { ...last, value: last.value - gap }
      gap = 0
    }
    fill(ctx, [prev, ...inflows], costs, null)
    ctx.nodes.push(...costs, ...inflows)
    return { trunk: null, deficit: gap > eps }
  }

  const node: FlowNode = {
    id: s.trunk.id,
    label: s.trunk.label,
    value: T,
    column: trunkCol,
    role: 'spine',
    kind: 'profit',
    seq: 0,
    sub: s.trunk.margin,
    baseId: null,
    detail: s.trunk.detail,
    tone: null,
  }
  // 配平收尾: fold 省略的小「其他」桶 (含 split 丢弃的小科目净额) 并回最后一条已画线,
  // 金额不超过 0.01 亿元, 两位小数显示不变 —— 保证逐节点进出严格相等
  {
    const diff = prev.value + total(inflows.map((n) => n.value)) - total(costs.map((n) => n.value)) - T
    if (Math.abs(diff) > TOL && Math.abs(diff) <= SMOOTH_CAP) {
      const lastCost = costs[costs.length - 1]
      const lastIn = inflows[inflows.length - 1]
      if (diff > 0 && lastCost !== undefined) costs[costs.length - 1] = { ...lastCost, value: lastCost.value + diff }
      else if (diff < 0 && lastIn !== undefined) inflows[inflows.length - 1] = { ...lastIn, value: lastIn.value - diff }
      else if (diff > 0 && lastIn !== undefined && lastIn.value - diff > TOL)
        inflows[inflows.length - 1] = { ...lastIn, value: lastIn.value - diff }
      else if (diff < 0 && lastCost !== undefined && lastCost.value + diff > TOL)
        costs[costs.length - 1] = { ...lastCost, value: lastCost.value + diff }
      else if (T + diff > TOL) node.value = T + diff
    }
  }
  // 上一小计差一点点 (不足起画金额) 才够支付本级支出: 差额从最下面的一条支出与一条流入里各扣掉,
  // 上一小计恰好支付全部支出 — 不为一点零头让流入项去补足支出
  {
    const short = total(costs.map((n) => n.value)) - prev.value
    const lastCost = costs[costs.length - 1]
    const lastIn = inflows[inflows.length - 1]
    if (short > TOL && short <= eps && lastCost !== undefined && lastIn !== undefined && lastIn.value - short > TOL) {
      costs[costs.length - 1] = { ...lastCost, value: lastCost.value - short }
      inflows[inflows.length - 1] = { ...lastIn, value: lastIn.value - short }
    }
  }
  const cover = supplementPlan(prev, costs, inflows, node.label, R, eps)
  if (cover === null) {
    fill(ctx, [prev, ...inflows], costs, node)
    ctx.nodes.push(...costs, ...inflows, node)
  } else {
    // 上一小计支付支出项的上半段、余额留在主干上; 补足支出的流入项接着支付; 其余流入项汇入本小计
    const rest = total(costs.map((n) => n.value)) - total(cover.toCosts.map((n) => n.value))
    fill(ctx, [{ ...prev, value: rest }, ...cover.toCosts], costs, null)
    const keep = prev.value - rest
    if (keep > TOL) ctx.links.push({ source: prev.id, target: node.id, value: keep, kind: 'profit', tone: null })
    for (const g of cover.toTrunk) ctx.links.push({ source: g.id, target: node.id, value: g.value, kind: 'profit', tone: null })
    ctx.nodes.push(...costs, ...cover.toCosts, ...cover.toTrunk, node)
  }
  return { trunk: { id: node.id, label: node.label, value: node.value }, deficit: false }
}

/** 金额标签 (亿元两位小数); 不足 0.01 亿元的正数写作 <0.01 —— 图、明细表、tooltip、版式估宽共用 */
export function fmtFlowAmount(v: number): string {
  return v > 0 && v < EPS ? '<0.01' : v.toFixed(2)
}

/** 营业总收入为空/为零 → null (无可画); 其余至少画出起点 */
export function buildProfitFlow(input: ProfitFlowInput): ProfitFlow | null {
  const org = readText(input.meta, 'org_type')
  const orgType: FlowOrgType =
    org === '银行' ? 'bank' : org === '证券' ? 'broker' : org === '保险' ? 'insurer' : 'generic'
  const rev = input.revenue
  const fin = input.financialSpecial
  const inv = input.investmentIncome
  const prof = input.profit
  const notes: string[] = []

  const R = read(rev, 'overall_income')
  if (R === null || R <= EPS) return null
  const eps = floorOf(R)
  const ctx: Ctx = { nodes: [], links: [], orgType, revenue: R }
  const newFormat = typeof input.statDate !== 'string' || input.statDate >= NEW_FORMAT_DATE

  // ---- 起点: 营业总收入; 左侧收入来源 = 主营构成 (通用企业) / 利润表科目 (金融企业) ----
  let revenue: FlowNode = {
    id: 'revenue',
    label: '营业总收入',
    value: R,
    column: 0,
    role: 'spine',
    kind: 'profit',
    seq: 0,
    sub: null,
    baseId: null,
    detail: null,
    tone: null,
  }
  let source: FlowSource = { kind: 'none', basis: null, refLabel: null }
  let lines: SourceLine[] | null = null
  let estimated = false
  if (orgType !== 'generic') {
    // 报表顺序: 银行/证券 净利息收入在前; 保险 已赚保费在前
    const rank = new Map<string, number>(
      orgType === 'insurer'
        ? [
            ['已赚保费', 0],
            ['手续费净收入', 1],
            ['净利息收入', 2],
          ]
        : [
            ['净利息收入', 0],
            ['手续费净收入', 1],
            ['已赚保费', 2],
          ],
    )
    const found: [string, number | null][] = [
      ['净利息收入', read(fin, 'interests_net_income')],
      ['手续费净收入', read(fin, 'commi_net_income')],
      ['已赚保费', read(fin, 'insurance_premiums_earned')],
      ['投资收益', read(inv, 'investment_income')],
      ['其他业务收入', read(rev, 'other_business_income')],
    ]
    const cand: Line[] = []
    for (const [label, value] of found) {
      if (value !== null && value > eps) cand.push({ label, value, detail: null })
    }
    cand.sort((a, b) => (rank.get(a.label) ?? 3) - (rank.get(b.label) ?? 3))
    // 来源合计超出营业总收入 (多为公允价值变动/汇兑为负): 自投资收益起并回「其他」, 直到装得下
    const mergeOrder = ['投资收益', '其他业务收入', '已赚保费', '手续费净收入', '净利息收入']
    let rest = R - total(cand.map((l) => l.value))
    let bucketLabel = '其他收入净额'
    while (rest < -eps && cand.length > 0) {
      const label = mergeOrder.find((m) => cand.some((l) => l.label === m))
      const merged = label === undefined ? undefined : cand.splice(cand.findIndex((l) => l.label === label), 1)[0]
      if (merged === undefined) break
      if (merged.label === '投资收益') bucketLabel = '投资收益及其他净额'
      rest += merged.value
    }
    if (cand.length > 0) {
      const f = fold(cand, Math.max(rest, 0), R, bucketLabel, eps)
      // 色序只有 SOURCE_MAX 个: 超出的具名项并入「其他」桶, 不循环用色 (两项同色会认错)
      const keep = new Set([...f.named].sort((a, b) => b.value - a.value).slice(0, SOURCE_MAX))
      const named = f.named.filter((l) => keep.has(l))
      const extra = f.named.filter((l) => !keep.has(l))
      const bucketValue = (f.bucket?.value ?? 0) + total(extra.map((l) => l.value))
      const parts = [
        ...extra.map((l) => l.label),
        ...(f.bucket !== null && f.bucket.detail !== null ? [f.bucket.detail.replace(/^含：/, '')] : []),
      ]
      const bucket: Line | null =
        bucketValue >= eps
          ? { label: bucketLabel, value: bucketValue, detail: parts.length > 0 ? `含：${parts.join('、')}` : null }
          : null
      lines = [...named, ...(bucket !== null ? [bucket] : [])].map((l, i) => ({
        label: l.label,
        value: l.value,
        detail: l.detail,
        tone: l === bucket ? null : i,
      }))
      source = { kind: 'statement', basis: null, refLabel: null }
    }
  } else {
    const own = input.segments ? segmentSources(input.segments, R, eps, notes) : null
    if (own !== null) {
      lines = own
      source = { kind: 'segment', basis: input.segmentBasis ?? '主营构成', refLabel: null }
    } else {
      const fb = input.segmentFallback ?? null
      const est = fb === null ? null : estimateSources(fb, R, eps)
      if (fb !== null && est !== null) {
        lines = est
        estimated = true
        source = { kind: 'estimate', basis: fb.basis, refLabel: fb.label }
        notes.push(`本期未披露主营构成，收入来源为估算：结构取自${fb.label}的主营构成（${fb.basis}），金额按本期营业总收入折算。`)
      }
    }
  }
  if (lines !== null) {
    const sources: FlowNode[] = lines.map((l, i) => ({
      id: `s${i}`,
      label: l.label,
      value: l.value,
      column: 0,
      role: 'source',
      kind: 'profit',
      seq: i,
      sub: `占营收 ${fmtPct((l.value / R) * 100)}%`,
      baseId: 'revenue',
      detail: l.detail,
      tone: l.tone,
      estimated,
    }))
    // 省略的小「其他」并回最后一条来源, 保证来源合计 = 营业总收入 (逐节点守恒)
    {
      const gap = R - total(sources.map((n) => n.value))
      if (Math.abs(gap) > TOL && Math.abs(gap) <= SMOOTH_CAP) {
        const last = sources[sources.length - 1]
        if (last !== undefined) sources[sources.length - 1] = { ...last, value: last.value + gap }
      }
    }
    for (const n of sources) {
      ctx.links.push({ source: n.id, target: 'revenue', value: n.value, kind: 'source', tone: n.tone })
    }
    ctx.nodes.push(...sources)
    revenue = { ...revenue, column: 1, detail: '营业总收入 = 左侧各项来源合计' }
  }
  ctx.nodes.push(revenue)
  let prev = revenue

  // pending = 尚未画出的小计 (截断时列成 tail); 画成功一段就销掉它自己的那一条
  const pending: [string, number | null][] = []
  const draw = (spec: StageSpec): boolean => {
    const r = emitStage(ctx, prev, spec, eps)
    if (r.trunk === null) return false
    const last = ctx.nodes[ctx.nodes.length - 1]
    if (last === undefined) return false
    prev = last
    return true
  }
  const stage = (spec: StageSpec): boolean => {
    if (!draw(spec)) return false
    pending.shift()
    return true
  }

  // ---- 成本费用科目: (固定在营业总成本内) + 减值 (位置随报表格式变) ----
  const op = read(prof, 'profit_from_operations')
  const toc = read(rev, 'overall_costs')
  pending.push(['营业利润', op])
  const creditSigned = read(inv, 'credit_impairment_income')
  const creditOld = read(inv, 'credit_impairment_loss')
  const assetSigned = read(inv, 'asset_impairment_income')
  const assetOld = read(prof, 'impairment_loss_on_assets')
  let baseCosts: Item[]
  let baseGains: Item[]
  const signedGains: Item[] = []
  const oldKeys: (OldKey | null)[] = []
  let tailCosts: Item[] = []
  let costBucket = '其他成本费用'
  if (orgType === 'generic') {
    baseCosts = [
      fixedCost('营业成本', read(rev, 'operations_costs')),
      fixedCost('税金及附加', read(rev, 'operations_taxes_and_surcharges')),
      fixedCost('销售费用', read(rev, 'sales_fee')),
      fixedCost('管理费用', read(rev, 'manage_fee', 'business_and_manage_fee')),
      fixedCost('研发费用', read(rev, 'rd_expense')),
      signedCost('财务费用', read(rev, 'financial_expenses'), '财务费用净收益', '报表财务费用为负（利息收入大于利息支出），对利润是增项'),
    ]
    baseGains = [
      gain('其他收益', read(inv, 'other_income')),
      gain('投资收益', read(inv, 'investment_income'), '投资损失'),
      gain('净敞口套期收益', read(inv, 'net_exposure_income')),
      gain('公允价值变动收益', read(inv, 'fv_chg_income'), '公允价值变动损失'),
    ]
    // 带符号键 (负=损失, 营业总成本外) 优先; 只有旧键时才需要归类
    if (creditSigned !== null) signedGains.push(gain('信用减值转回', creditSigned, '信用减值损失'))
    if (assetSigned !== null) signedGains.push(gain('资产减值转回', assetSigned, '资产减值损失'))
    oldKeys.push(
      creditSigned === null && creditOld !== null
        ? { order: 0, label: '信用减值损失', flip: '信用减值转回', value: creditOld }
        : null,
      assetSigned === null && assetOld !== null
        ? { order: 1, label: '资产减值损失', flip: '资产减值转回', value: assetOld }
        : null,
    )
  } else {
    // 金融企业: 营业总成本 = 税金及附加 + 业务及管理费 + 信用减值损失 + 其他资产减值损失 + 其他业务成本
    baseCosts = [
      fixedCost('税金及附加', read(rev, 'operations_taxes_and_surcharges')),
      fixedCost('业务及管理费', read(rev, 'business_and_manage_fee', 'manage_fee')),
    ]
    baseGains = []
    const credit = creditOld ?? creditSigned
    const asset = assetOld ?? assetSigned
    oldKeys.push(
      credit !== null ? { order: 0, label: '信用减值损失', flip: '信用减值转回', value: credit } : null,
      asset !== null ? { order: 1, label: '其他资产减值损失', flip: '其他资产减值转回', value: asset } : null,
    )
    tailCosts = [fixedCost('其他业务成本', read(rev, 'other_business_expense'))]
    costBucket = credit !== null || asset !== null ? '其他营业支出' : '其他营业支出(含减值)'
  }
  const costs: Item[] = [...baseCosts]
  const gains: Item[] = [...baseGains, ...signedGains]
  const keys = oldKeys.filter(isOldKey)
  if (op !== null && keys.length > 0) {
    // 金额大的先归类; 每归一项, 用更新后的科目表重算留空残差
    keys.sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
    const placed: Item[] = []
    for (const k of keys) {
      const lo = leftover(
        R,
        toc,
        op,
        [...baseCosts, ...placed.filter((it) => it.sign === 'cost')],
        [...gains, ...placed.filter((it) => it.sign === 'gain')],
        eps,
      )
      placed.push(placedItem(k, placeOldKey(k.value, lo.left, lo.room, orgType === 'generic' && newFormat)))
    }
    // 展示恢复报表顺序: 成本侧跟在费用之后, 流入侧跟在其他增项之后
    placed.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    for (const it of placed) (it.sign === 'cost' ? costs : gains).push(it)
  }
  costs.push(...tailCosts)

  // ---- 第一段: 营业总收入 → 毛利 (仅通用企业, 营业成本单列)。毛利非正或营业成本过小时不单独成级, 营业成本并入下一段 ----
  const cogs = orgType === 'generic' ? read(rev, 'operations_costs') : null
  const gross = cogs === null ? null : R - cogs
  const splitGross = cogs !== null && gross !== null && op !== null && gross > eps && cogs >= Math.max(R * MIN_SHARE, EPS)
  let periodCosts: Item[]
  let hiddenOp: number
  if (splitGross && cogs !== null && gross !== null) {
    // 营业总成本里扣除营业成本后, 留给其余成本费用的额度不变 (减值归类结果与不拆毛利时一致)
    const fitted = fitCosts(
      costs.filter((it) => it.label !== '营业成本'),
      toc === null ? null : toc - cogs,
      eps,
    )
    periodCosts = fitted.items
    hiddenOp = fitted.hidden
    draw({
      trunk: {
        id: 'gross',
        label: '毛利',
        value: gross,
        margin: `毛利率 ${fmtPct((gross / R) * 100)}%`,
        detail: '营业总收入 − 营业成本',
      },
      costs: [fixedCost('营业成本', cogs)],
      gains: [],
      hiddenCost: 0,
      costBucket: '其他营业成本',
      gainBucket: '其他',
    })
  } else {
    const fitted = fitCosts(costs, orgType === 'generic' ? toc : (toc ?? (op !== null ? R - op : null)), eps)
    periodCosts = fitted.items
    hiddenOp = fitted.hidden
  }

  // ---- 第二段: (毛利) → 营业利润 ----
  let alive = stage({
    trunk: {
      id: 'op',
      label: '营业利润',
      value: op,
      margin: op !== null && op > 0 ? `营业利润率 ${fmtPct((op / R) * 100)}%` : null,
      detail: splitGross ? '毛利 − 税金及附加 − 期间费用 − 减值损失 + 其他收益等' : null,
    },
    costs: periodCosts,
    gains,
    hiddenCost: hiddenOp,
    costBucket,
    gainBucket: '其他收益净额',
  })

  // ---- 第三段: 营业利润 → 净利润 (营业外收支与所得税合并成一段, 利润总额只在说明里出现) ----
  const pbt = read(prof, 'profit_before_tax')
  const np = read(prof, 'net_profit')
  pending.push(['净利润', np])
  if (alive) {
    alive = stage({
      trunk: {
        id: 'np',
        label: '净利润',
        value: np,
        margin: np !== null && np > 0 ? `净利率 ${fmtPct((np / R) * 100)}%` : null,
        detail:
          pbt === null ? null : `营业利润加营业外收支为利润总额 ${fmtFlowAmount(pbt)} 亿元，扣除所得税费用后为净利润`,
      },
      costs: [
        cost('营业外支出', read(prof, 'non_operating_expenses')),
        cost('所得税费用', read(prof, 'minus_income_tax_expenses'), '所得税收益'),
      ],
      gains: [gain('营业外收入', read(prof, 'non_operating_profit'))],
      hiddenCost: 0,
      costBucket: '其他支出',
      gainBucket: '其他营业外收入',
    })
  }

  // ---- 第四段: 净利润 → 归母净利润 (无少数股东损益时合并) ----
  const parent = read(prof, 'np_atsopc')
  const mi = read(prof, 'minority_interest_income')
  pending.push(['归母净利润', parent])
  if (alive) {
    if (parent === null) {
      notes.push('归母净利润未披露，流向图以净利润为终点。')
      pending.shift()
    } else if (Math.abs(parent - prev.value) < eps && (mi === null || Math.abs(mi) < eps)) {
      prev = { ...prev, detail: '无少数股东损益，等于归母净利润', sub: `归母净利率 ${fmtPct((prev.value / R) * 100)}%` }
      const idx = ctx.nodes.findIndex((n) => n.id === prev.id)
      if (idx >= 0) ctx.nodes[idx] = prev
      pending.shift()
    } else {
      alive = stage({
        trunk: {
          id: 'parent',
          label: '归母净利润',
          value: parent,
          margin: parent > 0 ? `归母净利率 ${fmtPct((parent / R) * 100)}%` : null,
          detail: null,
        },
        costs: mi === null ? [] : [cost('少数股东损益', mi, '少数股东分担亏损')],
        gains: [],
        hiddenCost: 0,
        // 少数股东损益未单独披露时, 净利润与归母之差就是它
        costBucket: mi === null ? '少数股东损益' : '其他调整',
        gainBucket: mi === null ? '少数股东损益' : '其他调整',
      })
    }
  }

  // ---- 第五段: 归母净利润 → 分红 / 利息 → 留存收益 (仅通用企业; 现金口径, 金额不低于归母净利润时不拆) ----
  const div = orgType === 'generic' ? read(input.cashflowFinancing, 'cash_paid_of_distribution') : null
  const paid = input.dividendPaid ?? null
  const dividendPaid = paid !== null && Number.isFinite(paid.amount) ? Math.max(paid.amount, 0) / YI : null
  if (alive && div !== null && div > eps && div < prev.value - eps) {
    // d = 报告期内已实施的现金分红; null = 没有分红数据 (分红与利息拆不开) 或期内没有已实施的分红
    let d: number | null = null
    const distribution: Item[] = []
    if (dividendPaid === null) {
      distribution.push(
        cost('分红及付息', div, undefined, '现金流量表「分配股利、利润或偿付利息支付的现金」：报告期内实际支付的股利与利息'),
      )
      notes.push(
        '分红及付息取自现金流量表「分配股利、利润或偿付利息支付的现金」，是报告期内实际付出的股利与利息（含付给少数股东的股利，分红通常来自上年利润），不是本期利润的分配方案。',
      )
    } else {
      d = dividendPaid < EPS ? null : Math.min(dividendPaid, div)
      if (dividendPaid > div + EPS) {
        notes.push('报告期内已实施的现金分红大于现金流量表的「分配股利、利润或偿付利息支付的现金」，分红按后者封顶。')
      }
      if (d !== null) {
        distribution.push(
          cost(
            '分红',
            d,
            undefined,
            `报告期内除权除息并实际支付的现金分红${paid !== null && paid.detail !== '' ? `：${paid.detail}` : ''}`,
          ),
        )
      }
      const interest = div - (d ?? 0)
      if (interest > eps) {
        distribution.push(
          cost('利息', interest, undefined, '现金流量表「分配股利、利润或偿付利息支付的现金」减分红；含付给少数股东的股利'),
        )
      }
      notes.push(
        '分红 = 报告期内已实施（除权除息日落在报告期内）的现金分红，通常来自上一年的利润；利息 = 现金流量表「分配股利、利润或偿付利息支付的现金」减分红。',
      )
      if (input.dividendPlan) notes.push(`本期利润分配方案：${input.dividendPlan}。`)
    }
    stage({
      trunk: {
        id: 'retained',
        label: '留存收益',
        value: prev.value - div,
        margin: `占归母净利润 ${fmtPct(((prev.value - div) / prev.value) * 100)}%`,
        detail: '归母净利润 − 分红 − 利息',
      },
      costs: distribution,
      gains: [],
      hiddenCost: 0,
      costBucket: '其他分配',
      gainBucket: '其他分配',
    })
  } else if (alive && div !== null && div >= prev.value - eps) {
    notes.push(`本期「分配股利、利润或偿付利息支付的现金」${fmtFlowAmount(div)} 亿元，不低于归母净利润，未拆分分红与留存。`)
  }

  if (ctx.links.length === 0) return null
  let columns = 0
  for (const n of ctx.nodes) columns = Math.max(columns, n.column + 1)
  return {
    orgType,
    columns,
    nodes: ctx.nodes,
    links: ctx.links,
    tail: pending.map(([label, value]) => ({ label, value })),
    deficit: ctx.nodes.some((n) => n.kind === 'loss'),
    notes,
    source,
    revenue: R,
  }
}
