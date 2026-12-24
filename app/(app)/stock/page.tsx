'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { apiGet, errText } from '@/lib/api-client'
import { IndicatorChart, type IndicatorPoint, type IndicatorToggles } from '@/components/indicator-chart'
import { Segmented, type SegmentedOption } from '@/components/segmented'
import { StockSearch, type StockOption } from '@/components/stock-search'
import { PageHeader } from '@/components/page-header'
import {
  ValuationChart,
  ValuationBreakdownTable,
  type ValPoint,
  type ValBreakdown,
} from '@/components/valuation-chart'
import { DcfDetailTable } from '@/components/dcf-detail-table'
import { StockReports } from '@/components/stock-reports'
import type { DcfDetail } from '@/lib/valuation'

/**
 * 统一行情页 — 「个股K线」与「技术指标」两页合并而来。
 * 个股/指数/ETF 日线统一走指标接口 (K线+指标一次返回);
 * 个股周K/月K与「全部」窗口退回行情接口 (该视图无指标数据)。
 */
type AssetType = 'stock' | 'index' | 'etf'
type Period = 'daily' | 'weekly' | 'monthly'
type Adjust = 'forward' | 'backward' | 'none'

interface IndicatorResponse {
  code: string
  name: string | null
  adjust_mode: string
  source: 'db' | 'realtime'
  data: IndicatorPoint[]
}

interface StockKlineResponse {
  stock_code: string
  name: string | null
  market: string | null
  period: string
  adjust_mode: string
  data: {
    trade_date: string
    open: number
    high: number
    low: number
    close: number
    volume: number
    amount: number | null
  }[]
}

interface ValuationResponse {
  stock_code: string
  name: string | null
  params: {
    discountRate: number
    terminalGrowth: number
    reinvestRate: number
    horizonYears: number
    windowDays: number
  }
  coverage: {
    reports: number
    withRating: number
    withTargetPrice: number
    firstReport: string | null
    lastReport: string | null
    targetPriceMedian: number | null
  }
  curve: ValPoint[]
  latest: ValBreakdown | null
  /** 价值估算明细 (DCF 法) */
  dcf: DcfDetail
}

/** 财报摘要 (个股页入口卡): 与 /financials 同一接口, 只取核心指标 */
interface FinSummary {
  periods: { statDate: string; label: string }[]
  current: { statDate: string; label: string } | null
  metrics: { key: string; label: string; value: number | null; unit: '亿' | '%' | '元'; yoy: number | null }[]
}

const TYPE_OPTIONS = [
  { value: 'stock', label: '个股' },
  { value: 'index', label: '指数' },
  { value: 'etf', label: 'ETF' },
] as const satisfies { value: AssetType; label: string }[]

const PERIOD_OPTIONS = [
  { value: 'daily', label: '日K' },
  { value: 'weekly', label: '周K' },
  { value: 'monthly', label: '月K' },
] as const satisfies { value: Period; label: string }[]

const ADJUST_OPTIONS = [
  { value: 'forward', label: '前复权' },
  { value: 'backward', label: '后复权' },
  { value: 'none', label: '不复权' },
] as const satisfies { value: Adjust; label: string }[]

const WINDOW_OPTIONS = [
  { value: '60', label: '近60' },
  { value: '120', label: '近120' },
  { value: '250', label: '近250' },
  { value: '500', label: '近500' },
  { value: '0', label: '全部' },
] as const satisfies { value: string; label: string }[]

const TOGGLE_DEFS: { key: keyof IndicatorToggles; label: string }[] = [
  { key: 'macd', label: 'MACD' },
  { key: 'rsi', label: 'RSI' },
  { key: 'boll', label: 'BOLL' },
  { key: 'keltner', label: 'KELTNER' },
  { key: 'atr', label: 'ATR' },
]

// 切到指数/ETF 时的默认代码; 个股靠搜索选择
const DEFAULT_CODE: Record<Exclude<AssetType, 'stock'>, string> = { index: '000001', etf: '510300' }

