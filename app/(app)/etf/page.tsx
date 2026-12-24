'use client'

import { Fragment, useEffect, useState } from 'react'
import { apiGet, errText } from '@/lib/api-client'
import { KlineChart } from '@/components/kline-chart'
import { PageHeader } from '@/components/page-header'

interface EtfRow {
  code: string
  name: string | null
  tracks: string | null
  latest_close: number
  change_pct: number
}

interface EtfKlineResponse {
  etf_code: string
  name: string | null
  tracks: string | null
  data: {
    trade_date: string
    open: number
    close: number
    high: number
    low: number
    volume: number
    amount: number | null
  }[]
}

export default function EtfPage() {
  const [rows, setRows] = useState<EtfRow[]>([])
  const [expanded, setExpanded] = useState<string | null>(null)
  const [klineCache, setKlineCache] = useState<Record<string, EtfKlineResponse>>({})
  const [loading, setLoading] = useState(true)
  const [chartLoading, setChartLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    apiGet<EtfRow[]>('/api/market/etfs')
      .then((data) => {
        setRows(data)
        // URL ?code=510300 → 直接展开对应 ETF 行 (从证券管理/外部链接跳转)
        const c = new URLSearchParams(window.location.search).get('code')
        if (c && data.some((r) => r.code === c)) setExpanded(c)
      })
      .catch((e) => setError(errText(e)))
      .finally(() => setLoading(false))
  }, [])

  function toggle(code: string) {
    if (expanded === code) {
      setExpanded(null)
      return
    }
    setExpanded(code)
    if (!klineCache[code]) {
      setChartLoading(true)
      apiGet<EtfKlineResponse>(`/api/market/etf/${code}?limit=250`)
        .then((r) => setKlineCache((prev) => ({ ...prev, [code]: r })))
        .catch((e) => setError(errText(e)))
        .finally(() => setChartLoading(false))
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="ETF 行情" description="点击行展开日K" />

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
          {error}
        </div>
      )}

      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              <th className="px-4 py-3">代码</th>
              <th className="px-4 py-3">名称</th>
              <th className="px-4 py-3">跟踪标的</th>
              <th className="px-4 py-3 text-right">最新收盘</th>
              <th className="px-4 py-3 text-right">涨跌幅</th>
              <th className="px-4 py-3 text-right">走势</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                  加载中…
                </td>
              </tr>
            )}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                  暂无 ETF 数据
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <Fragment key={r.code}>
                <tr
                  className="cursor-pointer border-b border-border hover:bg-muted/50"
                  onClick={() => toggle(r.code)}
                >
                  <td className="px-4 py-3 font-mono">{r.code}</td>
                  <td className="px-4 py-3">{r.name ?? '-'}</td>
                  <td className="px-4 py-3 text-muted-foreground">{r.tracks ?? '-'}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">{r.latest_close.toFixed(3)}</td>
                  <td
                    className={`px-4 py-3 text-right font-mono tabular-nums ${
                      r.change_pct >= 0 ? 'text-[var(--qp-up)]' : 'text-[var(--qp-down)]'
                    }`}
                  >
                    {r.change_pct >= 0 ? '▲ +' : '▼ '}
                    {r.change_pct.toFixed(2)}%
                  </td>
                  <td className="px-4 py-3 text-right text-muted-foreground">
                    {expanded === r.code ? '收起 ▲' : '展开 ▼'}
                  </td>
                </tr>
                {expanded === r.code && (
                  <tr className="border-b border-border">
                    <td colSpan={6} className="bg-muted/30 px-4 py-4">
                      {chartLoading && !klineCache[r.code] ? (
                        <div className="flex h-[360px] items-center justify-center text-muted-foreground">
                          加载中…
                        </div>
                      ) : (
                        <KlineChart data={klineCache[r.code]?.data ?? []} height={360} />
                      )}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
