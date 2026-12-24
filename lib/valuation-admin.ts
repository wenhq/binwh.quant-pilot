import 'server-only'
import { prisma } from '@/lib/prisma'
import { Prisma } from '@/.opensaas/prisma-client/client.ts'
import { inferBoard } from '@/lib/industry'

/**
 * 估值计算表聚合 — 管理台 /admin/valuation。
 *
 * 2026-12 起: FCFF 计算逻辑迁移到 Python (binwh.stockdb-bridge 侧),
 * 本模块不再做估值计算, 只聚合 Python 落库的结果表:
 * - valuation_latest — 每股最新快照 (status: ok/no_reports/gated/cyclical_unvalued/cdr),
 *   per_share=每股内在价值, params/coverage/missing 为 JSON 明细;
 * - valuation_curve_monthly — 逐月快照 (value=每股内在价值, price=当月收盘)。
 * upside 由最新月 curve 行自算: (value - price) / price × 100, 正=低估。
 */

export interface ValuationRow {
  code: string
  name: string | null
  /** 行业分类 (Python 端参数来源解析的申万行业) */
  industry: string | null
  /** 代码前缀推断的上市板块 */
  board: string
  /** 估值状态: ok=可估值, 其余为未估值原因 (no_reports/gated/low_coverage/cyclical_unvalued/cdr) */
  status: string
  /** 估值数据月份 (as_of, 'YYYY-MM') */
  asOf: string | null
  perShare: number | null
  /** 最新价 (最新月 curve 收盘) */
  price: number | null
  /** 折价率: (内在价值-价格)/价格, 正值=低估, 负值=高估 */
  upside: number | null
  /** 终值依赖度: pv_terminal / equity_value (Python 口径, ok 行才有) */
  terminalShare: number | null
  /** 是否有目标价 (机构一致预期中枢) */
  hasTarget: boolean
  targetMedian: number | null
  reports: number
  withTargetPrice: number
  lastReport: string | null
  /** 估值参数 (g/r/reinvest) */
  params: { g: number | null; r: number | null; reinvest: number | null } | null
  /** 蒙特卡洛 (valuation_mc, 仅 reinvest 有 TTM 值的票): P(undervalued)=P(内在价值>现价), % */
  mcProbUndervalued: number | null
  /** MC 区间带 (p5 ~ p95, 元/股); null = 未模拟 (capex fallback 票) */
  mcP5: number | null
  mcP95: number | null
  /** MC p50 中位 (元/股) */
  mcP50: number | null
}

interface CurveRow {
  stock_code: string
  month: string
  price: number | null
  value: number | null
}

interface LatestRow {
  stock_code: string
  name: string | null
  industry: string | null
  status: string
  as_of: string | null
  per_share: number | null
  pv_terminal: number | null
  equity_value: number | null
  paramsJson: string | null
  coverageJson: string | null
}

export interface ValuationTableResult {
  /** Python 快照批次标识 */
  runId: string | null
  /** Python 计算时间 (最新批次 computed_at) */
  fetchedAt: string
  /** 全部有快照的股票数 (含未估值) */
  total: number
  /** 估值成功 (status=ok) 的行数 */
  valued: number
  /** 行业覆盖率 (ok 行中 industry 非空占比) */
  industryCoverage: number
  rows: ValuationRow[]
}