function fmtVol(v: number): string {
  if (v >= 1e8) return `${(v / 1e8).toFixed(2)} 亿`
  if (v >= 1e4) return `${(v / 1e4).toFixed(2)} 万`
  return String(v)
}

/** 成交额 (元): 亿/万 单位换算, 空值返回 null */
function fmtAmount(v: number | null): string | null {
  if (v === null) return null
  if (v >= 1e8) return `${(v / 1e8).toFixed(2)} 亿`
  if (v >= 1e4) return `${(v / 1e4).toFixed(2)} 万`
  return v.toFixed(0)
}

/** 最近 n 根 K 线收盘均值 (均线), 根数不足返回 null */
function maClose(bars: IndicatorPoint[], n: number): number | null {
  if (bars.length < n) return null
  const tail = bars.slice(-n)
  const sum = tail.reduce((acc, b) => acc + b.close, 0)
  return sum / n
}

/** 周/月K 行情接口行 → 统一图表数据形状 (该视图无指标, 指标位补 null) */
function toChartBar(k: StockKlineResponse['data'][number]): IndicatorPoint {
  return {
    trade_date: k.trade_date,
    open: k.open,
    high: k.high,
    low: k.low,
    close: k.close,
    volume: k.volume,
    amount: k.amount,
    macd_dif: null,
    macd_dea: null,
    macd_hist: null,
    rsi: null,
    boll_upper: null,
    boll_mid: null,
    boll_lower: null,
    keltner_upper: null,
    keltner_mid: null,
    keltner_lower: null,
    atr: null,
  }
}

/** 快照小格: 指标名 + 值, tone 控制红涨绿跌着色 */
function SnapshotItem({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone?: 'up' | 'down'
}) {
  const cls =
    tone === 'up' ? 'text-[var(--qp-up)]' : tone === 'down' ? 'text-[var(--qp-down)]' : ''
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`font-mono tabular-nums ${cls}`}>{value}</p>
    </div>
  )
}

