/**
 * 复权调整 — 纯数据模块 (从 lib/market.ts 抽出的唯一实现)。
 *
 * 前复权: 价格 × (f_i / f_latest)；后复权: 价格 × f_i。
 * OHLC 与 amount 同比缩放，volume 不变。
 * market.ts (路由读取) 与 recalc.ts (指标回填) 共用同一口径，
 * 且本模块不 import 'server-only' — 脚本 (tsx) 与路由 (Next) 均可直接引用。
 */

export type AdjustMode = 'forward' | 'backward' | 'none'

/** 单根日线 bar（date 为 'yyyy-MM-dd'，adj = 复权因子，null 表示当日无因子） */
export interface RawBar {
  date: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  amount: number | null
  adj: number | null
}

/**
 * 按模式调整整段日线。
 * - mode='none' 或全序列无 adj → 原样返回
 * - 期末锚点缺失/为 0 → 原样返回（无法归一，与旧 kline_query 行为一致）
 */
export function adjustBars(bars: RawBar[], mode: AdjustMode): RawBar[] {
  if (mode === 'none' || bars.length === 0) return bars
  const hasAdj = bars.some((b) => b.adj !== null)
  if (!hasAdj) return bars
  const latest = bars[bars.length - 1].adj
  if (latest === null || latest === 0) return bars
  return bars.map((b) => {
    if (b.adj === null) return b
    const ratio = mode === 'forward' ? b.adj / latest : b.adj
    return {
      ...b,
      open: b.open * ratio,
      high: b.high * ratio,
      low: b.low * ratio,
      close: b.close * ratio,
      amount: b.amount === null ? null : b.amount * ratio,
    }
  })
}
