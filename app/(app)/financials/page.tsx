'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { apiGet, errText } from '@/lib/api-client'
import { Segmented, type SegmentedOption } from '@/components/segmented'
import { StockSearch, type StockOption } from '@/components/stock-search'
import { PageHeader } from '@/components/page-header'
import { ProfitFlowSankey, type ProfitFlow } from '@/components/profit-flow-sankey'

/**
 * 财报页 — stmt_income / stmt_balance / stmt_cashflow 三表展示。
 * 报告期切换 + 利润/资产/现金流 Tab + 核心指标卡 (同比) + 利润流向图 (利润表 Tab) + 分节科目表。
 * 爬虫回填进行中: 缺节显示「回填中」, 不影响其他节。
 */

interface StmtRow {
  key: string
  label: string
  value: number | null
  unit: 'yi' | 'raw'
  subtotal: boolean
}

interface StmtSection {
  key: string
  label: string
  rows: StmtRow[]
  empty: boolean
}

interface FinMetric {
  key: string
  label: string
  value: number | null
  unit: '亿' | '%' | '元'
  /** 同比: 金额/EPS → 增长%; 比率 → 百分点差 */
  yoy: number | null
}

interface FinancialResponse {
  stock_code: string
  name: string | null
  periods: { statDate: string; label: string; has: { income: boolean; balance: boolean; cashflow: boolean } }[]
  current: {
    statDate: string
    label: string
    income: StmtSection[] | null
    balance: StmtSection[] | null
    cashflow: StmtSection[] | null
    /** 利润流向图模型; 该期科目不足以成图 → null */
    flow: ProfitFlow | null
  } | null
  metrics: FinMetric[]
}

type StmtTab = 'income' | 'balance' | 'cashflow'

const TAB_LABELS: { value: StmtTab; label: string }[] = [
  { value: 'income', label: '利润表' },
  { value: 'balance', label: '资产负债表' },
  { value: 'cashflow', label: '现金流量表' },
]

/** 金额格式: 亿元两位小数 / EPS 元两位小数 */
function fmtValue(row: StmtRow): string {
  if (row.value === null) return '—'
  return row.value.toFixed(2)
}

/** 同比展示: 金额类 = 同比增幅; 比率类 = 百分点差 (红涨绿跌) */
function YoyTag({ metric }: { metric: FinMetric }) {
  if (metric.yoy === null) return null
  const isRatio = metric.unit === '%'
  const positive = metric.yoy >= 0
  const text = `${positive ? '+' : ''}${metric.yoy.toFixed(2)}${isRatio ? 'pp' : '%'}`
  return (
    <span
      className={`font-mono text-xs tabular-nums ${positive ? 'text-[var(--qp-up)]' : 'text-[var(--qp-down)]'}`}
      title={isRatio ? '较上年同期的百分点变化' : '较上年同期的增长率'}
    >
      {text}
    </span>
  )
}

