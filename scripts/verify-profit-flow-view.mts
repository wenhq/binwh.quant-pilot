// 利润流向图 (视图层) 回归 + 静态预览:
// A. 几何 (合成报表, 含收入来源与分红段): 页面内容宽放得下, 标签不碰撞 / 不越界 / 不压节点条, 流带不溢出节点
// B. 真实数据抽样: 报表形态 (2012 年起全部报告期) 与页面同口径的近期报告期 (含主营构成与分红), 多档宽度逐行校验
// C. 静态渲染: 组件输出 HTML (浅/深色; 汇总页 + 逐张单页), 样式取 dev server 的编译产物, 供截图目检
// 运行方式 (必须在项目根; C 需要 dev server 在 3000 端口):
//   pnpm exec tsx --import ./scripts/tsx-server-only-hook.mts scripts/verify-profit-flow-view.mts [--stride 30] [--extra-stride 60] [--out <dir>]
import 'dotenv/config'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { prisma } from '../lib/prisma.ts'
import { buildProfitFlow, type ProfitFlow, type ProfitFlowInput } from '../lib/profit-flow.ts'
import { flowMinWidth, layoutProfitFlow, type FlowLayout, type HitBox } from '../lib/profit-flow-layout.ts'
import { getFinancialOverview } from '../lib/financials.ts'
import { ProfitFlowSankey } from '../components/profit-flow-sankey.tsx'

