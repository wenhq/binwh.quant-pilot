'use client'

import { useEffect, useRef } from 'react'
import {
  CandlestickSeries,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
} from 'lightweight-charts'
import type { IChartApi, LineData, WhitespaceData } from 'lightweight-charts'

export interface IndicatorPoint {
  trade_date: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  amount: number | null
  macd_dif: number | null
  macd_dea: number | null
  macd_hist: number | null
  rsi: number | null
  boll_upper: number | null
  boll_mid: number | null
  boll_lower: number | null
  keltner_upper: number | null
  keltner_mid: number | null
  keltner_lower: number | null
  atr: number | null
}

export interface IndicatorToggles {
  macd?: boolean
  rsi?: boolean
  boll?: boolean
  keltner?: boolean
  atr?: boolean
}

// A股惯例: 红涨绿跌
const UP = '#c13a36'
const DOWN = '#157f52'

type Point = LineData | WhitespaceData

/** null → whitespace 点 (在图上留空而不是断成 0) */
function toLine(dates: string[], values: (number | null)[]): Point[] {
  const out: Point[] = []
  for (let i = 0; i < dates.length; i++) {
    const v = values[i]
    out.push(v === null || v === undefined ? { time: dates[i] } : { time: dates[i], value: v })
  }
  return out
}

function addLine(chart: IChartApi, pane: number, data: Point[], color: string, dashed = false, width: 1 | 2 = 1) {
  const s = chart.addSeries(
    LineSeries,
    {
      color,
      lineWidth: width,
      lineStyle: dashed ? LineStyle.Dashed : LineStyle.Solid,
      priceLineVisible: false,
      lastValueVisible: false,
    },
    pane,
  )
  s.setData(data)
  return s
}

/**
 * K 线 + 技术指标多窗格图 (主图叠加 BOLL/KELTNER, 子窗格 MACD/RSI/ATR)。
 * 移植自旧 IndicatorChart.vue; lightweight-charts v5 panes。
 */
export function IndicatorChart({
  data,
  show,
  height = 560,
}: {
  data: IndicatorPoint[]
  show?: IndicatorToggles
  height?: number
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const el = containerRef.current
    if (!el || data.length === 0) return

    const flags = {
      macd: show?.macd ?? true,
      rsi: show?.rsi ?? true,
      boll: show?.boll ?? true,
      keltner: show?.keltner ?? false,
      atr: show?.atr ?? false,
    }

    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { color: '#ffffff' },
        textColor: '#333',
        panes: { separatorColor: '#e0e0e0', separatorHoverColor: 'rgba(33,150,243,0.2)' },
      },
      grid: { vertLines: { color: '#f0f0f0' }, horzLines: { color: '#f0f0f0' } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#e0e0e0' },
      timeScale: { borderColor: '#e0e0e0' },
    })

    const dates = data.map((d) => d.trade_date)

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

    const volume = chart.addSeries(
      HistogramSeries,
      {
        priceFormat: { type: 'volume' },
        priceScaleId: 'volume',
        priceLineVisible: false,
        lastValueVisible: false,
      },
      0,
    )
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } })
    volume.setData(
      data.map((k) => ({
        time: k.trade_date,
        value: k.volume,
        color: k.close >= k.open ? UP : DOWN,
      })),
    )

    if (flags.boll) {
      addLine(chart, 0, toLine(dates, data.map((d) => d.boll_upper)), '#f06292')
      addLine(chart, 0, toLine(dates, data.map((d) => d.boll_mid)), '#5c6bc0')
      addLine(chart, 0, toLine(dates, data.map((d) => d.boll_lower)), '#26c6da')
    }
    if (flags.keltner) {
      addLine(chart, 0, toLine(dates, data.map((d) => d.keltner_upper)), '#bf8f30', true)
      addLine(chart, 0, toLine(dates, data.map((d) => d.keltner_mid)), '#bf8f30', true)
      addLine(chart, 0, toLine(dates, data.map((d) => d.keltner_lower)), '#bf8f30', true)
    }

    let paneIndex = 0
    if (flags.macd) {
      paneIndex++
      const macdPane = paneIndex
      const hist = chart.addSeries(
        HistogramSeries,
        { priceLineVisible: false, lastValueVisible: false },
        macdPane,
      )
      hist.setData(
        data.map((d) => ({
          time: d.trade_date,
          value: d.macd_hist ?? 0,
          color: (d.macd_hist ?? 0) >= 0 ? UP : DOWN,
        })),
      )
      addLine(chart, macdPane, toLine(dates, data.map((d) => d.macd_dif)), '#1e88e5', false, 2)
      addLine(chart, macdPane, toLine(dates, data.map((d) => d.macd_dea)), '#fb8c00', false, 2)
    }
    if (flags.rsi) {
      paneIndex++
      const rsi = addLine(chart, paneIndex, toLine(dates, data.map((d) => d.rsi)), '#7e57c2', false, 2)
      for (const level of [30, 70]) {
        rsi.createPriceLine({
          price: level,
          color: '#c0c0c0',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: '',
        })
      }
    }
    if (flags.atr) {
      paneIndex++
      addLine(chart, paneIndex, toLine(dates, data.map((d) => d.atr)), '#00897b', false, 2)
    }

    const panes = chart.panes()
    panes.forEach((pane, i) => pane.setStretchFactor(i === 0 ? 3 : 1))
    chart.timeScale().fitContent()

    return () => chart.remove()
  }, [data, show, height])

  if (data.length === 0) {
    return <div className="flex items-center justify-center text-muted-foreground" style={{ height }}>暂无数据</div>
  }
  return <div ref={containerRef} style={{ height, width: '100%' }} />
}
