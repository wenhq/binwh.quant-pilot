// 财报数据层回归 (stmt_income/balance/cashflow):
// A. 纯函数: 科目行装配 (顺序/小计/未知键兜底/EPS 原值) + 期次标签 + 上年同期
// B. 真实数据: 000958 全链路 (期次/三表/指标/同比/缺节容忍)
// C. HTTP: 财报路由未登录 401 (dev server 未运行则 skip)
// 运行方式 (lib/financials 带 server-only, 须挂 hook; 必须在项目根):
//   pnpm exec tsx --import ./scripts/tsx-server-only-hook.mts scripts/verify-financials.mts
import 'dotenv/config'
import { prisma } from '../lib/prisma.ts'
import {
  buildSectionRows,
  periodLabel,
  priorYearDate,
  STMT_SECTIONS,
} from '../lib/statement-fields.ts'

const results: { label: string; ok: boolean }[] = []
function check(label: string, ok: boolean, detail = ''): void {
  results.push({ label, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
}

// ===== A. 纯函数 =====
{
  const fields = STMT_SECTIONS.income.find((s) => s.key === 'revenue')?.fields ?? {}
  const json = { sales_fee: 100, overall_income: 1000, unknown_key_xyz: 5, manage_fee: null, operating_income: 900 }
  const rows = buildSectionRows('revenue', fields, json)
  const keys = rows.map((r) => r.key)
  check(
    'A1 已译键按标准顺序在前, null 跳过',
    keys.length === 4 && keys[0] === 'overall_income' && keys[1] === 'operating_income' && keys[2] === 'sales_fee' && !keys.includes('manage_fee'),
    keys.join(','),
  )
  check(
    'A2 未译键字母序追加节尾且标签=原键',
    keys[keys.length - 1] === 'unknown_key_xyz' && rows[rows.length - 1].label === 'unknown_key_xyz',
  )
  check('A3 小计标注: overall_income.subtotal=true, sales_fee=false', rows[0].subtotal === true && rows[2].subtotal === false)

  const epsRows = buildSectionRows(
    'eps_and_comprehensive',
    STMT_SECTIONS.income.find((s) => s.key === 'eps_and_comprehensive')?.fields ?? {},
    { basic_eps: 0.15, total_comprehensive_income: 2991337286.12 },
  )
  const epsRow = epsRows.find((r) => r.key === 'basic_eps')
  const ciRow = epsRows.find((r) => r.key === 'total_comprehensive_income')
  check(
    'A4 EPS 行 unit=raw 原值, 金额行换算亿元两位小数',
    epsRow?.unit === 'raw' && epsRow?.value === 0.15 && ciRow?.unit === 'yi' && ciRow?.value === 29.91,
    `eps=${epsRow?.value} ci=${ciRow?.value}`,
  )

  // 新旧键: 2026-12 东财补采的带符号科目有中文标签; 旧键与带符号键并存时只展示一行
  const invDef = STMT_SECTIONS.income.find((s) => s.key === 'investment_income')
  const profDef = STMT_SECTIONS.income.find((s) => s.key === 'profit')
  const revDef = STMT_SECTIONS.income.find((s) => s.key === 'revenue')
  const invJson = { other_income: 1.5e8, credit_impairment_income: -2e8, credit_impairment_loss: 2e8, asset_impairment_income: null }
  const invSolo = buildSectionRows('investment_income', invDef?.fields ?? {}, invJson)
  const invDup = buildSectionRows('investment_income', invDef?.fields ?? {}, invJson, { investment_income: invJson })
  const invLabels = invSolo.map((r) => `${r.label}=${r.value.toFixed(2)}`)
  check(
    'A8 新补科目有中文标签, 损失以负数展示',
    invLabels.includes('其他收益=1.50') && invLabels.includes('信用减值损失=-2.00') && !invSolo.some((r) => r.label === 'credit_impairment_income'),
    invLabels.join(','),
  )
  check(
    'A8a 旧键与带符号键并存 → 旧键不重复展示; 带符号键为空时旧键照常展示',
    invSolo.some((r) => r.key === 'credit_impairment_loss') && !invDup.some((r) => r.key === 'credit_impairment_loss'),
  )
  const profJson = { impairment_loss_on_assets: 4e8, net_profit: 9e8 }
  const profNew = buildSectionRows('profit', profDef?.fields ?? {}, profJson, {
    investment_income: { asset_impairment_income: -4e8 },
  })
  const profOld = buildSectionRows('profit', profDef?.fields ?? {}, profJson, { investment_income: { asset_impairment_income: null } })
  const revLabels = buildSectionRows('revenue', revDef?.fields ?? {}, { rd_expense: 3e8 }).map((r) => r.label)
  check(
    'A8b 资产减值旧键同理; 研发费用有标签',
    !profNew.some((r) => r.key === 'impairment_loss_on_assets') && profOld.some((r) => r.key === 'impairment_loss_on_assets') && revLabels.includes('研发费用'),
    revLabels.join(','),
  )

  check('A5 空 JSON/null → rows 空', buildSectionRows('investing', {}, {}) === undefined || buildSectionRows('investing', {}, {}).length === 0)
  check(
    'A5b 空 JSON 标 empty 由 rows.length=0 推出',
    buildSectionRows('investing', STMT_SECTIONS.cashflow.find((s) => s.key === 'investing')?.fields ?? {}, {}).length === 0,
  )

  check('A6 期次标签', periodLabel('2026-09-30') === '2026年三季报' && periodLabel('2025-12-31') === '2025年报' && periodLabel('2026-06-30') === '2026年中报' && periodLabel('2026-03-31') === '2026年一季报')
  check('A7 上年同期', priorYearDate('2026-09-30') === '2025-09-30' && priorYearDate('bad') === null)
}

// ===== B. 真实数据 (000958 全链路) =====
{
  const { getFinancialOverview } = await import('../lib/financials.ts')
  const ov = await getFinancialOverview('000958')
  check('B1 期次数 ≥3 且倒序', ov.periods.length >= 3 && ov.periods.every((p, i) => i === 0 || ov.periods[i - 1].statDate > p.statDate), `periods=${ov.periods.length}`)
  check('B2 期次标签带 has 标记', ov.periods[0].has.income === true)

  const rev = ov.metrics.find((m) => m.key === 'revenue')
  check(
    'B3 营业总收入=亿元量级且两位小数',
    rev !== undefined && rev.value !== null && rev.value > 0 && rev.value < 1000 && Math.round(rev.value * 100) / 100 === rev.value,
    `value=${rev?.value}`,
  )
  check('B4 指标齐全 (7 项)', ov.metrics.length === 7, ov.metrics.map((m) => m.key).join(','))

  const npYoy = ov.metrics.find((m) => m.key === 'np')?.yoy
  check('B5 归母净利同比有值 (上年同期存在)', npYoy !== null, `yoy=${npYoy}`)

  const cur = ov.current
  check('B6 当期三表 income 至少非空', cur !== null && cur.income !== null && cur.income.some((s) => !s.empty), `statDate=${cur?.statDate}`)
  const revSection = cur?.income?.find((s) => s.key === 'revenue')
  const oiRow = revSection?.rows.find((r) => r.key === 'overall_income')
  check('B7 收入节含营业总收入行 (亿元两位小数)', oiRow !== undefined && oiRow.label === '营业总收入' && oiRow.value !== null && oiRow.value > 0 && oiRow.value < 1e5 && Math.round(oiRow.value * 100) / 100 === oiRow.value, `value=${oiRow?.value}`)

  // 利润流向图: 随当期下发, 金额亿元, 与指标卡同源
  const flow = cur?.flow
  const revNode = flow?.nodes.find((n) => n.id === 'revenue')
  check(
    'B11 当期带利润流向图 (节点/流带/截断尾/亏损标记齐全)',
    flow !== null && flow !== undefined && flow.nodes.length > 0 && flow.links.length > 0 && Array.isArray(flow.tail) && typeof flow.deficit === 'boolean',
    flow === null ? 'null' : `nodes=${flow?.nodes.length} links=${flow?.links.length} tail=${flow?.tail.length} deficit=${flow?.deficit}`,
  )
  check(
    'B12 流向图营业总收入 (亿) 与指标卡一致',
    revNode !== undefined && rev?.value !== null && rev.value > 0 && Math.abs(revNode.value - rev.value) < 0.01,
    `flow=${revNode?.value.toFixed(2)} metric=${rev?.value}`,
  )
  const conservationOk = (f: NonNullable<typeof flow>): boolean =>
    f.nodes.every((n) => {
      const inbound = f.links.filter((l) => l.target === n.id).reduce((a, l) => a + l.value, 0)
      const outbound = f.links.filter((l) => l.source === n.id).reduce((a, l) => a + l.value, 0)
      return Math.abs(Math.max(inbound, outbound) - n.value) <= 0.005
    })
  check('B13 流向图逐节点进出守恒', flow !== null && flow !== undefined && conservationOk(flow))

  // 主营构成 → 收入来源: 「其中：…」细分不单列, 「其他(补充)」归入「其他」; 季报未披露主营构成时借最近一期的结构并标注估算
  const sourcesOfFlow = (f: NonNullable<typeof flow>): typeof f.nodes => f.nodes.filter((n) => n.role === 'source')
  const mdFlow = (await getFinancialOverview('000333', '2026-06-30')).current?.flow ?? null
  const mdSrc = mdFlow === null ? [] : sourcesOfFlow(mdFlow)
  check(
    'B14 主营构成 (美的 2026中报): 来源不含「其中」细分与「其他(补充)」, 合计 = 营业总收入',
    mdFlow !== null && mdFlow.source.kind === 'segment' && mdSrc.length >= 3 && mdSrc.every((n) => !/^其中/.test(n.label) && n.label !== '其他(补充)' && n.estimated !== true) && Math.abs(mdSrc.reduce((a, n) => a + n.value, 0) - mdFlow.revenue) < 1e-6,
    mdSrc.map((n) => `${n.label} ${n.value.toFixed(2)}`).join(' / '),
  )
  const mqFlow = (await getFinancialOverview('000333', '2026-09-30')).current?.flow ?? null
  const mqSrc = mqFlow === null ? [] : sourcesOfFlow(mqFlow)
  check(
    'B15 三季报未披露主营构成: 借最近一期结构折算, 来源全部标注估算',
    mqFlow !== null && mqFlow.source.kind === 'estimate' && mqFlow.source.refLabel === '2026年中报' && mqSrc.length >= 2 && mqSrc.every((n) => n.estimated === true) && Math.abs(mqSrc.reduce((a, n) => a + n.value, 0) - mqFlow.revenue) < 1e-6 && mqFlow.notes.some((n) => n.includes('估算')),
    `${mqFlow?.source.kind ?? '-'} ${mqFlow?.source.refLabel ?? ''} · ${mqSrc.map((n) => `${n.label} ${n.value.toFixed(2)}`).join(' / ')}`,
  )
  const mtFlow = (await getFinancialOverview('600519', '2026-09-30')).current?.flow ?? null
  const mtCost = (label: string): number | undefined => mtFlow?.nodes.find((n) => n.role === 'cost' && n.label === label)?.value
  const mtRetained = mtFlow?.nodes.find((n) => n.id === 'retained')?.value
  const mtParent = mtFlow?.nodes.find((n) => n.id === 'parent')?.value ?? mtFlow?.nodes.find((n) => n.id === 'np')?.value
  check(
    'B16 分红与利息拆开 (茅台 2026三季报): 留存 = 归母 − 分红 − 利息',
    mtCost('分红') !== undefined && mtCost('分红') > 0 && mtCost('利息') !== undefined && mtCost('利息') > 0 && mtCost('分红及付息') === undefined && mtRetained !== undefined && mtParent !== undefined && Math.abs(mtParent - (mtCost('分红') ?? 0) - (mtCost('利息') ?? 0) - mtRetained) < 1e-6 && mtFlow?.notes.some((n) => n.includes('除权除息日')) === true,
    `归母 ${mtParent?.toFixed(2)} · 分红 ${mtCost('分红')?.toFixed(2)} · 利息 ${mtCost('利息')?.toFixed(2)} · 留存 ${mtRetained?.toFixed(2)}`,
  )

  // 缺节容忍: 找一期三表不全的数据源直接断言 sections.empty 逻辑已覆盖; 这里断言空节 rows=0
  const emptySections = [...(cur?.income ?? []), ...(cur?.balance ?? []), ...(cur?.cashflow ?? [])].filter((s) => s.empty)
  check('B8 空节 rows 为空且 empty=true', emptySections.every((s) => s.rows.length === 0), `empty=${emptySections.length}`)

  // 指定期次参数路由到对应期
  const older = ov.periods[2]
  if (older !== undefined) {
    const ov2 = await getFinancialOverview('000958', older.statDate)
    check('B9 period 参数生效', ov2.current?.statDate === older.statDate, `${ov2.current?.statDate}`)
  }

  // 无财报股票 → 404 MarketError (动态找一只无 stmt_income 的股票)
  const noStmt = await prisma.$queryRawUnsafe<{ code: string }[]>(
    'SELECT s.code FROM stocks s LEFT JOIN stmt_income i ON i.symbol = s.code WHERE i.symbol IS NULL LIMIT 1',
  )
  const noStmtCode = noStmt[0]?.code
  if (noStmtCode === undefined) {
    console.log('SKIP  B10 (全部股票都有财报数据)')
  } else {
    try {
      await getFinancialOverview(noStmtCode)
      check('B10 无财报股票抛 404', false, '未抛错')
    } catch (e) {
      const status = typeof e === 'object' && e !== null && 'status' in e && typeof e.status === 'number' ? e.status : undefined
      const message = e instanceof Error ? e.message : ''
      check('B10 无财报股票抛 404', status === 404 && message.includes('暂无财报'), message)
    }
  }
}

// ===== C. HTTP =====
{
  try {
    const r = await fetch('http://localhost:3000/api/market/financials/000958', { signal: AbortSignal.timeout(4000) })
    check('C1 财报路由未登录 401', r.status === 401, `status=${r.status}`)
  } catch {
    console.log('SKIP  C1 (dev 服务器未运行)')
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