const results: { label: string; ok: boolean }[] = []
function check(label: string, ok: boolean, detail = ''): void {
  results.push({ label, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
}
const argNum = (flag: string, fallback: number): number => {
  const i = process.argv.indexOf(flag)
  const v = i >= 0 ? Number(process.argv[i + 1]) : NaN
  return Number.isFinite(v) && v > 0 ? v : fallback
}
const isText = (v: string | null | undefined): v is string => typeof v === 'string' && v !== ''

/** 与组件一致的选型: 第一个放得下的字号; 都放不下 → 容器不窄于 760 时按最小自然宽出图 (横向滚动), 再窄 → 明细表 (null) */
const FONT_SIZES = [12, 11]
function pickLayout(flow: ProfitFlow, width: number): FlowLayout | null {
  for (const size of FONT_SIZES) {
    if (flowMinWidth(flow, size) <= width) return layoutProfitFlow(flow, width, size)
  }
  return width < 760 ? null : layoutProfitFlow(flow, 0, FONT_SIZES[FONT_SIZES.length - 1] ?? 11)
}

/** 两块是否相叠 (两个方向都超过半像素) */
const overlap = (a: HitBox, b: HitBox): boolean =>
  Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5

/** 几何自检: 返回首个问题, null = 通过 */
function layoutProblem(l: FlowLayout): string | null {
  const byId = new Map(l.nodes.map((p) => [p.node.id, p]))
  for (const p of l.nodes) {
    const b = p.label.box
    if (p.x < -0.01 || p.y < -0.01 || p.x + p.w > l.width + 0.01 || p.y + p.h > l.height + 0.01) return `节点越界 ${p.node.id}`
    if (b.x < -0.01 || b.y < -0.01 || b.x + b.w > l.width + 0.01 || b.y + b.h > l.height + 0.01) return `标签越界 ${p.node.id}`
    if (p.label.lines.some((line) => line.role === 'amount' && line.text === '0.00')) return `标签金额为 0.00 ${p.node.id}`
    if (p.hits.length !== 2 || p.hits.some((h) => h.x < -0.01 || h.y < -0.01 || h.x + h.w > l.width + 0.01 || h.y + h.h > l.height + 0.01))
      return `命中区越界 ${p.node.id}`
  }
  for (let i = 0; i < l.nodes.length; i++) {
    const a = l.nodes[i]
    if (a === undefined) continue
    for (let j = i + 1; j < l.nodes.length; j++) {
      const b = l.nodes[j]
      if (b !== undefined && overlap(a.label.box, b.label.box)) return `标签相撞 ${a.node.id}/${b.node.id}`
    }
    for (const q of l.nodes) {
      if (q.node.id !== a.node.id && overlap(a.label.box, { x: q.x, y: q.y, w: q.w, h: q.h })) return `标签压到节点条 ${a.node.id}/${q.node.id}`
    }
  }
  for (const lk of l.links) {
    const s = byId.get(lk.link.source)
    const t = byId.get(lk.link.target)
    if (s === undefined || t === undefined) return `悬空流带 ${lk.link.source}→${lk.link.target}`
    if (lk.vertical) {
      if (lk.sx0 < s.x - 0.01 || lk.sx1 > s.x + s.w + 0.01 || lk.tx0 < t.x - 0.01 || lk.tx1 > t.x + t.w + 0.01) return `纵向流带溢出 ${s.node.id}→${t.node.id}`
      if (lk.ty0 > t.y + t.h + 0.01 || s.y - (t.y + t.h) < 20) return `纵向流带行程异常 ${s.node.id}→${t.node.id}`
    } else {
      if (lk.sy0 < s.y - 0.01 || lk.sy1 > s.y + s.h + 0.01) return `流带溢出来源 ${s.node.id}→${t.node.id}`
      if (lk.ty0 < t.y - 0.01 || lk.ty1 > t.y + t.h + 0.01) return `流带溢出目标 ${s.node.id}→${t.node.id}`
      if (Math.abs(lk.x1 - lk.x0) < 20) return `流带行程过短 ${s.node.id}→${t.node.id}`
    }
  }
  return null
}

/** 横向流带包围盒压到别的节点标签的条数 (流带不应穿过标签区) */
function labelsUnderLinks(l: FlowLayout): number {
  let hit = 0
  for (const lk of l.links) {
    if (lk.vertical) continue
    const box = { x: Math.min(lk.x0, lk.x1), y: Math.min(lk.sy0, lk.sy1, lk.ty0, lk.ty1), w: Math.abs(lk.x1 - lk.x0), h: 0 }
    box.h = Math.max(lk.sy1, lk.ty1) - box.y
    if (l.nodes.some((p) => p.node.id !== lk.link.source && p.node.id !== lk.link.target && overlap(box, p.label.box))) hit++
  }
  return hit
}

// ===== A. 合成报表的几何 =====
type Rec = Record<string, number | null>
/** 亿元 → 元 */
const y = (o: Rec): Rec => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === null ? null : Math.round(v * 1e8)]))
interface Mk {
  statDate?: string
  org?: string
  rev?: Rec
  fin?: Rec
  inv?: Rec
  profit?: Rec
  cf?: Rec | null
  extra?: Partial<ProfitFlowInput>
}
const mk = (p: Mk): ProfitFlowInput => ({
  statDate: p.statDate ?? '2025-12-31',
  meta: { org_type: p.org ?? '通用' },
  revenue: y(p.rev ?? {}),
  financialSpecial: y(p.fin ?? {}),
  investmentIncome: y(p.inv ?? {}),
  profit: y(p.profit ?? {}),
  cashflowFinancing: p.cf === undefined || p.cf === null ? null : y(p.cf),
  ...p.extra,
})
const YI = 1e8
const SEG = [
  { name: '甲产品', income: 55 * YI, tone: 0 },
  { name: '乙产品', income: 30 * YI, tone: 1 },
  { name: '丙产品', income: 10 * YI, tone: 2 },
]
const DIV = { dividendPaid: { amount: 4 * YI, detail: '2024年度每10股派40元' }, dividendPlan: '每10股派45元' }
const typical = mk({
  rev: { overall_income: 100, overall_costs: 78, operations_costs: 60, operations_taxes_and_surcharges: 5, sales_fee: 5, manage_fee: 5, rd_expense: 2, financial_expenses: 1 },
  inv: { other_income: 1, investment_income: 2, credit_impairment_income: -1, asset_impairment_income: -4 },
  profit: { profit_from_operations: 20, non_operating_profit: 1, non_operating_expenses: 1, profit_before_tax: 20, minus_income_tax_expenses: 5, net_profit: 15, np_atsopc: 14, minority_interest_income: 1 },
  cf: { cash_paid_of_distribution: 6 },
  extra: { segments: SEG, segmentBasis: '按产品', ...DIV },
})
const cases: [string, ProfitFlowInput][] = [
  ['典型 (含收入来源与分红段)', typical],
  ['分红与利息拆不开 (合并)', { ...typical, dividendPaid: null, dividendPlan: null }],
  ['收入来源为估算', mk({ rev: typical.revenue, profit: { profit_from_operations: 20, net_profit: 18, np_atsopc: 18 }, extra: { segmentFallback: { label: '2025年报', basis: '按产品', revenue: 80 * YI, items: SEG } } })],
  ['收入来源 5 项且名称很长', { ...typical, segments: [{ name: '智能终端产品与软件开发及服务收入', income: 40 * YI, tone: 0 }, { name: '乙', income: 25 * YI, tone: 1 }, { name: '丙', income: 15 * YI, tone: 2 }, { name: '丁', income: 10 * YI, tone: 3 }, { name: '戊', income: 6 * YI }, { name: '己', income: 4 * YI }], segmentFallback: null }],
  ['微利 (细条)', mk({
    rev: { overall_income: 100, operations_costs: 92, operations_taxes_and_surcharges: 1, sales_fee: 3, manage_fee: 2, rd_expense: 1, financial_expenses: 0.4 },
    profit: { profit_from_operations: 0.6, non_operating_profit: 0.2, non_operating_expenses: 0.1, profit_before_tax: 0.7, minus_income_tax_expenses: 0.1, net_profit: 0.6, np_atsopc: 0.5, minority_interest_income: 0.1 },
    cf: { cash_paid_of_distribution: 0.2 },
    extra: DIV,
  })],
  ['亏损截断', mk({
    rev: { overall_income: 100, operations_costs: 105, sales_fee: 8, manage_fee: 6, rd_expense: 3, financial_expenses: 1 },
    inv: { investment_income: 3, other_income: 2 },
    profit: { profit_from_operations: -18, non_operating_profit: 4, non_operating_expenses: 1, profit_before_tax: -15, minus_income_tax_expenses: 0, net_profit: -15, np_atsopc: -15 },
    extra: { segments: SEG, segmentBasis: '按产品' },
  })],
  ['流入项补足支出', mk({
    rev: { overall_income: 100, operations_costs: 60, sales_fee: 20, manage_fee: 22, rd_expense: 8, financial_expenses: 6 },
    inv: { other_income: 12, investment_income: 8 },
    profit: { profit_from_operations: 4, non_operating_profit: 6, non_operating_expenses: 1, profit_before_tax: 9, minus_income_tax_expenses: 1, net_profit: 8, np_atsopc: 8 },
    cf: { cash_paid_of_distribution: 3 },
    extra: { segments: SEG, segmentBasis: '按产品', dividendPaid: { amount: 2 * YI, detail: '2024年度每10股派20元' }, dividendPlan: '每10股派25元' },
  })],
  ['流入项补足支出且有富余 (拆两段)', mk({
    rev: { overall_income: 100, operations_costs: 90, sales_fee: 20 },
    inv: { investment_income: 40 },
    profit: { profit_from_operations: 30, net_profit: 30, np_atsopc: 30 },
    extra: { segments: SEG, segmentBasis: '按产品' },
  })],
  ['银行', mk({
    org: '银行',
    fin: { interests_net_income: 600, commi_net_income: 150 },
    rev: { overall_income: 1000, overall_costs: 610, operations_taxes_and_surcharges: 10, business_and_manage_fee: 300, other_business_expense: 15 },
    inv: { investment_income: 150, credit_impairment_income: -285 },
    profit: { profit_from_operations: 390, profit_before_tax: 390, minus_income_tax_expenses: 90, net_profit: 300, np_atsopc: 300 },
  })],
  ['保险', mk({
    org: '保险',
    fin: { insurance_premiums_earned: 800, commi_net_income: 60, interests_net_income: 40 },
    rev: { overall_income: 1000 },
    inv: { investment_income: 200, asset_impairment_income: -50 },
    profit: { profit_from_operations: 100, profit_before_tax: 100, minus_income_tax_expenses: 25, net_profit: 75, np_atsopc: 75 },
  })],
  ['小项众多', mk({
    rev: { overall_income: 100, overall_costs: 70, operations_costs: 55, operations_taxes_and_surcharges: 0.9, sales_fee: 1.1, manage_fee: 1.2, rd_expense: 0.8, financial_expenses: 0.7 },
    inv: { other_income: 0.9, investment_income: 1.1, fv_chg_income: 0.3, net_exposure_income: 0.2, credit_impairment_income: -0.6, asset_impairment_income: -0.7, asset_disposal_income: 0.1 },
    profit: { profit_from_operations: 33, non_operating_profit: 0.5, non_operating_expenses: 0.4, profit_before_tax: 33.1, minus_income_tax_expenses: 0.7, net_profit: 32.4, np_atsopc: 30, minority_interest_income: 2.4 },
    cf: { cash_paid_of_distribution: 12 },
  })],
  ['小公司 (微小科目并入其他)', mk({
    rev: { overall_income: 0.5, operations_costs: 0.3, sales_fee: 0.004, manage_fee: 0.004, rd_expense: 0.004 },
    profit: { profit_from_operations: 0.192, non_operating_profit: 0.003, non_operating_expenses: 0.003, profit_before_tax: 0.194, minus_income_tax_expenses: 0.004, net_profit: 0.192, np_atsopc: 0.192 },
  })],
  ['微小公司 (<0.01 标签)', mk({
    rev: { overall_income: 0.0103, operations_costs: 0.0012, operations_taxes_and_surcharges: 0.0003, sales_fee: 0.0004, manage_fee: 0.0055, rd_expense: 0.0008, financial_expenses: -0.0002 },
    inv: { other_income: 0.0015 },
    profit: { profit_from_operations: 0.004, non_operating_profit: 0.0004, non_operating_expenses: 0.0001, profit_before_tax: 0.0043, minus_income_tax_expenses: 0.0002, net_profit: 0.0041, np_atsopc: 0.0038, minority_interest_income: 0.0003 },
  })],
]
const synthetic: [string, ProfitFlow][] = []
for (const [name, input] of cases) {
  const flow = buildProfitFlow(input)
  if (flow === null) {
    check(`A ${name}: 成图`, false, '模型返回 null')
    continue
  }
  synthetic.push([name, flow])
  const l = pickLayout(flow, 1206)
  const problem = l === null ? '放不下' : layoutProblem(l)
  check(
    `A ${name}: 1206px 放得下且几何无误`,
    l !== null && l.fits && problem === null,
    l === null ? '' : `${flow.columns} 列 · ${flow.nodes.length} 节点 · 字号 ${l.fontSize} · 内容宽 ${l.width.toFixed(0)} · 高 ${l.height.toFixed(0)} · 最小自然宽 ${flowMinWidth(flow, l.fontSize).toFixed(0)}${problem ? ` · ${problem}` : ''}`,
  )
}
{
  const t = buildProfitFlow(typical)
  if (t !== null) {
    const l = pickLayout(t, 1206)
    const bands = l === null ? [] : l.links.filter((lk) => !lk.vertical && l.nodes.every((p) => p.node.id !== lk.link.source || p.node.role === 'spine') && l.nodes.some((p) => p.node.id === lk.link.target && p.node.role === 'spine'))
    const back = bands.filter((lk) => lk.ty0 > lk.sy0 + 0.01)
    check('A1 主干带逐级上扬或水平 (末端不下沉)', bands.length >= 4 && back.length === 0, `主干带 ${bands.length} 条 · 下沉 ${back.length} 条`)
    check('A2 页面内容宽下为 12px 字号', l !== null && l.fontSize === 12, l === null ? '' : `12px 至少需 ${flowMinWidth(t, 12).toFixed(0)}px`)
    const natural = (size: number): number => flowMinWidth(t, size)
    const mid = pickLayout(t, natural(12) - 1)
    const narrow = pickLayout(t, natural(11) - 1)
    check(
      'A3 变窄依次降字号 / 横向滚动 / 明细表',
      mid !== null && mid.fontSize === 11 && narrow !== null && !narrow.fits && pickLayout(t, 759) === null && natural(11) < natural(12),
      `12px 至少需 ${natural(12).toFixed(0)}px · 11px 至少需 ${natural(11).toFixed(0)}px · 再窄 1px 实测 ${mid === null ? '明细表' : `${mid.fontSize}px`} / ${narrow === null ? '明细表' : narrow.fits ? '放得下' : '横向滚动'}`,
    )
    const tiny = synthetic.find(([name]) => name.startsWith('微小公司'))
    const lt = tiny === undefined ? null : pickLayout(tiny[1], 1206)
    check('A6 不足 0.01 亿元的节点标签写作 <0.01', lt !== null && lt.nodes.filter((p) => p.node.value < 0.005).every((p) => p.label.lines.some((line) => line.role === 'amount' && line.text === '<0.01')))
  }
}

