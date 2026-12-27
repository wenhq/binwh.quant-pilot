// 利润流向图 (模型层) 回归:
// A. 合成报表: 收入来源 / 毛利级 / 分红与利息拆分 / 特殊形态
// B. 真实数据: 抽样股票全部报告期逐节点守恒
// 运行: pnpm exec tsx --import ./scripts/tsx-server-only-hook.mts scripts/verify-profit-flow.mts [--stride 5]
import 'dotenv/config'
import { prisma } from '../lib/prisma.ts'
import { buildProfitFlow, type FlowNode, type ProfitFlow, type ProfitFlowInput } from '../lib/profit-flow.ts'

const results: { label: string; ok: boolean }[] = []
function check(label: string, ok: boolean, detail = ''): void {
  results.push({ label, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
}
const YI = 1e8
const TOL = 1e-7
type Rec = Record<string, number | null>
/** 亿元 → 元 */
const y = (o: Rec): Rec => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === null ? null : Math.round(v * 1e8)]))
const sum = (xs: number[]): number => xs.reduce((a, v) => a + v, 0)
const nodeOf = (f: ProfitFlow, id: string): FlowNode | undefined => f.nodes.find((n) => n.id === id)
const costLabels = (f: ProfitFlow): string[] => f.nodes.filter((n) => n.role === 'cost').map((n) => n.label)
const hasCost = (f: ProfitFlow, label: string): boolean => costLabels(f).includes(label)

/** 逐节点守恒 + 流带相邻: 起点只比流出, 终点只比流入 */
function flowProblem(f: ProfitFlow): string | null {
  const byId = new Map(f.nodes.map((n) => [n.id, n]))
  if (byId.size !== f.nodes.length) return '节点 id 重复'
  for (const lk of f.links) {
    const s = byId.get(lk.source)
    const t = byId.get(lk.target)
    if (s === undefined || t === undefined) return `悬空流带 ${lk.source}→${lk.target}`
    if (!(lk.value > 0)) return `非正流带 ${lk.source}→${lk.target}`
    // 流入项自下方汇入正上方的小计 (同列, 纵向)
    const vertical = s.column === t.column && s.role === 'inflow' && t.role === 'spine'
    // 主干 → 下一主干 的利润带要跨过中间的支出列
    const leap = s.role === 'spine' && t.role === 'spine' && t.column - s.column === 2
    // (上一小计独自盖不住本级支出时, 补足支出的流入项挂在上一小计下方、向右流进支出项, 同属相邻 — 流带不回流)
    if (t.column - s.column !== 1 && !vertical && !leap) return `流带不相邻 ${lk.source}→${lk.target}`
  }
  for (const n of f.nodes) {
    const inn = sum(f.links.filter((l) => l.target === n.id).map((l) => l.value))
    const out = sum(f.links.filter((l) => l.source === n.id).map((l) => l.value))
    const hasIn = f.links.some((l) => l.target === n.id)
    const hasOut = f.links.some((l) => l.source === n.id)
    if (hasIn && Math.abs(inn - n.value) > TOL) return `${n.id} 流入 ${inn} ≠ ${n.value}`
    if (hasOut && Math.abs(out - n.value) > TOL) return `${n.id} 流出 ${out} ≠ ${n.value}`
    // 收入来源与流入项是起点 (只有流出); 没有收入来源时营业总收入自身是起点; 支出项是终点 (只有流入)
    const origin = n.id === 'revenue' && f.source.kind === 'none'
    if (!hasIn && n.role !== 'source' && n.role !== 'inflow' && !origin) return `${n.id} 没有流入`
    // 支出项是终点 (只有流入)
    if (!hasOut && n.role !== 'spine' && n.role !== 'cost') return `${n.id} 没有流出`
    if (n.value <= 0) return `${n.id} 数值非正`
  }
  return null
}
const conservation = (f: ProfitFlow): string | null => {
  for (const n of f.nodes) {
    const inn = sum(f.links.filter((l) => l.target === n.id).map((l) => l.value))
    const out = sum(f.links.filter((l) => l.source === n.id).map((l) => l.value))
    if ((f.links.some((l) => l.target === n.id) && Math.abs(inn - n.value) > TOL) ||
        (f.links.some((l) => l.source === n.id) && Math.abs(out - n.value) > TOL)) return `${n.id}`
  }
  return null
}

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
const SEG = [
  { name: '甲产品', income: 55 * YI, tone: 0 },
  { name: '乙产品', income: 30 * YI, tone: 1 },
  { name: '丙产品', income: 10 * YI, tone: 2 },
]
const typical = mk({
  rev: { overall_income: 100, overall_costs: 78, operations_costs: 60, operations_taxes_and_surcharges: 5, sales_fee: 5, manage_fee: 5, rd_expense: 2, financial_expenses: 1 },
  inv: { other_income: 1, investment_income: 2, credit_impairment_income: -1, asset_impairment_income: -4 },
  profit: { profit_from_operations: 20, non_operating_profit: 1, non_operating_expenses: 1, profit_before_tax: 20, minus_income_tax_expenses: 5, net_profit: 15, np_atsopc: 14, minority_interest_income: 1 },
  cf: { cash_paid_of_distribution: 6 },
  extra: { segments: SEG, segmentBasis: '按产品', dividendPaid: { amount: 4 * YI, detail: '2024年度每10股派40元' }, dividendPlan: '每10股派45元' },
})
const sourcesOf = (f: ProfitFlow): FlowNode[] => f.nodes.filter((n) => n.role === 'source')
const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6

