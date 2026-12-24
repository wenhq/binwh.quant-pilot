'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { RegisterHeader, StatCell, focusRing as focus } from '@/app/admin/_components/register'
import type {
  LatestPublishedRow,
  PipelineSummaryRow,
  PipelineTask,
  PipelineView,
  ReportOverview,
} from '@/lib/reports-admin'

/**
 * 研报入库监控仪表盘 (客户端交互层):
 * - 首屏数据由服务端注入 (initial), 刷新只替换数据不闪白;
 * - 手动「刷新」+ 60 秒自动刷新 (默认开, 页头文案明示开关状态);
 * - 401/403 → 「登录已过期」提示, 不抛错误堆栈;
 * - 只读铁律: 除刷新外无任何写操作入口。
 */

// ===== 页面顶部具名常量 =====

/** 「最近入库」告警阈值 (分钟): 距今 >6 小时标黄 — 设计稿拍板值 (现节奏每小时数百篇, 2 小时无动静已属异常) */
const STALE_WARN_MINUTES = 360
/** 「最近入库」告警阈值 (分钟): 距今 >24 小时标红, 视为管道停滞 */
const STALE_ALARM_MINUTES = 1440
/** 自动刷新间隔 (毫秒), 默认开, 可在页头关闭 */
const AUTO_REFRESH_MS = 60_000
/** 相对时间时钟步进 (毫秒): 自动刷新关闭时「N 分钟前」也能自走 */
const NOW_TICK_MS = 30_000

const EPOCH_FALLBACK = '1970-01-01T00:00:00.000Z'

/** 刷新端点返回体 (与 GET /api/admin/reports/stats 及 lib/reports-admin.ts 同形) */
interface ReportsStats {
  overview: ReportOverview
  recent: LatestPublishedRow[]
  pipeline: PipelineView
}

export interface ReportsDashboardProps {
  /** 服务端首屏数据 (不走 HTTP) */
  initial: ReportsStats
  /** 服务端渲染时刻 (真实 epoch ms); 作为初始时钟保证 SSR/水合确定性 */
  nowMs: number
}

// ===== 评级档位色点 (六态) =====
// 来源注释: 已全量检索 components/ 与个股页 (app/(app)/stock), 均无现成档位色映射可复用
// (估值卡/一致预期卡尚未做档位着色), 故本映射在此新建。色值沿用「行情纸面」主题语义:
// 看多偏红 (--qp-up, A股红涨), 看空偏绿 (--qp-down, A股绿跌), 中性灰, 未评级浅灰;
// 强弱档用透明度区分 (buy/sell 实, outperform/underperform 虚)。档位口径同 lib/rating.ts 五档 + unrated。
const RATING_DOT: Record<string, { color: string; opacity: number; label: string }> = {
  buy: { color: 'var(--qp-up)', opacity: 1, label: '强烈看多' },
  outperform: { color: 'var(--qp-up)', opacity: 0.55, label: '看多' },
  neutral: { color: 'var(--color-muted-foreground)', opacity: 0.8, label: '中性' },
  underperform: { color: 'var(--qp-down)', opacity: 0.55, label: '看空' },
  sell: { color: 'var(--qp-down)', opacity: 1, label: '卖出' },
  unrated: { color: 'var(--color-border)', opacity: 1, label: '未评级' },
}

// ===== 展示格式化 (全部确定性, 不依赖运行环境时区/ICU, 避免 SSR 水合不一致) =====

/** 整数千分位 (手写分组, 不走 toLocaleString) */
function fmtInt(n: number): string {
  const grouped = Math.trunc(Math.abs(n))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return n < 0 ? `-${grouped}` : grouped
}

/** 距今时长 (分钟 → 中文) */
function fmtAge(min: number): string {
  if (min < 60) return `${min} 分钟`
  if (min < 1440) return `${Math.floor(min / 60)} 小时 ${min % 60} 分`
  return `${Math.floor(min / 1440)} 天 ${Math.floor((min % 1440) / 60)} 小时`
}

/** 相对时间 (入库时间列): epoch 兜底 (1970) 显示 '—' */
function relTime(iso: string, nowMs: number): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t) || t <= 0) return '—'
  const diffMin = Math.max(0, Math.floor((nowMs - t) / 60_000))
  if (diffMin < 1) return '刚刚'
  if (diffMin < 60) return `${diffMin} 分钟前`
  if (diffMin < 1440) return `${Math.floor(diffMin / 60)} 小时前`
  return `${Math.floor(diffMin / 1440)} 天前`
}