export default function StockPage() {
  const [assetType, setAssetType] = useState<AssetType>('stock')
  const [selected, setSelected] = useState<StockOption | null>(null)
  const [code, setCode] = useState('')
  const [period, setPeriod] = useState<Period>('daily')
  const [adjust, setAdjust] = useState<Adjust>('forward')
  const [windowSize, setWindowSize] = useState('250')
  const [toggles, setToggles] = useState<IndicatorToggles>({
    macd: false,
    rsi: false,
    boll: false,
    keltner: false,
    atr: false,
  })
  const [bars, setBars] = useState<IndicatorPoint[]>([])
  const [name, setName] = useState<string | null>(null)
  const [source, setSource] = useState<'db' | 'realtime' | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [valuation, setValuation] = useState<ValuationResponse | null>(null)
  const [valLoading, setValLoading] = useState(false)
  const [valNote, setValNote] = useState<string | null>(null)
  const [fin, setFin] = useState<FinSummary | null>(null)

  // 指数/ETF 只有日线; 个股日K 也走指标接口一次拿 K 线+指标。
  // 周/月K 与「全部」窗口仅个股行情接口支持, 该视图无指标数据。
  const withIndicators = (assetType !== 'stock' || period === 'daily') && windowSize !== '0'
  const isDaily = assetType !== 'stock' || period === 'daily'
  const windowOptions: SegmentedOption<string>[] =
    assetType === 'stock'
      ? [...WINDOW_OPTIONS]
      : [...WINDOW_OPTIONS].filter((w) => w.value !== '0')

  function switchType(t: AssetType) {
    setAssetType(t)
    setSelected(null)
    setPeriod('daily')
    setAdjust(t === 'index' ? 'none' : 'forward')
    if (t === 'stock') {
      setCode('')
    } else {
      setCode(DEFAULT_CODE[t])
      // 「全部」窗口只有个股支持
      if (windowSize === '0') setWindowSize('250')
    }
  }

  // 从 URL ?code=xxx 初始化 (从研报页/证券管理跳来直接出行情, 免搜索)。
  // ?type=index|etf&code=000001 → 切类型后把代码塞进 code 输入 (指数/ETF 走手输框);
  // 不带 type (或 type=stock) → 个股搜索选中。
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search)
    const c = sp.get('code')
    if (!c) return
    const t = sp.get('type')
    if (t === 'index' || t === 'etf') {
      setAssetType(t)
      setAdjust('none')
      setCode(c)
      return
    }
    apiGet<StockOption[]>(`/api/market/stocks/search?q=${encodeURIComponent(c)}`)
      .then((rows) => {
        const hit = rows.find((o) => o.code === c)
        if (hit) setSelected(hit)
      })
      .catch(() => {
        /* URL 里的代码查不到时保持空白页, 交用户自行搜索 */
      })
  }, [])

  // 选中股票后把 code 写回 URL (replaceState 不触发跳转, 链接可分享/刷新保持)
  useEffect(() => {
    if (assetType !== 'stock' || !selected) return
    const url = `${window.location.pathname}?code=${encodeURIComponent(selected.code)}`
    window.history.replaceState(null, '', url)
  }, [assetType, selected])

  useEffect(() => {
    const target = (assetType === 'stock' ? selected?.code : code)?.trim()
    if (!target) {
      setBars([])
      setName(null)
      setSource(null)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    const adjustParam = assetType === 'index' ? '' : `&adjust_mode=${adjust}`
    const req = withIndicators
      ? apiGet<IndicatorResponse>(
          `/api/market/indicators/${assetType}/${target}?limit=${windowSize}${adjustParam}`,
        ).then((r) => {
          if (cancelled) return
          setBars(r.data)
          setName(r.name)
          setSource(r.source)
        })
      : apiGet<StockKlineResponse>(
          `/api/market/stock/${target}?period=${period}&adjust_mode=${adjust}&limit=${windowSize}`,
        ).then((r) => {
          if (cancelled) return
          setBars(r.data.map(toChartBar))
          setName(r.name)
          setSource(null)
        })
    req
      .catch((e) => {
        if (cancelled) return
        setError(errText(e))
        setBars([])
        setName(null)
        setSource(null)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [assetType, selected, code, period, adjust, windowSize, withIndicators])

  // 研报 FCFF 估值曲线: 仅个股; 与 K 线独立加载, 无研报覆盖时降级为中性提示
  useEffect(() => {
    if (assetType !== 'stock' || !selected) {
      setValuation(null)
      setValNote(null)
      return
    }
    let cancelled = false
    setValLoading(true)
    setValNote(null)
    apiGet<ValuationResponse>(`/api/market/valuation/${selected.code}`)
      .then((r) => {
        if (!cancelled) setValuation(r)
      })
      .catch((e) => {
        if (!cancelled) {
          setValuation(null)
          setValNote(errText(e))
        }
      })
      .finally(() => {
        if (!cancelled) setValLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [assetType, selected])

  // 财报摘要: 仅个股; 无财报数据 (404) 时静默隐藏卡片
  useEffect(() => {
    if (assetType !== 'stock' || !selected) {
      setFin(null)
      return
    }
    let cancelled = false
    apiGet<FinSummary>(`/api/market/financials/${selected.code}`)
      .then((r) => {
        if (!cancelled) setFin(r)
      })
      .catch(() => {
        if (!cancelled) setFin(null)
      })
    return () => {
      cancelled = true
    }
  }, [assetType, selected])

  const target = (assetType === 'stock' ? selected?.code : code)?.trim()
  const last = bars.at(-1)
  const prev = bars.at(-2)
  const changePct =
    last && prev && prev.close !== 0 ? ((last.close - prev.close) / prev.close) * 100 : null
  const highs = bars.map((b) => b.high)
  const lows = bars.map((b) => b.low)

  // 行情快照: 基于当前窗口最后一根 K 线现算, 不新增接口; 均线仅日线有意义
  const changeAmt = last && prev ? last.close - prev.close : null
  const amplitudePct =
    last && prev && prev.close !== 0 ? ((last.high - last.low) / prev.close) * 100 : null
  const lastAmount = last ? fmtAmount(last.amount) : null
  const maRows =
    isDaily
      ? [5, 10, 20, 60]
          .filter((n) => bars.length >= n)
          .map((n) => ({ n, v: maClose(bars, n) }))
          .filter((m): m is { n: number; v: number } => m.v !== null)
      : []
  const maText = maRows.map((m) => `MA${m.n} ${m.v.toFixed(2)}`).join('  ')

  const latestValue = valuation?.latest?.perShare ?? null
  // 估值趋势图总口径摘要: 取曲线最后一个非空点 (亿元)
  const lastValTotal = valuation?.curve.filter((p) => p.valuationTotal !== null).at(-1)?.valuationTotal ?? null
  const lastMktCap = valuation?.curve.filter((p) => p.marketCap !== null).at(-1)?.marketCap ?? null
  const capDeviation =
    lastValTotal !== null && lastMktCap !== null && lastMktCap > 0
      ? ((lastValTotal - lastMktCap) / lastMktCap) * 100
      : null

  // 图高随指标子窗格伸缩: 主图 420 + 每个指标窗格 140
  const subPanes = [toggles.macd, toggles.rsi, toggles.atr].filter(Boolean).length
  const chartHeight = 420 + subPanes * 140

  return (
    <div className="space-y-6">
      <PageHeader title="行情" description="个股 · 指数 · ETF · K线与技术指标 · 机构估值 · ?code= 直达" />

      <div className="flex flex-wrap items-center gap-4">
        <Segmented<AssetType> value={assetType} options={[...TYPE_OPTIONS]} onChange={switchType} />
        {assetType === 'stock' ? (
          <>
            <StockSearch onSelect={setSelected} />
            {selected && (
              <span className="rounded-md bg-primary/10 px-2 py-1 text-sm text-primary">
                {selected.code} {selected.name ?? ''}
              </span>
            )}
          </>
        ) : (
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder={assetType === 'index' ? '指数代码 (如 000001)' : 'ETF 代码 (如 510300)'}
            className="w-56 rounded-md border border-border bg-background px-3 py-2 font-mono text-sm outline-none focus:border-primary"
          />
        )}
        {assetType === 'stock' && (
          <Segmented<Period> value={period} options={[...PERIOD_OPTIONS]} onChange={setPeriod} />
        )}
        {assetType !== 'index' && (
          <Segmented<Adjust> value={adjust} options={[...ADJUST_OPTIONS]} onChange={setAdjust} />
        )}
        <Segmented<string> value={windowSize} options={windowOptions} onChange={setWindowSize} />
      </div>

      {/* 指标开关只在有指标数据的视图出现 (周/月K 与「全部」窗口无指标) */}
      {withIndicators && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="text-xs text-muted-foreground">技术指标</span>
          {TOGGLE_DEFS.map((t) => (
            <label key={t.key} className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <input
                type="checkbox"
                checked={toggles[t.key] ?? false}
                onChange={(e) => setToggles((prev) => ({ ...prev, [t.key]: e.target.checked }))}
                className="accent-primary"
              />
              {t.label}
            </label>
          ))}
        </div>
      )}

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
          {error}
        </div>
      )}

      {!target && !error && (
        <div className="rounded-lg border border-border bg-card p-10 text-center text-muted-foreground">
          {assetType === 'stock'
            ? '搜索并选择一只股票查看K线与技术指标'
            : `输入${assetType === 'index' ? '指数' : 'ETF'}代码查看K线与技术指标`}
        </div>
      )}

      {target && (
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <h2 className="text-base font-semibold">
              {name ?? (assetType === 'stock' ? selected?.name : null) ?? target}
              <span className="ml-2 font-mono text-sm text-muted-foreground">{target}</span>
            </h2>
            {last && (
              <>
                <span className="font-mono text-2xl font-bold tabular-nums">{last.close.toFixed(2)}</span>
                {changePct !== null && (
                  <span
                    className={`font-mono text-sm tabular-nums ${
                      changePct >= 0 ? 'text-[var(--qp-up)]' : 'text-[var(--qp-down)]'
                    }`}
                  >
                    {changePct >= 0 ? '▲ +' : '▼ '}
                    {changePct.toFixed(2)}%
                  </span>
                )}
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {last.trade_date} · 区间高 {Math.max(...highs).toFixed(2)} · 区间低{' '}
                  {Math.min(...lows).toFixed(2)} · 量 {fmtVol(last.volume)}
                </span>
              </>
            )}
            <span className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
              {source && (
                <span
                  className={`rounded px-1.5 py-0.5 ${
                    source === 'db' ? 'bg-green-100 text-green-700' : 'bg-blue-100 text-blue-700'
                  }`}
                >
                  {source === 'db' ? '指标缓存' : '实时计算'}
                </span>
              )}
              <span>{bars.length} 根K线</span>
            </span>
          </div>
          {/* 行情快照: 最新价/涨跌/高低/振幅/量额 + 日线均线 (现算, 不新增接口) */}
          {last && (
            <div className="mb-3 grid grid-cols-2 gap-x-6 gap-y-2 rounded-md border border-border/60 bg-background/40 px-3 py-2.5 text-xs sm:grid-cols-4 lg:grid-cols-8">
              <SnapshotItem label="昨收" value={prev ? prev.close.toFixed(2) : '—'} />
              {changeAmt !== null && (
                <SnapshotItem
                  label="涨跌额"
                  value={`${changeAmt >= 0 ? '+' : ''}${changeAmt.toFixed(2)}`}
                  tone={changeAmt >= 0 ? 'up' : 'down'}
                />
              )}
              {changePct !== null && (
                <SnapshotItem
                  label="涨跌幅"
                  value={`${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%`}
                  tone={changePct >= 0 ? 'up' : 'down'}
                />
              )}
              <SnapshotItem label="当日高 / 低" value={`${last.high.toFixed(2)} / ${last.low.toFixed(2)}`} />
              {amplitudePct !== null && (
                <SnapshotItem label="振幅" value={`${amplitudePct.toFixed(2)}%`} />
              )}
              <SnapshotItem label="成交量" value={fmtVol(last.volume)} />
              {lastAmount !== null && <SnapshotItem label="成交额" value={lastAmount} />}
              {maText !== '' && <SnapshotItem label="均线 MA" value={maText} />}
            </div>
          )}
          {loading ? (
            <div
              className="flex items-center justify-center text-muted-foreground"
              style={{ height: chartHeight }}
            >
              加载中…
            </div>
          ) : (
            <IndicatorChart data={bars} show={toggles} height={chartHeight} />
          )}
        </div>
      )}

      {/* 最新财报摘要卡: 无财报数据的股票整个隐藏 (与 /financials 同接口) */}
      {assetType === 'stock' && selected && fin && fin.current && (
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <h2 className="text-base font-semibold">最新财报</h2>
            <span className="text-xs text-muted-foreground">{fin.current.label} · 同比</span>
            <Link
              href={`/financials?code=${encodeURIComponent(selected.code)}`}
              className="ml-auto text-xs text-primary hover:underline"
            >
              三表明细 →
            </Link>
          </div>
          <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
            {fin.metrics
              .filter((m) => ['revenue', 'np', 'gross_margin', 'ocf'].includes(m.key))
              .map((m) => (
                <div key={m.key}>
                  <p className="text-xs text-muted-foreground">{m.label}</p>
                  <p className="font-mono text-base font-semibold tabular-nums">
                    {m.value === null ? (
                      <span className="font-normal text-muted-foreground">—</span>
                    ) : (
                      <>
                        {m.value.toFixed(2)}
                        <span className="ml-0.5 text-xs font-normal text-muted-foreground">{m.unit}</span>
                      </>
                    )}
                  </p>
                  {m.yoy !== null && (
                    <span
                      className={`font-mono text-xs tabular-nums ${
                        m.yoy >= 0 ? 'text-[var(--qp-up)]' : 'text-[var(--qp-down)]'
                      }`}
                    >
                      {m.yoy >= 0 ? '+' : ''}
                      {m.yoy.toFixed(2)}
                      {m.unit === '%' ? 'pp' : '%'}
                    </span>
                  )}
                </div>
              ))}
          </div>
        </div>
      )}

      {assetType === 'stock' && selected && (
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <h2 className="text-base font-semibold">机构估值 · FCFF 折现</h2>
            <span className="text-xs text-muted-foreground">
              股权总价值 (估值) vs 总市值 · 亿元总口径 · 逐月一致预期折现
            </span>
            {valuation && (
              <span className="ml-auto flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span>研报 {valuation.coverage.reports} 篇</span>
                <span>有评级 {valuation.coverage.withRating}</span>
                <span>有目标价 {valuation.coverage.withTargetPrice}</span>
                <span>
                  参数 r={valuation.params.discountRate} · g={valuation.params.terminalGrowth} · 再投{' '}
                  {valuation.params.reinvestRate} · 显性 {valuation.params.horizonYears} 年
                </span>
              </span>
            )}
          </div>

          {valLoading ? (
            <div className="flex h-[320px] items-center justify-center text-muted-foreground">
              估值加载中…
            </div>
          ) : valuation ? (
            <>
              <div className="mb-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
                {lastValTotal !== null && (
                  <span className="font-mono text-xl font-bold tabular-nums text-[var(--qp-up)]">
                    {lastValTotal.toFixed(1)} <span className="text-xs font-normal">亿估值</span>
                  </span>
                )}
                {capDeviation !== null && (
                  <span
                    className={`font-mono text-xs tabular-nums ${
                      capDeviation >= 0 ? 'text-[var(--qp-up)]' : 'text-[var(--qp-down)]'
                    }`}
                  >
                    {capDeviation >= 0 ? '估值高于市值 +' : '估值低于市值 '}
                    {capDeviation.toFixed(1)}%
                    {lastMktCap !== null && ` (市值 ${lastMktCap.toFixed(1)} 亿)`}
                  </span>
                )}
                {latestValue !== null && (
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    每股内在价值 {latestValue.toFixed(2)}
                  </span>
                )}
                {valuation.coverage.targetPriceMedian !== null && (
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    目标价中位 {valuation.coverage.targetPriceMedian.toFixed(2)}
                  </span>
                )}
              </div>
              <ValuationChart curve={valuation.curve} />
              {valuation.latest && (
                <div className="mt-4 border-t border-border pt-3">
                  <ValuationBreakdownTable latest={valuation.latest} />
                  <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                    口径: FCFF ≈ 一致预期净利 × (1 − 再投资率) (研报普遍不披露
                    CapEx/ΔNWC/折旧, 以再投资率近似); 每月只用当时已发布研报 (无未来函数);
                    净利/EPS 缺失互推, 缺口年份插值, 显性期外增速衰减至永续 g。
                  </p>
                </div>
              )}
              <div className="mt-5 border-t border-border pt-3">
                <DcfDetailTable dcf={valuation.dcf} />
              </div>
            </>
          ) : (
            <div className="flex h-[120px] items-center justify-center text-sm text-muted-foreground">
              {valNote ?? '暂无估值数据'}
            </div>
          )}
        </div>
      )}

      {assetType === 'stock' && selected && <StockReports code={selected.code} />}
    </div>
  )
}