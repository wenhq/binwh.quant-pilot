'use client'

import { useState } from 'react'
import type { DcfContributor, DcfDetail, DcfYearRow } from '@/lib/valuation'

/** 收益行 (红涨绿跌口径: 正=涨红, 负=跌绿) */
function growthText(v: number | null): { text: string; tone: 'up' | 'down' | 'none' } {
  if (v === null) return { text: '—', tone: 'none' }
  return v >= 0 ? { text: `+${v.toFixed(2)}%`, tone: 'up' } : { text: `${v.toFixed(2)}%`, tone: 'down' }
}

const TONE_CLASS: Record<'up' | 'down' | 'none', string> = {
  up: 'text-[color:var(--qp-up)]',
  down: 'text-[color:var(--qp-down)]',
  none: 'text-muted-foreground',
}

/** 帮助图标: 公式说明在悬浮 tooltip */
function Hint({ tip }: { tip: string }) {
  return (
    <span
      aria-label={tip}
      role="img"
      className="ml-0.5 inline-block align-middle text-[10px] leading-none text-muted-foreground hover:text-foreground"
    >
      ?
    </span>
  )
}

/** 原生 title 悬停预览: 前几家机构 + 数值 (完整明细看点击弹层) */
function contributorsTitle(rows: DcfContributor[]): string {
  if (rows.length === 0) return '该年度暂无研报披露'
  return rows
    .slice(0, 12)
    .map((c) => `${c.broker}  ${c.kind === 'np' ? `${c.value.toFixed(2)} 亿` : `EPS ${c.value.toFixed(2)} 元`}`)
    .join('\n') + (rows.length > 12 ? `\n… 共 ${rows.length} 条` : '')
}

interface PopState {
  row: DcfYearRow
  top: number
  left: number
}

/**
 * 价值估算明细 (DCF 法) — 客户端组件 (净利润/机构数单元格可点击溯源)。
 * 布局对照参考图: ① DCF估值基础 表头 + 历史年度列 + 预测列 (2026E 起高亮) + 公式脚注。
 * 历史 FCF/FCFF 库内无三表明细, 显示「—」; 预测列 FCF/FCFF = 一致净利 × (1 − 再投率) 近似。
 * 净利润行下方「机构数」行: 点击数字 (或净利润数值) 弹出该年逐机构预测明细, 标题可跳原文。
 */