// ===== B. 真实数据抽样 =====
interface FlowRow {
  key: string
  name: string
  statDate: string
  flow: ProfitFlow
}
interface Fit {
  rows: number
  at12: number
  at11: number
  scroll: number
  table: number
  problems: number
  samples: string[]
  /** 流带压到别的节点标签上的条数 */
  under: number
}
function scan(rows: FlowRow[], width: number): Fit {
  const f: Fit = { rows: rows.length, at12: 0, at11: 0, scroll: 0, table: 0, problems: 0, samples: [], under: 0 }
  for (const r of rows) {
    const l = pickLayout(r.flow, width)
    if (l === null) {
      f.table++
      continue
    }
    if (l.fits) {
      if (l.fontSize === 12) f.at12++
      else f.at11++
    } else f.scroll++
    const problem = layoutProblem(l)
    if (problem !== null) {
      f.problems++
      if (f.samples.length < 6) f.samples.push(`${r.key} ${problem}`)
    }
    f.under += labelsUnderLinks(l)
  }
  return f
}
const fmtFit = (f: Fit): string =>
  `${f.rows} 行 · 12px ${((f.at12 / Math.max(f.rows, 1)) * 100).toFixed(1)}% · 11px ${((f.at11 / Math.max(f.rows, 1)) * 100).toFixed(1)}% · 横向滚动 ${f.scroll} · 明细表 ${f.table} · 几何问题 ${f.problems} · 压标签的流带 ${f.under}`

