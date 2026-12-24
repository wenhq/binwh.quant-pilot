'use client'

import { useEffect, useRef } from 'react'
import {
  CandlestickSeries,
  CrosshairMode,
  HistogramSeries,
  createChart,
  createSeriesMarkers,
} from 'lightweight-charts'

export interface KlinePoint {
  trade_date: string
  open: number
  high: number
  low: number
  close: number
  volume: number
}

export interface BandPoint {
  trade_date: string
  state_label: number
}

export interface MarkPoint {
  trade_date: string
  direction: 'up' | 'down'
  label?: string
}

// A股惯例: 红涨绿跌
const UP = '#c13a36'
const DOWN = '#157f52'
const BAND_COLORS: Record<number, string> = {
  0: 'rgba(21, 127, 82, 0.10)', // 常态 (绿)
  1: 'rgba(193, 58, 54, 0.10)', // 风险 (红)
}

/**
 * K 线图 (蜡烛 + 成交量 + 可选市场状态色带/买卖标记)。
 * 移植自旧 KlineChart.vue; lightweight-charts v5, autoSize 自适应容器。
 */
export function KlineChart({
  data,
  bands,
  markers,
  height = 420,
}: {
  data: KlinePoint[]
  bands?: BandPoint[]
  markers?: MarkPoint[]
  height?: number
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const el = containerRef.current
    if (!el || data.length === 0) return

    const chart = createChart(el, {
      autoSize: true,
      layout: { background: { color: '#ffffff' }, textColor: '#333' },
      grid: { vertLines: { color: '#f0f0f0' }, horzLines: { color: '#f0f0f0' } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#e0e0e0' },
      timeScale: { borderColor: '#e0e0e0' },
    })

    const candles = chart.addSeries(CandlestickSeries, {
      upColor: UP,
      downColor: DOWN,
      borderVisible: false,
      wickUpColor: UP,
      wickDownColor: DOWN,
    })
    candles.setData(
      data.map((k) => ({
        time: k.trade_date,
        open: k.open,
        high: k.high,
        low: k.low,
        close: k.close,
      })),
    )

    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
    })
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } })
    volume.setData(
      data.map((k) => ({
        time: k.trade_date,
        value: k.volume,
        color: k.close >= k.open ? UP : DOWN,
      })),
    )

    if (bands && bands.length > 0) {
      const bandSeries = chart.addSeries(HistogramSeries, { priceScaleId: 'bands' })
      bandSeries.priceScale().applyOptions({ scaleMargins: { top: 0, bottom: 0 } })
      bandSeries.setData(
        bands.map((b) => ({
          time: b.trade_date,
          value: 1,
          color: BAND_COLORS[b.state_label] ?? 'rgba(100, 100, 100, 0.08)',
        })),
      )
    }

    if (markers && markers.length > 0) {
      createSeriesMarkers(
        candles,
        markers.map((m) => ({
          time: m.trade_date,
          position: m.direction === 'up' ? ('belowBar' as const) : ('aboveBar' as const),
          color: m.direction === 'up' ? UP : DOWN,
          shape: m.direction === 'up' ? ('arrowUp' as const) : ('arrowDown' as const),
          text: m.label,
        })),
      )
    }

    chart.timeScale().fitContent()
    return () => chart.remove()
  }, [data, bands, markers, height])

  if (data.length === 0) {
    return <div className="flex items-center justify-center text-muted-foreground" style={{ height }}>暂无数据</div>
  }
  return <div ref={containerRef} style={{ height, width: '100%' }} />
}
