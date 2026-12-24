/**
 * 财报三表科目映射 — 纯函数/静态字典, 无 DB 无状态。
 *
 * 库内形状: stmt_income / stmt_balance / stmt_cashflow 三表, 分节列存 JSON
 * (新浪 F10 风格英文键, 金额单位=元, EPS 单位=元/股)。爬虫回填中, 部分行
 * 某些节是空对象或整表缺行 — 展示层必须容忍。
 *
 * 设计:
 * - 每节按标准报表顺序列出已译键 (subtotal=小计行加粗), 未收录键按字母序
 *   追加在节尾, 标签回退为原键名 (诚实展示, 不猜测)。
 * - EPS 类键 unit='raw' (元/股, 不换算亿), 其余金额 /1e8 → 亿元两位小数。
 */

export type StmtKind = 'income' | 'balance' | 'cashflow'

export interface StmtRow {
  /** 库内原键 */
  key: string
  /** 中文科目名; 未收录时 = 原键 */
  label: string
  /** 金额: unit='yi' 为亿元; unit='raw' 为原值 (EPS 元/股); null=未披露 */
  value: number | null
  unit: 'yi' | 'raw'
  /** 小计/合计行 */
  subtotal: boolean
}

export interface StmtSection {
  /** JSON 分节键 (库内列名) */
  key: string
  /** 分节中文名 */
  label: string
  rows: StmtRow[]
  /** 该节 JSON 为空/缺 → 显示「回填中」 */
  empty: boolean
}

interface FieldDef {
  label: string
  subtotal?: boolean
  /** 'raw' = EPS 元/股原值 */
  unit?: 'raw'
  /** 同一行另一分节里的等价科目: 它有数值时本行不展示 (新旧键去重) */
  aliasOf?: { section: string; key: string }
}

type FieldMap = Record<string, FieldDef>

type FieldOpts = { subtotal?: boolean; raw?: boolean; aliasOf?: { section: string; key: string } }

const f = (label: string, opts: FieldOpts = {}): FieldDef => ({
  label,
  subtotal: opts.subtotal,
  unit: opts.raw ? 'raw' : undefined,
  aliasOf: opts.aliasOf,
})

