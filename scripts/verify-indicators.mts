/**
 * 指标重算 + 周/月线聚合 回归验证（只读，不写库）。
 *
 * A. aggregatePeriods 精选用例（含核心不变量：周期线复权 == 日线逐日复权后重采样）
 * B. 真实库对照：日线聚合 vs stock_weekly_klines / stock_monthly_klines（旧 Python 服务写入）
 * C. 真实库对照：composeIndicatorFrame vs indicator_values（旧 Python 服务写入，
 *    取 etf-forward / index-none 各一个样本量最大的桶）
 *
 * 运行: pnpm exec tsx scripts/verify-indicators.mts
 */
import 'dotenv/config'
import { prisma } from '../lib/prisma.ts'
import { aggregatePeriods, type DailyBar } from '../lib/aggregation.ts'
import { adjustBars, type RawBar } from '../lib/adjust.ts'
import { composeIndicatorFrame } from '../lib/recalc.ts'

const results: { label: string; ok: boolean }[] = []
function check(label: string, ok: boolean, detail = ''): void {
  results.push({ label, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
}
const iso = (d: Date): string => d.toISOString().slice(0, 10)

// ===== A. 纯函数用例 =====
function bar(date: string, o: number, h: number, l: number, c: number, v: number, adj: number | null, amount: number | null = null): DailyBar {
  return { date, open: o, high: h, low: l, close: c, volume: v, amount, adjFactor: adj }
}

// A1 常规一周（因子恒定）
{
  const w = aggregatePeriods(
    [
      bar('2025-01-06', 10, 11, 9.5, 10.5, 100, 1),
      bar('2025-01-07', 10.5, 12, 10, 11, 100, 1),
      bar('2025-01-08', 11, 11.5, 10.5, 11.2, 100, 1),
      bar('2025-01-09', 11.2, 13, 11, 12.8, 100, 1),
      bar('2025-01-10', 12.8, 14, 12.5, 14, 100, 1, 5000),
    ],
    'W',
  )
  check(
    'A1 常规周: OHLC/成交量/期末日期',
    w.length === 1 &&
      w[0].tradeDate === '2025-01-10' &&
      w[0].open === 10 &&
      w[0].high === 14 &&
      w[0].low === 9.5 &&
      w[0].close === 14 &&
      w[0].volume === 500 &&
      w[0].adjFactor === 1,
  )
}

// A2 周内停牌行被过滤（volume=0 不进 OHLC、不计成交量）
{
  const w = aggregatePeriods(
    [
      bar('2025-01-06', 10, 11, 9.5, 10.5, 100, 1),
      bar('2025-01-07', 999, 999, 999, 999, 0, 1),
      bar('2025-01-08', 11, 11.5, 10.5, 11.2, 100, 1),
      bar('2025-01-09', 11.2, 13, 11, 12.8, 100, 1),
      bar('2025-01-10', 12.8, 14, 12.5, 14, 100, 1),
    ],
    'W',
  )
  check('A2 停牌行过滤: high=14/low=9.5/volume=400', w.length === 1 && w[0].high === 14 && w[0].low === 9.5 && w[0].volume === 400)
}

// A3 整周停牌 → 无 bar
{
  const w = aggregatePeriods([bar('2025-01-06', 10, 10, 10, 10, 0, 1)], 'W')
  check('A3 整周停牌无 bar', w.length === 0)
}

// A4 跨年周归周五所在周（2024-12-30 是周一）
{
  const w = aggregatePeriods(
    [
      bar('2024-12-30', 10, 10, 10, 10, 100, 1),
      bar('2024-12-31', 10, 10, 10, 10, 100, 1),
      bar('2025-01-02', 10, 10, 10, 10, 100, 1),
      bar('2025-01-03', 10, 10, 10, 10, 100, 1),
    ],
    'W',
  )
  check('A4 跨年周桶=2025-01-03', w.length === 1 && w[0].tradeDate === '2025-01-03')
}

// A5 核心不变量：周期线复权 == 日线逐日复权后重采样（除权跨周）
{
  const daily = [
    bar('2025-01-06', 20, 21, 19, 20, 100, 2, 1000),
    bar('2025-01-07', 20, 20.5, 19.5, 20.2, 100, 2, 1000),
    bar('2025-01-08', 10, 10.8, 9.9, 10.5, 200, 1, 1000), // 除权日
    bar('2025-01-09', 10.5, 11, 10.2, 10.8, 200, 1, 1000),
    bar('2025-01-10', 10.8, 11.5, 10.5, 11.2, 200, 1, 2000),
  ]
  const weekly = aggregatePeriods(daily, 'W')
  // 日线前复权
  const dailyRaw: RawBar[] = daily.map((b) => ({ date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, amount: b.amount, adj: b.adjFactor }))
  const dailyAdj = adjustBars(dailyRaw, 'forward')
  // 简单重采样（桶内 first/max/min/last/sum）
  const first = dailyAdj[0]
  const last = dailyAdj[dailyAdj.length - 1]
  const resampled = {
    open: first.open,
    high: Math.max(...dailyAdj.map((b) => b.high)),
    low: Math.min(...dailyAdj.map((b) => b.low)),
    close: last.close,
    volume: dailyAdj.reduce((s, b) => s + b.volume, 0),
    amount: dailyAdj.reduce((s, b) => s + (b.amount ?? 0), 0),
  }
  // 周线（期末因子归一存储）→ 用期末因子前复权还原
  const wRaw: RawBar = {
    date: weekly[0].tradeDate,
    open: weekly[0].open,
    high: weekly[0].high,
    low: weekly[0].low,
    close: weekly[0].close,
    volume: weekly[0].volume,
    amount: weekly[0].amount,
    adj: weekly[0].adjFactor,
  }
  const wAdj = adjustBars([wRaw], 'forward')[0]
  const eq = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9
  check(
    'A5 不变量: 周线复权 == 日线复权重采样',
    eq(wAdj.open, resampled.open) &&
      eq(wAdj.high, resampled.high) &&
      eq(wAdj.low, resampled.low) &&
      eq(wAdj.close, resampled.close) &&
      wAdj.volume === resampled.volume &&
      eq(wAdj.amount ?? 0, resampled.amount),
    `weeklyOpen=${wAdj.open} dailyOpen=${resampled.open}`,
  )
}

// A6 缺 adj_factor 显式抛错
{
  let threw = false
  try {
    aggregatePeriods([bar('2025-01-06', 10, 10, 10, 10, 100, null)], 'W')
  } catch {
    threw = true
  }
  check('A6 缺因子抛错', threw)
}

// A7 部分日 amount 为 null → 周线 amount 只累计有值日（×ratio）
{
  const w = aggregatePeriods(
    [
      bar('2025-02-03', 10, 10, 10, 10, 100, 1),
      bar('2025-02-04', 10, 10, 10, 10, 100, 1, 300),
      bar('2025-02-05', 10, 10, 10, 10, 100, 1),
      bar('2025-02-06', 10, 10, 10, 10, 100, 2, 100), // 因子 2 → 归一 ratio=1/2
      bar('2025-02-07', 10, 10, 10, 10, 100, 2),
    ],
    'W',
  )
  // 期末因子=2, 各行归一 ratio: 1,1,1,0.5,0.5 → amount = 300×0.5 + 100×1 = 250
  check('A7 amount 归一累计=250', w.length === 1 && w[0].amount !== null && Math.abs(w[0].amount - 250) < 1e-9, `amount=${w[0]?.amount}`)
}

// ===== B. 真实库: 聚合 vs 旧周/月线表 =====
async function loadStockDaily(stockId: number): Promise<DailyBar[]> {
  const rows = await prisma.stockDailyKline.findMany({
    where: { stockId },
    orderBy: { tradeDate: 'asc' },
    select: { tradeDate: true, open: true, high: true, low: true, close: true, volume: true, amount: true, adjFactor: true },
  })
  return rows.map((k) => ({
    date: iso(k.tradeDate),
    open: Number(k.open),
    high: Number(k.high),
    low: Number(k.low),
    close: Number(k.close),
    volume: Number(k.volume),
    amount: k.amount === null ? null : Number(k.amount),
    adjFactor: k.adjFactor === null ? null : Number(k.adjFactor),
  }))
}

async function comparePeriods(stockId: number, code: string): Promise<void> {
  const daily = await loadStockDaily(stockId)
  if (daily.length === 0) {
    console.log(`SKIP  B (${code} 无日线)`)
    return
  }
  for (const freq of ['W', 'M'] as const) {
    const table = freq === 'W' ? 'weekly' : 'monthly'
    const stored =
      freq === 'W'
        ? await prisma.stockWeeklyKline.findMany({ where: { stockId }, orderBy: { tradeDate: 'asc' } })
        : await prisma.stockMonthlyKline.findMany({ where: { stockId }, orderBy: { tradeDate: 'asc' } })
    if (stored.length === 0) {
      console.log(`SKIP  B ${table} (${code} 无存量数据)`)
      continue
    }
    const computed = aggregatePeriods(daily, freq)
    const byDate = new Map(computed.map((b) => [b.tradeDate, b]))
    let compared = 0
    let dateHit = 0
    let volHit = 0
    let priceOk = 0
    let adjOk = 0
    let amountOk = 0
    let maxPriceDiff = 0
    const badSamples: string[] = []
    for (const s of stored) {
      const c = byDate.get(iso(s.tradeDate))
      if (!c) continue
      compared++
      dateHit++
      const so = Number(s.open)
      const sh = Number(s.high)
      const sl = Number(s.low)
      const sc = Number(s.close)
      const pd = Math.max(Math.abs(c.open - so), Math.abs(c.high - sh), Math.abs(c.low - sl), Math.abs(c.close - sc))
      maxPriceDiff = Math.max(maxPriceDiff, pd)
      if (pd <= 0.002) priceOk++ // 存量表 3 位小数 + 浮点噪声
      if (Number(s.volume) === c.volume) volHit++
      if (Math.abs(Number(s.adjFactor) - c.adjFactor) <= 1e-6) adjOk++
      const sa = s.amount === null ? null : Number(s.amount)
      const amountMatch = (sa === null && c.amount === null) || (sa !== null && c.amount !== null && Math.abs(sa - c.amount) <= 0.002)
      if (amountMatch) amountOk++
      if (pd > 0.002 && badSamples.length < 3) {
        badSamples.push(`${iso(s.tradeDate)} stored(${so},${sh},${sl},${sc}) computed(${c.open.toFixed(3)},${c.high.toFixed(3)},${c.low.toFixed(3)},${c.close.toFixed(3)})`)
      }
    }
    const share = compared / stored.length
    check(
      `B1 ${code} ${table}线: 日期覆盖 ${compared}/${stored.length}`,
      share >= 0.99,
      `覆盖=${(share * 100).toFixed(1)}%`,
    )
    check(
      `B2 ${code} ${table}线: OHLC/量/额/因子一致率`,
      compared > 0 &&
        priceOk === compared &&
        volHit === compared &&
        adjOk === compared &&
        amountOk === compared,
      `OHLC ${priceOk}/${compared} maxDiff=${maxPriceDiff.toFixed(4)} vol ${volHit}/${compared} adj ${adjOk}/${compared} amount ${amountOk}/${compared}${badSamples.length ? ' | ' + badSamples.join(' ; ') : ''}`,
    )
  }
}

{
  // 选一只周线存量充足的股票（优先白马，找不到则取周线表任一股票）
  let stock: { id: number; code: string } | null = null
  for (const code of ['600519', '600036', '000001']) {
    const s = await prisma.stock.findUnique({ where: { code }, select: { id: true, code: true } })
    if (!s) continue
    const n = await prisma.stockWeeklyKline.count({ where: { stockId: s.id } })
    if (n > 200) {
      stock = s
      break
    }
  }
  if (!stock) {
    const anyWeekly = await prisma.stockWeeklyKline.findFirst({ orderBy: { tradeDate: 'desc' }, select: { stockId: true } })
    if (anyWeekly) {
      const s = await prisma.stock.findUnique({ where: { id: anyWeekly.stockId }, select: { id: true, code: true } })
      if (s) stock = s
    }
  }
  if (stock) await comparePeriods(stock.id, stock.code)
  else console.log('SKIP  B (无股票周线数据)')
}

// ===== C. 真实库: 指标重算 vs indicator_values =====
{
  const groups = await prisma.indicatorValue.groupBy({
    by: ['assetType', 'code', 'adjustMode'],
    _count: { _all: true },
  })
  const pick = (t: 'etf' | 'index', mode: string) =>
    groups
      .filter((g) => g.assetType === t && g.adjustMode === mode)
      .sort((a, b) => (b._count._all ?? 0) - (a._count._all ?? 0))[0]

  const wanted: { assetType: 'etf' | 'index'; adjustMode: 'forward' | 'none' }[] = [
    { assetType: 'etf', adjustMode: 'forward' },
    { assetType: 'index', adjustMode: 'none' },
  ]

  for (const w of wanted) {
    const g = pick(w.assetType, w.adjustMode)
    if (!g) {
      console.log(`SKIP  C (${w.assetType}/${w.adjustMode} 无存量桶)`)
      continue
    }
    const code = g.code
    // 与 recalc.loadDailyBars 同款加载（脚本内复制以保持只读）
    let bars: RawBar[]
    if (w.assetType === 'etf') {
      const e = await prisma.etf.findUnique({ where: { code }, select: { id: true } })
      if (!e) {
        console.log(`SKIP  C (etf ${code} 不在 etf 表)`)
        continue
      }
      const rows = await prisma.etfDailyKline.findMany({
        where: { etfId: e.id },
        orderBy: { tradeDate: 'asc' },
        select: { tradeDate: true, open: true, high: true, low: true, close: true, volume: true, amount: true, adjFactor: true },
      })
      bars = rows.map((k) => ({
        date: iso(k.tradeDate),
        open: Number(k.open),
        high: Number(k.high),
        low: Number(k.low),
        close: Number(k.close),
        volume: Number(k.volume),
        amount: k.amount === null ? null : Number(k.amount),
        adj: k.adjFactor === null ? null : Number(k.adjFactor),
      }))
    } else {
      const idx = await prisma.index.findUnique({ where: { code }, select: { id: true } })
      if (!idx) {
        console.log(`SKIP  C (index ${code} 不在 index 表)`)
        continue
      }
      const rows = await prisma.indexDailyKline.findMany({
        where: { indexId: idx.id },
        orderBy: { tradeDate: 'asc' },
        select: { tradeDate: true, open: true, high: true, low: true, close: true, volume: true, amount: true },
      })
      bars = rows.map((k) => ({
        date: iso(k.tradeDate),
        open: Number(k.open),
        high: Number(k.high),
        low: Number(k.low),
        close: Number(k.close),
        volume: Number(k.volume),
        amount: k.amount === null ? null : Number(k.amount),
        adj: null,
      }))
    }

    const frame = composeIndicatorFrame(bars, w.adjustMode)
    // 与 writeIndicatorBucket 同款过滤（五类全 null 剔除）
    const valid = frame.filter(
      (r) => r.macdDif !== null || r.rsi !== null || r.bollUpper !== null || r.keltnerUpper !== null || r.atr !== null,
    )
    const computedMap = new Map(valid.map((r) => [iso(r.tradeDate), r]))
    const stored = await prisma.indicatorValue.findMany({
      where: { assetType: w.assetType, code, adjustMode: w.adjustMode },
      orderBy: { tradeDate: 'asc' },
    })

    const tolR6 = 1.1e-6
    const tolR4 = 1.1e-4
    const fields: [keyof typeof valid[0], number, number][] = [
      ['macdDif', tolR6, 6],
      ['macdDea', tolR6, 6],
      ['macdHist', tolR6, 6],
      ['rsi', tolR4, 4],
      ['bollUpper', tolR6, 6],
      ['bollMid', tolR6, 6],
      ['bollLower', tolR6, 6],
      ['keltnerUpper', tolR6, 6],
      ['keltnerMid', tolR6, 6],
      ['keltnerLower', tolR6, 6],
      ['atr', tolR6, 6],
    ]

    let comparedDates = 0
    let matchedDates = 0
    let storedOnly = 0
    let computedOnly = 0
    let maxDiff = 0
    const worst: string[] = []
    for (const s of stored) {
      const c = computedMap.get(iso(s.tradeDate))
      if (!c) {
        storedOnly++
        if (worst.length < 3) worst.push(`storedOnly ${iso(s.tradeDate)}`)
        continue
      }
      comparedDates++
      let allOk = true
      for (const [field, tol] of fields) {
        const sv = s[field]
        const cv = c[field]
        const sn = sv === null ? null : Number(sv)
        const cn = cv === null ? null : (cv as number)
        if (sn === null && cn === null) continue
        if (sn === null || cn === null) {
          allOk = false
          continue
        }
        const d = Math.abs(sn - cn)
        if (d > maxDiff) maxDiff = d
        if (d > tol) allOk = false
      }
      if (allOk) matchedDates++
    }
    for (const d of computedMap.keys()) {
      if (!stored.some((s) => iso(s.tradeDate) === d)) computedOnly++
    }
    const rate = comparedDates > 0 ? (matchedDates / comparedDates) * 100 : 0
    check(
      `C1 ${w.assetType}:${code}(${w.adjustMode}) 全字段一致率 ≥99%`,
      comparedDates > 0 && matchedDates / comparedDates >= 0.99,
      `匹配 ${matchedDates}/${comparedDates} (${rate.toFixed(2)}%) maxDiff=${maxDiff.toExponential(2)} storedOnly=${storedOnly} computedOnly=${computedOnly}${worst.length ? ' | ' + worst.join(';') : ''}`,
    )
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
