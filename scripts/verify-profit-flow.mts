// 利润流向图模型回归 (lib/profit-flow.ts):
// A. 纯函数: 典型拆解 / 节点守恒 / 小计缺失截断 / 亏损 / 负费用 / 减值归类 / 金融企业 / 随机一致性
// B. 真实数据: 抽样全市场 (每 stride 只取 1 只) × 2012 年起全部报告期, 逐行校验守恒并统计「其他」桶大小
// 运行方式 (必须在项目根):
//   pnpm exec tsx --import ./scripts/tsx-server-only-hook.mts scripts/verify-profit-flow.mts [--stride 30] [--gallery <out.json>]
import 'dotenv/config'
import { writeFileSync } from 'node:fs'
import { prisma } from '../lib/prisma.ts'
import { buildProfitFlow, fmtFlowAmount, type ProfitFlow, type ProfitFlowInput } from '../lib/profit-flow.ts'

const results: { label: string; ok: boolean }[] = []
function check(label: string, ok: boolean, detail = ''): void {
  results.push({ label, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
}

const YI = 1e8
/** 亿元 → 元 (库内单位), 造测试数据用 */
const yuan = (v: number | null): number | null => (v === null ? null : Math.round(v * YI))
/** 与模型一致的配平精度 (亿元): 省略的零头合计不超过 min(50 万元, 营业总收入/400) */
const floorOf = (f: ProfitFlow): number => {
  const root = f.nodes.find((n) => n.role === 'trunk')
  return Math.min(0.005, (root === undefined ? 0 : root.value) / 400) + 1e-9
}

/**
 * 节点守恒: 流入=流出=节点金额; 返回首个问题, null = 通过。
 * 进出与节点金额的差只允许在配平精度以内 (模型省略不画的零头); 最左端的主干是源头, 没有流入。
 */
function flowProblem(f: ProfitFlow): string | null {
  const dropped = floorOf(f)
  const byId = new Map<string, (typeof f.nodes)[number]>()
  for (const n of f.nodes) {
    if (byId.has(n.id)) return `节点 id 重复 ${n.id}`
    byId.set(n.id, n)
    if (!(n.value > 0)) return `节点 ${n.id} 金额非正 ${n.value}`
  }
  const inn = new Map<string, number>()
  const out = new Map<string, number>()
  for (const l of f.links) {
    const s = byId.get(l.source)
    const t = byId.get(l.target)
    if (s === undefined || t === undefined) return `悬空流带 ${l.source}→${l.target}`
    if (t.column !== s.column + 1) return `流带不相邻 ${l.source}(${s.column})→${l.target}(${t.column})`
    if (s.role === 'above' || t.role === 'below') return `流带方向异常 ${s.role}→${t.role}`
    if (!(l.value > 0)) return `流带金额非正 ${l.source}→${l.target}`
    inn.set(l.target, (inn.get(l.target) ?? 0) + l.value)
    out.set(l.source, (out.get(l.source) ?? 0) + l.value)
  }
  for (const n of f.nodes) {
    const i = inn.get(n.id) ?? 0
    const o = out.get(n.id) ?? 0
    if (n.role === 'above' && Math.abs(i - n.value) > dropped) return `支出项 ${n.id} 进 ${i} 出 ${o} 值 ${n.value}`
    if (n.role === 'below' && Math.abs(o - n.value) > dropped) return `流入项 ${n.id} 进 ${i} 出 ${o} 值 ${n.value}`
    if (n.role === 'trunk') {
      if (n.column > 0 && Math.abs(i - n.value) > dropped) return `小计 ${n.id} 进 ${i} 值 ${n.value}`
      if (o > 1e-6 && Math.abs(o - n.value) > dropped) return `小计 ${n.id} 出 ${o} 值 ${n.value}`
    }
  }
  return null
}

const nodeOf = (f: ProfitFlow, id: string) => f.nodes.find((n) => n.id === id)
const labelsAbove = (f: ProfitFlow, col: number) =>
  f.nodes.filter((n) => n.role === 'above' && n.column === col).sort((a, b) => a.seq - b.seq).map((n) => `${n.label} ${n.value}`)
const labelsBelow = (f: ProfitFlow, col: number) =>
  f.nodes.filter((n) => n.role === 'below' && n.column === col).sort((a, b) => a.seq - b.seq).map((n) => `${n.label} ${n.value}`)
const hasNode = (f: ProfitFlow, role: 'above' | 'below', label: string, value: number): boolean =>
  f.nodes.some((n) => n.role === role && n.label === label && Math.abs(n.value - value) < 1e-9)

/** 通用企业样本 (亿元): 营业总收入 100 → 营业利润 25 → 利润总额 24 → 净利润 18 → 归母 15 → 分红 6 / 留存 9 */
function genericSample(statDate = '2025-12-31'): ProfitFlowInput {
  return {
    statDate,
    meta: { org_type: '通用' },
    revenue: {
      overall_income: yuan(100),
      overall_costs: yuan(78),
      operations_costs: yuan(60),
      operations_taxes_and_surcharges: yuan(5),
      sales_fee: yuan(5),
      manage_fee: yuan(5),
      rd_expense: yuan(2),
      financial_expenses: yuan(1),
    },
    financialSpecial: {},
    investmentIncome: { other_income: yuan(1), investment_income: yuan(2) },
    profit: {
      profit_from_operations: yuan(25),
      non_operating_profit: yuan(1),
      non_operating_expenses: yuan(2),
      profit_before_tax: yuan(24),
      minus_income_tax_expenses: yuan(6),
      net_profit: yuan(18),
      np_atsopc: yuan(15),
      minority_interest_income: yuan(3),
    },
    cashflowFinancing: { cash_paid_of_distribution: yuan(6) },
  }
}

/** 把样本的营业利润改成 op, 其后小计同步顺延 (营业外 +1 −2, 所得税 6, 少数股东 3, 分红 6) */
function withOp(s: ProfitFlowInput, op: number): ProfitFlowInput {
  const profit: Record<string, number | null> = { ...(isRec(s.profit) ? s.profit : {}) }
  profit.profit_from_operations = yuan(op)
  profit.profit_before_tax = yuan(op - 1)
  profit.net_profit = yuan(op - 7)
  profit.np_atsopc = yuan(op - 10)
  return { ...s, profit }
}
function isRec(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
/** 改写样本的利润表科目 (亿元) */
function withProfit(s: ProfitFlowInput, patch: Record<string, number | null>): ProfitFlowInput {
  return { ...s, profit: { ...(isRec(s.profit) ? s.profit : {}), ...Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, yuan(v)])) } }
}
/** 改写样本的资产负债表外科目 (亿元) */
function withSection<K extends 'revenue' | 'investmentIncome'>(s: ProfitFlowInput, key: K, patch: Record<string, number | null>): ProfitFlowInput {
  const cur = s[key]
  return { ...s, [key]: { ...(isRec(cur) ? cur : {}), ...Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, yuan(v)])) } }
}