// B-1 报表形态: 全市场每 stride 取 1 只 × 2012 年起全部报告期
const shapes: FlowRow[] = []
{
  const stride = argNum('--stride', 30)
  const t0 = Date.now()
  const stocks = await prisma.stock.findMany({ select: { code: true, name: true }, orderBy: { code: 'asc' } })
  const picked = stocks.filter((_, k) => k % stride === 0)
  const codes = picked.map((s) => s.code)
  const rows = await prisma.stmtIncome.findMany({
    where: { symbol: { in: codes }, statDate: { gte: '2012-01-01' } },
    select: { symbol: true, statDate: true, meta: true, revenue: true, financialSpecial: true, investmentIncome: true, profit: true },
  })
  const cfRows = await prisma.stmtCashflow.findMany({
    where: { symbol: { in: codes }, statDate: { gte: '2025-01-01' } },
    select: { symbol: true, statDate: true, financing: true },
  })
  const cfMap = new Map(cfRows.map((r) => [`${r.symbol}@${r.statDate}`, r.financing]))
  const names = new Map(picked.map((s) => [s.code, s.name]))
  for (const r of rows) {
    const flow = buildProfitFlow({
      statDate: r.statDate,
      meta: r.meta,
      revenue: r.revenue,
      financialSpecial: r.financialSpecial,
      investmentIncome: r.investmentIncome,
      profit: r.profit,
      cashflowFinancing: cfMap.get(`${r.symbol}@${r.statDate}`) ?? null,
    })
    if (flow !== null) shapes.push({ key: `${r.symbol}@${r.statDate}`, name: names.get(r.symbol) ?? '', statDate: r.statDate, flow })
  }
  console.log(`\nB-1 报表形态: ${picked.length} 只 × 2012 起 → ${rows.length} 行, 可画 ${shapes.length} (耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s)`)
  const fit = scan(shapes, 1206)
  console.log(`  1206px: ${fmtFit(fit)}`)
  if (fit.samples.length > 0) console.log(`  问题样例: ${fit.samples.join(' | ')}`)
  check('B1 抽样至少 100 只且 2000 行可画', picked.length >= 100 && shapes.length >= 2000)
  check('B2 页面内容宽 (1206px) 下放得下的比例 ≥ 99%', (fit.at12 + fit.at11) / Math.max(fit.rows, 1) >= 0.99)
  check('B3 几何零问题', fit.problems === 0, `${fit.problems} 处`)
}

