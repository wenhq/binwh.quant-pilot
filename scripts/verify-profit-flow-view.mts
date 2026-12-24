// 利润流向图 (视图层) 回归 + 静态预览:
// A. 几何 (lib/profit-flow-layout.ts, 合成报表): 标签不碰撞/不越界, 主干流带水平, 流带不溢出节点
// B. 真实数据抽样: 全市场每 stride 只取 1 只 × 2012 年起全部报告期 × 多档宽度, 同上逐行校验, 统计「放得下」比例
// C. 静态渲染: 组件输出 HTML (浅/深色; 汇总页 + 逐张单页), 样式取 dev server 的编译产物, 供截图或栅格化目检
// 运行方式 (必须在项目根; C 需要 dev server 在 3000 端口):
//   pnpm exec tsx --import ./scripts/tsx-server-only-hook.mts scripts/verify-profit-flow-view.mts [--stride 30] [--out <dir>]
import 'dotenv/config'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { prisma } from '../lib/prisma.ts'
import { buildProfitFlow, type ProfitFlow, type ProfitFlowInput } from '../lib/profit-flow.ts'
import { flowMinWidth, labelBox, layoutProfitFlow, type FlowLayout } from '../lib/profit-flow-layout.ts'
import { ProfitFlowSankey } from '../components/profit-flow-sankey.tsx'

const results: { label: string; ok: boolean }[] = []
function check(label: string, ok: boolean, detail = ''): void {
  results.push({ label, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
}
const isText = (v: string | null | undefined): v is string => typeof v === 'string' && v !== ''

/** 与组件一致的选型: 第一个放得下的字号 */
const FONT_SIZES = [12, 11]
function pickLayout(flow: ProfitFlow, width: number): FlowLayout | null {
  for (const size of FONT_SIZES) {
    const l = layoutProfitFlow(flow, width, size)
    if (l.fits) return l
  }
  return null
}

/** 几何自检: 返回首个问题, null = 通过 */
function layoutProblem(flow: ProfitFlow, width: number, size: number): string | null {
  const l = layoutProfitFlow(flow, width, size)
  const byId = new Map(l.nodes.map((p) => [p.node.id, p]))
  const colX = new Map<number, number>()
  for (const p of l.nodes) colX.set(p.node.column, Math.min(colX.get(p.node.column) ?? Infinity, p.x))
  const cols = [...colX.keys()].sort((a, b) => a - b)
  for (const p of l.nodes) {
    const b = labelBox(p, size)
    if (p.x < 0 || b.x + b.w > l.width + 0.01) return `标签横向越界 ${p.node.id}`
    if (p.y < 0 || p.y + p.h > l.height + 0.01) return `节点纵向越界 ${p.node.id}`
    if (b.y < 0 || b.y + b.h > l.height + 0.01) return `标签纵向越界 ${p.node.id}`
    const at = cols.indexOf(p.node.column)
    const next = cols[at + 1]
    if (next !== undefined && b.x + b.w > (colX.get(next) ?? Infinity) - 4) return `标签压到下一列节点条 ${p.node.id}`
    // 金额标签有数: 不足 0.01 亿元写作 <0.01, 不出现 0.00
    if (p.text.endsWith(' 0.00')) return `标签金额为 0.00 ${p.node.id}`
    // 命中区: 罩住本节点整条标签, 且高度不小于一个字
    if (b.x < p.hit.x - 0.01 || b.x + b.w > p.hit.x + p.hit.w + 0.01) return `标签横向不在命中区内 ${p.node.id}`
    if (b.y < p.hit.y - 0.01 || b.y + b.h > p.hit.y + p.hit.h + 0.01) return `标签纵向不在命中区内 ${p.node.id}`
    if (p.hit.h < size - 0.01) return `命中区过矮 ${p.node.id}`
  }
  // 同列标签: 自上而下两两行距不小于一个字高; 相邻节点的命中区不重叠
  for (const c of cols) {
    const list = l.nodes.filter((p) => p.node.column === c).sort((a, b) => a.y - b.y)
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1]
      const cur = list[i]
      if (prev === undefined || cur === undefined) continue
      const pitch = cur.y + cur.h / 2 - (prev.y + prev.h / 2)
      if (pitch < size - 0.01) return `第 ${c} 列标签相撞 (行距 ${pitch.toFixed(1)})`
      if (prev.hit.y + prev.hit.h > cur.hit.y + 0.01) return `第 ${c} 列命中区重叠 ${prev.node.id}/${cur.node.id}`
    }
  }
  for (const lk of l.links) {
    const s = byId.get(lk.link.source)
    const t = byId.get(lk.link.target)
    if (s === undefined || t === undefined) return `悬空流带 ${lk.link.source}→${lk.link.target}`
    if (lk.sy0 < s.y - 0.01 || lk.sy1 > s.y + s.h + 0.01) return `流带溢出来源 ${s.node.id}→${t.node.id}`
    if (lk.ty0 < t.y - 0.01 || lk.ty1 > t.y + t.h + 0.01) return `流带溢出目标 ${s.node.id}→${t.node.id}`
    if (lk.x1 - lk.x0 < 20) return `流带行程过短 ${s.node.id}→${t.node.id}`
    if (s.node.role === 'trunk' && t.node.role === 'trunk' && Math.abs(lk.sy0 - lk.ty0) > 0.01)
      return `主干流带不水平 ${s.node.id}→${t.node.id}`
  }
  return null
}

