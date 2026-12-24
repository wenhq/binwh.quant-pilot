// FCFF 估值引擎回归:
// A. 纯引擎: 目标价解析/中位数/折现数学/推导链(股本·EPS反推·插值·fade)/无未来函数
// B. Prisma 映射烟测 + 真实数据曲线合理性 (600546)
// C. HTTP: 估值路由挂载 + 未登录 401 (dev server 未运行则 skip)
import 'dotenv/config'
import { prisma } from '../lib/prisma.ts'
import {
  buildDcfDetail,
  buildValuationCurve,
  DEFAULT_VALUATION_PARAMS,
  discountFcff,
  median,
  parseTargetPrice,
  ageWeight,
  weightedMedian,
  dedupByBrokerLatest,
  WEIGHT_TIERS,
  type ForecastRow,
} from '../lib/valuation.ts'

const results: { label: string; ok: boolean }[] = []
function check(label: string, ok: boolean, detail = ''): void {
  results.push({ label, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
}
const near = (a: number, b: number, eps = 1e-6): boolean => Math.abs(a - b) < eps

// ===== A1 目标价解析 =====
check('A1a parseTargetPrice("23.94元")=23.94', parseTargetPrice('23.94元') === 23.94)
check('A1b parseTargetPrice("23.94-26.5元")=23.94', parseTargetPrice('23.94-26.5元') === 23.94)
check('A1c parseTargetPrice("维持")=null', parseTargetPrice('维持') === null)
check('A1d parseTargetPrice(null)=null', parseTargetPrice(null) === null)

// ===== A2 中位数 =====
check('A2 median 奇数/偶数/空', median([1, 2, 3]) === 2 && median([1, 2, 3, 4]) === 2.5 && median([]) === null)

// ===== A3 折现数学 (手工复算) =====
// 净利 [100,110]亿, 股本 10亿股, r=10%, g=2%, 再投 40%, 显性 2 年
// FCFF=[60,66]; PV显性=60/1.1+66/1.21; TV=66*1.02/0.08; PV(TV)=TV/1.21; 每股=(PV+PVTV)/10
{
  const params = { ...DEFAULT_VALUATION_PARAMS, discountRate: 0.1, terminalGrowth: 0.02, reinvestRate: 0.4, horizonYears: 2 }
  const d = discountFcff(
    [
      { year: 2025, netProfit: 100, source: 'median' },
      { year: 2026, netProfit: 110, source: 'median' },
    ],
    10,
    params,
  )
  const pvE = 60 / 1.1 + 66 / 1.21
  const tv = (66 * 1.02) / 0.08
  const pvT = tv / 1.21
  check(
    'A3 DCF 数学与手工复算一致',
    d !== null &&
      near(d.pvExplicit, pvE) &&
      near(d.terminalValue, tv) &&
      near(d.pvTerminal, pvT) &&
      near(d.perShare, (pvE + pvT) / 10),
    d ? `perShare=${d.perShare.toFixed(4)}` : 'null',
  )
  check('A3b r<=g 返回 null', discountFcff([{ year: 2025, netProfit: 10, source: 'median' }], 10, { ...DEFAULT_VALUATION_PARAMS, discountRate: 0.02, terminalGrowth: 0.03 }) === null)
}

// ===== A4 全链路场景: 股本推导/EPS反推/插值/衰减/无未来函数 =====
{
  const forecasts: ForecastRow[] = [
    // R1 (2020-06-15): 2020 双全(股本=10亿), 2021 仅净利(12亿), 2023 仅净利(16亿) → 2022 插值
    { publishDate: '2020-06-15', year: 2020, revenue: null, netProfit: 10, eps: 1.0 },
    { publishDate: '2020-06-15', year: 2021, revenue: null, netProfit: 12, eps: null },
    { publishDate: '2020-06-15', year: 2023, revenue: null, netProfit: 16, eps: null },
    // R2 (2024-06-15): 2024 双全(股本=20亿, 反映送转)
    { publishDate: '2024-06-15', year: 2024, revenue: null, netProfit: 40, eps: 2.0 },
  ]
  const closes: { month: string; close: number }[] = []
  for (let m = new Date(Date.UTC(2019, 0)); m <= new Date(Date.UTC(2025, 11)); m.setUTCMonth(m.getUTCMonth() + 1)) {
    closes.push({ month: m.toISOString().slice(0, 7), close: 10 })
  }
  const now = new Date('2026-01-10T00:00:00Z')
  const { curve, latest } = buildValuationCurve(forecasts, closes, DEFAULT_VALUATION_PARAMS, now)

  const at = (month: string) => curve.find((p) => p.month === month)
  check('A4a 曲线起点=首报告月(2020-06)', curve.length > 0 && curve[0].month === '2020-06', curve[0]?.month)

  const p2106 = at('2021-06')
  check(
    'A4b 窗口内用 R1: 股本推导=10亿 且有估值',
    p2106 !== undefined && p2106.shares === 10 && p2106.value !== null && p2106.reports > 0,
    p2106 ? `shares=${p2106.shares} value=${p2106.value}` : 'missing',
  )
  check(
    'A4b2 总口径: 估值总量>0, 市值=价×股本=100亿',
    p2106 !== undefined && p2106.valuationTotal !== null && p2106.valuationTotal > 0 && p2106.marketCap === 100,
    p2106 ? `valuationTotal=${p2106.valuationTotal} marketCap=${p2106.marketCap}` : 'missing',
  )

  // 2021-06 的估值明细应含 EPS 反推(2022 无任何直接值 → 由 2021/2023 插值) — 检查 latest 之外用中间月不可得,
  // 改为断言: 2021-06 估值 > 0 且 2023-06 (R1 已出窗 1085 天, R2 未发布) 无估值
  const p2306 = at('2023-06')
  check('A4c 无未来函数: 2023-06 (R1 出窗/R2 未发) value=null', p2306 !== undefined && p2306.value === null && p2306.reports === 0)

  const p2412 = at('2024-12')
  check(
    'A4d 送转识别: 2024-12 股本=R2 的 20亿',
    p2412 !== undefined && p2412.shares === 20 && p2412.value !== null,
    p2412 ? `shares=${p2412.shares}` : 'missing',
  )

  check(
    'A4e latest 分解: 截至月=2024-12 且含 fade 外推年',
    latest !== null && latest.asOf === '2024-12' && latest.years.some((y) => y.source === 'fade'),
    latest ? `${latest.asOf} sources=[${latest.years.map((y) => y.source).join(',')}]` : 'null',
  )

  const noNaN = curve.every(
    (p) =>
      (p.value === null || Number.isFinite(p.value)) &&
      (p.price === null || Number.isFinite(p.price)) &&
      (p.valuationTotal === null || Number.isFinite(p.valuationTotal)) &&
      (p.marketCap === null || Number.isFinite(p.marketCap)),
  )
  check('A4f 全曲线无 NaN', noNaN)

  // 不变量: 每个有值的月份, 总量口径自洽 —— 估值总量 = 每股价值 × 股本, 市值 = 月收盘 × 股本
  // 容差: 每股值先舍入到 2 位再乘股本, 最大累积误差 0.005×股本
  const invariant = curve.every((p) => {
    if (p.shares === null || p.shares <= 0) {
      return p.valuationTotal === null && p.marketCap === null
    }
    const tol = 0.005 * p.shares + 0.01
    const vOk = p.value === null || p.valuationTotal === null || Math.abs(p.valuationTotal - p.value * p.shares) < tol
    const cOk = p.price === null || p.marketCap === null || Math.abs(p.marketCap - p.price * p.shares) < tol
    return vOk && cOk
  })
  check('A4g 总口径自洽: 估值总量=每股×股本, 市值=价×股本', invariant)
}

// ===== A5 buildDcfDetail 价值估算明细 =====
{
  const base = { publishDate: '2026-01-15', year: 2025, revenue: null, netProfit: 10, eps: null }
  const fcs = (year: number, np: number | null, eps: number | null = null): ForecastRow => ({
    publishDate: '2026-01-15', year, revenue: null, netProfit: np, eps,
  })
  const dcf = buildDcfDetail(
    [
      { ...base, year: 2024, netProfit: 8 },
      fcs(2025, 10), fcs(2026, 12), fcs(2027, 15), fcs(2028, 17),
    ],
    DEFAULT_VALUATION_PARAMS,
    new Date('2026-06-01T00:00:00Z'),
  )
  check('A5a 历史段=10 年, 预测段=3 年', dcf.history.length === 10 && dcf.forecast.length === 3)
  check(
    'A5b 历史段年份连续: 2016..2025',
    dcf.history[0].year === 2016 && dcf.history[9].year === 2025 && dcf.history.every((h, i) => h.year === 2016 + i),
  )
  check(
    'A5c 预测段年份=2026..2028 且标签带 E',
    dcf.forecast.map((f) => f.label).join(',') === '2026E,2027E,2028E',
    dcf.forecast.map((f) => f.label).join(','),
  )
  const h24 = dcf.history.find((h) => h.year === 2024)
  check('A5d 历史净利=研报披露中位', h24 !== undefined && h24.netProfit === 8)
  const h25 = dcf.history.find((h) => h.year === 2025)
  check('A5e 历史增长率=与上年同比', h25 !== undefined && h25.growth === 25, h25?.growth?.toString())
  const f26 = dcf.forecast[0]
  check('A5f 预测净利=一致预期值', f26.netProfit === 12)
  check('A5l 首个预测年增长率对最后一个实际年度', f26.growth === 20, f26.growth?.toString())
  check(
    'A5g 预测 FCF=FCFF=净利×(1−再投率)',
    f26.fcf === Math.round(12 * 0.65 * 100) / 100 && f26.fcff === Math.round(12 * 0.65 * 100) / 100,
    `fcf=${f26.fcf} fcff=${f26.fcff}`,
  )
  check('A5h 历史 FCF/FCFF 为 null (无三表明细)', dcf.history.every((h) => h.fcf === null && h.fcff === null))
  const f28 = dcf.forecast[2]
  check('A5i 预测段 YoY 增长率', f28.growth === Math.round(((17 - 15) / 15) * 10000) / 100, f28.growth?.toString())
  const noData = buildDcfDetail([fcs(2027, null)], DEFAULT_VALUATION_PARAMS, new Date('2026-06-01T00:00:00Z'))
  check('A5j 无披露年份净利=null', noData.forecast[1].netProfit === null, noData.forecast[1].netProfit?.toString())
  const epsDcf = buildDcfDetail(
    [
      // 2026 双全行提供中位股本 (100/2=50); 2027 仅披露 EPS=1 → 净利 = 1×50
      { publishDate: '2026-01-15', year: 2026, revenue: null, netProfit: 100, eps: 2 },
      { publishDate: '2026-01-15', year: 2027, revenue: null, netProfit: null, eps: 1 },
    ],
    DEFAULT_VALUATION_PARAMS,
    new Date('2026-06-01T00:00:00Z'),
  )
  check('A5k 缺净利年份按 EPS×中位股本推导', epsDcf.forecast[1].netProfit === 50, epsDcf.forecast[1].netProfit?.toString())
  const brokerDcf = buildDcfDetail(
    [
      { publishDate: '2026-01-15', year: 2026, revenue: null, netProfit: 12, eps: null, broker: '中泰', title: 'T1', url: 'https://finance.sina.com.cn/r1' },
      { publishDate: '2026-02-01', year: 2026, revenue: null, netProfit: 14, eps: null, broker: '国信' },
      { publishDate: '2026-03-01', year: 2026, revenue: null, netProfit: 12, eps: null, broker: '中泰' },
    ],
    DEFAULT_VALUATION_PARAMS,
    new Date('2026-06-01T00:00:00Z'),
  )
  const b26 = brokerDcf.forecast[0]
  check(
    'A5m 机构数去重计数 + 逐机构贡献只列去重后最新',
    b26.brokerCount === 2 && b26.contributors.length === 2 && b26.contributors.every((c) => c.broker !== '中泰' || c.publishDate === '2026-03-01'),
    `count=${b26.brokerCount} rows=${b26.contributors.length}`,
  )
  check('A5n 仅 EPS 年份贡献标注 eps', epsDcf.forecast[1].contributors.length === 1 && epsDcf.forecast[1].contributors[0].kind === 'eps')
  check('A5o 无披露年机构数=null', noData.forecast[1].brokerCount === null && noData.forecast[1].contributors.length === 0)
}

// ===== A6 聚合: 软时间衰减权重 + 机构去重 =====
{
  // A6a 权重分档边界
  check('A6a 权重分档: 0/90/180/540/541 天 → 1/1/0.5/0.3/0', ageWeight(0) === 1 && ageWeight(90) === 1 && ageWeight(91) === 0.5 && ageWeight(180) === 0.5 && ageWeight(181) === 0.3 && ageWeight(540) === 0.3 && ageWeight(541) === 0)
  check('A6b WEIGHT_TIERS 三档齐全', WEIGHT_TIERS.length === 3 && WEIGHT_TIERS[0].weight === 1 && WEIGHT_TIERS[1].weight === 0.5 && WEIGHT_TIERS[2].weight === 0.3)

  // A6c 加权中位数手算: 值 [10,20,30], 权重 [1,0.5,0.3] → 总权重1.8, 半程0.9, 累积1→10 (1.0≥0.9) → 10
  const wm = weightedMedian([10, 20, 30], [1, 0.5, 0.3])
  check('A6c 加权中位数 手算[10,20,30]w[1,.5,.3]=10', wm === 10, wm?.toString())
  // 权重反向 [0.3,0.5,1] → 总1.8, 半程0.9, 累积: 0.3<0.9, +0.5=0.8<0.9, +1=1.8≥0.9 → 30
  const wm2 = weightedMedian([10, 20, 30], [0.3, 0.5, 1])
  check('A6d 加权中位数 权重反向=30', wm2 === 30, wm2?.toString())
  check('A6e 加权中位数 空/全零权重=null', weightedMedian([], []) === null && weightedMedian([1, 2], [0, 0]) === null)

  // A6f 机构去重: 同机构同年留最新, 无机构不去重
  const dd = dedupByBrokerLatest([
    { ts: 1, year: 2026, broker: '中泰' },
    { ts: 2, year: 2026, broker: '中泰' },
    { ts: 3, year: 2026, broker: '国信' },
    { ts: 4, year: 2026, broker: null },
    { ts: 5, year: 2026, broker: null },
  ] as { ts: number; year: number; broker: string | null }[])
  check(
    'A6f dedup: 同机构同年留最新 + 无机构全留',
    dd.length === 4 && dd.find((r) => r.broker === '中泰')?.ts === 2 && dd.filter((r) => r.broker === null).length === 2,
    `len=${dd.length}`,
  )

  // A6g 软衰减影响一致净利: 同一年两条预测, 最新值权重1、旧值权重0.3 → 加权中位落在旧值一侧
  // 值 [100(旧,180天前), 120(新,当天)], 权重 [0.3, 1] → 总1.3, 半程0.65, 累积0.3<0.65, +1=1.3≥0.65 → 120
  const dec = buildDcfDetail(
    [
      { publishDate: '2025-12-01', year: 2026, revenue: null, netProfit: 100, eps: null },
      { publishDate: '2026-06-01', year: 2026, revenue: null, netProfit: 120, eps: null },
    ],
    DEFAULT_VALUATION_PARAMS,
    new Date('2026-06-01T00:00:00Z'),
  )
  check('A6g 软衰减加权中位=新值120 (旧值100权重0.3被压过)', dec.forecast[0].netProfit === 120, dec.forecast[0].netProfit?.toString())

  // A6h 旧值权重占优时结果偏向旧值: 两条, 旧值权重1、新值权重0.3 → 加权中位=旧值
  const dec2 = buildDcfDetail(
    [
      { publishDate: '2026-05-20', year: 2026, revenue: null, netProfit: 100, eps: null },
      { publishDate: '2025-12-01', year: 2026, revenue: null, netProfit: 120, eps: null },
    ],
    DEFAULT_VALUATION_PARAMS,
    new Date('2026-06-01T00:00:00Z'),
  )
  check('A6h 软衰减加权中位=旧值100 (新值120权重0.3)', dec2.forecast[0].netProfit === 100, dec2.forecast[0].netProfit?.toString())

  // A6i 窗口硬截断: 540 天外的行即使权重再高也不进聚合
  const dec3 = buildDcfDetail(
    [
      { publishDate: '2024-06-01', year: 2026, revenue: null, netProfit: 999, eps: null },
      { publishDate: '2026-05-20', year: 2026, revenue: null, netProfit: 100, eps: null },
    ],
    DEFAULT_VALUATION_PARAMS,
    new Date('2026-06-01T00:00:00Z'),
  )
  check('A6i 窗口截断: 540天外(999)不参与, 结果=100', dec3.forecast[0].netProfit === 100, dec3.forecast[0].netProfit?.toString())
}

// ===== B. Prisma 映射烟测 + 真实数据 =====
{
  const reportCount = await prisma.report.count()
  const forecastCount = await prisma.reportForecast.count()
  check('B1 reports/report_forecast Prisma 模型可查询', reportCount > 50_000 && forecastCount > 100_000, `${reportCount}/${forecastCount}`)

  const one = await prisma.report.findFirst({ where: { stockCode: '600546', analyzed: 1, publishDate: { not: null } }, orderBy: { publishDate: 'desc' } })
  check('B2 600546 有已分析研报', one !== null, one?.publishDate?.toISOString().slice(0, 10) ?? '')

  if (one) {
    const reports = await prisma.report.findMany({
      where: { stockCode: '600546', analyzed: 1, publishDate: { not: null } },
      orderBy: { publishDate: 'asc' },
      select: { id: true, publishDate: true },
    })
    const forecastsRaw = await prisma.reportForecast.findMany({
      where: { reportId: { in: reports.map((r) => r.id) } },
      select: { reportId: true, year: true, netProfit: true, eps: true, revenue: true },
    })
    const pd = new Map(reports.map((r) => [r.id, r.publishDate]))
    const forecasts: ForecastRow[] = forecastsRaw.flatMap((f) => {
      const d = pd.get(f.reportId)
      return d === null || d === undefined
        ? []
        : [{
            publishDate: d.toISOString().slice(0, 10),
            year: f.year,
            revenue: f.revenue === null ? null : Number(f.revenue),
            netProfit: f.netProfit === null ? null : Number(f.netProfit),
            eps: f.eps === null ? null : Number(f.eps),
          }]
    })
    const monthly = await prisma.stockMonthlyKline.findMany({
      where: { stockId: (await prisma.stock.findUnique({ where: { code: '600546' } }))?.id ?? -1 },
      orderBy: { tradeDate: 'asc' },
      select: { tradeDate: true, close: true, adjFactor: true },
    })
    const latestAdj = monthly.length > 0 ? Number(monthly[monthly.length - 1].adjFactor ?? 0) : 0
    const closes = monthly.flatMap((k) => {
      const c = Number(k.close)
      const adj = Number(k.adjFactor ?? 0)
      const ratio = adj > 0 && latestAdj > 0 ? adj / latestAdj : 1
      return Number.isFinite(c) ? [{ month: k.tradeDate.toISOString().slice(0, 7), close: c * ratio }] : []
    })
    const { curve, latest } = buildValuationCurve(forecasts, closes)
    const withValue = curve.filter((p) => p.value !== null)
    check(
      'B3 600546 真实曲线: 月数>100 且有值占比>30%',
      curve.length > 100 && withValue.length / curve.length > 0.3,
      `months=${curve.length} valued=${withValue.length}`,
    )
    check(
      'B4 latest 每股估值有限且为正',
      latest !== null && Number.isFinite(latest.perShare) && latest.perShare > 0 && latest.perShare < 10_000,
      latest ? `perShare=${latest.perShare}` : 'null',
    )
    const badShare = curve.find((p) => p.shares !== null && (p.shares <= 0 || p.shares > 1_000))
    check('B5 推导股本量级合理 (0, 1000亿股]', badShare === undefined)
  }
}

// ===== C. HTTP 路由 (可选) =====
{
  try {
    const r = await fetch('http://localhost:3000/api/market/valuation/600546', { signal: AbortSignal.timeout(4000) })
    check('C1 估值路由未登录返回 401', r.status === 401, `status=${r.status}`)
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