// B-2 页面同口径: 每 extra-stride 取 1 只 × 页面可切换的最近 16 期, 经 getFinancialOverview (含主营构成与分红)
const pages: FlowRow[] = []
{
  const stride = argNum('--extra-stride', 60)
  const t0 = Date.now()
  const stocks = await prisma.stock.findMany({ select: { code: true }, orderBy: { code: 'asc' } })
  const picked = stocks.filter((_, k) => k % stride === 0).map((s) => s.code)
  let calls = 0
  for (const code of picked) {
    try {
      const first = await getFinancialOverview(code)
      calls++
      for (const p of first.periods) {
        const o = p.statDate === first.current?.statDate ? first : await getFinancialOverview(code, p.statDate)
        calls++
        const flow = o.current?.flow
        if (flow !== null && flow !== undefined) pages.push({ key: `${code}@${p.statDate}`, name: o.name ?? '', statDate: p.statDate, flow })
      }
    } catch (e) {
      console.log(`  SKIP ${code}: ${e instanceof Error ? e.message : '未知错误'}`)
    }
  }
  const count = (pred: (f: ProfitFlow) => boolean): number => pages.filter((r) => pred(r.flow)).length
  const kinds: [string, (f: ProfitFlow) => boolean][] = [
    ['主营构成 (本期)', (f) => f.source.kind === 'segment'],
    ['主营构成 (估算)', (f) => f.source.kind === 'estimate'],
    ['利润表科目 (金融)', (f) => f.source.kind === 'statement'],
    ['无收入来源', (f) => f.source.kind === 'none'],
    ['分红 / 利息拆开', (f) => f.nodes.some((n) => n.label === '分红')],
    ['分红及付息 (合并)', (f) => f.nodes.some((n) => n.label === '分红及付息')],
    ['亏损截断', (f) => f.deficit],
  ]
  console.log(`\nB-2 页面同口径: ${picked.length} 只 × 最近 16 期 → ${pages.length} 行 (耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s, ${calls} 次调用)`)
  console.log(`  ${kinds.map(([k, pred]) => `${k} ${count(pred)}`).join(' · ')}`)
  for (const w of [1206, 1100, 960, 820]) {
    const fit = scan(pages, w)
    console.log(`  ${w}px: ${fmtFit(fit)}`)
    if (fit.samples.length > 0) console.log(`    问题样例: ${fit.samples.join(' | ')}`)
  }
  const fit = scan(pages, 1206)
  check('B4 页面同口径抽样 ≥ 200 行且含收入来源与分红拆分', pages.length >= 200 && count(kinds[0]?.[1] ?? (() => false)) > 0 && count(kinds[4]?.[1] ?? (() => false)) > 0)
  check('B5 页面同口径: 1206px 放得下的比例 ≥ 99%', (fit.at12 + fit.at11) / Math.max(fit.rows, 1) >= 0.99)
  check('B6 页面同口径: 几何零问题', fit.problems === 0, `${fit.problems} 处`)
  check('B7 流带不压到别的节点标签', fit.under === 0, `${fit.under} 条`)
}

