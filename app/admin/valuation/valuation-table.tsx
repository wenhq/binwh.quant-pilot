'use client'

import { useMemo, useState } from 'react'
import type { ValuationTableResult, ValuationRow } from '@/lib/valuation-admin'
import { Field, RegisterHeader, StatCell, focusRing as focus } from '@/app/admin/_components/register'

/** 数字格式化: 两位小数; 百分比保留一位 */
const fmt2 = (v: number | null): string => (v === null ? '—' : v.toFixed(2))
const fmtPct = (v: number | null): string => (v === null ? '—' : `${v.toFixed(1)}%`)

/** MC 区间宽度 (p95/p5-1, %), 未模拟 → null */
const mcWidth = (r: ValuationRow): number | null =>
  r.mcP5 !== null && r.mcP5 > 0 && r.mcP95 !== null ? (r.mcP95 / r.mcP5 - 1) * 100 : null

/** MC 覆盖计数 (P(低估) 有值的行数) */
const mcCount = (rows: ValuationRow[]): number =>
  rows.filter((r) => r.mcProbUndervalued !== null).length

/** 排除行业预设组 — 关键词匹配东财行业名 (如 银行Ⅱ/保险Ⅱ/基础建设), 勾选即从表中剔除 */
const EXCLUDE_GROUPS: { key: string; label: string; keywords: string[] }[] = [
  { key: 'bank', label: '银行', keywords: ['银行'] },
  { key: 'insurance', label: '保险', keywords: ['保险'] },
  { key: 'securities', label: '证券', keywords: ['证券'] },
  { key: 'diversified-fin', label: '多元金融', keywords: ['多元金融'] },
  { key: 'infra', label: '基建', keywords: ['基础建设', '建筑装饰', '专业工程', '工程咨询'] },
  { key: 'utility', label: '公用事业', keywords: ['电力', '燃气', '水务', '公用事业'] },
  { key: 'realestate', label: '房地产', keywords: ['房地产', '园区开发', '房屋建设'] },
]

