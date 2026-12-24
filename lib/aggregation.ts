/**
 * 周/月线聚合 — 期末因子归一口径 (移植旧 services/data/aggregation.py)。
 *
 * 周/月线不是简单按周期重采样：跨除权周期内 open（除权前）与 close（除权后）价格
 * 不连续，直接聚合会让周期线复权收益率差一个除权幅度。因此聚合前先把组内每行
 * 价格乘以 adj_factor_day / 组内期末 adj_factor（期末因子归一），使
 * "周期线复权 == 日线逐日复权后再重采样" 严格成立（forward/backward 皆然）。
 *
 * 存储语义：周期表存的是"期末因子归一 raw"——还原真实未复权价 = 存储值 ÷ ratio，
 * ratio = adj_factor_day / 期末 adj_factor，可由日线 adj_factor 重算，信息不丢。
 *
 * 口径细节（与 Python 版一致）：
 * - 聚合前过滤 volume > 0：停牌行 OHLC 为停牌参考价，会污染周 open/high/low；
 *   过滤后整周停牌自然无 bar（正确口径）。
 * - adj_factor 缺失 → 抛错（显式失败优于 NaN ratio 静默污染 OHLC）。
 * - 分桶只对实际交易日，节假周自动无 bar。
 * - trade_date = 周期内最后"实际"交易日（非日历周五）；跨年周归其周五所在周。
 */

/** 单根日线输入（数字已从 Decimal 转出，adj 由调用方从 adjFactor 转出） */
export interface DailyBar {
  date: string // 'yyyy-MM-dd'
  open: number
  high: number
  low: number
  close: number
  volume: number
  amount: number | null
  adjFactor: number | null
}

/** 周月线输出行（volume=股数、amount=元，adj_factor 为组内期末值） */
export interface PeriodBar {
  tradeDate: string // 'yyyy-MM-dd' 周期内最后一个有成交的交易日
  open: number
  high: number
  low: number
  close: number
  volume: number
  amount: number | null
  adjFactor: number
}

type Freq = 'W' | 'M'

/** ISO 周五分桶：返回该日期所属周的周五 'yyyy-MM-dd'（跨年周归其周五所在周） */
function weekBucket(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  const dow = d.getUTCDay() // 0=Sun..6=Sat
  // pandas 'W-FRI'：周五为周期末；周三所在周 = 本周周五
  const offset = (5 - dow + 7) % 7 // 到周五的天数
  d.setUTCDate(d.getUTCDate() + offset)
  return d.toISOString().slice(0, 10)
}

/** 月分桶：'yyyy-MM' */
function monthBucket(iso: string): string {
  return iso.slice(0, 7)
}

function bucketOf(iso: string, freq: Freq): string {
  return freq === 'W' ? weekBucket(iso) : monthBucket(iso)
}

/**
 * 日线 → 周线（freq='W'）或月线（freq='M'）。
 * 输入须按日期升序；缺 adj_factor 抛错（与 Python 版对 NaN 的显式失败一致）。
 */
export function aggregatePeriods(bars: DailyBar[], freq: Freq): PeriodBar[] {
  if (freq !== 'W' && freq !== 'M') throw new Error(`freq must be 'W' | 'M', got ${String(freq)}`)
  // volume>0 过滤：停牌参考价不进 OHLC；全过滤则无 bar
  const active = bars.filter((b) => b.volume > 0)
  if (active.length === 0) return []
  const missingAdj = active.find((b) => b.adjFactor === null || b.adjFactor === undefined || Number.isNaN(b.adjFactor))
  if (missingAdj) {
    throw new Error(`aggregatePeriods: adj_factor 缺失 (date=${missingAdj.date}) — 期末因子归一需要全量因子`)
  }

  // 按桶分组（保持输入升序 = 组内升序；first/last 语义依赖此序）
  const groups = new Map<string, DailyBar[]>()
  for (const b of active) {
    const key = bucketOf(b.date, freq)
    const g = groups.get(key)
    if (g) g.push(b)
    else groups.set(key, [b])
  }

  const out: PeriodBar[] = []
  for (const g of groups.values()) {
    const anchor = (g[g.length - 1].adjFactor as number) // 期末 adj_factor（组内最后行）
    let open = 0
    let high = -Infinity
    let low = Infinity
    let close = 0
    let volume = 0
    let amount = 0
    let hasAmount = false
    // max(h_i * r_i) ≠ max(h_i) * max(r_i)：先乘后聚合
    for (let i = 0; i < g.length; i++) {
      const b = g[i]
      const ratio = (b.adjFactor as number) / anchor
      const o = b.open * ratio
      const h = b.high * ratio
      const l = b.low * ratio
      const c = b.close * ratio
      if (i === 0) open = o
      if (h > high) high = h
      if (l < low) low = l
      close = c
      volume += b.volume
      if (b.amount !== null) {
        amount += b.amount * ratio
        hasAmount = true
      }
    }
    out.push({
      tradeDate: g[g.length - 1].date,
      open,
      high,
      low,
      close,
      volume,
      amount: hasAmount ? amount : null,
      adjFactor: anchor,
    })
  }
  // Map 保持插入序 = 桶升序（输入升序），输出天然有序
  return out
}