export function DcfDetailTable({ dcf }: { dcf: DcfDetail }) {
  const history = dcf.history
  const forecast = dcf.forecast
  const [pop, setPop] = useState<PopState | null>(null)

  const openPop = (e: React.MouseEvent<HTMLElement>, row: DcfYearRow) => {
    e.stopPropagation()
    const r = e.currentTarget.getBoundingClientRect()
    setPop({
      row,
      top: Math.min(r.bottom + 6, window.innerHeight - 340),
      left: Math.max(Math.min(r.left - 140, window.innerWidth - 340), 8),
    })
  }

  const cell = (row: DcfYearRow, pick: (r: DcfYearRow) => number | null, render?: (v: number) => string) => {
    const v = pick(row)
    if (v === null)
      return (
        <td key={row.year} className="px-2 py-1.5 text-center font-mono text-muted-foreground">
          —
        </td>
      )
    const text = render ? render(v) : v.toFixed(2)
    return (
      <td key={row.year} className="px-2 py-1.5 text-center font-mono tabular-nums">
        {text}
      </td>
    )
  }

  // 净利润单元格: 有值即可点击 → 弹出逐机构预测明细
  const npCell = (row: DcfYearRow) => {
    if (row.netProfit === null)
      return (
        <td key={row.year} className="px-2 py-1.5 text-center font-mono text-muted-foreground">
          —
        </td>
      )
    return (
      <td key={row.year} className="p-0 text-center">
        <button
          type="button"
          title={contributorsTitle(row.contributors)}
          onClick={(e) => openPop(e, row)}
          className="w-full px-2 py-1.5 font-mono tabular-nums underline-offset-2 hover:bg-muted hover:underline"
        >
          {row.netProfit.toFixed(2)}
        </button>
      </td>
    )
  }

  // 机构数单元格: 与净利润同源弹层
  const countCell = (row: DcfYearRow) => {
    if (row.brokerCount === null)
      return (
        <td key={row.year} className="px-2 py-1 text-center font-mono text-muted-foreground/60">
          —
        </td>
      )
    return (
      <td key={row.year} className="p-0 text-center">
        <button
          type="button"
          title={contributorsTitle(row.contributors)}
          onClick={(e) => openPop(e, row)}
          className="w-full px-2 py-1 font-mono text-muted-foreground tabular-nums underline-offset-2 hover:bg-muted hover:text-foreground hover:underline"
        >
          {row.brokerCount}
        </button>
      </td>
    )
  }

  const forecastTh = (r: DcfYearRow) => (
    <th
      key={r.year}
      className="rounded-sm border-l border-border bg-amber-50 px-2 py-2 text-center font-semibold tabular-nums"
      title="机构预测 (E)"
    >
      {r.label}
    </th>
  )

  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">① DCF 估值基础：自由现金流 与 未来增长率</h3>
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="w-full min-w-[760px] border-collapse text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/50 text-muted-foreground">
              <th className="w-28 px-3 py-2 text-left font-normal">指标 \ 年度</th>
              {history.map((r) => (
                <th key={r.year} className="px-2 py-2 text-center font-normal tabular-nums">
                  {r.label}
                </th>
              ))}
              {forecast.map(forecastTh)}
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-border/60">
              <td className="px-3 py-1.5 text-left font-normal">
                净利润(亿)<Hint tip="历史 = 各年研报披露净利的中位数; 预测 = 机构一致预期中位数; 点击数值看逐机构明细" />
              </td>
              {[...history, ...forecast].map(npCell)}
            </tr>
            <tr className="border-b border-border/60 bg-muted/30">
              <td className="px-3 py-1 text-left font-normal text-muted-foreground">
                机构数(家)<Hint tip="该年度有净利/EPS 披露的去重机构数; 点击看机构与研报原文" />
              </td>
              {[...history, ...forecast].map(countCell)}
            </tr>
            <tr className="border-b border-border/60">
              <td className="px-3 py-1.5 text-left font-normal">
                增长率(%)<Hint tip="与上一年度的同比变化" />
              </td>
              {[...history, ...forecast].map((r) => {
                const g = growthText(r.growth)
                return (
                  <td key={r.year} className={`px-2 py-1.5 text-center font-mono tabular-nums ${TONE_CLASS[g.tone]}`}>
                    {g.text}
                  </td>
                )
              })}
            </tr>
            <tr className="border-b border-border/60">
              <td className="px-3 py-1.5 text-left font-normal">
                FCF(亿)<Hint tip="历史库内无财务三表明细; 预测 = 一致净利 × (1 − 再投资率) 近似" />
              </td>
              {history.map((r) => cell(r, () => null))}
              {forecast.map((r) => cell(r, (x) => x.fcf))}
            </tr>
            <tr>
              <td className="px-3 py-1.5 text-left font-normal">
                FCFF(亿)<Hint tip="企业自由现金流; 历史库内无明细, 预测列与 FCF 同口径近似" />
              </td>
              {history.map((r) => cell(r, () => null))}
              {forecast.map((r) => cell(r, (x) => x.fcff))}
            </tr>
          </tbody>
        </table>
      </div>
      <div className="space-y-1 text-[11px] leading-relaxed text-muted-foreground">
        <p>
          <span className="font-semibold text-foreground">* </span>
          预测列增长率来自机构最新研报分析结果的中位数；预测列 FCF、FCFF 依据一致预期净利测算。
        </p>
        <p>
          <span className="font-semibold text-foreground">* </span>
          企业自由现金流 (FCFF) = 息税前利润 × (1−税率) + 折旧、摊销 − 资本支出 − 运营资本变化。本页无三表明细,
          预测列以 FCFF ≈ FCF ≈ 一致净利 × (1−再投资率) 近似, 属透明假设。
        </p>
      </div>

      {/* 逐机构预测明细弹层: fixed 定位避开表格 overflow 裁剪 */}
      {pop && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setPop(null)} />
          <div
            className="fixed z-50 max-h-[320px] w-[320px] max-w-[calc(100vw-16px)] overflow-y-auto rounded-md border border-border bg-background p-3 shadow-lg"
            style={{ top: pop.top, left: pop.left }}
          >
            <p className="mb-1 text-xs font-semibold">
              {pop.row.label} 预测机构
              {pop.row.brokerCount !== null && (
                <span className="ml-1 font-normal text-muted-foreground">{pop.row.brokerCount} 家</span>
              )}
            </p>
            {pop.row.contributors.length === 0 ? (
              <p className="py-2 text-xs text-muted-foreground">该年度暂无研报披露</p>
            ) : (
              pop.row.contributors.map((c, i) => (
                <div key={`${c.broker}-${c.publishDate}-${i}`} className="border-b border-border/40 py-1.5 last:border-b-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-xs font-medium">{c.broker}</span>
                    <span className="shrink-0 font-mono text-xs tabular-nums">
                      {c.kind === 'np' ? `${c.value.toFixed(2)} 亿` : `EPS ${c.value.toFixed(2)} 元`}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span className="font-mono tabular-nums">{c.publishDate}</span>
                    {c.url ? (
                      <a
                        href={c.url}
                        target="_blank"
                        rel="noreferrer"
                        className="truncate text-primary hover:underline"
                        title={c.title ?? '查看原文'}
                      >
                        {c.title?.trim() || '查看原文'} ↗
                      </a>
                    ) : (
                      <span className="truncate">{c.title?.trim() || ''}</span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </div>
  )
}