// ---- 利润表 (stmt_income) ----
const INCOME_REVENUE: FieldMap = {
  overall_income: f('营业总收入', { subtotal: true }),
  operating_income: f('营业收入', { subtotal: true }),
  income_from_main_business: f('主营业务收入'),
  other_business_income: f('其他业务收入'),
  overall_costs: f('营业总成本', { subtotal: true }),
  operations_costs: f('营业成本'),
  operations_taxes_and_surcharges: f('税金及附加'),
  sales_fee: f('销售费用'),
  manage_fee: f('管理费用'),
  financial_expenses: f('财务费用'),
  rd_expense: f('研发费用'),
  business_and_manage_fee: f('业务及管理费'),
  operating_expenses: f('营业支出'),
  cost_of_main_business: f('主营业务成本'),
  other_business_expense: f('其他业务成本'),
  operating_total_cost_si: f('营业总成本(SI)', { subtotal: true }),
  overall_income_account: f('营业总收入(会计口径)', { subtotal: true }),
  profit_of_main_business: f('主营业务利润', { subtotal: true }),
}
const INCOME_FINANCIAL_SPECIAL: FieldMap = {
  insurance_income: f('保险业务收入'),
  insurance_premiums_earned: f('已赚保费', { subtotal: true }),
  refund_of_insurance_premiums: f('退保费'),
  reinsurance_premium_ceded: f('分出保费'),
  payments_for_insurance_claims: f('赔付支出'),
  reinsurers_share_claims_paid: f('摊回赔付支出'),
  cession_income: f('分保收入'),
  cession_charges: f('分保费用'),
  commi_on_insurance_policy: f('保单佣金支出'),
  commi_net_income: f('佣金净收入'),
  charges_and_commissions_income: f('手续费及佣金收入'),
  charges_and_commissions_expenses: f('手续费及佣金支出'),
  interests_income: f('利息收入'),
  interests_expenses: f('利息支出'),
  interests_net_income: f('净利息收入', { subtotal: true }),
  unearned_premium_reserve: f('提取未到期责任准备金'),
  draw_duty_deposit: f('提取责任准备金'),
  amortized_deposit_for_duty: f('摊回责任准备金'),
  amortized_rein_expenditure: f('摊回分保费用'),
  ii_from_jc_etc: f('对联营/合营企业投资收益'),
  net_income_from_brokerage: f('经纪业务净收入'),
  net_income_from_custody: f('托管业务净收入'),
  net_income_from_invest_bank: f('投资银行业务净收入'),
}
const INCOME_INVESTMENT: FieldMap = {
  investment_income: f('投资收益'),
  fv_chg_income: f('公允价值变动收益'),
  exchange_gain: f('汇兑收益'),
  // 其他收益 / 减值 / 处置 / 套期: 以「-」号填列 (损失为负) 的带符号科目
  other_income: f('其他收益'),
  asset_disposal_income: f('资产处置收益'),
  net_exposure_income: f('净敞口套期收益'),
  asset_impairment_income: f('资产减值损失'),
  credit_impairment_income: f('信用减值损失'),
  // 旧键 (正=损失): 仅当带符号键没有数值时才展示, 免得同一笔减值出现两行
  credit_impairment_loss: f('信用减值损失', { aliasOf: { section: 'investment_income', key: 'credit_impairment_income' } }),
  cash_flow_gal_valid_part: f('现金流量套期有效部分'),
  saleable_fnncl_asset_fvc_gal: f('可供出售金融资产公允价值变动损益'),
  noncurrent_asset_dispose_gain: f('非流动资产处置收益'),
  noncurrent_asset_dispose_loss: f('非流动资产处置损失'),
}
const INCOME_PROFIT: FieldMap = {
  profit_from_operations: f('营业利润', { subtotal: true }),
  non_operating_profit: f('营业外收入'),
  non_operating_expenses: f('营业外支出'),
  profit_before_tax: f('利润总额', { subtotal: true }),
  minus_income_tax_expenses: f('所得税费用'),
  net_profit: f('净利润', { subtotal: true }),
  np_atsopc: f('归属于母公司股东的净利润', { subtotal: true }),
  minority_interest_income: f('少数股东损益'),
  extraordinary_atsopc: f('归母扣非净利润'),
  // 旧格式键 (2018 年半年报之前: 正=损失, 列在营业总成本内); 与带符号键重复时不展示
  impairment_loss_on_assets: f('资产减值损失', {
    aliasOf: { section: 'investment_income', key: 'asset_impairment_income' },
  }),
  classify_other_profit: f('分类调整其他利润'),
  unclass_other_profit_share: f('未分类其他利润份额'),
}
const INCOME_EPS: FieldMap = {
  basic_eps: f('基本每股收益', { raw: true }),
  diluted_eps: f('稀释每股收益', { raw: true }),
  total_comprehensive_income: f('综合收益总额', { subtotal: true }),
  total_compre_income_atsopc: f('归母综合收益总额', { subtotal: true }),
  total_compre_income_atms: f('少数股东综合收益总额', { subtotal: true }),
  other_comprehensive_income: f('其他综合收益'),
  othrcompre_income_atoopc: f('其他综合收益(归母)'),
  othrcompre_income_atms: f('其他综合收益(少数股东)'),
  othr_ci_nonreclassi_into_gal: f('不能重分类进损益的其他综合收益'),
  will_reclassi_equity_method: f('将重分类进损益的其他综合收益(权益法)'),
  translation_reserve: f('外币报表折算差额'),
}