/** 分节科目表卡片: 该节为空 → 「回填中」 */
function SectionCard({ section }: { section: StmtSection }) {
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <h3 className="mb-2 text-sm font-semibold">{section.label}</h3>
      {section.empty ? (
        <p className="py-4 text-center text-xs text-muted-foreground">该节数据回填中</p>
      ) : (
        <table className="w-full border-collapse text-xs">
          <tbody>
            {section.rows.map((r) => (
              <tr key={r.key} className="border-b border-border/40 last:border-b-0">
                <td
                  className={`py-1.5 pr-2 ${
                    r.subtotal ? 'font-medium text-foreground' : 'pl-2 text-muted-foreground'
                  }`}
                >
                  {r.label}
                </td>
                <td
                  className={`py-1.5 text-right font-mono tabular-nums ${
                    r.subtotal ? 'font-semibold' : 'text-muted-foreground'
                  }`}
                >
                  {fmtValue(r)}
                  <span className="ml-0.5 text-[10px] text-muted-foreground/70">
                    {r.unit === 'raw' ? '元' : ''}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

export default function FinancialsPage() {
  const [selected, setSelected] = useState<StockOption | null>(null)
  const [data, setData] = useState<FinancialResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [period, setPeriod] = useState<string>('')
  const [tab, setTab] = useState<StmtTab>('income')

  // URL ?code= 直达
  useEffect(() => {
    const c = new URLSearchParams(window.location.search).get('code')
    if (!c) return
    apiGet<StockOption[]>(`/api/market/stocks/search?q=${encodeURIComponent(c)}`)
      .then((rows) => {
        const hit = rows.find((o) => o.code === c)
        if (hit) setSelected(hit)
      })
      .catch(() => {
        /* 代码查不到时保持空白页, 交用户自行搜索 */
      })
  }, [])

  // 选股写回 URL (可分享/刷新保持)
  useEffect(() => {
    if (!selected) return
    window.history.replaceState(null, '', `${window.location.pathname}?code=${encodeURIComponent(selected.code)}`)
  }, [selected])

  // 切股票重置期次与 Tab
  useEffect(() => {
    setPeriod('')
    setTab('income')
    if (!selected) {
      setData(null)
      setNote(null)
    }
  }, [selected])

  const code = selected?.code ?? ''

  useEffect(() => {
    if (!code) return
    let cancelled = false
    setLoading(true)
    setNote(null)
    const q = period === '' ? '' : `?period=${period}`
    apiGet<FinancialResponse>(`/api/market/financials/${code}${q}`)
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
  }, [code, period])

  const periods = data?.periods ?? []
  const periodOptions: SegmentedOption<string>[] = periods.map((p) => ({ value: p.statDate, label: p.label }))
  const current = data?.current ?? null
  const sections = current === null ? [] : (current[tab] ?? [])
  // 当前 Tab 该表该期缺行 → 回填中
  const tableMissing = current !== null && current[tab] === null

  return (
    <div className="space-y-6">
      <PageHeader title="财报" description="利润表 · 资产负债表 · 现金流量表 · 利润流向图 · 核心指标同比 · ?code= 直达" />

      <div className="flex flex-wrap items-center gap-4">
        <StockSearch onSelect={setSelected} />
        {selected && (
          <span className="rounded-md bg-primary/10 px-2 py-1 text-sm text-primary">
            {selected.code} {selected.name ?? ''}
          </span>
        )}
        {periodOptions.length > 0 && (
          <Segmented<string> value={current?.statDate ?? ''} options={periodOptions} onChange={setPeriod} />
        )}
      </div>

      {note && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">{note}</div>
      )}

      {!code && !note && (
        <div className="rounded-lg border border-border bg-card p-10 text-center text-muted-foreground">
          搜索并选择一只股票查看财报
        </div>
      )}

      {loading && code && (
        <div className="flex h-[320px] items-center justify-center text-muted-foreground">财报加载中…</div>
      )}

      {!loading && code && data && current && (
        <>
          {/* 核心指标卡 */}
          <div className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-lg border border-border bg-card px-4 py-3.5 sm:grid-cols-4 lg:grid-cols-7">
            {data.metrics.map((m) => (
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
                <YoyTag metric={m} />
              </div>
            ))}
          </div>

          {/* 报表 Tab */}
          <Segmented<StmtTab> value={tab} options={TAB_LABELS} onChange={setTab} />

          {tableMissing ? (
            <div className="rounded-lg border border-border bg-card p-10 text-center text-sm text-muted-foreground">
              {current.label}该表数据回填中
            </div>
          ) : (
            <>
              {/* 利润流向图: 收入来源 → 营业总收入 → 毛利 → 营业利润 → 净利润 → 归母净利润 (→ 分红 / 留存) */}
              {tab === 'income' && (
                <section className="rounded-lg border border-border bg-card p-4 sm:p-5">
                  {current.flow === null ? (
                    <p className="py-6 text-center text-xs text-muted-foreground">
                      {current.label}
                      营业总收入缺失（或不足 0.01 亿元）、营业利润等小计科目未披露，画不出利润流向图；已披露科目见下表。
                    </p>
                  ) : (
                    <ProfitFlowSankey
                      flow={current.flow}
                      periodLabel={current.label}
                      name={data.name ?? data.stock_code}
                    />
                  )}
                </section>
              )}

              <div className="grid gap-4 lg:grid-cols-2">
                {sections.map((sec) => (
                  <SectionCard key={sec.key} section={sec} />
                ))}
              </div>
            </>
          )}

          <p className="text-xs leading-relaxed text-muted-foreground">
            口径: 金额统一亿元两位小数 (库内原值单位元), EPS 为元/股; 同比 = 与上年同期比 (比率类为百分点差)。
            利润流向图: 收入来源取主营构成 (本期未披露主营构成的, 按最近一个有数据的报告期的构成折算, 图上有标注);
            小计取报表原值, 逐段配平的差额并入「其他」; 分红为报告期内已实施的现金分红, 利息 = 现金流量表「分配股利、利润或
            偿付利息支付的现金」减分红; 悬停节点或流带可看金额与占比。
            数据源爬虫回填中, 空节/缺表显示「回填中」而非报错。
          </p>
        </>
      )}

      {!loading && code && !data && !note && (
        <div className="rounded-lg border border-border bg-card p-10 text-center text-sm text-muted-foreground">
          暂无财报数据
        </div>
      )}

      {/* 静默引导: 与个股页互通 */}
      {code && (
        <p className="text-xs text-muted-foreground">
          看行情/估值?{' '}
          <Link href={`/stock?code=${encodeURIComponent(code)}`} className="text-primary hover:underline">
            前往个股页 →
          </Link>
        </p>
      )}
    </div>
  )
}
