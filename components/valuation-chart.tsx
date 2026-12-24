'use client'

import { useEffect, useRef } from 'react'
import { LineSeries, createChart } from 'lightweight-charts'

export interface ValPoint {
  month: string
  price: number | null
  value: number | null
  marketCap: number | null
  valuationTotal: number | null
  reports: number
  shares: number | null
}

export interface ValBreakdown {
  asOf: string
  shares: number
  years: { year: number; netProfit: number; source: string; fcff: number; pv: number }[]
  pvExplicit: number
  terminalValue: number
  pvTerminal: number
  equityValue: number
  perShare: number
  reportRows: number
}

/** 与行情纸面主题一致: 估值=朱红, 市值=藏蓝 */
const VALUE_COLOR = '#c13a36'
const CAP_COLOR = '#3d5a80'

const SOURCE_LABEL: Record<string, string> = {
  median: '研报中位',
  derived: 'EPS×股本',
  interp: '插值',
  fade: '衰减外推',
  back: '回推',
}

/**
 * 估值趋势曲线: 股权总价值 (亿元, 研报一致预期折现) vs 总市值 (亿元, 月收盘×股本)。
 * 两条线同为总口径、同一时点股本, 可比且无送转断层。
 * 月度数据点用 whitespace 点维持时间轴连续 (无值月留空)。
 */
export function ValuationChart({ curve }: { curve: ValPoint[] }) {
  const containerRef = useRef<HTMLDivElement | null>(null)

  // 空态判定: 两条线都没有任何数据点 → 图框照常渲染, 叠加提示文字
  const hasData = curve.some((p) => p.valuationTotal !== null || p.marketCap !== null)

  useEffect(() => {
    const el = containerRef.current
    // 空数据也创建图表: 坐标轴/网格照常渲染, 空态提示由外层叠加
    if (!el) return

    const chart = createChart(el, {
      autoSize: true,
      layout: { background: { color: '#ffffff' }, textColor: '#333' },
      grid: { vertLines: { color: '#f0f0f0' }, horzLines: { color: '#f0f0f0' } },
      rightPriceScale: { borderColor: '#e0e0e0' },
      timeScale: { borderColor: '#e0e0e0' },
    })

    const valueSeries = chart.addSeries(LineSeries, {
      color: VALUE_COLOR,
      lineWidth: 2,
      lineStyle: 0,
      priceLineVisible: false,
      lastValueVisible: true,
      title: '估值 (亿元)',
    })
    const capSeries = chart.addSeries(LineSeries, {
      color: CAP_COLOR,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true,
      title: '市值 (亿元)',
    })

    const toPoint = (month: string, v: number | null) =>
      v === null || !Number.isFinite(v) ? { time: `${month}-01` } : { time: `${month}-01`, value: v }

    valueSeries.setData(curve.map((p) => toPoint(p.month, p.valuationTotal)))
    capSeries.setData(curve.map((p) => toPoint(p.month, p.marketCap)))
    chart.timeScale().fitContent()

    return () => {
      chart.remove()
    }
  }, [curve])

  return (
    <div className="relative h-[320px] w-full">
      <div ref={containerRef} className="h-full w-full" />
      {!hasData && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
          {curve.length === 0 ? '暂无研报覆盖，无估值数据' : '暂无估值/市值数据点'}
        </div>
      )}
    </div>
  )
}

/** 最新一期估值分解: 年度净利来源 / FCFF / 现值 + 终值贡献 */
export function ValuationBreakdownTable({ latest }: { latest: ValBreakdown }) {
  const terminalShare =
    latest.equityValue > 0 ? Math.round((latest.pvTerminal / latest.equityValue) * 100) : 0
  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
        <span>
          截至月份 <span className="font-mono">{latest.asOf}</span>
        </span>
        <span>
          推导总股本 <span className="font-mono">{latest.shares.toFixed(2)} 亿股</span>
        </span>
        <span>
          聚合预测行 <span className="font-mono">{latest.reportRows}</span>
        </span>
        <span>终值占比 {terminalShare}%</span>
      </div>
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-border text-left text-muted-foreground">
            <th className="py-1 pr-2 font-normal">年度</th>
            <th className="py-1 pr-2 font-normal">一致净利(亿)</th>
            <th className="py-1 pr-2 font-normal">来源</th>
            <th className="py-1 pr-2 font-normal">FCFF(亿)</th>
            <th className="py-1 font-normal">现值(亿)</th>
          </tr>
        </thead>
        <tbody className="font-mono tabular-nums">
          {latest.years.map((y) => (
            <tr key={y.year} className="border-b border-border/50">
              <td className="py-1 pr-2">{y.year}</td>
              <td className="py-1 pr-2">{y.netProfit.toFixed(2)}</td>
              <td className="py-1 pr-2 font-sans text-muted-foreground">
                {SOURCE_LABEL[y.source] ?? y.source}
              </td>
              <td className="py-1 pr-2">{y.fcff.toFixed(1)}</td>
              <td className="py-1">{y.pv.toFixed(1)}</td>
            </tr>
          ))}
          <tr className="text-muted-foreground">
            <td className="py-1 pr-2" colSpan={4}>
              终值 (Gordon)
            </td>
            <td className="py-1">{latest.pvTerminal.toFixed(1)}</td>
          </tr>
          <tr className="font-semibold">
            <td className="py-1 pr-2" colSpan={4}>
              股权价值合计
            </td>
            <td className="py-1">{latest.equityValue.toFixed(1)} 亿</td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}