// ===== A. 纯函数 =====
{
  const f = buildProfitFlow(genericSample())
  check('A1 典型通用企业可画, 6 列无截断', f !== null && f.columns === 6 && f.tail.length === 0 && !f.deficit)
  if (f !== null) {
    check('A1a 节点守恒', flowProblem(f) === null, flowProblem(f) ?? '')
    check(
      'A1b 成本项按报表顺序挂在营业利润上方',
      labelsAbove(f, 1).join(' | ') === '营业成本 60 | 税金及附加 5 | 销售费用 5 | 管理费用 5 | 研发费用 2 | 财务费用 1',
      labelsAbove(f, 1).join(' | '),
    )
    check('A1c 流入项挂在营业总收入下方', labelsBelow(f, 0).join(' | ') === '其他收益 1 | 投资收益 2', labelsBelow(f, 0).join(' | '))
    check(
      'A1d 各段支出/流入与分红段',
      labelsAbove(f, 2).join() === '营业外支出 2' &&
        labelsBelow(f, 1).join() === '营业外收入 1' &&
        labelsAbove(f, 3).join() === '所得税费用 6' &&
        labelsAbove(f, 4).join() === '少数股东损益 3' &&
        labelsAbove(f, 5).join() === '分红及付息 6' &&
        nodeOf(f, 'retained')?.value === 9,
    )
    check('A1e 小计取报表原值', nodeOf(f, 'op')?.value === 25 && nodeOf(f, 'parent')?.value === 15)
    check(
      'A1f 占比基数: 成本项→营业总收入, 流入项→营业利润',
      f.nodes.find((n) => n.label === '营业成本')?.baseId === 'revenue' && f.nodes.find((n) => n.label === '其他收益')?.baseId === 'op',
    )
    check(
      'A1g 主干流带: 收入→营业利润、营业利润→利润总额 均存在且为利润着色',
      f.links.filter((l) => l.target === 'op' && l.source === 'revenue').length === 1 && !f.links.some((l) => l.kind === 'loss'),
    )
  }

  // 缺小计 → 截断, 其后小计进 tail (null 原样保留)
  const f2 = buildProfitFlow(withProfit(genericSample(), { profit_before_tax: null }))
  check(
    'A2 利润总额缺失 → 截断且 tail 保留 null',
    f2 !== null && f2.tail.length === 3 && f2.tail[0].label === '利润总额' && f2.tail[0].value === null && f2.tail[1].value === 18,
    f2 === null ? 'null' : JSON.stringify(f2.tail),
  )
  const onlyRev = genericSample()
  onlyRev.profit = {}
  check('A2b 只有营业总收入 → 无可画 (null)', buildProfitFlow(onlyRev) === null)

  // 亏损: 成本超过收入, 缺口进「亏损」节点
  const loss = genericSample()
  loss.revenue = { overall_income: yuan(100), overall_costs: yuan(110), operations_costs: yuan(110) }
  loss.investmentIncome = {}
  loss.profit = {
    profit_from_operations: yuan(-10),
    non_operating_expenses: yuan(2),
    profit_before_tax: yuan(-12),
    net_profit: yuan(-12),
    np_atsopc: yuan(-12),
  }
  const f3 = buildProfitFlow(loss)
  const lossNode = f3 === null ? undefined : f3.nodes.find((n) => n.kind === 'loss')
  check(
    'A3 亏损: 上一小计全部流向支出 + 亏损缺口 10',
    f3 !== null && f3.deficit && lossNode?.value === 10 && lossNode?.role === 'below' && lossNode?.column === 0 && flowProblem(f3) === null,
    f3 === null ? 'null' : (flowProblem(f3) ?? `${labelsBelow(f3, 0).join()} tail=${JSON.stringify(f3.tail)}`),
  )
  check(
    'A3a 亏损后截断: tail 自营业利润起, 亏损流带着 loss 色',
    f3 !== null && f3.tail.length === 4 && f3.tail[0].value === -10 && f3.tail[3].label === '归母净利润' && !f3.nodes.some((n) => n.id === 'op') &&
      f3.links.some((l) => l.kind === 'loss' && l.target.startsWith('a1:')),
  )
  // 营业利润为正、利润总额为负: 缺口出现在第二段 (利润总额 −14 = 25 − 40 + 1)
  const loss2 = withProfit(genericSample(), { non_operating_expenses: 40, profit_before_tax: -14, minus_income_tax_expenses: 0, net_profit: -14, np_atsopc: -14 })
  const f3b = buildProfitFlow(loss2)
  check(
    'A3b 营业外支出过大 → 利润总额为负, 缺口 14 由亏损节点补足后截断',
    f3b !== null && f3b.deficit && f3b.nodes.find((n) => n.kind === 'loss')?.value === 14 && f3b.tail[0].label === '利润总额' && f3b.tail[0].value === -14 && flowProblem(f3b) === null,
    f3b === null ? 'null' : (flowProblem(f3b) ?? `${labelsAbove(f3b, 2).join()} / ${labelsBelow(f3b, 1).join()}`),
  )

  // 负财务费用 = 增项 (样本同时去掉其他增项: 营业利润 28 = 100 − 72)
  const noGains = withSection(genericSample(), 'investmentIncome', { other_income: null, investment_income: null })
  const f4 = buildProfitFlow(withOp(withSection(noGains, 'revenue', { financial_expenses: -5, overall_costs: 72 }), 28))
  check(
    'A4 财务费用为负 → 下方流入项「财务费用净收益」',
    f4 !== null && labelsBelow(f4, 0).join() === '财务费用净收益 5' && labelsAbove(f4, 1).every((s) => !s.startsWith('财务费用 ')) && flowProblem(f4) === null,
    f4 === null ? 'null' : labelsBelow(f4, 0).join(),
  )

  // 带符号减值键: 负数 → 支出项 (信用在资产之前); 营业利润 20 = 100 − 78 + 3 − 4 − 1
  const f5 = buildProfitFlow(
    withOp(withSection(genericSample(), 'investmentIncome', { investment_income: 2, asset_impairment_income: -4, credit_impairment_income: -1 }), 20),
  )
  check(
    'A5 带符号减值: 负数 → 支出项「信用减值损失 1 / 资产减值损失 4」',
    f5 !== null &&
      labelsAbove(f5, 1).slice(-2).join('|') === '信用减值损失 1|资产减值损失 4' &&
      labelsBelow(f5, 0).join('|') === '其他收益 1|投资收益 2' &&
      flowProblem(f5) === null,
    f5 === null ? 'null' : `${labelsAbove(f5, 1).join('|')} / ${labelsBelow(f5, 0).join('|')}`,
  )

  // 旧键 impairment_loss_on_assets: 位置与符号随报表格式变
  const f6 = buildProfitFlow(
    withOp(withProfit(withSection(genericSample('2016-12-31'), 'revenue', { overall_costs: 82 }), { impairment_loss_on_assets: 4 }), 21),
  )
  check(
    'A6 旧格式行 (2016): 减值在营业总成本内 → 具名支出项「资产减值损失 4」, 无「其他成本费用」',
    f6 !== null && labelsAbove(f6, 1).includes('资产减值损失 4') && !labelsAbove(f6, 1).some((s) => s.startsWith('其他')) && flowProblem(f6) === null,
    f6 === null ? 'null' : `${labelsAbove(f6, 1).join('|')} / ${labelsBelow(f6, 0).join('|')}`,
  )
  const f6b = buildProfitFlow(
    withOp(withProfit(withSection(genericSample('2025-12-31'), 'revenue', { overall_costs: 78, rd_expense: null }), { impairment_loss_on_assets: -4 }), 21),
  )
  check(
    'A6b 新格式行 (旧键为负, 研发费用未采集): 支出项「资产减值损失 4」, 未采集的 2 进「其他成本费用」',
    f6b !== null && labelsAbove(f6b, 1).includes('资产减值损失 4') && labelsAbove(f6b, 1).includes('其他成本费用 2') && flowProblem(f6b) === null,
    f6b === null ? 'null' : `${labelsAbove(f6b, 1).join('|')} / ${labelsBelow(f6b, 0).join('|')}`,
  )
  const f6c = buildProfitFlow(
    withOp(withProfit(withSection(genericSample('2016-12-31'), 'revenue', { overall_costs: 75 }), { impairment_loss_on_assets: -3 }), 28),
  )
  check(
    'A6c 旧格式行, 减值为负 = 转回 → 流入项「资产减值转回 3」',
    f6c !== null && labelsBelow(f6c, 0).join('|') === '资产减值转回 3|其他收益 1|投资收益 2' && flowProblem(f6c) === null,
    f6c === null ? 'null' : `${labelsAbove(f6c, 1).join('|')} / ${labelsBelow(f6c, 0).join('|')}`,
  )
  const f6d = buildProfitFlow(withOp(withProfit(genericSample('2026-03-31'), { impairment_loss_on_assets: 3 }), 28))
  check(
    'A6d 新格式行, 旧键为正 = 转回 → 流入项「资产减值转回 3」',
    f6d !== null && labelsBelow(f6d, 0).join('|') === '其他收益 1|投资收益 2|资产减值转回 3' && flowProblem(f6d) === null,
    f6d === null ? 'null' : `${labelsAbove(f6d, 1).join('|')} / ${labelsBelow(f6d, 0).join('|')}`,
  )
  const f6e = buildProfitFlow(
    withOp(withProfit(withSection(genericSample('2019-03-31'), 'revenue', { overall_costs: 82 }), { impairment_loss_on_assets: 4 }), 21),
  )
  check(
    'A6e 新格式时期里的旧格式行: 勾稽反证 → 仍是支出项「资产减值损失 4」',
    f6e !== null && labelsAbove(f6e, 1).includes('资产减值损失 4') && !labelsBelow(f6e, 0).some((s) => s.includes('减值')) && flowProblem(f6e) === null,
    f6e === null ? 'null' : `${labelsAbove(f6e, 1).join('|')} / ${labelsBelow(f6e, 0).join('|')}`,
  )
  // 旧键与新键同时存在 → 以带符号键为准 (旧键不重复画)
  const f6f = buildProfitFlow(
    withOp(withProfit(withSection(genericSample(), 'investmentIncome', { asset_impairment_income: -4 }), { impairment_loss_on_assets: -4 }), 21),
  )
  check(
    'A6f 新旧键并存 → 只画一次「资产减值损失 4」',
    f6f !== null && f6f.nodes.filter((n) => n.label === '资产减值损失').length === 1 && flowProblem(f6f) === null,
    f6f === null ? 'null' : labelsAbove(f6f, 1).join('|'),
  )

  // 无少数股东损益 → 净利润与归母合并; 分红 ≥ 归母 → 不拆
  const f7 = buildProfitFlow(withProfit(genericSample(), { np_atsopc: 18, minority_interest_income: null }))
  check(
    'A7 无少数股东损益 → 合并为一个终点小计 (5 列)',
    f7 !== null && f7.columns === 5 && nodeOf(f7, 'np')?.value === 18 && nodeOf(f7, 'np')?.detail !== null && nodeOf(f7, 'retained')?.value === 12,
  )
  const f8 = buildProfitFlow({ ...genericSample(), cashflowFinancing: { cash_paid_of_distribution: yuan(20) } })
  check(
    'A8 分红付息 ≥ 归母净利润 → 不拆留存, 写注释',
    f8 !== null && nodeOf(f8, 'retained') === undefined && f8.columns === 5 && f8.notes.some((n) => n.includes('不低于归母净利润')),
    f8 === null ? 'null' : `columns=${f8.columns} notes=${f8.notes.length}`,
  )
  const f8b = buildProfitFlow({ ...genericSample(), cashflowFinancing: null })
  check('A8b 无现金流量表 → 不画分红段, 也不留注释', f8b !== null && nodeOf(f8b, 'retained') === undefined && f8b.notes.length === 0)

  // 金融企业: 收入来源 + 营业支出
  const bank: ProfitFlowInput = {
    statDate: '2025-12-31',
    meta: { org_type: '银行' },
    revenue: {
      overall_income: yuan(1000),
      overall_costs: yuan(610),
      operations_taxes_and_surcharges: yuan(10),
      business_and_manage_fee: yuan(300),
      manage_fee: yuan(300),
      other_business_expense: yuan(15),
    },
    financialSpecial: { interests_net_income: yuan(600), commi_net_income: yuan(150) },
    investmentIncome: { investment_income: yuan(150), credit_impairment_loss: yuan(285) },
    profit: {
      profit_from_operations: yuan(390),
      non_operating_expenses: yuan(5),
      profit_before_tax: yuan(385),
      minus_income_tax_expenses: yuan(95),
      net_profit: yuan(290),
      np_atsopc: yuan(270),
      minority_interest_income: yuan(20),
    },
    cashflowFinancing: { cash_paid_of_distribution: yuan(100) },
  }
  const f9 = buildProfitFlow(bank)
  check(
    'A9 银行: 收入来源在前, 营业支出具名, 不画分红段',
    f9 !== null &&
      f9.orgType === 'bank' &&
      labelsBelow(f9, 0).join('|') === '净利息收入 600|手续费净收入 150|投资收益 150|其他收入净额 100' &&
      nodeOf(f9, 'revenue')?.column === 1 &&
      labelsAbove(f9, 2).join('|') === '税金及附加 10|业务及管理费 300|信用减值损失 285|其他业务成本 15' &&
      nodeOf(f9, 'retained') === undefined &&
      flowProblem(f9) === null,
    f9 === null ? 'null' : `${labelsBelow(f9, 0).join('|')} / ${labelsAbove(f9, 2).join('|')} / ${flowProblem(f9) ?? ''}`,
  )
  const f10 = buildProfitFlow({ ...bank, financialSpecial: { interests_net_income: yuan(600), commi_net_income: yuan(300) } })
  check(
    'A9b 来源合计超出营业总收入 → 投资收益并回「投资收益及其他净额」',
    f10 !== null && labelsBelow(f10, 0).join('|') === '净利息收入 600|手续费净收入 300|投资收益及其他净额 100' && flowProblem(f10) === null,
    f10 === null ? 'null' : labelsBelow(f10, 0).join('|'),
  )
  const f11 = buildProfitFlow({
    ...bank,
    meta: { org_type: '保险' },
    financialSpecial: { insurance_premiums_earned: yuan(800), commi_net_income: yuan(60), interests_net_income: yuan(40) },
    investmentIncome: { investment_income: yuan(300), credit_impairment_loss: yuan(285) },
    cashflowFinancing: null,
  })
  check(
    'A9c 保险公司: 已赚保费排最前; 来源合计超出 → 投资收益并回「投资收益及其他净额」',
    f11 !== null &&
      f11.orgType === 'insurer' &&
      labelsBelow(f11, 0).join('|') === '已赚保费 800|手续费净收入 60|净利息收入 40|投资收益及其他净额 100' &&
      flowProblem(f11) === null,
    f11 === null ? 'null' : `${labelsBelow(f11, 0).join('|')} / ${flowProblem(f11) ?? ''}`,
  )

  check(
    'A10 营业总收入为空/为零 → null',
    buildProfitFlow({ ...genericSample(), revenue: {} }) === null && buildProfitFlow({ ...genericSample(), revenue: { overall_income: 0 } }) === null,
  )

  // 小体量公司 (收入 0.2 亿, 配平精度 = 收入/400 = 5 万元): 几万元的零头照样并入「其他」成项 / 保留一条具名, 不再整段省略
  // (税金 0.003 与财务费用 0.002 不足具名门槛 0.01 → 并成「其他成本费用 0.005」; 其他收益 0.0015 是唯一流入 → 保留具名, 标签 <0.01)
  const smallCo: ProfitFlowInput = {
    statDate: '2025-12-31',
    meta: { org_type: '通用' },
    revenue: {
      overall_income: yuan(0.2),
      overall_costs: yuan(0.16),
      operations_costs: yuan(0.1),
      operations_taxes_and_surcharges: yuan(0.003),
      sales_fee: yuan(0.02),
      manage_fee: yuan(0.035),
      financial_expenses: yuan(0.002),
    },
    financialSpecial: {},
    investmentIncome: { other_income: yuan(0.0015) },
    profit: { profit_from_operations: yuan(0.0415), profit_before_tax: yuan(0.0415), net_profit: yuan(0.0412), np_atsopc: yuan(0.0412) },
    cashflowFinancing: null,
  }
  const f12 = buildProfitFlow(smallCo)
  check(
    'A12 小体量公司: 配平精度随收入收紧, 几万元的零头并入「其他」成项',
    f12 !== null && hasNode(f12, 'above', '其他成本费用', 0.005) && hasNode(f12, 'below', '其他收益', 0.0015) && flowProblem(f12) === null,
    f12 === null ? 'null' : `${labelsAbove(f12, 1).join('|')} / ${labelsBelow(f12, 0).join('|')} / ${flowProblem(f12) ?? ''}`,
  )
  check(
    'A12b 金额标签: 两位小数, 不足 0.01 亿元写作 <0.01',
    fmtFlowAmount(0.005) === '0.01' && fmtFlowAmount(0.0049) === '<0.01' && fmtFlowAmount(12.3) === '12.30' && fmtFlowAmount(0) === '0.00',
    [0.005, 0.0049, 12.3, 0].map(fmtFlowAmount).join(' '),
  )

  // 随机一致性: 随机造一份自洽的报表 (含负数科目、亏损、缺分红, 减值分别用带符号键 / 旧格式 / 新格式旧键表达),
  // 模型必须逐节点守恒、不产生非正值, 且减值方向不画反
  let seed = 20261223
  const rnd = (): number => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const u = (a: number, b: number): number => a + (b - a) * rnd()
  let fuzzFail: string | null = null
  let fuzzDeficit = 0
  let fuzzTail = 0
  let fuzzNull = 0
  let fuzzOldLoss = 0
  let fuzzOldRev = 0
  const TRIALS = 6000
  for (let t = 0; t < TRIALS && fuzzFail === null; t++) {
    const R = u(5, 8000)
    const fin = rnd() < 0.15 ? -u(0, 0.05) * R : u(0, 0.08) * R
    const cogs = u(0.2, 1.05) * R
    const taxS = u(0, 0.12) * R
    const sell = u(0, 0.2) * R
    const admin = u(0, 0.15) * R
    const gInv = rnd() < 0.3 ? -u(0, 0.08) * R : u(0, 0.1) * R
    const gFv = rnd() < 0.5 ? -u(0, 0.06) * R : u(0, 0.04) * R
    const gOth = rnd() < 0.5 ? 0 : u(0, 0.04) * R
    const gAi = rnd() < 0.5 ? -u(0, 0.05) * R : u(0, 0.02) * R
    // mode: 0 带符号键 (新格式) · 1 旧格式旧键 (减值在营业总成本内, 正=损失) · 2 新格式旧键 (总成本外, 负=损失)
    const mode = rnd() < 0.5 ? 0 : rnd() < 0.5 ? 1 : 2
    const hidden = rnd() < 0.5 ? u(0, 0.05) * R : 0
    const rd = mode === 1 ? 0 : rnd() < 0.4 ? 0 : u(0, 0.12) * R
    const toc = cogs + taxS + sell + admin + rd + fin + hidden + (mode === 1 ? -gAi : 0)
    const op = R - toc + gInv + gFv + gOth + gAi
    const nonIn = u(0, 0.03) * R
    const nonOut = u(0, 0.04) * R
    const pbt = op + nonIn - nonOut
    const tax = rnd() < 0.1 ? -u(0, 0.05) * R : Math.max(pbt, 0) * u(0, 0.3)
    const np = pbt - tax
    const mi = rnd() < 0.3 ? 0 : (rnd() < 0.15 ? -1 : 1) * u(0, 0.4) * Math.max(np, 0)
    const parent = np - mi
    const div = rnd() < 0.4 ? null : rnd() < 0.25 ? u(0.8, 1.6) * Math.max(parent, 0.01) : u(0, 0.8) * Math.max(parent, 0.01)
    const profit: Record<string, number | null> = {
      profit_from_operations: yuan(op),
      non_operating_profit: yuan(nonIn),
      non_operating_expenses: yuan(nonOut),
      profit_before_tax: yuan(pbt),
      minus_income_tax_expenses: yuan(tax),
      net_profit: yuan(np),
      np_atsopc: yuan(parent),
      minority_interest_income: mi === 0 ? null : yuan(mi),
    }
    const inv: Record<string, number | null> = { investment_income: yuan(gInv), fv_chg_income: yuan(gFv), other_income: gOth === 0 ? null : yuan(gOth) }
    if (mode === 0) inv.asset_impairment_income = yuan(gAi)
    else profit.impairment_loss_on_assets = yuan(mode === 1 ? -gAi : gAi)
    const f = buildProfitFlow({
      statDate: mode === 1 ? '2016-12-31' : mode === 2 ? '2025-12-31' : rnd() < 0.5 ? '2024-06-30' : '2016-09-30',
      meta: { org_type: '通用' },
      revenue: {
        overall_income: yuan(R),
        overall_costs: yuan(toc),
        operations_costs: yuan(cogs),
        operations_taxes_and_surcharges: yuan(taxS),
        sales_fee: yuan(sell),
        manage_fee: yuan(admin),
        rd_expense: rd === 0 ? null : yuan(rd),
        financial_expenses: yuan(fin),
      },
      financialSpecial: {},
      investmentIncome: inv,
      profit,
      cashflowFinancing: div === null ? null : { cash_paid_of_distribution: yuan(div) },
    })
    if (f === null) {
      fuzzNull++
      continue
    }
    const problem = flowProblem(f)
    if (problem !== null) {
      fuzzFail = `trial ${t} (mode ${mode}): ${problem}`
      break
    }
    // 画出的小计必须等于报表值 (取整到元后)
    for (const [id, v] of [
      ['op', op],
      ['pbt', pbt],
      ['np', np],
      ['parent', parent],
    ] as [string, number][]) {
      const n = nodeOf(f, id)
      if (n !== undefined && Math.abs(n.value - Math.round(v * YI) / YI) > 1e-9) fuzzFail = `trial ${t}: 小计 ${id} ${n.value} ≠ ${v}`
    }
    // 减值方向: 占总收入 ≥ 1% 时必须具名, 且损失在上、转回在下
    if (Math.abs(gAi) >= 0.01 * R && op > 0.005 && f.nodes.some((n) => n.id === 'op')) {
      const L = Math.round(Math.abs(gAi) * YI) / YI
      const lossNode = f.nodes.find((n) => n.label === '资产减值损失')
      const revNode = f.nodes.find((n) => n.label === '资产减值转回')
      if (gAi < 0 && !(lossNode !== undefined && Math.abs(lossNode.value - L) < 1e-9 && revNode === undefined)) {
        fuzzFail = `trial ${t} (mode ${mode}): 减值损失画错 ${JSON.stringify(f.nodes.filter((n) => n.label.includes('减值')).map((n) => `${n.role}:${n.label} ${n.value}`))} L=${L}`
      }
      if (gAi > 0 && !(revNode !== undefined && Math.abs(revNode.value - L) < 1e-9 && lossNode === undefined)) {
        fuzzFail = `trial ${t} (mode ${mode}): 减值转回画错 ${JSON.stringify(f.nodes.filter((n) => n.label.includes('减值')).map((n) => `${n.role}:${n.label} ${n.value}`))} L=${L}`
      }
      if (mode !== 0) {
        if (gAi < 0) fuzzOldLoss++
        else fuzzOldRev++
      }
    }
    if (f.deficit) fuzzDeficit++
    if (f.tail.length > 0) fuzzTail++
    if (f.links.some((l) => !Number.isFinite(l.value)) || f.nodes.some((n) => !Number.isFinite(n.value))) fuzzFail = `trial ${t}: NaN`
  }
  check(
    `A11 随机 ${TRIALS} 份报表逐节点守恒且减值方向正确`,
    fuzzFail === null,
    fuzzFail ?? `亏损 ${fuzzDeficit} / 截断 ${fuzzTail} / 无可画 ${fuzzNull} / 旧键损失 ${fuzzOldLoss} / 旧键转回 ${fuzzOldRev}`,
  )
}