/** 台账时间口径: ISO → MM-dd HH:mm */
const stamp = (iso: string): string => {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return iso
  const d = new Date(t + 8 * 3_600_000)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`
}

/**
 * 估值计算 — Python (bridge 侧) 已算好落库 (valuation_latest / valuation_curve_monthly),
 * 本组件只做筛选/排序/排除行业交互 (只读), 不再做任何估值计算。
 * 主表只列 status='ok' 的行; status≠ok 折叠在表尾「未估值」区, 灰显展示原因。
 * 低估空间 = per_share/price − 1 (正值=低估红, 负值=高估绿); 目标价中位为独立列不混排。
 * MC 两列 (P(低估) / p5~p95) 来自 valuation_mc (Python 蒙特卡洛, 仅 reinvest 有 TTM 值的票);
 * 未模拟的票显示 — (hover 提示 capex 缺失)。
 */
export function ValuationTable({ initial }: { initial: ValuationTableResult }) {
  const [sortBy, setSortBy] = useState<'upside' | 'perShare' | 'reports' | 'mcProb' | 'mcWidth'>('upside')
  const [query, setQuery] = useState('')
  const [excludedKeys, setExcludedKeys] = useState<string[]>([])

  const rows = useMemo(() => {
    const q = query.trim()
    const excludedKeywords = EXCLUDE_GROUPS.filter((g) => excludedKeys.includes(g.key)).flatMap(
      (g) => g.keywords,
    )
    // 主表: 只列有估值结果的行 (status='ok' 且当月 curve 有 value; 无估值的按用户要求不展示)
    const filtered = initial.rows.filter((r) => {
      if (r.status !== 'ok' || r.perShare === null) return false
      if (excludedKeywords.length > 0) {
        const ind = r.industry ?? ''
        if (ind !== '' && excludedKeywords.some((kw) => ind.includes(kw))) return false
      }
      if (q === '') return true
      return r.code.includes(q) || (r.name ?? '').includes(q) || (r.industry ?? '').includes(q)
    })
    const sorted = [...filtered].sort((a, b) => {
      if (sortBy === 'reports') return b.reports - a.reports
      if (sortBy === 'mcProb' || sortBy === 'mcWidth') {
        // MC 列: 已模拟的排前面, 未模拟按 upside 垫底
        const pick = (r: ValuationRow): number | null =>
          sortBy === 'mcProb' ? r.mcProbUndervalued : mcWidth(r)
        const av = pick(a)
        const bv = pick(b)
        if (av !== null && bv !== null) return bv - av
        if (av !== null) return -1
        if (bv !== null) return 1
        const au = a.upside ?? Number.NEGATIVE_INFINITY
        const bu = b.upside ?? Number.NEGATIVE_INFINITY
        return bu - au
      }
      const av = a[sortBy] ?? Number.NEGATIVE_INFINITY
      const bv = b[sortBy] ?? Number.NEGATIVE_INFINITY
      // 低估空间倒序: 正值越大 (越低估) 越靠前
      return bv - av
    })
    return sorted
  }, [initial.rows, query, sortBy, excludedKeys])

  // 未估值行不在页面展示 (ok 无 value / status≠ok 均省略); 计数仅供核对
  const undervalued = rows.filter((r) => (r.upside ?? 0) > 0).length

  return (
    <div className="mx-auto max-w-[1100px] space-y-8">
      {/* 报头 — 登记簿编目卡 + 台账行 */}
      <RegisterHeader
        eyebrow="估值台 · Valuation Desk"
        title="估值计算"
        description="FCFF 估值由 Python 批量计算落库（valuation_latest / valuation_curve_monthly），本页只读展示结果与筛选，口径细节见估值参数页。"
        ledger={[
          { label: '快照', value: initial.total.toLocaleString('zh-CN') },
          { label: '可估值', value: initial.valued.toLocaleString('zh-CN') },
          { label: '低估', value: undervalued.toLocaleString('zh-CN') },
          { label: 'MC 模拟', value: `${mcCount(initial.rows)} / ${initial.valued.toLocaleString('zh-CN')}` },
          { label: '行业覆盖', value: `${initial.industryCoverage.toFixed(1)}%` },
          { label: '计算', value: stamp(initial.fetchedAt) },
        ]}
      />

      {/* 统计带 — 发丝分隔四格, 宋体老式数字 */}
      <div
        data-rise="2"
        className="grid overflow-hidden rounded-lg border border-border bg-card sm:grid-cols-2 lg:grid-cols-4 lg:divide-x"
      >
        <StatCell label="覆盖股票" value={initial.total.toLocaleString('zh-CN')} />
        <StatCell label="可估值" value={initial.valued.toLocaleString('zh-CN')} />
        <StatCell label="低估数量" value={undervalued.toLocaleString('zh-CN')} tone="up" />
        <StatCell label="行业覆盖" value={`${initial.industryCoverage.toFixed(1)}%`} />
      </div>

      {/* 工具行 — 仪器面板式: 搜索 / 排序 / 排除行业 */}
      <div
        data-rise="3"
        className="flex flex-wrap items-end gap-x-5 gap-y-3 rounded-lg border border-border bg-card px-5 py-4"
      >
        <Field label="搜索 Search">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="代码 / 名称 / 行业"
            className="h-9 w-64 rounded-md border border-border bg-card px-3 text-sm outline-none placeholder:text-muted-foreground/60 focus:border-ring"
          />
        </Field>
        <Field label="排序 Sort">
          <div className="flex items-center gap-1">
            {(
              [
                ['upside', '低估空间'],
                ['perShare', '内在价值'],
                ['mcProb', 'P(低估)'],
                ['mcWidth', 'MC 区间宽'],
                ['reports', '研报数'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSortBy(key)}
                className={`h-9 rounded-md border px-3 text-sm transition-colors ${focus} ${
                  sortBy === key
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </Field>
        <Field label="排除行业 Exclude">
          <div className="flex h-9 flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-muted-foreground">
            {EXCLUDE_GROUPS.map((g) => (
              <label key={g.key} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={excludedKeys.includes(g.key)}
                  onChange={(e) =>
                    setExcludedKeys((prev) =>
                      e.target.checked ? [...prev, g.key] : prev.filter((k) => k !== g.key),
                    )
                  }
                  className="accent-primary"
                />
                {g.label}
              </label>
            ))}
          </div>
        </Field>
        <span className="ml-auto pb-2 font-mono text-[11px] tabular-nums text-muted-foreground">
          共 {rows.length.toLocaleString('zh-CN')} 行
        </span>
      </div>

      {/* 表格 — 代码藏蓝链接, 悬停左脊 */}
      <div data-rise="3" className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-foreground/15 text-left font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                <th className="px-5 py-3 font-normal">代码</th>
                <th className="px-3 py-3 font-normal">名称</th>
                <th className="px-3 py-3 font-normal">行业</th>
                <th className="px-3 py-3 font-normal">板块</th>
                <th className="px-4 py-3 text-right font-normal">最新价</th>
                <th className="px-4 py-3 text-right font-normal">内在价值</th>
                <th className="px-4 py-3 text-right font-normal">低估空间</th>
                <th className="px-4 py-3 text-right font-normal">P(低估)</th>
                <th className="px-4 py-3 text-right font-normal">MC p5~p95</th>
                <th className="px-4 py-3 text-right font-normal">终值依赖</th>
                <th className="px-4 py-3 text-right font-normal">目标价中位</th>
                <th className="px-4 py-3 text-right font-normal">研报</th>
                <th className="px-4 py-3 text-right font-normal">估值月份</th>
              </tr>
            </thead>
            <tbody className="font-mono tabular-nums">
              {rows.map((r) => (
                <Row key={r.code} row={r} />
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={12} className="px-5 py-12 text-center font-sans text-muted-foreground">
                    没有匹配的股票 — 调整搜索或排除条件后再试
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

function Row({ row }: { row: ValuationRow }) {
  const upside = row.upside
  const upsideClass =
    upside === null ? 'text-muted-foreground' : upside >= 0 ? 'text-[color:var(--qp-up)]' : 'text-[color:var(--qp-down)]'
  return (
    <tr className="border-b border-border/40 transition-colors last:border-b-0 hover:bg-muted/40 hover:shadow-[inset_2px_0_0_0_var(--color-primary)]">
      <td className="px-5 py-3">
        <a href={`/stock?code=${row.code}`} className={`font-semibold text-primary hover:underline ${focus}`}>
          {row.code}
        </a>
      </td>
      <td className="px-3 py-3 font-sans">{row.name ?? '—'}</td>
      <td className="px-3 py-3 font-sans text-muted-foreground">{row.industry ?? '—'}</td>
      <td className="px-3 py-3 font-sans text-muted-foreground">{row.board}</td>
      <td className="px-4 py-3 text-right">{fmt2(row.price)}</td>
      <td className="px-4 py-3 text-right">{fmt2(row.perShare)}</td>
      <td className="px-4 py-3 text-right">
        {upside === null ? (
          '—'
        ) : (
          <span className="flex items-center justify-end gap-1.5">
            <span className={`rounded px-1.5 py-0.5 text-[10px] font-sans ${upsideClass}`}>
              {upside >= 0 ? '低估' : '高估'}
            </span>
            <span className={`font-mono font-semibold ${upsideClass}`}>{fmtPct(upside)}</span>
          </span>
        )}
      </td>
      <td className="px-4 py-3 text-right">
        {row.mcProbUndervalued === null ? (
          <span className="font-sans text-xs text-muted-foreground/60" title="capex 缺失未模拟">
            —
          </span>
        ) : (
          <span
            className={`font-mono font-semibold ${
              row.mcProbUndervalued >= 0.8
                ? 'text-[color:var(--qp-up)]'
                : row.mcProbUndervalued <= 0.2
                  ? 'text-[color:var(--qp-down)]'
                  : 'text-foreground'
            }`}
          >
            {fmtPct(row.mcProbUndervalued * 100)}
          </span>
        )}
      </td>
      <td className="px-4 py-3 text-right font-mono text-muted-foreground">
        {row.mcP5 !== null && row.mcP95 !== null ? `${fmt2(row.mcP5)}~${fmt2(row.mcP95)}` : '—'}
      </td>
      <td className="px-4 py-3 text-right font-sans text-muted-foreground">{fmtPct(row.terminalShare)}</td>
      <td className="px-4 py-3 text-right">{fmt2(row.targetMedian)}</td>
      <td className="px-4 py-3 text-right">{row.reports}</td>
      <td className="px-4 py-3 text-right font-sans text-xs text-muted-foreground">{row.asOf ?? '—'}</td>
    </tr>
  )
}