// ===== A. 合成报表的几何 =====
{
  type Rec = Record<string, number | null>
  const y = (o: Rec): Rec => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === null ? null : Math.round(v * 1e8)]))
  const mk = (p: { statDate?: string; org?: string; rev?: Rec; fin?: Rec; inv?: Rec; profit?: Rec; cf?: Rec | null }): ProfitFlowInput => ({
    statDate: p.statDate ?? '2025-12-31',
    meta: { org_type: p.org ?? '通用' },
    revenue: y(p.rev ?? {}),
    financialSpecial: y(p.fin ?? {}),
    investmentIncome: y(p.inv ?? {}),
    profit: y(p.profit ?? {}),
    cashflowFinancing: p.cf === undefined || p.cf === null ? null : y(p.cf),
  })
  const typical = mk({
    rev: { overall_income: 100, overall_costs: 78, operations_costs: 60, operations_taxes_and_surcharges: 5, sales_fee: 5, manage_fee: 5, rd_expense: 2, financial_expenses: 1 },
    inv: { other_income: 1, investment_income: 2, credit_impairment_income: -1, asset_impairment_income: -4 },
    profit: { profit_from_operations: 20, non_operating_profit: 1, non_operating_expenses: 1, profit_before_tax: 20, minus_income_tax_expenses: 5, net_profit: 15, np_atsopc: 14, minority_interest_income: 1 },
    cf: { cash_paid_of_distribution: 6 },
  })
  const lowMargin = mk({
    rev: { overall_income: 100, operations_costs: 92, operations_taxes_and_surcharges: 1, sales_fee: 3, manage_fee: 2, rd_expense: 1, financial_expenses: 0.4 },
    profit: { profit_from_operations: 0.6, non_operating_profit: 0.2, non_operating_expenses: 0.1, profit_before_tax: 0.7, minus_income_tax_expenses: 0.1, net_profit: 0.6, np_atsopc: 0.5, minority_interest_income: 0.1 },
    cf: { cash_paid_of_distribution: 0.2 },
  })
  const deficit = mk({
    rev: { overall_income: 100, operations_costs: 105, sales_fee: 8, manage_fee: 6, rd_expense: 3, financial_expenses: 1 },
    inv: { investment_income: 3, other_income: 2 },
    profit: { profit_from_operations: -18, non_operating_profit: 4, non_operating_expenses: 1, profit_before_tax: -15, minus_income_tax_expenses: 0, net_profit: -15, np_atsopc: -15 },
  })
  const bank = mk({
    org: '银行',
    fin: { interests_net_income: 600, commi_net_income: 150 },
    rev: { overall_income: 1000, overall_costs: 610, operations_taxes_and_surcharges: 10, business_and_manage_fee: 300, other_business_expense: 15 },
    inv: { investment_income: 150, credit_impairment_income: -285 },
    profit: { profit_from_operations: 390, profit_before_tax: 390, minus_income_tax_expenses: 90, net_profit: 300, np_atsopc: 300 },
  })
  const insurer = mk({
    org: '保险',
    fin: { insurance_premiums_earned: 800, commi_net_income: 60, interests_net_income: 40 },
    rev: { overall_income: 1000 },
    inv: { investment_income: 200, asset_impairment_income: -50 },
    profit: { profit_from_operations: 100, profit_before_tax: 100, minus_income_tax_expenses: 25, net_profit: 75, np_atsopc: 75 },
  })
  const manySmall = mk({
    rev: { overall_income: 100, overall_costs: 70, operations_costs: 55, operations_taxes_and_surcharges: 0.9, sales_fee: 1.1, manage_fee: 1.2, rd_expense: 0.8, financial_expenses: 0.7 },
    inv: { other_income: 0.9, investment_income: 1.1, fv_chg_income: 0.3, net_exposure_income: 0.2, credit_impairment_income: -0.6, asset_impairment_income: -0.7, asset_disposal_income: 0.1 },
    profit: { profit_from_operations: 33, non_operating_profit: 0.5, non_operating_expenses: 0.4, profit_before_tax: 33.1, minus_income_tax_expenses: 0.7, net_profit: 32.4, np_atsopc: 30, minority_interest_income: 2.4 },
    cf: { cash_paid_of_distribution: 12 },
  })
  // 小公司 (定标很大): 低于具名门槛的科目并入「其他」成项, 小计的流入合计与小计严格相等
  const tinyItems = mk({
    rev: { overall_income: 0.5, operations_costs: 0.3, sales_fee: 0.004, manage_fee: 0.004, rd_expense: 0.004 },
    profit: { profit_from_operations: 0.192, non_operating_profit: 0.003, non_operating_expenses: 0.003, profit_before_tax: 0.194, minus_income_tax_expenses: 0.004, net_profit: 0.192, np_atsopc: 0.192 },
  })
  // 微小公司 (收入百万元级, 定标极大): 配平精度随收入收紧, 零头照样并进「其他」成项; 不足 0.01 亿元的标签写作 <0.01
  const micro = mk({
    rev: {
      overall_income: 0.0103,
      operations_costs: 0.0012,
      operations_taxes_and_surcharges: 0.0003,
      sales_fee: 0.0004,
      manage_fee: 0.0055,
      rd_expense: 0.0008,
      financial_expenses: -0.0002,
    },
    inv: { other_income: 0.0015 },
    profit: {
      profit_from_operations: 0.004,
      non_operating_profit: 0.0004,
      non_operating_expenses: 0.0001,
      profit_before_tax: 0.0043,
      minus_income_tax_expenses: 0.0002,
      net_profit: 0.0041,
      np_atsopc: 0.0038,
      minority_interest_income: 0.0003,
    },
  })
  const cases: [string, ProfitFlowInput][] = [
    ['典型 (含分红段)', typical],
    ['微利 (细条)', lowMargin],
    ['亏损截断', deficit],
    ['银行', bank],
    ['保险', insurer],
    ['小项众多', manySmall],
    ['微小科目并入其他 (小公司)', tinyItems],
    ['微小公司 (<0.01 标签)', micro],
  ]
  for (const [name, input] of cases) {
    const flow = buildProfitFlow(input)
    if (flow === null) {
      check(`A ${name}: 成图`, false, '模型返回 null')
      continue
    }
    const l = pickLayout(flow, 1206)
    const problem = l === null ? '放不下' : layoutProblem(flow, 1206, l.fontSize)
    check(
      `A ${name}: 1206px 放得下且几何无误`,
      l !== null && problem === null,
      l === null ? '' : `${flow.columns} 列 · ${flow.nodes.length} 节点 · 字号 ${l.fontSize} · 内容宽 ${l.width.toFixed(0)} · 高 ${l.height.toFixed(0)} · 列 x ${[...new Set(l.nodes.map((p) => p.x))].map((x) => x.toFixed(0)).join('/')}${problem ? ` · ${problem}` : ''}`,
    )
  }
  // 主干: 小计 → 小计 的流带两端同高 (水平), 且逐段下移量 = 汇入下一小计的下方流入
  const t = buildProfitFlow(typical)
  if (t !== null) {
    const l = pickLayout(t, 1206)
    const byId = new Map(l === null ? [] : l.nodes.map((p) => [p.node.id, p]))
    const bands = l === null ? [] : l.links.filter((lk) => lk.link.source === 'revenue' || byId.get(lk.link.source)?.node.role === 'trunk').filter((lk) => byId.get(lk.link.target)?.node.role === 'trunk')
    const steps = bands.map((lk) => (byId.get(lk.link.target)?.y ?? 0) + (byId.get(lk.link.target)?.h ?? 0) - ((byId.get(lk.link.source)?.y ?? 0) + (byId.get(lk.link.source)?.h ?? 0)))
    check(
      'A1 主干流带条条水平, 并逐段下移 (下移量 ≥ 0)',
      bands.length >= 4 && bands.every((lk) => Math.abs(lk.sy0 - lk.ty0) < 0.01) && steps.every((d) => d >= -0.01),
      `主干带 ${bands.length} 条 · 各段下移 ${steps.map((d) => d.toFixed(1)).join('/')}`,
    )
    check('A2 最宽容器下六列仍为 12px 字号', l !== null && l.fontSize === 12)
    const natural = (size: number): number => flowMinWidth(t, size)
    const mid = pickLayout(t, natural(12) - 1)
    const narrow = pickLayout(t, natural(11) - 1)
    check(
      'A3 变窄依次降字号 / 退化为明细表',
      mid !== null && mid.fontSize === 11 && narrow === null && natural(12) <= 1206 && natural(11) < natural(12),
      `12px 至少需 ${natural(12).toFixed(0)}px · 11px 至少需 ${natural(11).toFixed(0)}px · 再窄 1px 实测 ${mid === null ? '明细表' : `${mid.fontSize}px`} / ${narrow === null ? '明细表' : `${narrow.fontSize}px`}`,
    )
    const slim = buildProfitFlow(
      mk({ rev: { overall_income: 10 }, profit: { profit_from_operations: 10, profit_before_tax: 10, net_profit: 10, np_atsopc: 10 } }),
    )
    check('A4 没有任何成本费用时也能排 (四段等粗主干)', slim !== null && slim.columns === 4 && layoutProblem(slim, 600, 12) === null)
  }
  // 微小公司: 各小计进出严格配平 (省略的零头不超过 收入/400, 即图上 1px); 不足 0.01 亿元的节点标签写作 <0.01
  {
    const flow = buildProfitFlow(micro)
    const l = flow === null ? null : pickLayout(flow, 1206)
    const trunks = flow === null ? [] : flow.nodes.filter((n) => n.role === 'trunk')
    // 起点没有流入、终点没有流出 (那一侧不比)
    const gap = (n: ProfitFlow['nodes'][number], dir: 'source' | 'target'): number => {
      const ls = flow === null ? [] : flow.links.filter((lk) => lk[dir] === n.id)
      return ls.length === 0 ? 0 : Math.abs(ls.reduce((a, lk) => a + lk.value, 0) - n.value)
    }
    const worst = trunks.reduce((w, n) => Math.max(w, gap(n, 'target'), gap(n, 'source')), 0)
    const tiny = flow === null ? [] : flow.nodes.filter((n) => n.value < 0.005)
    check(
      'A5 微小公司: 小计进出严格配平, 零头并入「其他」成项',
      flow !== null && l !== null && trunks.length >= 4 && worst <= 1e-9 && tiny.length > 0,
      flow === null || l === null ? '未成图' : `${trunks.length} 个小计 · 最大进出差 ${worst.toExponential(1)} · <0.01 的节点 ${tiny.length} 个 (${tiny.map((n) => n.label).join('、')})`,
    )
    check(
      'A6 不足 0.01 亿元的节点标签写作 <0.01',
      l !== null && l.nodes.filter((p) => p.node.value < 0.005).every((p) => p.text.endsWith(' <0.01')),
      l === null ? '' : l.nodes.map((p) => p.text).join(' | '),
    )
  }
}