// ===== A. 合成报表 =====
{
  const f = buildProfitFlow(typical)
  const p = f === null ? '模型返回 null' : flowProblem(f)
  check('A1 典型企业: 成图, 逐节点守恒', p === null, p ?? `${f?.columns} 列 · ${f?.nodes.length} 节点`)
  if (f !== null) {
    const src = sourcesOf(f)
    check('A1a 收入来源在最左列, 合计 = 营业总收入, 带分类名', src.length === 4 && src.every((n) => n.column === 0) && near(sum(src.map((n) => n.value)), 100) && f.source.kind === 'segment' && f.source.basis === '按产品', `${src.map((n) => `${n.label} ${n.value.toFixed(2)}`).join(' / ')}`)
    check('A1b 营业总收入节点在来源右侧, 黑色收入节点', nodeOf(f, 'revenue')?.column === 1)
    check('A1c 毛利成级: 营业成本单列, 毛利 = 收入 − 营业成本', near(nodeOf(f, 'gross')?.value ?? 0, 40) && (nodeOf(f, 'gross')?.sub ?? '').includes('40.00') && f.links.some((l) => l.source === 'revenue' && l.target === 'gross' && l.kind === 'profit') && costLabels(f).includes('营业成本'))
    check('A1d 利润主干逐级递减到归母净利润', ['revenue', 'gross', 'op', 'np', 'parent'].every((id, i, ids) => i === 0 || (nodeOf(f, id)?.value ?? 0) < (nodeOf(f, ids[i - 1] ?? '')?.value ?? 0))), ['gross', 'op', 'np', 'parent'].map((id) => nodeOf(f, id)?.value.toFixed(1)).join(' → ')
    check('A1e 分红 / 利息拆开, 留存 = 归母 − 分红 − 利息', hasCost(f, '分红') && hasCost(f, '利息') && !hasCost(f, '分红及付息') && near(nodeOf(f, 'retained')?.value ?? -1, 8) && nodeOf(f, 'retained')?.column === f.columns - 1, `分红 ${(f.nodes.find((n) => n.label === '分红')?.value ?? 0).toFixed(0)} · 利息 ${(f.nodes.find((n) => n.label === '利息')?.value ?? 0).toFixed(0)} · 留存 ${nodeOf(f, 'retained')?.value.toFixed(0)}`)
    check('A1f 注释写明分红口径与本期分配方案', f.notes.some((n) => n.includes('除权除息日')) && f.notes.some((n) => n.includes('每10股派45元')))
  }
  const lump = buildProfitFlow({ ...typical, dividendPaid: null, dividendPlan: null })
  check('A2 无分红数据: 合并为「分红及付息」', lump !== null && hasCost(lump, '分红及付息') && !hasCost(lump, '利息'))
  const noPlan = buildProfitFlow({ ...typical, dividendPaid: { amount: 0, detail: '' } })
  check('A3 有分红数据但期内未实施分红: 只有「利息」', noPlan !== null && hasCost(noPlan, '利息') && !hasCost(noPlan, '分红') && near(sum(noPlan.links.filter((l) => l.target === 'retained').map((l) => l.value)), 8))
  const capped = buildProfitFlow({ ...typical, dividendPaid: { amount: 9 * YI, detail: '' } })
  check('A4 已实施分红大于分红付息现金: 分红按现金封顶并注释', capped !== null && near(sum(capped.links.filter((l) => l.target === 'retained').map((l) => l.value)), 8) && !hasCost(capped, '利息') && capped.notes.some((n) => n.includes('封顶')))
  const bigDiv = buildProfitFlow({ ...typical, cashflowFinancing: y({ cash_paid_of_distribution: 20 }) })
  check('A5 分红付息 ≥ 归母净利润: 不拆留存, 写注释', bigDiv !== null && nodeOf(bigDiv, 'retained') === undefined && bigDiv.notes.some((n) => n.includes('未拆分')))
  const est = buildProfitFlow(mk({ rev: { overall_income: 100, operations_costs: 60, overall_costs: 78 }, profit: { profit_from_operations: 22, net_profit: 20, np_atsopc: 20 }, extra: { segmentFallback: { label: '2025年报', basis: '按产品', revenue: 80 * YI, items: SEG } } }))
  check('A6 本期无主营构成: 按更早报告期折算并标注估算', est !== null && est.source.kind === 'estimate' && est.source.refLabel === '2025年报' && near(sum(sourcesOf(est).map((n) => n.value)), 100) && sourcesOf(est).every((n) => n.estimated === true) && est.notes.some((n) => n.includes('估算')))
  const over = buildProfitFlow(mk({ rev: { overall_income: 100, operations_costs: 60 }, profit: { profit_from_operations: 40, net_profit: 40, np_atsopc: 40 }, extra: { segments: [{ name: '甲', income: 70 * YI }, { name: '乙', income: 50 * YI }], segmentBasis: '按行业' } }))
  check('A7 来源合计超出营业总收入: 等比折算并注释', over !== null && near(sum(sourcesOf(over).map((n) => n.value)), 100) && over.notes.some((n) => n.includes('按比例折算')))
  const plain = buildProfitFlow(mk({ rev: { overall_income: 100, operations_costs: 60 }, profit: { profit_from_operations: 40, net_profit: 40, np_atsopc: 40 } }))
  check('A8 没有任何主营构成与分红: 不画来源, 无少数股东损益时合并终点', plain !== null && plain.source.kind === 'none' && plain.columns >= 4 && nodeOf(plain, 'revenue')?.column === 0 && nodeOf(plain, 'parent') === undefined && nodeOf(plain, 'np')?.sub?.includes('归母') === true && plain.tail.length === 0)
  const deficit = mk({
    rev: { overall_income: 100, overall_costs: 123, operations_costs: 105, sales_fee: 8, manage_fee: 6, rd_expense: 3, financial_expenses: 1 },
    inv: { investment_income: 3, other_income: 2 },
    profit: { profit_from_operations: -18, non_operating_profit: 4, non_operating_expenses: 1, profit_before_tax: -15, net_profit: -15, np_atsopc: -15 },
  })
  const d = buildProfitFlow(deficit)
  check('A9 亏损: 上一小计全部流向支出 + 亏损节点, 其后截断', d !== null && d.deficit && d.nodes.some((n) => n.kind === 'loss' && n.label === '亏损') && d.tail.some((t) => t.label === '净利润') && (conservation(d) ?? '') === '', d === null ? '' : `tail ${d.tail.map((t) => t.label).join('/')}`)
  const bank = buildProfitFlow(mk({
    org: '银行',
    fin: { interests_net_income: 600, commi_net_income: 150 },
    rev: { overall_income: 1000, overall_costs: 610, operations_taxes_and_surcharges: 10, business_and_manage_fee: 300, other_business_expense: 15 },
    inv: { investment_income: 150, credit_impairment_income: -285 },
    profit: { profit_from_operations: 390, profit_before_tax: 390, minus_income_tax_expenses: 90, net_profit: 300, np_atsopc: 300 },
    cf: { cash_paid_of_distribution: 100 },
    extra: { segments: SEG, dividendPaid: { amount: 50 * YI, detail: '' } },
  }))
  check('A10 银行: 收入来源取利润表科目, 不画毛利级与分红段', bank !== null && bank.source.kind === 'statement' && near(sum(sourcesOf(bank).map((n) => n.value)), 1000) && nodeOf(bank, 'gross') === undefined && nodeOf(bank, 'retained') === undefined && (conservation(bank) ?? '') === '', bank === null ? '' : sourcesOf(bank).map((n) => n.label).join('/'))
  const micro = mk({
    rev: { overall_income: 0.0103, operations_costs: 0.0012, operations_taxes_and_surcharges: 0.0003, sales_fee: 0.0004, manage_fee: 0.0055, rd_expense: 0.0008, financial_expenses: -0.0002 },
    inv: { other_income: 0.0015 },
    profit: { profit_from_operations: 0.004, non_operating_profit: 0.0004, non_operating_expenses: 0.0001, profit_before_tax: 0.0043, minus_income_tax_expenses: 0.0002, net_profit: 0.0041, np_atsopc: 0.0038, minority_interest_income: 0.0003 },
  })
  const m = buildProfitFlow(micro)
  check('A11 微小公司 (收入百万元级): 逐节点严格守恒', m !== null && conservation(m) === null, m === null ? '' : `小计 ${m.nodes.filter((n) => n.role === 'spine').length} 个 · <0.01 的节点 ${m.nodes.filter((n) => n.value < 0.005).length} 个`)
  check('A12 营业总收入缺失 → null', buildProfitFlow(mk({ rev: {} })) === null)
  const bucketed = buildProfitFlow(mk({
    rev: { overall_income: 100, operations_costs: 60, overall_costs: 78 },
    profit: { profit_from_operations: 22, net_profit: 20, np_atsopc: 20 },
    extra: {
      segmentBasis: '按产品',
      segments: [
        { name: '甲产品', income: 60 * YI, tone: 0 },
        { name: '乙产品', income: 25 * YI, tone: 1 },
        { name: '其他(补充)', income: 13 * YI, bucket: true },
        { name: '丙产品', income: 0.6 * YI, tone: 2 },
      ],
    },
  }))
  const bsrc = bucketed === null ? [] : sourcesOf(bucketed)
  check(
    'A13 主营构成里的「其他(补充)」归入「其他」桶: 不具名、不占色序, 守恒',
    bucketed !== null && !bsrc.some((n) => n.label === '其他(补充)') && near(sum(bsrc.map((n) => n.value)), 100) && near(bsrc.find((n) => n.label === '其他')?.value ?? 0, 15) && bsrc.filter((n) => n.label !== '其他').length === 2 && (conservation(bucketed) ?? '') === '',
    bsrc.map((n) => `${n.label} ${n.value.toFixed(2)}`).join(' / '),
  )
  const insurer = buildProfitFlow(mk({
    org: '保险',
    fin: { interests_net_income: 150, commi_net_income: 50, insurance_premiums_earned: 500 },
    rev: { overall_income: 1000, overall_costs: 700, operations_taxes_and_surcharges: 20, business_and_manage_fee: 120, other_business_income: 100, other_business_expense: 30 },
    inv: { investment_income: 200 },
    profit: { profit_from_operations: 300, profit_before_tax: 300, minus_income_tax_expenses: 60, net_profit: 240, np_atsopc: 240 },
  }))
  const isrc = insurer === null ? [] : sourcesOf(insurer)
  const iTones = isrc.filter((n) => n.tone !== null).map((n) => n.tone)
  check(
    'A14 保险: 五个具名收入来源不循环用色, 最小的一项并入「其他收入净额」',
    insurer !== null && isrc.length === 5 && iTones.length === 4 && new Set(iTones).size === 4 && isrc.some((n) => n.label === '其他收入净额' && (n.detail ?? '').includes('手续费净收入')) && near(sum(isrc.map((n) => n.value)), 1000),
    isrc.map((n) => `${n.label} ${n.value.toFixed(0)}#${n.tone ?? '-'}`).join(' / '),
  )

  // ---- 上一小计独自盖不住本级支出: 毛利 40, 本级支出 56, 流入 20 → 营业利润 4 ----
  const outOf = (f: ProfitFlow, id: string): ProfitFlow['links'] => f.links.filter((l) => l.source === id)
  const into = (f: ProfitFlow, id: string): ProfitFlow['links'] => f.links.filter((l) => l.target === id)
  const supp = buildProfitFlow(mk({
    rev: { overall_income: 100, operations_costs: 60, overall_costs: 116, sales_fee: 20, manage_fee: 22, rd_expense: 8, financial_expenses: 6 },
    inv: { other_income: 12, investment_income: 8 },
    profit: { profit_from_operations: 4, net_profit: 4, np_atsopc: 4 },
  }))
  const suppIn = supp === null ? [] : supp.nodes.filter((n) => n.role === 'inflow')
  const suppGross = supp === null ? undefined : nodeOf(supp, 'gross')?.column
  check(
    'A15 流入项补足支出: 流入项挂在上一小计下方、向右流进支出项, 不回流',
    supp !== null &&
      flowProblem(supp) === null &&
      suppIn.length === 2 &&
      suppGross !== undefined &&
      suppIn.every(
        (n) =>
          n.column === suppGross &&
          n.baseId === 'gross' &&
          outOf(supp, n.id).length > 0 &&
          outOf(supp, n.id).every((l) => {
            const t = nodeOf(supp, l.target)
            return t !== undefined && t.role === 'cost' && t.column === suppGross + 1
          }) &&
          (n.detail ?? '').includes('补足支出'),
      ) &&
      into(supp, 'op').every((l) => l.source === 'gross') &&
      near(sum(into(supp, 'op').map((l) => l.value)), 4),
    supp === null ? '' : `${suppIn.map((n) => `${n.label} ${n.value.toFixed(0)}@列${n.column}`).join(' / ')} · 毛利→营业利润 ${sum(into(supp, 'op').map((l) => l.value)).toFixed(0)}`,
  )
  // ---- 补足后有富余、又没有恰好对齐的累加点: 毛利 10, 本级支出 20, 流入 40 → 营业利润 30; 流入拆成 10 (补足支出) + 30 (汇入小计) ----
  const split = buildProfitFlow(mk({
    rev: { overall_income: 100, operations_costs: 90, overall_costs: 110, sales_fee: 20 },
    inv: { investment_income: 40 },
    profit: { profit_from_operations: 30, net_profit: 30, np_atsopc: 30 },
  }))
  const splitIn = split === null ? [] : split.nodes.filter((n) => n.role === 'inflow')
  const part = splitIn.find((n) => n.baseId === 'gross')
  const whole = splitIn.find((n) => n.baseId === 'op')
  check(
    'A16 补足支出的流入项有富余: 拆成「补足支出」与「汇入小计」两段, 守恒',
    split !== null &&
      flowProblem(split) === null &&
      splitIn.length === 2 &&
      part !== undefined &&
      whole !== undefined &&
      near(part.value, 10) &&
      near(whole.value, 30) &&
      part.column === (nodeOf(split, 'gross')?.column ?? -1) &&
      whole.column === (nodeOf(split, 'op')?.column ?? -2) &&
      outOf(split, part.id).every((l) => l.target.startsWith('c')) &&
      into(split, 'op').length === 1 &&
      into(split, 'op')[0]?.source === whole.id &&
      (part.detail ?? '').includes('补足支出') &&
      (whole.detail ?? '').includes('已用于补足支出'),
    split === null ? '' : splitIn.map((n) => `${n.label} ${n.value.toFixed(0)}@列${n.column}`).join(' / '),
  )
  // ---- 上一小计只差一点零头 (不足起画金额): 毛利 39.996, 本级支出 40, 流入 3 → 营业利润 2.996; 不动用流入项去补 ----
  const sliver = buildProfitFlow(mk({
    rev: { overall_income: 100, operations_costs: 60.004, overall_costs: 100.004, sales_fee: 40 },
    inv: { investment_income: 3 },
    profit: { profit_from_operations: 2.996, net_profit: 2.996, np_atsopc: 2.996 },
  }))
  const sliverIn = sliver === null ? [] : sliver.nodes.filter((n) => n.role === 'inflow')
  const sliverCost = sliver === null ? undefined : sliver.nodes.find((n) => n.role === 'cost' && n.label !== '营业成本')
  check(
    'A17 上一小计只差一点零头: 零头从支出与流入里各扣掉, 流入项照常汇入小计',
    sliver !== null &&
      flowProblem(sliver) === null &&
      sliverIn.length === 1 &&
      sliverIn.every((n) => n.baseId === 'op' && outOf(sliver, n.id).every((l) => l.target === 'op')) &&
      sliverCost !== undefined &&
      near(sum(into(sliver, sliverCost.id).map((l) => l.value)), 39.996),
    sliver === null ? '' : `营业成本外的支出 ${sliverCost === undefined ? '-' : sum(into(sliver, sliverCost.id).map((l) => l.value)).toFixed(3)} · ${sliverIn.map((n) => `${n.label} ${n.value.toFixed(3)}`).join(' / ')}`,
  )

  // ---- 财务费用为正: 普通支出, 不带「为负」说明; 为负: 转成流入项「财务费用净收益」并说明 ----
  const finPos = buildProfitFlow(mk({
    rev: { overall_income: 100, operations_costs: 60, overall_costs: 101, sales_fee: 20, manage_fee: 15, financial_expenses: 6 },
    inv: { investment_income: 21 },
    profit: { profit_from_operations: 20, net_profit: 20, np_atsopc: 20 },
  }))
  const finNeg = buildProfitFlow(mk({
    rev: { overall_income: 100, operations_costs: 60, overall_costs: 89, sales_fee: 20, manage_fee: 15, financial_expenses: -6 },
    inv: { investment_income: 9 },
    profit: { profit_from_operations: 20, net_profit: 20, np_atsopc: 20 },
  }))
  const finNodes = (f: ProfitFlow | null): FlowNode[] => (f === null ? [] : f.nodes.filter((n) => n.label === '财务费用' || n.label === '财务费用净收益'))
  const negativeNote = '报表财务费用为负'
  check(
    'A18 「财务费用为负」的说明只跟着为负的情形 (转成流入项) 走',
    finPos !== null &&
      finNeg !== null &&
      flowProblem(finPos) === null &&
      flowProblem(finNeg) === null &&
      finNodes(finPos).length === 1 &&
      finNodes(finPos)[0]?.role === 'cost' &&
      !(finNodes(finPos)[0]?.detail ?? '').includes(negativeNote) &&
      finNodes(finNeg).length === 1 &&
      finNodes(finNeg)[0]?.role === 'inflow' &&
      (finNodes(finNeg)[0]?.detail ?? '').includes(negativeNote),
    [...finNodes(finPos), ...finNodes(finNeg)].map((n) => `${n.label}:${n.role}:${n.detail === null ? '无说明' : n.detail.includes(negativeNote) ? '带说明' : '无说明'}`).join(' / '),
  )
}

