<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch } from 'vue'
import { createChart, ColorType, CandlestickSeries, HistogramSeries, IChartApi, createSeriesMarkers } from 'lightweight-charts'
import type { Kline } from '../types/market'

const props = withDefaults(defineProps<{
  klines: Kline[]
  bands?: { from: string; to: string; state: number }[]
  /** 成交量副图: 新调用方(K 线页)传 true; 旧调用方(EtfView/Dashboard)不传则保持原状 */
  showVolume?: boolean
}>(), { showVolume: false })

const container = ref<HTMLDivElement | null>(null)
const chart = ref<IChartApi | null>(null)

const STATE_COLORS: Record<number, string> = {
  0: 'rgba(0, 200, 0, 0.12)',
  1: 'rgba(255, 0, 0, 0.12)',
}

function buildBands() {
  if (!props.bands || props.bands.length === 0) return []
  const stateByDate = new Map<string, number>()
  for (const b of props.bands) {
    stateByDate.set(b.from, b.state)
    stateByDate.set(b.to, b.state)
  }
  const result: Array<{ time: string; value: number; color: string }> = []
  for (const k of props.klines) {
    const state = stateByDate.get(k.trade_date)
    if (state !== undefined) {
      result.push({
        time: k.trade_date,
        value: 1,
        color: STATE_COLORS[state] || 'rgba(128,128,128,0.08)',
      })
    }
  }
  return result
}

function renderChart() {
  if (!container.value) return
  chart.value?.remove()

  chart.value = createChart(container.value, {
    width: container.value.clientWidth,
    height: 420,
    layout: {
      background: { color: '#ffffff' },
      textColor: '#333',
    },
    grid: {
      vertLines: { color: '#f0f0f0' },
      horzLines: { color: '#f0f0f0' },
    },
    crosshair: { mode: 1 },
    timeScale: { timeVisible: true, secondsVisible: false },
  })

  chart.value.addSeries(HistogramSeries, {
    color: 'rgba(128,128,128,0.08)',
    priceFormat: { type: 'volume' },
    priceScaleId: 'band',
  }).setData(buildBands())

  const candleSeries = chart.value.addSeries(CandlestickSeries, {
    upColor: '#26a69a',
    downColor: '#ef5350',
    borderUpColor: '#26a69a',
    borderDownColor: '#ef5350',
    wickUpColor: '#26a69a',
    wickDownColor: '#ef5350',
  })
  candleSeries.setData(
    props.klines.map((k) => ({
      time: k.trade_date,
      open: k.open,
      high: k.high,
      low: k.low,
      close: k.close,
    }))
  )

  // 成交量副图: 独立 priceScale 贴在下方 25%, 按涨跌着色(与 EtfView 原布局兼容)
  if (props.showVolume) {
    const volumeSeries = chart.value.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      color: 'rgba(128,128,128,0.5)',
    })
    chart.value.priceScale('volume').applyOptions({
      scaleMargins: { top: 0.78, bottom: 0 },
    })
    volumeSeries.setData(
      props.klines.map((k) => ({
        time: k.trade_date,
        value: k.volume,
        color: k.close >= k.open ? 'rgba(38,166,154,0.6)' : 'rgba(239,83,80,0.6)',
      }))
    )
  }

  const markers = props.klines.map(k => {
    if (k.close > k.open) {
      return { time: k.trade_date, position: 'belowBar' as const, shape: 'arrowUp' as const, color: '#26a69a' }
    } else if (k.close < k.open) {
      return { time: k.trade_date, position: 'aboveBar' as const, shape: 'arrowDown' as const, color: '#ef5350' }
    }
    return null
  }).filter(Boolean)
  createSeriesMarkers(candleSeries, markers as any[])
}

let ro: ResizeObserver | null = null
function handleResize() {
  if (container.value && chart.value) {
    chart.value.applyOptions({ width: container.value.clientWidth })
  }
}

onMounted(() => {
  renderChart()
  ro = new ResizeObserver(handleResize)
  if (container.value) ro.observe(container.value)
})

onUnmounted(() => {
  ro?.disconnect()
  chart.value?.remove()
})

watch(() => props.klines, renderChart, { deep: true })
</script>

<template>
  <div ref="container" class="kline-chart"></div>
</template>

<style scoped>
.kline-chart {
  width: 100%;
  height: 420px;
  border: 1px solid #e8e8e8;
  border-radius: 4px;
}
</style>
