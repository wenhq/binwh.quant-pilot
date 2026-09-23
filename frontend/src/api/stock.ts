import api from './index'
import type { Kline } from '../types/market'

export interface StockHit {
  code: string
  name?: string | null
  market?: string | null
}

export type KlinePeriod = 'daily' | 'weekly' | 'monthly'
export type AdjustMode = 'forward' | 'backward' | 'none'

export interface StockKlineParams {
  start?: string
  end?: string
  limit?: number
  period?: KlinePeriod
  adjust_mode?: AdjustMode
}

export interface StockKlineResponse {
  stock_code: string
  name?: string | null
  market?: string | null
  period: KlinePeriod
  adjust_mode: AdjustMode
  data: Kline[]
}

/** 代码前缀联想（后端只按代码匹配：名称大面积为 NULL）。 */
export async function searchStocks(q: string, limit = 20) {
  const { data } = await api.get('/data/stocks/search', { params: { q, limit } })
  return data as { stocks: StockHit[] }
}

/** 个股 K 线：默认前复权、无区间时取最近 limit 根。 */
export async function getStockKlines(code: string, params: StockKlineParams = {}) {
  const { data } = await api.get(`/data/stock/${code}/daily`, { params })
  return data as StockKlineResponse
}