// ---- 资产负债表 (stmt_balance) ----
const BAL_CURRENT_ASSETS: FieldMap = {
  total_current_assets: f('流动资产合计', { subtotal: true }),
  current_assets_si: f('流动资产(SI)', { subtotal: true }),
  balance_of_current_assets: f('流动资产差额(平衡项)', { subtotal: true }),
  cash: f('货币资金'),
  cash_and_deposit_of_central_bank: f('现金及存放中央银行款项'),
  deposit_funds: f('吸收存款'),
  deposit_interbank_payments: f('存放同业款项'),
  buy_resale_fnncl_assets: f('买入返售金融资产'),
  precious_metal: f('贵金属'),
  derivative_financial_assets: f('衍生金融资产'),
  tradable_financial_assets: f('交易性金融资产'),
  notes_receivable: f('应收票据'),
  accounts_receivable: f('应收账款'),
  receivables: f('应收款项'),
  receivable_other: f('其他应收款'),
  dividends_receivable: f('应收股利'),
  interest_receivable: f('应收利息'),
  advance_payment: f('预付款项'),
  fixed_deposit: f('定期存款'),
  noncurrent_asset_due_within1y: f('一年内到期的非流动资产'),
  inventory: f('存货'),
  other_current_assets: f('其他流动资产'),
}
const BAL_NONCURRENT_ASSETS: FieldMap = {
  total_non_current_assets: f('非流动资产合计', { subtotal: true }),
  noncurrent_assets_si: f('非流动资产(SI)', { subtotal: true }),
  noncurrent_assets_bi: f('非流动资产(BI)', { subtotal: true }),
  long_term_equity_investment: f('长期股权投资'),
  investment_property: f('投资性房地产'),
  fixed_asset: f('固定资产'),
  cip_project: f('在建工程'),
  biological_assets: f('生产性生物资产'),
  intangible_assets: f('无形资产'),
  rd_cost: f('开发支出'),
  goodwill: f('商誉'),
  long_term_prepaid_expenses: f('长期待摊费用'),
  deferred_tax_assets: f('递延所得税资产'),
  funds_lent: f('拆出资金'),
  money_loan: f('发放贷款及垫款'),
  long_term_receivables: f('长期应收款'),
  refundable_capital_deposit: f('存出资本保证金'),
  refundable_deposits: f('存出保证金'),
  other_non_current_assets: f('其他非流动资产'),
  other_assets: f('其他资产'),
}
const BAL_FINANCIAL_ASSETS: FieldMap = {
  insurance_premiums_receivable: f('应收保费'),
  cession_premiums_receivable: f('应收分保账款'),
  assured_saving_and_invest: f('保户储金及投资款'),
  claims_payable: f('应付赔款'),
  client_provisions: f('客户备付金'),
  customer_brokerage_deposits: f('客户资金存款'),
  interbank_deposit_etc: f('同业存放等'),
  independent_account_liab: f('独立账户负债'),
  frgn_currency_convert_diff: f('外币折算差额'),
}
const BAL_CURRENT_LIAB: FieldMap = {
  current_liabilities: f('流动负债合计', { subtotal: true }),
  balance_of_current_liabilities: f('流动负债差额(平衡项)', { subtotal: true }),
  short_term_loan: f('短期借款'),
  st_bond_payable: f('短期应付债券'),
  short_term_financing_payable: f('应付短期融资款'),
  notes_payable: f('应付票据'),
  accounts_payable: f('应付账款'),
  account_payable: f('应付账款'),
  advance_premium: f('预收保费'),
  dividend_payable: f('应付股利'),
  interest_payable: f('应付利息'),
  taxes_and_dues: f('应交税费'),
  accrued_wages: f('应付职工薪酬'),
  lt_staff_salary_payable: f('长期应付职工薪酬'),
  charge_and_commi_payable: f('应付手续费及佣金'),
  other_payable: f('其他应付款'),
  other_current_liability: f('其他流动负债'),
  derivative_financial_liabilities: f('衍生金融负债'),
  tradable_fnncl_liab: f('交易性金融负债'),
  fnncl_assets_sold_for_repur: f('卖出回购金融资产款'),
  deposit_received: f('吸收存款'),
  accept_money_deposits: f('存入保证金'),
}
const BAL_NONCURRENT_LIAB: FieldMap = {
  totalnon_current_liabilities: f('非流动负债合计', { subtotal: true }),
  total_liabilities: f('负债合计', { subtotal: true }),
  long_term_loan: f('长期借款'),
  bonds_payable: f('应付债券'),
  estimated_liabilities: f('预计负债'),
  deferred_tax_liability: f('递延所得税负债'),
  noncurrent_liab_due_in1y: f('一年内到期的非流动负债'),
  noncurrent_liab_di: f('非流动负债(DI)'),
  other_non_current_liabilities: f('其他非流动负债'),
}
const BAL_FINANCIAL_LIAB: FieldMap = {
  insurance_contract_reserve: f('保险合同准备金'),
  life_insurance_liability_reserve: f('寿险责任准备金'),
  life_insurance_reserve: f('寿险责任准备金'),
  health_insurance_reserve: f('健康险责任准备金'),
  outstanding_claims_reserve: f('未决赔款准备金'),
  outstanding_loss_reserve: f('未决赔款准备金(损失)'),
  unearned_premium_reserve: f('未到期责任准备金'),
  policyholder_dividends_payable: f('应付保单红利'),
  general_risk_preparation: f('一般风险准备'),
  rein_payable: f('应付分保账款'),
  rein_undue_liability_reserve: f('分保未到期责任准备金'),
  act_underwriting_sec: f('承销证券款'),
  transaction_risk_reserve: f('交易风险准备'),
}
const BAL_EQUITY: FieldMap = {
  total_equity: f('所有者权益合计', { subtotal: true }),
  total_quity_atsopc: f('归属于母公司所有者权益合计', { subtotal: true }),
  equity: f('归属于母公司所有者权益', { subtotal: true }),
  minority_equity: f('少数股东权益'),
  capital_reserve: f('资本公积'),
  surplus_reserve: f('盈余公积'),
  undistributed_profits: f('未分配利润'),
  other_consolidated_income: f('其他综合收益(合并)'),
  other_equity_instrument: f('其他权益工具'),
  perpetual_bond: f('永续债'),
  preferred_equity: f('优先股'),
  special_reserves: f('专项储备'),
}
const BAL_TOTALS: FieldMap = {
  total_assets: f('资产总计', { subtotal: true }),
  total_liab_and_holders_equity: f('负债和所有者权益总计', { subtotal: true }),
}