// ===== B. 真实数据 =====
{
  const argN = (name: string, dflt: number): number => {
    const i = process.argv.indexOf(name)
    const v = i >= 0 ? Number(process.argv[i + 1]) : NaN
    return Number.isFinite(v) && v > 0 ? v : dflt
  }
  const galleryPath = process.argv.includes('--gallery') ? process.argv[process.argv.indexOf('--gallery') + 1] : null
  const stride = argN('--stride', 30)
  const t0 = Date.now()
  const stocks = await prisma.stock.findMany({ select: { code: true, name: true }, orderBy: { code: 'asc' } })
  const picked = stocks.filter((s, i) => i % stride === 0)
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

  const build = (r: (typeof rows)[number]) =>
    buildProfitFlow({
      statDate: r.statDate,
      meta: r.meta,
      revenue: r.revenue,
      financialSpecial: r.financialSpecial,
      investmentIncome: r.investmentIncome,
      profit: r.profit,
      cashflowFinancing: cfMap.get(`${r.symbol}@${r.statDate}`) ?? null,
    })
  const eraOf = (d: string): string => (d < '2017' ? '1.≤2016' : d < '2018-04' ? '2.2017~2018Q1' : d < '2020' ? '3.2018H2~2019' : '4.2020起')

  // --debug 代码@报告期: 打印某一行利润表的流向拆解
  const dbg = process.argv.indexOf('--debug')
  if (dbg >= 0) {
    const [code, date] = (process.argv[dbg + 1] ?? '').split('@')
    const r = await prisma.stmtIncome.findFirst({
      where: { symbol: code, statDate: date },
      select: { symbol: true, statDate: true, meta: true, revenue: true, financialSpecial: true, investmentIncome: true, profit: true },
    })
    console.log(`\n调试 ${code}@${date}:`)
    if (r === null) console.log('  未找到')
    else {
      console.log(`  ${JSON.stringify({ meta: r.meta, revenue: r.revenue, financialSpecial: r.financialSpecial, investmentIncome: r.investmentIncome, profit: r.profit })}`)
      const f = build(r)
      if (f === null) console.log('  → null')
      else {
        for (const n of f.nodes) console.log(`  节点 c${n.column} ${n.role}/${n.kind} #${n.seq} ${n.label} ${n.value} base=${n.baseId ?? '-'} ${n.detail ?? ''}`)
        for (const l of f.links) console.log(`  流 ${l.source} → ${l.target} ${l.value} (${l.kind})`)
        console.log(`  tail ${JSON.stringify(f.tail)} · notes ${f.notes.length} · deficit ${f.deficit} · problem ${flowProblem(f) ?? '无'}`)
      }
    }
  }

  let noFlow = 0
  let conserved = 0
  const problems: string[] = []
  let deficit = 0
  let tail = 0
  let complete = 0
  let withDiv = 0
  const byOrg = new Map<string, { rows: number; flows: number; deficit: number; tail: number }>()
  const bucketStats = new Map<string, number[]>()
  const eraStats = new Map<string, { n: number; cost: number[]; gain: number[] }>()
  let maxNodes = 0
  let maxCols = 0
  const defs: { code: string; date: string }[] = []
  for (const r of rows) {
    const f = build(r)
    const org = f === null ? 'null' : f.orgType
    const agg = byOrg.get(org) ?? { rows: 0, flows: 0, deficit: 0, tail: 0 }
    agg.rows++
    if (f === null) {
      noFlow++
      byOrg.set(org, agg)
      continue
    }
    agg.flows++
    const p = flowProblem(f)
    if (p === null) conserved++
    else if (problems.length < 12) problems.push(`${r.symbol}@${r.statDate}: ${p}`)
    if (f.deficit) {
      deficit++
      agg.deficit++
      defs.push({ code: r.symbol, date: r.statDate })
    }
    if (f.tail.length > 0) {
      tail++
      agg.tail++
    } else complete++
    if (f.nodes.some((n) => n.id === 'retained')) withDiv++
    maxNodes = Math.max(maxNodes, f.nodes.length)
    maxCols = Math.max(maxCols, f.columns)
    const rev = f.nodes.find((n) => n.id === 'revenue')
    if (rev !== undefined) {
      const es = eraStats.get(eraOf(r.statDate)) ?? { n: 0, cost: [], gain: [] }
      es.n++
      let c = 0
      let g = 0
      for (const n of f.nodes) {
        if (n.label.startsWith('其他') || n.label.includes('净额')) {
          const arr = bucketStats.get(n.label) ?? []
          arr.push(n.value / rev.value)
          bucketStats.set(n.label, arr)
          if (n.column === rev.column + 1) {
            if (n.role === 'above') c += n.value / rev.value
            else g += n.value / rev.value
          }
        }
      }
      es.cost.push(c)
      es.gain.push(g)
      eraStats.set(eraOf(r.statDate), es)
    }
    byOrg.set(org, agg)
  }
  const pct = (a: number, b: number): string => `${a} (${b > 0 ? ((a / b) * 100).toFixed(1) : '0.0'}%)`
  console.log(`\n真实数据: ${codes.length} 只 × 2012 起 → ${rows.length} 行 (耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s)`)
  for (const [org, a] of byOrg) {
    console.log(`  ${org}: 行 ${a.rows}, 可画 ${a.flows}, 完整 ${a.flows - a.tail}, 截断 ${a.tail}, 其中亏损 ${a.deficit}`)
  }
  console.log(`  无可画: ${noFlow} · 守恒: ${conserved}/${rows.length - noFlow} · 含分红段: ${withDiv} · 最多节点 ${maxNodes} · 最多列 ${maxCols}`)
  for (const p of problems) console.log(`  守恒问题: ${p}`)
  const q = (arr: number[], k: number): number => {
    const s = [...arr].sort((a, b) => a - b)
    return s[Math.min(s.length - 1, Math.floor(s.length * k))]
  }
  const bucketRows = [...bucketStats.entries()].sort((a, b) => b[1].length - a[1].length)
  for (const [label, arr] of bucketRows) {
    console.log(
      `  桶「${label}」出现 ${arr.length} 次, 占营业总收入: 中位 ${(q(arr, 0.5) * 100).toFixed(2)}% · p90 ${(q(arr, 0.9) * 100).toFixed(2)}% · 最大 ${(q(arr, 1) * 100).toFixed(2)}%`,
    )
  }
  for (const era of [...eraStats.keys()].sort()) {
    const e = eraStats.get(era)
    if (e === undefined) continue
    console.log(
      `  第一段「其他」(通用+金融, 按报告期) ${era}: ${e.n} 行 · 支出侧 中位 ${(q(e.cost, 0.5) * 100).toFixed(2)}% / p90 ${(q(e.cost, 0.9) * 100).toFixed(2)}%`
        + ` · 流入侧 中位 ${(q(e.gain, 0.5) * 100).toFixed(2)}% / p90 ${(q(e.gain, 0.9) * 100).toFixed(2)}%`,
    )
  }
  check('B1 抽样至少 100 只', codes.length >= 100, `${codes.length} 只`)
  check('B2 可画比例 ≥ 80%', rows.length > 0 && (rows.length - noFlow) / rows.length >= 0.8, pct(rows.length - noFlow, rows.length))
  check('B3 可画行全部逐节点守恒', problems.length === 0, `${conserved}/${rows.length - noFlow}`)
  check('B4 出现过完整四段 (无截断) 与亏损截断两种形态', complete > 0 && deficit > 0, `完整 ${complete} · 亏损 ${deficit}`)

  if (galleryPath !== null) {
    const curated = ['600519', '000333', '300750', '601857', '601668', '000001', '601688', '601318', '600999']
    const want = new Set(curated.map((c) => `${c}@2025-12-31`))
    for (const c of curated) want.add(`${c}@2026-09-30`)
    for (const c of curated) want.add(`${c}@2026-03-31`)
    for (const d of defs.slice(0, 3)) want.add(`${d.code}@${d.date}`)
    const gallery = rows
      .filter((r) => want.has(`${r.symbol}@${r.statDate}`))
      .map((r) => ({ code: r.symbol, name: names.get(r.symbol) ?? null, statDate: r.statDate, flow: build(r) }))
      .filter((g) => g.flow !== null)
    writeFileSync(galleryPath, JSON.stringify(gallery), 'utf8')
    console.log(`  样例集 ${gallery.length} 条 → ${galleryPath}`)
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
