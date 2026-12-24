'use client'

import { useEffect, useState } from 'react'
import { apiGet, errText } from '@/lib/api-client'
import { RATING_TIER_LABELS, type RatingTier } from '@/lib/rating'

interface ReportEntry {
  report_id: number
  publish_date: string
  broker: string | null
  tier: string
  target_price: number | null
  title: string | null
  source_url: string | null
  summary: string | null
  key_events: string | null
}

interface TimelineResponse {
  stock_code: string
  total: number
  entries: ReportEntry[]
}

const PAGE_SIZE = 8

/** 评级徽章: 多头红 / 空头绿 / 中性灰 (红涨绿跌口径) */
const TIER_BADGE: Record<string, string> = {
  buy: 'border-[color:var(--qp-up)] text-[color:var(--qp-up)]',
  outperform: 'border-[color:var(--qp-up)] text-[color:var(--qp-up)]',
  neutral: 'border-border text-muted-foreground',
  underperform: 'border-[color:var(--qp-down)] text-[color:var(--qp-down)]',
  sell: 'border-[color:var(--qp-down)] text-[color:var(--qp-down)]',
  unrated: 'border-border text-muted-foreground',
}

/** 主要事项拆条: 按 中/英文分号 分隔, 去掉行首编号 (1) / ① / 1.), 空段丢弃 */
function splitKeyEvents(raw: string): string[] {
  return raw
    .split(/[；;]/)
    .map((s) => s.trim().replace(/^[0-9]+[)、.．]\s*/, '').replace(/^[①②③④⑤⑥⑦⑧⑨⑩]\s*/, ''))
    .filter((s) => s !== '')
}

/**
 * 近期研报列表 — 个股页估值卡之后的轻量时间线:
 * 默认 8 条/页, 标题点击跳新浪原文 (source_url, 新标签页)。
 * 文字主体展示「主要事项」进度 (key_events 拆条); 无主要事项时回退摘要 2 行。
 */
export function StockReports({ code }: { code: string }) {
  const [page, setPage] = useState(0)
  const [data, setData] = useState<TimelineResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  // 切换股票回到第一页
  useEffect(() => {
    setPage(0)
  }, [code])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setNote(null)
    apiGet<TimelineResponse>(
      `/api/market/reports/${code}/timeline?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}&order=desc`,
    )
      .then((r) => {
        if (!cancelled) setData(r)
      })
      .catch((e) => {
        if (!cancelled) {
          setData(null)
          setNote(errText(e))
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [code, page])

  const total = data?.total ?? 0
  const totalPages = Math.max(Math.ceil(total / PAGE_SIZE), 1)
  const entries = data?.entries ?? []

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="mb-1 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 className="text-base font-semibold">近期研报</h2>
        <span className="text-xs text-muted-foreground">标题点击跳转原文 · 主要事项为研报分析要点</span>
        {total > 0 && (
          <span className="ml-auto font-mono text-xs tabular-nums text-muted-foreground">
            共 {total} 篇
          </span>
        )}
      </div>

      {loading ? (
        <div className="flex h-[120px] items-center justify-center text-sm text-muted-foreground">
          加载中…
        </div>
      ) : entries.length === 0 ? (
        <div className="flex h-[120px] items-center justify-center text-sm text-muted-foreground">
          {note ?? '暂无研报'}
        </div>
      ) : (
        <>
          <div>
            {entries.map((r) => {
              const tier = (r.tier as RatingTier) in TIER_BADGE ? (r.tier as RatingTier) : 'unrated'
              const titleText = r.title?.trim() || '研报摘要'
              return (
                <div key={r.report_id} className="border-b border-border/50 py-3 last:border-b-0">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span className="font-mono tabular-nums">{r.publish_date}</span>
                    <span>{r.broker ?? '未知券商'}</span>
                    <span
                      className={`rounded border px-1.5 py-0.5 font-sans ${TIER_BADGE[tier]}`}
                    >
                      {RATING_TIER_LABELS[tier]}
                    </span>
                    {r.target_price !== null && (
                      <span className="font-mono tabular-nums">
                        目标价 {r.target_price.toFixed(2)}
                      </span>
                    )}
                  </div>
                  {r.source_url ? (
                    <a
                      href={r.source_url}
                      target="_blank"
                      rel="noreferrer"
                      title={titleText}
                      className="mt-1 block text-sm font-medium text-foreground/90 hover:text-primary hover:underline"
                    >
                      {titleText}
                      <span aria-hidden className="ml-1 text-xs text-muted-foreground">↗</span>
                    </a>
                  ) : (
                    <p className="mt-1 text-sm font-medium text-foreground/90">{titleText}</p>
                  )}
                  {(() => {
                    const items = r.key_events ? splitKeyEvents(r.key_events) : []
                    if (items.length > 0) {
                      return (
                        <div className="mt-1.5">
                          <p className="text-[11px] font-medium text-muted-foreground/80">主要事项</p>
                          <ul className="mt-0.5 space-y-0.5">
                            {items.map((item, i) => (
                              <li key={i} className="flex gap-1.5 text-xs leading-relaxed text-muted-foreground">
                                <span aria-hidden className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-muted-foreground/50" />
                                <span>{item}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )
                    }
                    if (r.summary) {
                      return (
                        <div className="mt-1.5">
                          <p className="text-[11px] font-medium text-muted-foreground/80">摘要</p>
                          <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                            {r.summary}
                          </p>
                        </div>
                      )
                    }
                    return null
                  })()}
                </div>
              )
            })}
          </div>

          {totalPages > 1 && (
            <div className="mt-3 flex items-center justify-end gap-3 text-xs">
              <span className="font-mono tabular-nums text-muted-foreground">
                第 {page + 1} / {totalPages} 页
              </span>
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(p - 1, 0))}
                disabled={page === 0}
                className="rounded-md border border-border px-3 py-1.5 text-muted-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
              >
                上一页
              </button>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(p + 1, totalPages - 1))}
                disabled={page >= totalPages - 1}
                className="rounded-md border border-border px-3 py-1.5 text-muted-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