// ---- 现金流量表 (stmt_cashflow) ----
const CF_OPERATING: FieldMap = {
  net_cash_flows_from_opt_act: f('经营活动产生的现金流量净额', { subtotal: true }),
  net_cashflows_from_operating_act: f('经营活动产生的现金流量净额', { subtotal: true }),
  sub_total_of_ci_from_oa: f('经营活动现金流入小计', { subtotal: true }),
  cash_received_from_sales: f('销售商品、提供劳务收到的现金'),
  receipts_of_tax_refunds: f('收到的税费返还'),
  other_cash_received_from_op_act: f('收到其他与经营活动有关的现金'),
  net_cash_of_disposal_branch: f('处置子公司及其他营业单位收到的现金净额'),
  sub_total_of_cos_from_oa: f('经营活动现金流出小计', { subtotal: true }),
  goods_buy_and_service_cash_pay: f('购买商品、接受劳务支付的现金'),
  employees_cash_payments: f('支付给职工以及为职工支付的现金'),
  payments_of_taxes: f('支付的各项税费'),
  other_cash_paid_related_to_oa: f('支付其他与经营活动有关的现金'),
}
const CF_INDIRECT: FieldMap = {
  net_profit: f('净利润', { subtotal: true }),
  depreciation_etc: f('固定资产折旧、油气资产折耗、生产性生物资产折旧'),
  intangible_assets: f('无形资产摊销'),
  inventory_reduction: f('存货的减少'),
  operating_receivables_reduction: f('经营性应收项目的减少'),
  operating_payable_increase: f('经营性应付项目的增加'),
  investment_loss: f('投资损失'),
  investment_income_cash: f('投资收益'),
  fair_value_change_loss: f('公允价值变动损失'),
  disposal_of_fixed_assets_loss: f('处置固定资产、无形资产和其他长期资产的损失'),
  reserve_for_assets_impairment: f('资产减值准备'),
  dt_assets_decrease: f('递延所得税资产减少'),
  dt_liab_increase: f('递延所得税负债增加'),
}
const CF_INVESTING: FieldMap = {
  net_cashflows_from_investing_act: f('投资活动产生的现金流量净额', { subtotal: true }),
  sub_total_of_ci_from_ia: f('投资活动现金流入小计', { subtotal: true }),
  net_cash_received_from_disposals: f('处置固定资产、无形资产和其他长期资产收回的现金净额'),
  cash_received_of_interest_etc: f('取得投资收益收到的现金'),
  sub_total_of_cos_from_ia: f('投资活动现金流出小计', { subtotal: true }),
  cash_paid_for_assets: f('购建固定资产、无形资产和其他长期资产支付的现金'),
  invest_paid_cash: f('投资支付的现金'),
  other_cash_paid_related_to_ia: f('支付其他与投资活动有关的现金'),
}
const CF_FINANCING: FieldMap = {
  cashout_flows_from_financing_act: f('筹资活动产生的现金流量净额', { subtotal: true }),
  sub_total_of_ci_from_fa: f('筹资活动现金流入小计', { subtotal: true }),
  cash_received_from_investors: f('吸收投资收到的现金'),
  proceeds_from_issuance_of_bonds: f('发行债券收到的现金'),
  sub_total_of_cos_from_fa: f('筹资活动现金流出小计', { subtotal: true }),
  cash_pay_for_debt: f('偿还债务支付的现金'),
  cash_paid_of_distribution: f('分配股利、利润或偿付利息支付的现金'),
  net_add_in_repur_capital: f('回购资本净增加额'),
}
const CF_CASH_POS: FieldMap = {
  net_increase_in_cce: f('现金及现金等价物净增加额', { subtotal: true }),
  cash_and_cash_equivalents_at_end: f('期末现金及现金等价物余额', { subtotal: true }),
  cash_at_end_of_year: f('年末现金余额', { subtotal: true }),
  initial_cce_balance: f('期初现金及现金等价物余额'),
  minus_cash_at_beginning_of_year: f('减：期初现金余额'),
  effect_of_exchange_chg_on_cce: f('汇率变动对现金及现金等价物的影响'),
  ncf_from_fa: f('筹资活动产生的现金流量净额', { subtotal: true }),
  other: f('其他'),
}