// ===== C. 静态渲染 (供截图目检) =====
{
  const i = process.argv.indexOf('--out')
  const out = i >= 0 ? (process.argv[i + 1] ?? '') : join(tmpdir(), 'qp-flow-preview')
  mkdirSync(out, { recursive: true })

  interface GalleryItem {
    title: string
    name: string
    periodLabel: string
    flow: ProfitFlow
    width: number
  }
  const gallery: GalleryItem[] = []
  const curated = ['600519', '000333', '300750', '601857', '601668', '000001', '601318']
  for (const code of curated) {
    for (const d of ['2025-12-31', '2026-09-30']) {
      try {
        const o = await getFinancialOverview(code, d)
        const flow = o.current?.flow
        if (o.current !== null && flow !== null) gallery.push({ title: `${code} ${d}`, name: o.name ?? code, periodLabel: o.current.label, flow, width: 1206 })
      } catch {
        // 该期无数据
      }
    }
  }
  const latest = pages.filter((r) => r.statDate === '2025-12-31')
  const revenueOf = (r: FlowRow): number => r.flow.nodes.find((n) => n.id === 'revenue')?.value ?? 0
  const opShare = (r: FlowRow): number => {
    const op = r.flow.nodes.find((n) => n.id === 'op')
    return op === undefined ? 1 : op.value / Math.max(revenueOf(r), 1e-9)
  }
  const pick = (label: string, rows: FlowRow[], n: number): void => {
    for (const r of rows.slice(0, n)) {
      const l = pickLayout(r.flow, 1206)
      const period = l === null ? '' : `${r.statDate} · ${l.fontSize}px${l.fits ? '' : ' (横向滚动)'}`
      gallery.push({ title: `${label} ${period}`, name: r.name, periodLabel: r.statDate, flow: r.flow, width: 1206 })
    }
  }
  pick('亏损截断', latest.filter((r) => r.flow.deficit).sort((a, b) => revenueOf(b) - revenueOf(a)), 2)
  pick('微利', latest.filter((r) => revenueOf(r) > 20 && opShare(r) < 0.015).sort((a, b) => revenueOf(b) - revenueOf(a)), 2)
  pick('收入来源为估算', pages.filter((r) => r.flow.source.kind === 'estimate' && r.statDate === '2026-09-30'), 2)
  pick('节点最多', [...pages].sort((a, b) => b.flow.nodes.length - a.flow.nodes.length), 1)
  pick('体量最小', [...pages].sort((a, b) => revenueOf(a) - revenueOf(b)), 1)
  for (const [name, flow] of synthetic.filter(([n]) => n.startsWith('流入项补足'))) gallery.push({ title: `合成 ${name}`, name: '样例公司', periodLabel: '2025年报', flow, width: 1206 })
  if (gallery[0] !== undefined) gallery.push({ ...gallery[0], title: `${gallery[0].title} (窄容器 760px → 横向滚动)`, width: 760 })
  if (gallery[0] !== undefined) gallery.push({ ...gallery[0], title: `${gallery[0].title} (窄容器 700px → 明细表)`, width: 700 })

  let css = ''
  try {
    const base = 'http://localhost:3000'
    // 先让 dev server 编译财报页 (工具类才会进样式表)
    await fetch(`${base}/financials`, { redirect: 'manual', signal: AbortSignal.timeout(180000) })
    const html = await (await fetch(`${base}/sign-in`, { signal: AbortSignal.timeout(60000) })).text()
    const hrefs = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]*>/g)]
      .map((m) => m[0].match(/href="([^"]+)"/))
      .map((m) => (m === null ? null : m[1] ?? null))
      .filter(isText)
    for (const href of hrefs) css += await (await fetch(new URL(href, base), { signal: AbortSignal.timeout(60000) })).text()
  } catch (e) {
    console.log(`SKIP  C (取不到 dev server 样式: ${e instanceof Error ? e.message : '未知错误'})`)
  }
  if (css !== '' && gallery.length > 0) {
    const page = (theme: string, body: string): string =>
      `<!doctype html><html lang="zh-CN"${theme === 'dark' ? ' data-theme="dark"' : ''}><head><meta charset="utf-8"><style>${css}</style></head><body><div class="qp-theme" style="min-height:100vh"><main class="mx-auto max-w-7xl px-4 py-6">${body}</main></div></body></html>`
    const cards = gallery.map((g) => {
      const markup = renderToStaticMarkup(createElement(ProfitFlowSankey, { flow: g.flow, periodLabel: g.periodLabel, name: g.name, width: g.width }))
      return `<section class="rounded-lg border border-border bg-card p-4 sm:p-5" style="margin-bottom:16px;break-inside:avoid"><p class="mb-3 text-xs text-muted-foreground">${g.title} · 容器 ${g.width}px</p>${markup}</section>`
    })
    // 汇总页 (全部样例) + 每张样例单页 (便于逐张截图)
    for (const theme of ['light', 'dark']) {
      writeFileSync(join(out, `${theme}.html`), page(theme, cards.join('\n')), 'utf8')
      gallery.forEach((g, k) => writeFileSync(join(out, `${theme}-${String(k + 1).padStart(2, '0')}.html`), page(theme, cards[k] ?? ''), 'utf8'))
    }
    const joined = cards.join('\n')
    console.log(`\n静态预览 ${gallery.length} 张 → ${join(out, 'light.html')} / dark.html (及逐张 light-NN.html / dark-NN.html)`)
    gallery.forEach((g, k) => console.log(`  ${String(k + 1).padStart(2, '0')} ${g.title}: ${g.flow.source.kind} · ${g.flow.columns} 列 ${g.flow.nodes.length} 节点${g.flow.deficit ? ' (亏损截断)' : ''}`))
    check('C1 静态渲染出图 (svg + 标签 + 命中区)', joined.includes('<svg') && joined.includes('data-flow-hit="node"') && !joined.includes('NaN'), `html ${(joined.length / 1024).toFixed(0)} KB`)
  }
}

console.log('\n==== 汇总 ====')
const failed = results.filter((r) => !r.ok)
console.log(`${results.length - failed.length}/${results.length} 项通过`)
if (failed.length > 0) {
  console.log('未通过:', failed.map((f) => f.label).join(' | '))
  process.exitCode = 1
}
await prisma.$disconnect()