// ===== B. 真实数据抽样 =====
interface FlowRow {
  code: string
  name: string
  statDate: string
  flow: ProfitFlow
}
const flows: FlowRow[] = []
{
  const i = process.argv.indexOf('--stride')
  const v = i >= 0 ? Number(process.argv[i + 1]) : NaN
  const stride = Number.isFinite(v) && v > 0 ? v : 30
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
  let drawable = 0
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
    if (flow === null) continue
    drawable++
    flows.push({ code: r.symbol, name: names.get(r.symbol) ?? '', statDate: r.statDate, flow })
  }
  console.log(`\n真实数据: ${picked.length} 只 × 2012 起 → ${rows.length} 行, 可画 ${drawable} (耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s)`)

  const widths = [1206, 1100, 960, 820, 700]
  let totalProblems = 0
  const report: string[] = []
  for (const w of widths) {
    let fits = 0
    let fallback = 0
    let at12 = 0
    let problems = 0
    const samples: string[] = []
    for (const f of flows) {
      const l = pickLayout(f.flow, w)
      if (l === null) {
        fallback++
        continue
      }
      fits++
      if (l.fontSize === 12) at12++
      const problem = layoutProblem(f.flow, w, l.fontSize)
      if (problem !== null) {
        problems++
        totalProblems++
        if (samples.length < 5) samples.push(`${f.code}@${f.statDate} ${problem}`)
      }
    }
    report.push(`${w}px: 放得下 ${((fits / flows.length) * 100).toFixed(1)}% (12px ${((at12 / Math.max(fits, 1)) * 100).toFixed(0)}%) · 明细表 ${fallback}`)
    if (samples.length > 0) console.log(`  ${w}px 问题样例: ${samples.join(' | ')}`)
  }
  for (const line of report) console.log(`  ${line}`)
  check('B1 抽样至少 100 只且 2000 行可画', picked.length >= 100 && flows.length >= 2000, `${picked.length} 只 · ${flows.length} 行`)
  check('B2 页面内容宽 (1206px) 下放得下的比例 ≥ 99%', (() => { const n = flows.filter((f) => pickLayout(f.flow, 1206) !== null).length; return n / flows.length >= 0.99 })())
  check('B3 全部宽度下几何零问题', totalProblems === 0, `${totalProblems} 处`)

  // 省略的零头 (不超过 营业总收入/400, 即图上 1px) 使小计的流入合计略大于小计条高 → 版式把它压进条内。统计最大压入量 (px)
  let squeeze = 0
  let squeezeAt = ''
  let squeezeRows = 0
  for (const f of flows) {
    const l = pickLayout(f.flow, 1206)
    if (l === null) continue
    let worst = 0
    for (const p of l.nodes) {
      if (p.node.role !== 'trunk') continue
      const inn = l.links.filter((lk) => lk.link.target === p.node.id).reduce((a, lk) => a + lk.link.value, 0)
      worst = Math.max(worst, (inn - p.node.value) * l.scale)
    }
    if (worst > 1) squeezeRows++
    if (worst > squeeze) {
      squeeze = worst
      squeezeAt = `${f.code} ${f.name}@${f.statDate}`
    }
  }
  check('B4 流带压入小计条的量 ≤ 1.5px (肉眼不可辨)', squeeze <= 1.5, `最大 ${squeeze.toFixed(2)}px (${squeezeAt || '无'}) · >1px 的 ${squeezeRows} 行`);
}