/** 分节定义: kind → JSON 列名 / 中文名 / 科目字典 (按标准报表顺序) */
export const STMT_SECTIONS: Record<StmtKind, { key: string; label: string; fields: FieldMap }[]> = {
  income: [
    { key: 'revenue', label: '收入与成本费用', fields: INCOME_REVENUE },
    { key: 'profit', label: '利润', fields: INCOME_PROFIT },
    { key: 'investment_income', label: '投资收益、其他收益与减值', fields: INCOME_INVESTMENT },
    { key: 'eps_and_comprehensive', label: '每股收益与综合收益', fields: INCOME_EPS },
    { key: 'financial_special', label: '金融/保险专项', fields: INCOME_FINANCIAL_SPECIAL },
  ],
  balance: [
    { key: 'totals', label: '总计', fields: BAL_TOTALS },
    { key: 'current_assets', label: '流动资产', fields: BAL_CURRENT_ASSETS },
    { key: 'noncurrent_assets', label: '非流动资产', fields: BAL_NONCURRENT_ASSETS },
    { key: 'financial_assets', label: '金融/保险资产', fields: BAL_FINANCIAL_ASSETS },
    { key: 'current_liabilities', label: '流动负债', fields: BAL_CURRENT_LIAB },
    { key: 'noncurrent_liabilities', label: '非流动负债', fields: BAL_NONCURRENT_LIAB },
    { key: 'financial_liabilities', label: '金融/保险负债', fields: BAL_FINANCIAL_LIAB },
    { key: 'equity', label: '所有者权益', fields: BAL_EQUITY },
  ],
  cashflow: [
    { key: 'operating', label: '经营活动', fields: CF_OPERATING },
    { key: 'investing', label: '投资活动', fields: CF_INVESTING },
    { key: 'financing', label: '筹资活动', fields: CF_FINANCING },
    { key: 'cash_position', label: '现金及现金等价物', fields: CF_CASH_POS },
    { key: 'indirect_adjust', label: '补充资料 (间接法)', fields: CF_INDIRECT },
  ],
}

