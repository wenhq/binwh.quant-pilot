'use client'

import { useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import type { VBoard, VGroup, VRow } from '@/lib/valuation-setting-admin'
import { Field, RegisterHeader, StatCell, focusRing as focus } from '@/app/admin/_components/register'
import { insertValuationRow, revokeValuationOverride } from './actions'

/**
 * 估值参数面板 — 登记簿设计语言 (qp-register)。
 *
 * 结构: 编目卡报头 + 作用域统计带 + 筛选行 + 「新版本登记」表单 + 当前生效表 (组内可展开全部版本)。
 * 语义: 纯插入 — 登记插入新行, 「撤销」追加空值行; 不提供改/删。
 */

const SCOPE_LABEL: Record<string, string> = { global: '全局', industry: '行业', stock: '个股' }
const SOURCE_LABEL: Record<string, string> = { manual: '手配', derived: '物化' }
const scopeLabel = (s: string): string => SCOPE_LABEL[s] ?? s
const sourceLabel = (s: string): string => SOURCE_LABEL[s] ?? s

/** ISO → yyyy-MM-dd (库内 UTC 零点口径) */
const day = (iso: string): string => iso.slice(0, 10)

/** 行的展示值: 数值优先, 其次文本, 空值行 = 撤销覆盖 */
function valueText(r: VRow): { text: string; revoked: boolean } {
  if (r.valueNum !== null) return { text: r.valueNum, revoked: false }
  if (r.valueStr !== null) return { text: r.valueStr, revoked: false }
  return { text: '（撤销）', revoked: true }
}

export function ValuationSettingPanel({ board }: { board: VBoard }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [revokeKey, setRevokeKey] = useState<string | null>(null)

  // 筛选 (客户端, 数据量 ~百行级)
  const [q, setQ] = useState('')
  const [scopeF, setScopeF] = useState('')
  const [sourceF, setSourceF] = useState('')

  // 组内展开全部版本
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const toggle = (key: string): void =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  // 登记表单
  const [form, setForm] = useState({
    scope: 'global',
    scopeKey: '',
    paramKey: '',
    valueNum: '',
    valueStr: '',
    validFrom: '',
    note: '',
  })
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  const groups = useMemo(() => {
    const kw = q.trim()
    return board.groups.filter((g) => {
      if (scopeF !== '' && g.scope !== scopeF) return false
      if (sourceF !== '' && g.current.source !== sourceF) return false
      if (kw === '') return true
      return (
        g.paramKey.includes(kw) ||
        (g.scopeKey ?? '').includes(kw) ||
        (g.current.note ?? '').includes(kw) ||
        scopeLabel(g.scope).includes(kw)
      )
    })
  }, [board.groups, q, scopeF, sourceF])

  const onInsert = (): void => {
    setResult(null)
    startTransition(async () => {
      const r = await insertValuationRow(form)
      if (r.ok) {
        setForm((f) => ({ ...f, valueNum: '', valueStr: '', validFrom: '', note: '' }))
        setResult({ ok: true, text: `已登记 · ${form.paramKey.trim()} @ ${form.validFrom.trim()}` })
        router.refresh()
      } else {
        setResult({ ok: false, text: r.error ?? '写入失败' })
      }
    })
  }

  const onRevoke = (g: VGroup): void => {
    const ok = window.confirm(
      `撤销 ${scopeLabel(g.scope)}${g.scopeKey ? ` ${g.scopeKey}` : ''} / ${g.paramKey} 的当前覆盖？\n将追加今日空值行，生效值回落到更早版本或下层作用域。`,
    )
    if (!ok) return
    setRevokeKey(g.key)
    startTransition(async () => {
      const r = await revokeValuationOverride(g.scope, g.scopeKey ?? '', g.paramKey)
      setRevokeKey(null)
      if (r.ok) {
        setResult({ ok: true, text: `已撤销 · ${g.paramKey} 回落生效` })
        router.refresh()
      } else {
        setResult({ ok: false, text: r.error ?? '写入失败' })
      }
    })
  }

  return (
    <div className="mx-auto max-w-[1100px] space-y-8">
      {/* 报头 — 编目卡 + 台账行 */}
      <RegisterHeader
        eyebrow="估值参数 · Valuation Parameters"
        title="估值参数"
        description="三层作用域（全局 / 行业 / 个股）× 参数键 × 时间版本。改参数只插入新行、历史全留；撤销覆盖 = 追加空值行。解析顺序：个股 → 行业 → 全局 → 内置。"
        ledger={[
          { label: '参数组', value: board.groups.length.toLocaleString('zh-CN') },
          { label: '历史版本', value: board.totalRows.toLocaleString('zh-CN') },
          { label: '手配', value: board.manualRows.toLocaleString('zh-CN') },
          { label: '物化', value: board.derivedRows.toLocaleString('zh-CN') },
        ]}
      />

      {/* 统计带 — 按作用域的参数组构成 */}
      <div
        data-rise="2"
        className="grid overflow-hidden rounded-lg border border-border bg-card sm:grid-cols-2 lg:grid-cols-4 lg:divide-x"
      >
        <StatCell label="参数组" value={board.groups.length.toLocaleString('zh-CN')} />
        <StatCell label="全局组" value={board.scopeGroups.global.toLocaleString('zh-CN')} />
        <StatCell label="行业组" value={board.scopeGroups.industry.toLocaleString('zh-CN')} />
        <StatCell label="个股组" value={board.scopeGroups.stock.toLocaleString('zh-CN')} />
      </div>

      {/* 筛选行 */}
      <div
        data-rise="3"
        className="flex flex-wrap items-end gap-x-5 gap-y-3 rounded-lg border border-border bg-card px-5 py-4"
      >
        <span className="pb-2 font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
          筛选 Filter
        </span>
        <Field label="搜索 Search">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="参数 / 对象 / 备注"
            className="h-9 w-56 rounded-md border border-border bg-card px-3 text-sm outline-none placeholder:text-muted-foreground/60 focus:border-ring"
          />
        </Field>
        <Field label="作用域 Scope">
          <select
            value={scopeF}
            onChange={(e) => setScopeF(e.target.value)}
            className="h-9 rounded-md border border-border bg-card px-2 text-sm outline-none focus:border-ring"
          >
            <option value="">全部</option>
            <option value="global">全局</option>
            <option value="industry">行业</option>
            <option value="stock">个股</option>
          </select>
        </Field>
        <Field label="来源 Source">
          <select
            value={sourceF}
            onChange={(e) => setSourceF(e.target.value)}
            className="h-9 rounded-md border border-border bg-card px-2 text-sm outline-none focus:border-ring"
          >
            <option value="">全部</option>
            <option value="manual">手配</option>
            <option value="derived">物化</option>
          </select>
        </Field>
        <span className="ml-auto pb-2 font-mono text-[11px] tabular-nums text-muted-foreground">
          共 {groups.length.toLocaleString('zh-CN')} 组
        </span>
      </div>

      {/* 新版本登记 — 纯插入式表单 */}
      <div data-rise="3" className="rounded-lg border border-border bg-card px-5 py-4">
        <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
          <span className="pb-2 font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
            新版本登记 Insert
          </span>
          <Field label="作用域 Scope">
            <select
              value={form.scope}
              onChange={(e) => setForm((f) => ({ ...f, scope: e.target.value }))}
              className="h-9 rounded-md border border-border bg-card px-2 text-sm outline-none focus:border-ring"
            >
              <option value="global">全局</option>
              <option value="industry">行业</option>
              <option value="stock">个股</option>
            </select>
          </Field>
          <Field label="对象 Key (行业名 / 股票代码)">
            <input
              type="text"
              value={form.scopeKey}
              onChange={(e) => setForm((f) => ({ ...f, scopeKey: e.target.value }))}
              disabled={form.scope === 'global'}
              placeholder={form.scope === 'global' ? '全局无需对象' : form.scope === 'industry' ? '如 银行' : '如 600519'}
              className="h-9 w-40 rounded-md border border-border bg-card px-2 text-sm outline-none placeholder:text-muted-foreground/60 focus:border-ring disabled:cursor-not-allowed disabled:opacity-50"
            />
          </Field>
          <Field label="参数键 Param">
            <input
              type="text"
              value={form.paramKey}
              onChange={(e) => setForm((f) => ({ ...f, paramKey: e.target.value }))}
              placeholder="如 rf / gdpE / g"
              className="h-9 w-36 rounded-md border border-border bg-card px-2 font-mono text-sm outline-none placeholder:font-sans placeholder:text-muted-foreground/60 focus:border-ring"
            />
          </Field>
          <Field label="数值 Value">
            <input
              type="text"
              value={form.valueNum}
              onChange={(e) => setForm((f) => ({ ...f, valueNum: e.target.value }))}
              placeholder="数字, 如 1.55"
              className="h-9 w-28 rounded-md border border-border bg-card px-2 font-mono text-sm outline-none placeholder:font-sans placeholder:text-muted-foreground/60 focus:border-ring"
            />
          </Field>
          <Field label="文本 Text">
            <input
              type="text"
              value={form.valueStr}
              onChange={(e) => setForm((f) => ({ ...f, valueStr: e.target.value }))}
              placeholder="非数值参数"
              className="h-9 w-36 rounded-md border border-border bg-card px-2 text-sm outline-none placeholder:text-muted-foreground/60 focus:border-ring"
            />
          </Field>
          <Field label="生效自 Valid From">
            <input
              type="date"
              value={form.validFrom}
              onChange={(e) => setForm((f) => ({ ...f, validFrom: e.target.value }))}
              className="h-9 rounded-md border border-border bg-card px-2 font-mono text-sm outline-none focus:border-ring"
            />
          </Field>
          <Field label="备注 Note">
            <input
              type="text"
              value={form.note}
              onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
              placeholder="拍板依据等"
              className="h-9 w-52 rounded-md border border-border bg-card px-2 text-sm outline-none placeholder:text-muted-foreground/60 focus:border-ring"
            />
          </Field>
          <button
            type="button"
            onClick={onInsert}
            disabled={pending}
            className={`h-9 rounded-md bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50 ${focus}`}
          >
            {pending ? '登记中…' : '登记'}
          </button>
        </div>
        {result && (
          <p
            className={`mt-4 rounded-sm border-l-2 bg-muted/40 px-3.5 py-2 font-mono text-[11px] ${
              result.ok ? 'border-l-primary text-muted-foreground' : 'border-l-destructive text-destructive'
            }`}
          >
            {result.ok ? '登记成功 · ' : '失败 · '}
            {result.text}
          </p>
        )}
      </div>

      {/* 当前生效表 — 组内可展开全部版本 */}
      <section data-rise="3" className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[880px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-foreground/15 text-left font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                <th className="px-5 py-3 font-normal">作用域</th>
                <th className="px-3 py-3 font-normal">对象</th>
                <th className="px-3 py-3 font-normal">参数</th>
                <th className="px-4 py-3 text-right font-normal">当前值</th>
                <th className="px-4 py-3 text-right font-normal">生效自</th>
                <th className="px-3 py-3 font-normal">来源</th>
                <th className="px-3 py-3 text-center font-normal">版本</th>
                <th className="px-4 py-3 font-normal">备注</th>
                <th className="px-4 py-3 text-right font-normal">操作</th>
              </tr>
            </thead>
            <tbody className="font-mono tabular-nums">
              {groups.map((g) => {
                const open = expanded.has(g.key)
                const cur = valueText(g.current)
                return (
                  <RowGroup
                    key={g.key}
                    g={g}
                    open={open}
                    onToggle={() => toggle(g.key)}
                    onRevoke={() => onRevoke(g)}
                    revoking={revokeKey === g.key}
                    curText={cur.text}
                    curRevoked={cur.revoked}
                  />
                )
              })}
              {groups.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-5 py-12 text-center font-sans text-muted-foreground">
                    没有匹配的参数组 — 调整筛选条件后再试
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}

function RowGroup({
  g,
  open,
  onToggle,
  onRevoke,
  revoking,
  curText,
  curRevoked,
}: {
  g: VGroup
  open: boolean
  onToggle: () => void
  onRevoke: () => void
  revoking: boolean
  curText: string
  curRevoked: boolean
}) {
  return (
    <>
      <tr className="border-b border-border/40 transition-colors hover:bg-muted/40 hover:shadow-[inset_2px_0_0_0_var(--color-primary)]">
        <td className="px-5 py-3 font-sans">{scopeLabel(g.scope)}</td>
        <td className="px-3 py-3">{g.scopeKey ?? <span className="text-muted-foreground">—</span>}</td>
        <td className="px-3 py-3" title={g.current.note ?? undefined}>
          {g.paramKey}
        </td>
        <td className={`px-4 py-3 text-right font-semibold ${curRevoked ? 'text-muted-foreground' : ''}`}>
          {curText}
        </td>
        <td className="px-4 py-3 text-right">{day(g.current.validFrom)}</td>
        <td className="px-3 py-3 font-sans text-muted-foreground">{sourceLabel(g.current.source)}</td>
        <td className="px-3 py-3 text-center">
          {g.versions > 1 ? (
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={open}
              className={`rounded-sm px-2 py-0.5 text-xs text-primary hover:underline ${focus}`}
            >
              {open ? '−' : '+'}
              {g.versions}
            </button>
          ) : (
            <span className="text-muted-foreground">1</span>
          )}
        </td>
        <td className="max-w-0 px-4 py-3">
          {g.current.note ? (
            <div className="truncate font-sans text-xs text-muted-foreground" title={g.current.note}>
              {g.current.note}
            </div>
          ) : (
            <span className="font-sans text-muted-foreground">—</span>
          )}
        </td>
        <td className="px-4 py-3 text-right">
          <button
            type="button"
            onClick={onRevoke}
            disabled={revoking}
            className={`text-xs text-muted-foreground transition-colors hover:text-destructive disabled:opacity-50 ${focus}`}
          >
            {revoking ? '撤销中…' : '撤销'}
          </button>
        </td>
      </tr>
      {open &&
        g.history.map((r) => {
          const v = valueText(r)
          return (
            <tr key={r.id} className="border-b border-border/30 bg-muted/20 text-xs">
              <td className="px-5 py-2" />
              <td className="px-3 py-2" />
              <td className="px-3 py-2 text-muted-foreground">{r.paramKey}</td>
              <td className={`px-4 py-2 text-right ${v.revoked ? 'text-muted-foreground' : ''}`}>{v.text}</td>
              <td className="px-4 py-2 text-right">{day(r.validFrom)}</td>
              <td className="px-3 py-2 font-sans text-muted-foreground">{sourceLabel(r.source)}</td>
              <td className="px-3 py-2 text-center text-muted-foreground">·</td>
              <td className="max-w-0 px-4 py-2" colSpan={2}>
                {r.note ? (
                  <div className="truncate font-sans text-muted-foreground" title={r.note}>
                    {r.note}
                  </div>
                ) : (
                  <span className="font-sans text-muted-foreground">—</span>
                )}
              </td>
            </tr>
          )
        })}
    </>
  )
}