/**
 * epoch ms → 上海墙钟 'yyyy-MM-dd HH:mm:ss'。
 * 库内时间本就是上海墙钟口径 (见 lib/reports-admin.ts 头注释), 显示固定 +08:00
 * 与库内自然日一致, 且不受服务端/浏览器时区差异影响 (水合安全)。
 */
function fmtShanghai(ms: number): string {
  if (!Number.isFinite(ms)) return '—'
  const d = new Date(ms + 8 * 3_600_000)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`
}

/** ISO (真实 UTC) → 上海墙钟日期 'yyyy-MM-dd': 入库日过滤与概览 CURDATE() 日聚合同口径 */
function shanghaiDate(iso: string): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return iso.slice(0, 10)
  return new Date(t + 8 * 3_600_000).toISOString().slice(0, 10)
}

/** 标题按字符截断 (满 max 字符后打点), 悬浮 title 显示全文 */
function truncateChars(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}…`
}

// ===== 返回体运行时校验 (禁 as 断言, 逐字段 typeof 收窄; 形状不符整体降级为刷新失败) =====

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function readStr(v: unknown): string | null {
  return typeof v === 'string' ? v : null
}

function readStrDef(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v : fallback
}

function readNum(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function readNumOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function parseOverview(v: unknown): ReportOverview {
  const o = isRecord(v) ? v : {}
  const daily = Array.isArray(o.dailyCounts) ? o.dailyCounts : []
  const dailyCounts: ReportOverview['dailyCounts'] = []
  for (const d of daily) {
    if (!isRecord(d)) continue
    const date = readStr(d.date)
    if (date === null) continue
    dailyCounts.push({ date, count: readNum(d.count) })
  }
  return {
    totalAll: readNum(o.totalAll),
    totalAnalyzed: readNum(o.totalAnalyzed),
    analyzedShare: readNum(o.analyzedShare),
    todayCount: readNum(o.todayCount),
    yesterdayCount: readNum(o.yesterdayCount),
    latestIngestAt: readStr(o.latestIngestAt),
    latestIngestAgeMinutes: readNumOrNull(o.latestIngestAgeMinutes),
    sevenDayCount: readNum(o.sevenDayCount),
    sevenDayStocks: readNum(o.sevenDayStocks),
    dailyCounts,
  }
}

function parseRecentRow(v: unknown): LatestPublishedRow {
  const r = isRecord(v) ? v : {}
  return {
    id: readNum(r.id),
    stockCode: readStr(r.stockCode),
    stockName: readStr(r.stockName),
    title: readStr(r.title),
    broker: readStr(r.broker),
    rating: readStr(r.rating),
    ratingTier: readStrDef(r.ratingTier, 'unrated'),
    targetPrice: readStr(r.targetPrice),
    publishDate: readStr(r.publishDate),
    createdAt: readStrDef(r.createdAt, EPOCH_FALLBACK),
    analyzed: readNum(r.analyzed),
    forecastCount: readNum(r.forecastCount),
  }
}

function parseSummaryRow(v: unknown): PipelineSummaryRow {
  const s = isRecord(v) ? v : {}
  return { status: readStrDef(s.status, ''), count: readNum(s.count), hasError: readNum(s.hasError) }
}

function parseTaskRow(v: unknown): PipelineTask {
  const t = isRecord(v) ? v : {}
  return {
    id: readNum(t.id),
    taskType: readStrDef(t.taskType, ''),
    status: readStrDef(t.status, ''),
    createdAt: readStrDef(t.createdAt, EPOCH_FALLBACK),
    startedAt: readStr(t.startedAt),
    finishedAt: readStr(t.finishedAt),
    durationSeconds: readNumOrNull(t.durationSeconds),
    error: readStr(t.error),
  }
}

function parseStats(v: unknown): ReportsStats {
  const body = isRecord(v) ? v : {}
  const recentRaw = Array.isArray(body.recent) ? body.recent : []
  const pipelineRaw = isRecord(body.pipeline) ? body.pipeline : {}
  const summaryRaw = Array.isArray(pipelineRaw.summary) ? pipelineRaw.summary : []
  const tasksRaw = Array.isArray(pipelineRaw.recent) ? pipelineRaw.recent : []
  return {
    overview: parseOverview(body.overview),
    recent: recentRaw.map(parseRecentRow),
    pipeline: {
      windowHours: readNum(pipelineRaw.windowHours, 24),
      summary: summaryRaw.map(parseSummaryRow),
      recent: tasksRaw.map(parseTaskRow),
    },
  }
}

// ===== 展示子组件 =====

/** 告警色判定: 正常=成功色 (绿), >6h=警示黄, >24h=告警红 */
function latestTone(min: number | null): 'ok' | 'warn' | 'alarm' {
  if (min === null) return 'alarm'
  if (min > STALE_ALARM_MINUTES) return 'alarm'
  if (min > STALE_WARN_MINUTES) return 'warn'
  return 'ok'
}

/** 近 14 天每日入库量: 手写轻量 inline SVG (不引图表库), 柱色主题藏蓝; 空窗 = 无柱, 一眼可见 */
function DailyBars({ daily }: { daily: ReportOverview['dailyCounts'] }) {
  if (daily.length === 0) {
    return <p className="py-6 text-center text-xs text-muted-foreground">暂无数据</p>
  }
  const W = 560
  const H = 96
  const max = Math.max(1, ...daily.map((d) => d.count))
  const step = W / daily.length
  const barW = Math.min(30, step * 0.62)
  return (
    <div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="h-24 w-full"
        role="img"
        aria-label="近 14 天每日入库量柱状图 (按上海自然日)"
      >
        {daily.map((d, i) => {
          const h = d.count > 0 ? Math.max(3, Math.round((d.count / max) * (H - 4))) : 0
          const x = Math.round(i * step + (step - barW) / 2)
          return (
            <rect key={d.date} x={x} y={H - h} width={Math.round(barW)} height={h} className="fill-primary">
              <title>{`${d.date} · ${fmtInt(d.count)} 篇`}</title>
            </rect>
          )
        })}
      </svg>
      <div className="mt-1.5 flex font-mono text-[10px] text-muted-foreground">
        {daily.map((d) => (
          <span key={d.date} className="flex-1 truncate text-center">
            {d.date.slice(5)}
          </span>
        ))}
      </div>
    </div>
  )
}

/** 评级色点 + 档位文案, title 悬浮显示券商评级原文 */
function RatingDot({ tier, raw }: { tier: string; raw: string | null }) {
  const s = RATING_DOT[tier] ?? RATING_DOT.unrated
  return (
    <span className="inline-flex items-center gap-1.5" title={raw ? `${s.label} · 原文「${raw}」` : s.label}>
      <span
        aria-hidden
        className="inline-block h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: s.color, opacity: s.opacity }}
      />
      {s.label}
    </span>
  )
}

function taskStatusClass(status: string): string {
  if (status === 'done') return 'text-success'
  if (status === 'failed') return 'text-destructive'
  if (status === 'running') return 'text-primary'
  return 'text-muted-foreground'
}

// ===== 主组件 =====

export function ReportsDashboard({ initial, nowMs: initialNowMs }: ReportsDashboardProps) {
  const [data, setData] = useState<ReportsStats>(initial)
  const [nowMs, setNowMs] = useState<number>(initialNowMs)
  const [lastRefreshAt, setLastRefreshAt] = useState<number>(initialNowMs)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [expired, setExpired] = useState(false)
  const [autoRefresh, setAutoRefresh] = useState(true)

  // 过滤条 (客户端过滤已加载的 50 行, 清空恢复)
  const [filterCreatedAt, setFilterCreatedAt] = useState('')
  const [filterPublishDate, setFilterPublishDate] = useState('')
  const [filterCode, setFilterCode] = useState('')

  const fetchStats = useCallback(async () => {
    setRefreshing(true)
    try {
      const res = await fetch('/api/admin/reports/stats', { cache: 'no-store' })
      // 401/403: 会话失效 → 展示「登录已过期」而非报错堆栈
      if (res.status === 401 || res.status === 403) {
        setExpired(true)
        return
      }
      if (!res.ok) {
        setError(`刷新失败 (HTTP ${res.status})`)
        return
      }
      const body: unknown = await res.json().catch(() => null)
      setData(parseStats(body))
      setError(null)
      setExpired(false)
      setNowMs(Date.now())
      setLastRefreshAt(Date.now())
    } catch {
      setError('刷新失败：网络异常，请稍后重试')
    } finally {
      setRefreshing(false)
    }
  }, [])

  // 60 秒自动刷新 (默认开; 登录过期后暂停, 重新登录后手动刷新可恢复)
  useEffect(() => {
    if (!autoRefresh || expired) return
    const timer = setInterval(() => {
      void fetchStats()
    }, AUTO_REFRESH_MS)
    return () => clearInterval(timer)
  }, [autoRefresh, expired, fetchStats])

  // 相对时间自走时钟 (与自动刷新解耦)
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), NOW_TICK_MS)
    return () => clearInterval(timer)
  }, [])

  const o = data.overview
  const pipeline = data.pipeline

  const filteredRows = useMemo(() => {
    const code = filterCode.trim().toLowerCase()
    return data.recent.filter((r) => {
      if (filterCreatedAt !== '' && shanghaiDate(r.createdAt) !== filterCreatedAt) return false
      if (filterPublishDate !== '' && r.publishDate !== filterPublishDate) return false
      if (code !== '' && !(r.stockCode ?? '').toLowerCase().includes(code)) return false
      return true
    })
  }, [data.recent, filterCreatedAt, filterPublishDate, filterCode])

  const hasFilter =
    filterCreatedAt !== '' || filterPublishDate !== '' || filterCode.trim() !== ''

  // 近 24h 汇总: failed 或 hasError>0 时整块警示
  const failedCount = pipeline.summary.find((s) => s.status === 'failed')?.count ?? 0
  const errorCount = pipeline.summary.reduce((acc, s) => acc + s.hasError, 0)
  const pipelineBad = failedCount > 0 || errorCount > 0

  const latestAge = o.latestIngestAgeMinutes
  const latestToneNow = latestTone(latestAge)
  const delta = o.todayCount - o.yesterdayCount

  return (
    <div className="mx-auto max-w-[1100px] space-y-6">
      {/* 页头 — 登记簿编目卡: 藏蓝书脊 + 刷新控制 */}
      <RegisterHeader
        eyebrow="研报监控 · Ingest Monitor"
        title="研报数据"
        description="新浪研报入库监控 · 只读，时间为上海墙钟口径。"
        actions={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="font-mono text-[11px] text-muted-foreground">更新于 {fmtShanghai(lastRefreshAt)}</span>
            <button
              type="button"
              onClick={() => {
                void fetchStats()
              }}
              disabled={refreshing}
              className={`rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${focus}`}
            >
              {refreshing ? '刷新中…' : '刷新'}
            </button>
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              aria-pressed={autoRefresh}
              className={`rounded-md border border-border px-3 py-2 text-sm transition-colors hover:bg-muted ${focus} ${
                autoRefresh ? 'text-foreground' : 'text-muted-foreground'
              }`}
            >
              自动刷新 60 秒：{autoRefresh ? '开' : '关'}
            </button>
          </div>
        }
        ledger={[
          { label: '库存', value: fmtInt(o.totalAll) },
          { label: '今日', value: fmtInt(o.todayCount) },
          {
            label: '最近入库',
            value: latestAge === null ? '—' : fmtAge(latestAge),
          },
        ]}
      />

      {/* 会话失效 / 刷新失败提示 (数据保留上次结果) */}
      {expired && (
        <div className="rounded-md border border-warning bg-warning/10 px-4 py-3 text-sm text-warning">
          登录已过期，自动刷新已暂停。请
          <Link href="/sign-in" className="mx-1 underline">
            重新登录
          </Link>
          后再回到本页。
        </div>
      )}
      {error !== null && !expired && (
        <div className="rounded-md border border-destructive bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}

      {/* A 区: 健康概览 — 指标条: 单一容器内发丝线分隔四格, 桌面端横向一行 */}
      <section data-rise="2" className="space-y-4">
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
            <StatCell
              label="库存总量"
              value={fmtInt(o.totalAll)}
              sub={`已分析 ${o.analyzedShare}%`}
            />
            <StatCell
              label="今日入库"
              value={fmtInt(o.todayCount)}
              delta={{ text: `较昨日 ${delta >= 0 ? '+' : '-'}${fmtInt(Math.abs(delta))}`, dir: delta >= 0 ? 'up' : 'down' }}
              sub={`昨日 ${fmtInt(o.yesterdayCount)} 篇`}
            />
            <StatCell
              label="最近入库"
              value={latestAge === null ? '—' : fmtAge(latestAge)}
              tone={latestToneNow === 'ok' ? undefined : latestToneNow}
              sub={
                o.latestIngestAt === null
                  ? '暂无入库记录'
                  : `${
                      latestToneNow === 'alarm' ? '管道停滞' : latestToneNow === 'warn' ? '入库迟缓' : '入库正常'
                    } · 最近一篇 ${fmtShanghai(Date.parse(o.latestIngestAt))}`
              }
            />
            <StatCell
              label="7 天入库"
              value={fmtInt(o.sevenDayCount)}
              sub={`覆盖 ${fmtInt(o.sevenDayStocks)} 只股票`}
            />
          </div>
        </div>
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="mb-2 flex items-baseline justify-between">
            <h2 className="font-heading text-sm font-semibold">近 14 天每日入库量</h2>
            <span className="text-xs text-muted-foreground">按上海自然日 · 峰值 {fmtInt(Math.max(...o.dailyCounts.map((d) => d.count), 0))} 篇</span>
          </div>
          <DailyBars daily={o.dailyCounts} />
        </div>
      </section>

      {/* B 区: 最新发布 */}
      <section data-rise="3" className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-4 py-3">
          <h2 className="font-heading text-sm font-semibold">最新发布</h2>
          <span className="text-xs text-muted-foreground">
            {hasFilter
              ? `筛出 ${fmtInt(filteredRows.length)} / ${fmtInt(data.recent.length)} 篇`
              : `最新 ${fmtInt(data.recent.length)} 篇`}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={filterCreatedAt}
              onChange={(e) => setFilterCreatedAt(e.target.value)}
              aria-label="按入库日期过滤"
              className="rounded-md border border-input bg-card px-2 py-1 text-xs text-foreground"
            />
            <input
              type="date"
              value={filterPublishDate}
              onChange={(e) => setFilterPublishDate(e.target.value)}
              aria-label="按发布日期过滤"
              className="rounded-md border border-input bg-card px-2 py-1 text-xs text-foreground"
            />
            <input
              type="text"
              value={filterCode}
              onChange={(e) => setFilterCode(e.target.value)}
              placeholder="代码"
              aria-label="按股票代码过滤"
              className="w-28 rounded-md border border-input bg-card px-2 py-1 text-xs text-foreground"
            />
            {hasFilter && (
              <button
                type="button"
                onClick={() => {
                  setFilterCreatedAt('')
                  setFilterPublishDate('')
                  setFilterCode('')
                }}
                className="text-xs text-primary hover:underline"
              >
                清空
              </button>
            )}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px] text-xs">
            <thead>
              <tr className="border-b border-foreground/15 text-left font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                <th className="py-2 pl-4 pr-3 font-normal">入库时间</th>
                <th className="py-2 pr-3 font-normal">股票</th>
                <th className="py-2 pr-3 font-normal">标题</th>
                <th className="py-2 pr-3 font-normal">券商</th>
                <th className="py-2 pr-3 font-normal">评级</th>
                <th className="py-2 pr-3 text-right font-normal">目标价</th>
                <th className="py-2 pr-3 font-normal">发布日期</th>
                <th className="py-2 pr-3 font-normal">分析</th>
                <th className="py-2 pr-4 text-right font-normal">预测行</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((r) => (
                <tr key={r.id} className="border-b border-border/40 transition-colors hover:bg-muted/40 hover:shadow-[inset_2px_0_0_0_var(--color-primary)]">
                  <td className="whitespace-nowrap py-1.5 pl-4 pr-3">
                    <span title={fmtShanghai(Date.parse(r.createdAt))}>{relTime(r.createdAt, nowMs)}</span>
                  </td>
                  <td className="whitespace-nowrap py-1.5 pr-3">
                    {r.stockCode === null ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <Link
                        href={`/stock?code=${encodeURIComponent(r.stockCode)}`}
                        className="font-mono text-primary hover:underline"
                        title={r.stockName ?? r.stockCode}
                      >
                        {r.stockCode}
                        {r.stockName !== null && (
                          <span className="ml-1 font-sans text-muted-foreground">{r.stockName}</span>
                        )}
                      </Link>
                    )}
                  </td>
                  <td className="py-1.5 pr-3">
                    <span className="block text-left" title={r.title ?? undefined}>
                      {r.title === null ? '—' : truncateChars(r.title, 36)}
                    </span>
                  </td>
                  <td className="max-w-[160px] py-1.5 pr-3">
                    <span className="block truncate text-muted-foreground" title={r.broker ?? undefined}>
                      {r.broker ?? '—'}
                    </span>
                  </td>
                  <td className="whitespace-nowrap py-1.5 pr-3">
                    <RatingDot tier={r.ratingTier} raw={r.rating} />
                  </td>
                  <td className="whitespace-nowrap py-1.5 pr-3 text-right font-mono tabular-nums">
                    {r.targetPrice ?? '—'}
                  </td>
                  <td className="whitespace-nowrap py-1.5 pr-3 font-mono tabular-nums text-muted-foreground">
                    {r.publishDate ?? '—'}
                  </td>
                  <td className="whitespace-nowrap py-1.5 pr-3">
                    {r.analyzed === 1 ? (
                      <span className="text-muted-foreground">已分析</span>
                    ) : (
                      <span className="text-warning">未分析</span>
                    )}
                  </td>
                  <td
                    className={`py-1.5 pr-4 text-right font-mono tabular-nums ${
                      r.forecastCount === 0 ? 'text-warning' : ''
                    }`}
                  >
                    {r.forecastCount}
                  </td>
                </tr>
              ))}
              {filteredRows.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-6 text-center text-muted-foreground">
                    无匹配行 — 调整或清空过滤条件可恢复全部 {fmtInt(data.recent.length)} 篇
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* C 区: 管道任务视图 (默认收起, 爬虫正常时无需展开) */}
      <section data-rise="3">
        <details className="rounded-lg border border-border bg-card">
          <summary className="cursor-pointer select-none px-4 py-3 text-sm hover:bg-muted/40">
            <span className="font-heading font-semibold">管道任务</span>
            <span className="ml-3 text-xs text-muted-foreground">近 {pipeline.windowHours} 小时</span>
            <span className={`ml-3 text-xs ${pipelineBad ? 'text-destructive' : 'text-success'}`}>
              {pipelineBad ? '存在失败 / 含错误任务' : '运行正常'}
            </span>
            <span className="float-right pt-0.5 text-xs text-muted-foreground">展开查看任务明细</span>
          </summary>
          <div className="border-t border-border px-4 pb-4 pt-3">
            <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              {pipeline.summary.map((s) => {
                const bad = s.status === 'failed' || s.hasError > 0
                return (
                  <span
                    key={s.status}
                    className={bad ? 'text-destructive' : s.status === 'done' ? 'text-success' : 'text-muted-foreground'}
                  >
                    {s.status} × {fmtInt(s.count)}
                    {s.hasError > 0 ? ` (含错误 ${fmtInt(s.hasError)})` : ''}
                  </span>
                )
              })}
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-foreground/15 text-left font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  <th className="py-2 pr-3 font-normal">任务类型</th>
                  <th className="py-2 pr-3 font-normal">状态</th>
                  <th className="py-2 pr-3 text-right font-normal">耗时</th>
                  <th className="py-2 pr-3 font-normal">创建时间</th>
                  <th className="py-2 font-normal">错误摘要</th>
                </tr>
              </thead>
              <tbody>
                {pipeline.recent.map((t) => (
                  <tr key={t.id} className="border-b border-border/40 transition-colors hover:bg-muted/40 hover:shadow-[inset_2px_0_0_0_var(--color-primary)]">
                    <td className="whitespace-nowrap py-1.5 pr-3 font-mono">{t.taskType || '—'}</td>
                    <td className={`whitespace-nowrap py-1.5 pr-3 ${taskStatusClass(t.status)}`}>
                      {t.status || '—'}
                    </td>
                    <td className="whitespace-nowrap py-1.5 pr-3 text-right font-mono tabular-nums">
                      {t.durationSeconds === null ? '—' : `${fmtInt(t.durationSeconds)} 秒`}
                    </td>
                    <td className="whitespace-nowrap py-1.5 pr-3 font-mono tabular-nums text-muted-foreground">
                      {fmtShanghai(Date.parse(t.createdAt))}
                    </td>
                    <td className="py-1.5">
                      {t.error === null || t.error === '' ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <span className="block truncate text-destructive" title={t.error}>
                          {t.error}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
                {pipeline.recent.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-muted-foreground">
                      近 {pipeline.windowHours} 小时无任务记录
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </details>
      </section>

      <p className="text-xs text-muted-foreground">
        只读监控 — 本页对 reports / reports_forecast / tasks 无任何写操作; 时间均为上海墙钟口径。
      </p>
    </div>
  )
}
