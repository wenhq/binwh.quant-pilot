/**
 * 技术指标计算 — 复刻旧后端 services/indicators/ta.py 的口径:
 * MACD: DIF=EMA(fast)-EMA(slow), DEA=EMA(signal)(DIF), HIST=(DIF-DEA)*2
 * RSI : Wilder 平滑 (ewm alpha=1/period, adjust=False)
 * BOLL: 中轨 SMA(period), 上下轨 ±std_dev * 样本标准差(ddof=1)
 * KELTNER/ATR: TR 首行取 high-low, rolling 均线窗口未满返回 null
 */

const num = (v: number | null): number | null => (v === null || Number.isNaN(v) ? null : v)

/** pandas ewm(span, adjust=False).mean(): y0 = x0, y_t = (1-a)*y_{t-1} + a*x_t (a = 2/(span+1)) */
export function ewm(values: (number | null)[], span: number): (number | null)[] {
  return ewmAlpha(values, 2 / (span + 1))
}

/** pandas ewm(alpha, adjust=False).mean(): y0 = x0, y_t = (1-a)*y_{t-1} + a*x_t */
export function ewmAlpha(values: (number | null)[], alpha: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null)
  let seeded = false
  let acc = 0
  for (let i = 0; i < values.length; i++) {
    const x = values[i]
    if (x === null) continue
    if (!seeded) {
      acc = x
      seeded = true
    } else {
      acc = (1 - alpha) * acc + alpha * x
    }
    out[i] = acc
  }
  return out
}

function sma(values: (number | null)[], window: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null)
  let sum = 0
  let count = 0
  for (let i = 0; i < values.length; i++) {
    const x = values[i]
    if (x !== null) {
      sum += x
      count++
    }
    if (i >= window) {
      const old = values[i - window]
      if (old !== null) {
        sum -= old
        count--
      }
    }
    if (count === window) out[i] = sum / window
  }
  return out
}

function rollingStd(values: (number | null)[], window: number): (number | null)[] {
  // 样本标准差 (pandas rolling().std() 默认 ddof=1)
  const out: (number | null)[] = new Array(values.length).fill(null)
  for (let i = window - 1; i < values.length; i++) {
    let ok = true
    for (let j = i - window + 1; j <= i; j++) {
      if (values[j] === null) {
        ok = false
        break
      }
    }
    if (!ok) continue
    let mean = 0
    for (let j = i - window + 1; j <= i; j++) mean += values[j] as number
    mean /= window
    let variance = 0
    for (let j = i - window + 1; j <= i; j++) {
      const d = (values[j] as number) - mean
      variance += d * d
    }
    variance /= window - 1
    out[i] = Math.sqrt(variance)
  }
  return out
}

function rollingMean(values: (number | null)[], window: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null)
  for (let i = window - 1; i < values.length; i++) {
    let ok = true
    let sum = 0
    for (let j = i - window + 1; j <= i; j++) {
      if (values[j] === null) {
        ok = false
        break
      }
      sum += values[j] as number
    }
    if (ok) out[i] = sum / window
  }
  return out
}

export function macd(
  close: (number | null)[],
  fast = 12,
  slow = 26,
  signal = 9,
): { dif: (number | null)[]; dea: (number | null)[]; hist: (number | null)[] } {
  const emaFast = ewm(close, fast)
  const emaSlow = ewm(close, slow)
  const dif = emaFast.map((v, i) => (v === null || emaSlow[i] === null ? null : v - (emaSlow[i] as number)))
  const dea = ewm(dif, signal)
  const hist = dif.map((v, i) => (v === null || dea[i] === null ? null : (v - (dea[i] as number)) * 2))
  return { dif, dea, hist }
}

export function rsi(close: (number | null)[], period = 14): (number | null)[] {
  // delta[0] 为 null (pandas diff)
  const gain: (number | null)[] = new Array(close.length).fill(null)
  const loss: (number | null)[] = new Array(close.length).fill(null)
  for (let i = 1; i < close.length; i++) {
    const prev = close[i - 1]
    const cur = close[i]
    if (prev === null || cur === null) continue
    const delta = cur - prev
    gain[i] = Math.max(delta, 0)
    loss[i] = Math.max(-delta, 0)
  }
  // 旧 ta.py: gain.ewm(alpha=1/period, adjust=False) — 注意是 alpha 而非 span
  const avgGain = ewmAlpha(gain, 1 / period)
  const avgLoss = ewmAlpha(loss, 1 / period)
  return avgGain.map((g, i) => {
    const l = avgLoss[i]
    if (g === null || l === null) return null
    if (l === 0 && g === 0) return null
    if (l === 0) return 100
    const rs = g / l
    return 100 - 100 / (1 + rs)
  })
}

export function bollinger(
  close: (number | null)[],
  period = 20,
  stdDev = 2.0,
): { upper: (number | null)[]; mid: (number | null)[]; lower: (number | null)[] } {
  const mid = sma(close, period)
  const std = rollingStd(close, period)
  const upper = mid.map((v, i) => (v === null || std[i] === null ? null : v + stdDev * (std[i] as number)))
  const lower = mid.map((v, i) => (v === null || std[i] === null ? null : v - stdDev * (std[i] as number)))
  return { upper, mid, lower }
}

function trueRange(
  high: (number | null)[],
  low: (number | null)[],
  close: (number | null)[],
): (number | null)[] {
  const tr: (number | null)[] = new Array(high.length).fill(null)
  for (let i = 0; i < high.length; i++) {
    const h = high[i]
    const l = low[i]
    if (h === null || l === null) continue
    const prevClose = i > 0 ? close[i - 1] : null
    if (prevClose === null) {
      tr[i] = h - l
    } else {
      tr[i] = Math.max(h - l, Math.abs(h - prevClose), Math.abs(l - prevClose))
    }
  }
  return tr
}

export function keltner(
  close: (number | null)[],
  high: (number | null)[],
  low: (number | null)[],
  period = 20,
  multiplier = 1.5,
): { upper: (number | null)[]; mid: (number | null)[]; lower: (number | null)[] } {
  const atrArr = rollingMean(trueRange(high, low, close), period)
  const mid = ewm(close, period)
  const upper = mid.map((v, i) => (v === null || atrArr[i] === null ? null : v + multiplier * (atrArr[i] as number)))
  const lower = mid.map((v, i) => (v === null || atrArr[i] === null ? null : v - multiplier * (atrArr[i] as number)))
  return { upper, mid, lower }
}

export function atr(
  high: (number | null)[],
  low: (number | null)[],
  close: (number | null)[],
  period = 14,
): (number | null)[] {
  return rollingMean(trueRange(high, low, close), period)
}

export { num }