const toNumber = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** 金额 元 → 亿元 (两位小数) */
export const toYi = (v: number): number => Math.round(v / 1e8 * 100) / 100

/** aliasOf 指向的兄弟科目已有数值 → 本行是重复的新旧键 */
const shadowedByAlias = (row: unknown, aliasOf: { section: string; key: string } | undefined): boolean => {
  if (aliasOf === undefined || !isObj(row)) return false
  const sibling: unknown = row[aliasOf.section]
  return isObj(sibling) && toNumber(sibling[aliasOf.key]) !== null
}

/**
 * JSON 分节 → 展示行。已译键按标准顺序在前 (仅非空), 未译键按字母序在节尾
 * (标签=原键, 诚实回退)。全部为空 → rows=[] (上层标 empty 显示「回填中」)。
 * 金额行换算成亿元两位小数 (unit='yi'), EPS 行保持原值 (unit='raw')。
 * row = 该表整行 (可选): 用于新旧键去重 (aliasOf)。
 */
export function buildSectionRows(sectionKey: string, fields: FieldMap, json: unknown, row?: unknown): StmtRow[] {
  if (!isObj(json)) return []
  const rows: StmtRow[] = []
  const seen = new Set<string>()
  for (const [key, def] of Object.entries(fields)) {
    const v = toNumber(json[key])
    seen.add(key)
    if (v !== null && !shadowedByAlias(row, def.aliasOf)) {
      rows.push({
        key,
        label: def.label,
        value: def.unit === 'raw' ? v : toYi(v),
        unit: def.unit ?? 'yi',
        subtotal: def.subtotal ?? false,
      })
    }
  }
  for (const key of Object.keys(json).sort()) {
    if (seen.has(key)) continue
    const v = toNumber(json[key])
    if (v !== null) rows.push({ key, label: key, value: toYi(v), unit: 'yi', subtotal: false })
  }
  void sectionKey
  return rows
}

/** 报告期标签: '2026-09-30' → '2026年三季报'; '2025-12-31' → '2025年报'; 非标准期 → 原样 */
export function periodLabel(statDate: string): string {
  const md = statDate.slice(5)
  const name = md === '12-31' ? '年报' : md === '09-30' ? '三季报' : md === '06-30' ? '中报' : md === '03-31' ? '一季报' : null
  if (name === null) return statDate
  return name === '年报' ? `${statDate.slice(0, 4)}${name}` : `${statDate.slice(0, 4)}年${name}`
}

/** 上年同期: '2026-09-30' → '2025-09-30'; 非标准期返回 null */
export function priorYearDate(statDate: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(statDate)) return null
  return `${Number(statDate.slice(0, 4)) - 1}${statDate.slice(4)}`
}