// ===== B. 真实数据抽样 =====
{
  const i = process.argv.indexOf('--stride')
  const v = i >= 0 ? Number(process.argv[i + 1]) : NaN
  const stride = Number.isFinite(v) && v > 0 ? v : 5
  const stocks = await prisma.stock.findMany({ select: { code: true, name: true }, orderBy: { code: 'asc' } })
  const picked = stocks.filter((_, k) => k % stride === 0)
  const codes = picked.map((s) => s.code)
  const names = new Map(picked.map((s) => [s.code, s.name]))
  const rows = await prisma.stmtIncome.findMany({
    where: { symbol: { in: codes }, statDate: { gte: '2012-01-01' } },
    select: { symbol: true, statDate: true, meta: true, revenue: true, financialSpecial: true, investmentIncome: true, profit: true },
  })
  const cfRows = await prisma.stmtCashflow.findMany({
    where: { symbol: { in: codes }, statDate: { gte: '2025-01-01' } },
    select: { symbol: true, statDate: true, financing: true },
  })
  const cfMap = new Map(cfRows.map((r) => [`${r.symbol}@${r.statDate}`, r.financing]))
  let drawable = 0
  const bad = new Map<string, number>()
  const samples: string[] = []
  let worst = 0
  const gapOf = (f: ProfitFlow, id: string): number => {
    const nd = f.nodes.find((x) => x.id === id)
    if (nd === undefined) return 0
    const inn = sum(f.links.filter((l) => l.target === id).map((l) => l.value))
    const out = sum(f.links.filter((l) => l.source === id).map((l) => l.value))
    return Math.max(Math.abs(inn - nd.value), Math.abs(out - nd.value))
  }
  let withGross = 0
  let withRetained = 0
  let deficit = 0
  let backward = 0
  let supplemented = 0
  for (const r of rows) {
    const f = buildProfitFlow({
      statDate: r.statDate,
      meta: r.meta,
      revenue: r.revenue,
      financialSpecial: r.financialSpecial,
      investmentIncome: r.investmentIncome,
      profit: r.profit,
      cashflowFinancing: cfMap.get(`${r.symbol}@${r.statDate}`) ?? null,
    })
    if (f === null) continue
    drawable++
    if (f.nodes.some((n) => n.id === 'gross')) withGross++
    if (f.nodes.some((n) => n.id === 'retained')) withRetained++
    if (f.deficit) deficit++
    const colOf = (id: string): number => f.nodes.find((n) => n.id === id)?.column ?? 0
    if (f.links.some((l) => colOf(l.target) < colOf(l.source))) backward++
    if (f.nodes.some((n) => n.role === 'inflow' && f.links.some((l) => l.source === n.id && l.target.startsWith('c')))) supplemented++
    const p = conservation(f)
    if (p === null) continue
    worst = Math.max(worst, gapOf(f, p))
    bad.set(p, (bad.get(p) ?? 0) + 1)
    if (samples.length < 6) samples.push(`${names.get(r.symbol)} ${r.statDate} ${p} 偏差 ${(gapOf(f, p) * YI).toFixed(0)} 元`)
  }
  console.log(`\n真实数据: ${picked.length} 只 × 2012 起 → ${rows.length} 行, 可画 ${drawable}; 含毛利级 ${withGross} · 含分红付息段 ${withRetained} · 亏损截断 ${deficit} · 流入项补足支出 ${supplemented} · 回流 ${backward}`)
  check('B1 抽样至少 500 只且 5000 行可画', picked.length >= 500 && drawable >= 5000, `${picked.length} 只 · ${drawable} 行`)
  check('B2 可画比例 ≥ 99%', drawable / rows.length >= 0.99, `${((drawable / rows.length) * 100).toFixed(1)}%`)
  check('B3 可画行全部逐节点守恒', bad.size === 0, bad.size === 0 ? '' : `最大偏差 ${(worst * YI).toFixed(0)} 元; ${sum([...bad.values()])} 行: ${[...bad.entries()].slice(0, 5).map(([k, n]) => `${k}×${n}`).join(' · ')} | ${samples.join(' | ')}`)
  check('B4 毛利级与亏损截断两种形态都出现过', withGross > drawable * 0.5 && deficit > 0, `毛利级 ${((withGross / drawable) * 100).toFixed(0)}% · 亏损 ${deficit}`)
  check('B5 流带一律自左向右 (没有回流)', backward === 0, `${backward} 行`)
}

console.log('\n==== 汇总 ====')
const failed = results.filter((r) => !r.ok)
console.log(`${results.length - failed.length}/${results.length} 项通过`)
if (failed.length > 0) {
  console.log('未通过:', failed.map((f) => f.label).join(' | '))
  process.exitCode = 1
}
await prisma.$disconnect()