/** 安全解析 JSON (json 列以字符串取出) */
function parseJson(raw: string | null): Record<string, unknown> | null {
  if (raw === null || raw === '') return null
  try {
    const v = JSON.parse(raw) as unknown
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const numOrNull = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
}

interface McRow {
  stock_code: string
  prob_undervalued: number | null
  p5: number | null
  p50: number | null
  p95: number | null
}

export async function getValuationTable(): Promise<ValuationTableResult> {
  // 最新月 = curve 里最大的 month (快照随 Python 批次更新)
  const latestMonthRaw = await prisma.$queryRaw<{ m: string | null }[]>(
    Prisma.sql`SELECT MAX(month) AS m FROM valuation_curve_monthly`,
  )
  const latestMonth = latestMonthRaw[0]?.m ?? null

  const [latest, curve, runRow, mc] = await Promise.all([
    prisma.$queryRaw<LatestRow[]>(
      Prisma.sql`SELECT stock_code, name, industry, status, as_of, per_share, pv_terminal, equity_value,
        CAST(params AS CHAR) AS paramsJson, CAST(coverage AS CHAR) AS coverageJson
        FROM valuation_latest`,
    ),
    latestMonth === null
      ? Promise.resolve([] as CurveRow[])
      : prisma.$queryRaw<CurveRow[]>(
          Prisma.sql`SELECT stock_code, month, price, value FROM valuation_curve_monthly WHERE month = ${latestMonth}`,
        ),
    prisma.$queryRaw<{ run_id: string | null; computed_at: Date | null }[]>(
      Prisma.sql`SELECT run_id, MAX(computed_at) AS computed_at FROM valuation_latest GROUP BY run_id ORDER BY computed_at DESC LIMIT 1`,
    ),
    prisma.$queryRaw<McRow[]>(
      Prisma.sql`SELECT stock_code, prob_undervalued, p5, p50, p95 FROM valuation_mc`,
    ).catch(() => [] as McRow[]), // 表未建时 (首次跑 MC 前) 空降级
  ])

  // 最新月 curve 行 → price / value (每股内在价值)
  const curveByCode = new Map(curve.map((c) => [c.stock_code, c]))
  // MC 结果 → P(undervalued) / 区间
  const mcByCode = new Map(mc.map((m) => [m.stock_code, m]))

  const rows: ValuationRow[] = latest.map((r) => {
    const params = parseJson(r.paramsJson)
    const coverage = parseJson(r.coverageJson)
    const c = curveByCode.get(r.stock_code)
    const mcRow = mcByCode.get(r.stock_code)
    const price = numOrNull(c?.price)
    // 最新月 curve 的 value 即每股内在价值; value=NULL 的月视为无估值, 不用历史值兜底
    // (valuation_latest 数值全 NULL 的边界 ok 行, 以当月 curve 行为准; curve 也缺 → 无估值)
    const perShare = numOrNull(c?.value)
    const equityValue = numOrNull(r.equity_value)
    const pvTerminal = numOrNull(r.pv_terminal)
    const terminalShare =
      pvTerminal !== null && equityValue !== null && equityValue > 0 ? (pvTerminal / equityValue) * 100 : null
    const upside =
      perShare !== null && price !== null && price > 0 ? (perShare / price - 1) * 100 : null
    const targetMedian = numOrNull(coverage?.targetPriceMedian)
    const withTargetPrice = numOrNull(coverage?.withTargetPrice) ?? 0
    return {
      code: r.stock_code,
      name: r.name,
      industry: r.industry === '' ? null : r.industry,
      board: inferBoard(r.stock_code),
      status: r.status,
      asOf: r.as_of ?? latestMonth,
      perShare,
      price,
      upside,
      terminalShare,
      hasTarget: targetMedian !== null,
      targetMedian,
      reports: numOrNull(coverage?.reports) ?? 0,
      withTargetPrice: Math.round(withTargetPrice),
      lastReport: typeof coverage?.lastReport === 'string' ? coverage.lastReport : null,
      params: params
        ? { g: numOrNull(params.g), r: numOrNull(params.r), reinvest: numOrNull(params.reinvest) }
        : null,
      mcProbUndervalued: numOrNull(mcRow?.prob_undervalued),
      mcP5: numOrNull(mcRow?.p5),
      mcP50: numOrNull(mcRow?.p50),
      mcP95: numOrNull(mcRow?.p95),
    }
  })

  // 按低估排序: upside 降序 (正值越大越低估); 未估值按报告数垫底
  rows.sort(
    (a, b) =>
      (b.upside ?? Number.NEGATIVE_INFINITY) - (a.upside ?? Number.NEGATIVE_INFINITY) ||
      b.reports - a.reports,
  )

  const okRows = rows.filter((r) => r.status === 'ok')
  const withIndustry = okRows.filter((r) => r.industry !== null).length
  return {
    runId: runRow[0]?.run_id ?? null,
    fetchedAt: runRow[0]?.computed_at ? runRow[0].computed_at.toISOString() : new Date().toISOString(),
    total: rows.length,
    valued: okRows.length,
    industryCoverage: okRows.length > 0 ? Math.round((withIndustry / okRows.length) * 1000) / 10 : 0,
    rows,
  }
}
