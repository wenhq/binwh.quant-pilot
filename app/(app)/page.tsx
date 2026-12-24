'use client'

import { useEffect, useMemo, useState } from 'react'
import { apiGet, errText } from '@/lib/api-client'
import { KlineChart, type BandPoint, type MarkPoint } from '@/components/kline-chart'
import { Segmented } from '@/components/segmented'
import { PageHeader } from '@/components/page-header'

const INDEX_OPTIONS = [
  { value: '000001', label: '上证指数' },
  { value: '399001', label: '深证成指' },
  { value: '000300', label: '沪深300' },
  { value: '399006', label: '创业板指' },
] as const

type IndexCode = (typeof INDEX_OPTIONS)[number]['value']

interface IndexKlineResponse {
  index_code: string
  name: string | null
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

interface RegimeResponse {
  market: string
  run_id: number
  trained_at: string
  algorithm: string | null
  metrics: unknown
  states: { trade_date: string; state_label: number; state_prob: number | null }[]
}

const STATE_NAMES: Record<number, string> = { 0: '常态', 1: '风险' }

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <p className="text-xs text-muted-foreground">{title}</p>
      <div className="mt-1.5">{children}</div>
    </div>
  )
}

export default function DashboardPage() {
  const [indexCode, setIndexCode] = useState<IndexCode>('000001')
  const [kline, setKline] = useState<IndexKlineResponse | null>(null)
  const [regime, setRegime] = useState<RegimeResponse | null>(null)
  const [regimeError, setRegimeError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    apiGet<IndexKlineResponse>(`/api/market/index/${indexCode}?limit=250`)
      .then((r) => {
        if (!cancelled) setKline(r)
      })
      .catch((e) => {
        if (!cancelled) {
          setError(errText(e))
          setKline(null)
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    apiGet<RegimeResponse>('/api/market/regime/A?limit=250')
      .then((r) => {
        if (!cancelled) {
          setRegime(r)
          setRegimeError(null)
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setRegime(null)
          setRegimeError(errText(e))
        }
      })
    return () => {
      cancelled = true
    }
  }, [indexCode])

  const bands = useMemo<BandPoint[] | undefined>(
    () => regime?.states.map((s) => ({ trade_date: s.trade_date, state_label: s.state_label })),
    [regime],
  )

  // 状态切换点作为标记: 风险回落→up, 常态转风险→down
  const markers = useMemo<MarkPoint[] | undefined>(() => {
    if (!regime) return undefined
    const out: MarkPoint[] = []
    for (let i = 1; i < regime.states.length; i++) {
      const prev = regime.states[i - 1]
      const cur = regime.states[i]
      if (prev.state_label !== cur.state_label) {
        out.push({
          trade_date: cur.trade_date,
          direction: cur.state_label < prev.state_label ? 'up' : 'down',
        })
      }
    }
    return out
  }, [regime])

  const bars = kline?.data ?? []
  const last = bars.at(-1)
  const prev = bars.at(-2)
  const changePct =
    last && prev && prev.close !== 0 ? ((last.close - prev.close) / prev.close) * 100 : null
  const latestState = regime?.states.at(-1)

  return (
    <div className="space-y-6">
      <PageHeader title="仪表盘" description="指数行情 · 市场状态">
        <Segmented<IndexCode> value={indexCode} options={[...INDEX_OPTIONS]} onChange={setIndexCode} />
      </PageHeader>

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
          {error}
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card title="指数最新收盘">
          <p className="font-mono text-2xl font-bold tabular-nums">{last ? last.close.toFixed(2) : '-'}</p>
          {changePct !== null && (
            <p className={`font-mono text-sm tabular-nums ${changePct >= 0 ? 'text-[var(--qp-up)]' : 'text-[var(--qp-down)]'}`}>
              {changePct >= 0 ? '▲ +' : '▼ '}
              {changePct.toFixed(2)}%
            </p>
          )}
        </Card>
        <Card title="最新市场状态">
          {latestState ? (
            <>
              <p
                className={`text-2xl font-bold ${
                  latestState.state_label === 0 ? 'text-[var(--qp-down)]' : 'text-[var(--qp-up)]'
                }`}
              >
                {STATE_NAMES[latestState.state_label] ?? `状态 ${latestState.state_label}`}
              </p>
              {latestState.state_prob !== null && (
                <p className="text-sm text-muted-foreground">
                  概率 {(latestState.state_prob * 100).toFixed(1)}%
                </p>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {regimeError ? '暂无市场状态数据' : loading ? '加载中…' : '-'}
            </p>
          )}
        </Card>
        <Card title="模型信息">
          {regime ? (
            <>
              <p className="text-sm font-medium">{regime.algorithm ?? '-'}</p>
              <p className="text-xs text-muted-foreground">
                训练于 {regime.trained_at.slice(0, 16).replace('T', ' ')}
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">-</p>
          )}
        </Card>
        <Card title="评估指标">
          {regime?.metrics ? (
            <pre className="max-h-20 overflow-auto text-xs leading-4 text-muted-foreground">
              {JSON.stringify(regime.metrics)}
            </pre>
          ) : (
            <p className="text-sm text-muted-foreground">-</p>
          )}
        </Card>
      </div>

      <div className="rounded-lg border border-border bg-card p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-medium">
            {kline?.name ?? ''} <span className="text-muted-foreground">日K (近 250 日)</span>
          </h2>
          <span className="text-xs text-muted-foreground">背景色带 = 市场状态</span>
        </div>
        {loading ? (
          <div className="flex h-[420px] items-center justify-center text-muted-foreground">
            加载中…
          </div>
        ) : (
          <KlineChart data={bars} bands={bands} markers={markers} />
        )}
      </div>
    </div>
  )
}