// ===== C. 静态渲染 (供截图目检) =====
{
  const i = process.argv.indexOf('--out')
  const out = i >= 0 ? (process.argv[i + 1] ?? '') : join(tmpdir(), 'qp-flow-preview')
  mkdirSync(out, { recursive: true })

  // 样例: 知名公司 (直接取, 不依赖抽样) + 抽样里的极端形态
  const curated = ['600519', '000333', '300750', '601857', '601668', '000001', '601318']
  const gallery: { title: string; flow: ProfitFlow; width: number }[] = []
  {
    const rows = await prisma.stmtIncome.findMany({
      where: { symbol: { in: curated }, statDate: { in: ['2025-12-31', '2026-09-30'] } },
      select: { symbol: true, statDate: true, meta: true, revenue: true, financialSpecial: true, investmentIncome: true, profit: true },
    })
    const cfRows = await prisma.stmtCashflow.findMany({
      where: { symbol: { in: curated }, statDate: { in: ['2025-12-31', '2026-09-30'] } },
      select: { symbol: true, statDate: true, financing: true },
    })
    const cfMap = new Map(cfRows.map((r) => [`${r.symbol}@${r.statDate}`, r.financing]))
    for (const code of curated) {
      for (const d of ['2026-09-30', '2025-12-31']) {
        const r = rows.find((x) => x.symbol === code && x.statDate === d)
        if (r === undefined) continue
        const flow = buildProfitFlow({
          statDate: r.statDate,
          meta: r.meta,
          revenue: r.revenue,
          financialSpecial: r.financialSpecial,
          investmentIncome: r.investmentIncome,
          profit: r.profit,
          cashflowFinancing: cfMap.get(`${code}@${d}`) ?? null,
        })
        if (flow !== null) gallery.push({ title: `${code} ${d}`, flow, width: 1206 })
      }
    }
  }
  const latest = flows.filter((f) => f.statDate === '2025-12-31')
  const byRevenue = (f: FlowRow): number => f.flow.nodes.find((n) => n.id === 'revenue')?.value ?? 0
  const deficits = latest.filter((f) => f.flow.deficit).sort((a, b) => byRevenue(b) - byRevenue(a)).slice(0, 2)
  for (const f of deficits) gallery.push({ title: `${f.code} ${f.name} ${f.statDate} (亏损截断)`, flow: f.flow, width: 1206 })
  const thin = latest
    .filter((f) => {
      const r = byRevenue(f)
      const op = f.flow.nodes.find((n) => n.id === 'op')
      return r > 20 && op !== undefined && op.value / r < 0.015
    })
    .sort((a, b) => byRevenue(b) - byRevenue(a))
    .slice(0, 2)
  for (const f of thin) gallery.push({ title: `${f.code} ${f.name} ${f.statDate} (微利)`, flow: f.flow, width: 1206 })
  const mostNodes = flows.reduce<FlowRow | null>((best, f) => (best === null || f.flow.nodes.length > best.flow.nodes.length ? f : best), null)
  if (mostNodes !== null) gallery.push({ title: `${mostNodes.code} ${mostNodes.name} ${mostNodes.statDate} (节点最多 ${mostNodes.flow.nodes.length})`, flow: mostNodes.flow, width: 1206 })
  // 体量最小 (标签出现 <0.01, 定标极大): 抽样里营业收入最小的一行
  const smallest = flows.reduce<FlowRow | null>((best, f) => (best === null || byRevenue(f) < byRevenue(best) ? f : best), null)
  if (smallest !== null) gallery.push({ title: `${smallest.code} ${smallest.name} ${smallest.statDate} (体量最小)`, flow: smallest.flow, width: 1206 })
  if (gallery[0] !== undefined) gallery.push({ title: `${gallery[0].title} (窄容器 760px → 明细表)`, flow: gallery[0].flow, width: 760 })

  let css = ''
  try {
    const base = 'http://localhost:3000'
    // 先让 dev server 编译财报页 (工具类才会进样式表)
    await fetch(`${base}/financials`, { redirect: 'manual', signal: AbortSignal.timeout(180000) })
    const html = await (await fetch(`${base}/sign-in`, { signal: AbortSignal.timeout(60000) })).text()
    const hrefs = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]*>/g)]
      .map((m) => m[0].match(/href="([^"]+)"/))
      .map((m) => (m === null ? null : (m[1] ?? null)))
      .filter(isText)
    for (const href of hrefs) css += await (await fetch(new URL(href, base), { signal: AbortSignal.timeout(60000) })).text()
  } catch (e) {
    console.log(`SKIP  C (取不到 dev server 样式: ${e instanceof Error ? e.message : '未知错误'})`)
  }
  if (css !== '' && gallery.length > 0) {
    const page = (theme: string, body: string): string =>
      `<!doctype html><html lang="zh-CN"${theme === 'dark' ? ' data-theme="dark"' : ''}><head><meta charset="utf-8"><style>${css}</style></head><body><div class="qp-theme" style="min-height:100vh"><main class="mx-auto max-w-7xl px-4 py-6">${body}</main></div></body></html>`
    const cards = gallery.map((g) => {
      const markup = renderToStaticMarkup(createElement(ProfitFlowSankey, { flow: g.flow, periodLabel: g.title, width: g.width }))
      return `<section class="rounded-lg border border-border bg-card p-4 sm:p-5" style="margin-bottom:16px;break-inside:avoid;break-after:page"><h3 class="mb-3 text-sm font-semibold">利润流向 · ${g.title} · 容器 ${g.width}px</h3>${markup}</section>`
    })
    // 汇总页 (全部样例) + 每张样例单页 (便于无头浏览器逐张截图)
    for (const theme of ['light', 'dark']) {
      writeFileSync(join(out, `${theme}.html`), page(theme, cards.join('\n')), 'utf8')
      gallery.forEach((g, i) => writeFileSync(join(out, `${theme}-${String(i + 1).padStart(2, '0')}.html`), page(theme, cards[i] ?? ''), 'utf8'))
    }
    const joined = cards.join('\n')
    console.log(`\n静态预览 ${gallery.length} 张 → ${join(out, 'light.html')} / dark.html (及逐张 light-NN.html / dark-NN.html)`)
    for (const g of gallery) console.log(`  · ${g.title}: ${g.flow.columns} 列 ${g.flow.nodes.length} 节点${g.flow.deficit ? ' (亏损截断)' : ''}`)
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
