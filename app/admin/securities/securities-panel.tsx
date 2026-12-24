'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import type { SecuritiesOverview, SecuritiesPage } from '@/lib/securities-admin'
import type { SyncResult } from '@/lib/securities-sync'
import { Field, focusRing as focus } from '@/app/admin/_components/register'
import { refreshSecuritiesAction } from './actions'

/**
 * 证券管理面板 — 「登记簿 Register」设计 (qp-monitor 冷纸底色上的管理台变体):
 *
 * - 专业冷静 = 色彩只留墨与藏蓝: 红绿行情信号全部退场, 红色仅用于错误;
 *   激活态用藏蓝, 其余一律灰阶 + 发丝线。
 * - 签名: 报头作登记簿编目卡 — 3px 藏蓝书脊 + 宋体标题 + 等宽台账行;
 *   总览数字用宋体老式数字 (Georgia text figures), 像登记册上的钢笔字。
 * - 三类总览从描边卡片改为一条内部分隔的统计带, 激活段 2px 顶部藏蓝短线。
 * - 入场三段上浮 (theme.css qp-rise), 尊重 prefers-reduced-motion。
 * 只管证券代码与名称; 行情 K 线由其他系统负责。
 */
const KIND_LABEL: Record<string, string> = { stock: '股票', etf: 'ETF', index: '指数' }
const KIND_NOTE: Record<string, string> = {
  stock: '全 A 股清单 · 新浪列表刷新',
  etf: '精选清单 · 手动维护',
  index: '精选清单 · 手动维护',
}
const KIND_EN: Record<string, string> = { stock: 'A-SHARE LIST', etf: 'ETF LIST', index: 'INDEX LIST' }

/** 市场 → 展示名 (库里仍存 SH/SZ/BJ, 仅展示层转换) */
const MARKET_LABEL: Record<string, string> = { SH: '上交所', SZ: '深交所', BJ: '北交所' }
const marketLabel = (m: string | null): string => (m ? (MARKET_LABEL[m] ?? m) : '—')

/** 代码 → 行情页链接: 个股 /stock?code=, ETF /etf?code=, 指数 /stock?type=index&code= */
const hrefOf = (kind: string, code: string): string =>
  kind === 'etf' ? `/etf?code=${code}` : kind === 'index' ? `/stock?type=index&code=${code}` : `/stock?code=${code}`

const stamp = (iso: string): string => {
  const d = new Date(iso)
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${d
    .toTimeString()
    .slice(0, 5)}`
}

export function SecuritiesPanel({
  overview,
  pageData,
  filterOptions,
}: {
  overview: SecuritiesOverview
  pageData: SecuritiesPage
  filterOptions: { industries: string[]; concepts: string[] }
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [syncResult, setSyncResult] = useState<SyncResult | null>(null)

  const onSync = () => {
    startTransition(async () => {
      const r = await refreshSecuritiesAction()
      setSyncResult(r)
      router.refresh()
    })
  }

  const totalPages = Math.max(Math.ceil(pageData.total / pageData.pageSize), 1)
  /** 分页链接保留全部筛选 (tab/q/mkt/ind/bd) */
  const pageHref = (p: number): string => {
    const ps = new URLSearchParams({ tab: pageData.kind, page: String(p) })
    if (pageData.q !== '') ps.set('q', pageData.q)
    if (pageData.mkt !== '') ps.set('mkt', pageData.mkt)
    if (pageData.ind !== '') ps.set('ind', pageData.ind)
    if (pageData.bd !== '') ps.set('bd', pageData.bd)
    return `/admin/securities?${ps.toString()}`
  }
  const tabHref = (k: string) => `/admin/securities?tab=${k}`

  return (
    <div className="qp-register mx-auto max-w-[1100px] space-y-8">
      {/* 报头 — 登记簿编目卡: 藏蓝书脊 + 宋体标题 + 台账行 */}
      <header data-rise="1" className="border-b border-border border-l-[3px] border-l-primary pb-6 pl-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.28em] text-muted-foreground">
              证券代码簿 · Security Master
            </p>
            <h1 className="qp-serif mt-3 text-[28px] font-bold leading-tight tracking-tight">证券管理</h1>
            <p className="mt-2 max-w-[36em] text-[13px] leading-relaxed text-muted-foreground">
              维护股票、ETF 与指数的代码与名称清单，行情数据由同步系统负责。
            </p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <button
              type="button"
              onClick={onSync}
              disabled={pending}
              className={`rounded-md bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50 ${focus}`}
            >
              {pending ? '刷新中…' : '刷新证券列表'}
            </button>
            <span className="font-mono text-[11px] text-muted-foreground">
              上次抓取 {stamp(overview.fetchedAt)}
            </span>
          </div>
        </div>
        {/* 台账行 — 在册 / 新进 / 当页 */}
        <p className="mt-5 font-mono text-[11px] tracking-wide text-muted-foreground">
          在册 <span className="text-foreground">{overview.stock.total.toLocaleString('zh-CN')}</span> 条
          <span className="mx-2 text-border">·</span>近 30 日新进{' '}
          <span className="text-foreground">{overview.stock.recent30.toLocaleString('zh-CN')}</span> 条
          <span className="mx-2 text-border">·</span>
          当前第 <span className="text-foreground">{pageData.page}</span> / {totalPages} 页
        </p>
        {/* 刷新回执 — 左缘登记线, 成功灰阶 / 失败红 */}
        {syncResult && (
          <p
            className={`mt-4 rounded-sm border-l-2 bg-muted/40 px-3.5 py-2 font-mono text-[11px] ${
              syncResult.ok
                ? 'border-l-primary text-muted-foreground'
                : 'border-l-destructive text-destructive'
            }`}
          >
            {syncResult.ok
              ? `登记 · 新增 ${syncResult.added} 只 · 回填名称 ${syncResult.nameBackfilled} 条 · 接口侧 ${syncResult.listed} 只 (${syncResult.pages} 页)`
              : `刷新失败 · ${syncResult.errors.join('; ')}`}
          </p>
        )}
      </header>

      {/* 统计带 = 分类切换器 — 内部发丝分隔, 激活段顶部藏蓝短线 */}
      <div
        data-rise="2"
        role="tablist"
        aria-label="证券类别"
        className="grid divide-y divide-border overflow-hidden rounded-lg border border-border bg-card md:grid-cols-3 md:divide-x md:divide-y-0"
      >
        {(['stock', 'etf', 'index'] as const).map((k) => {
          const s = overview[k]
          const active = pageData.kind === k
          return (
            <Link
              key={k}
              role="tab"
              aria-selected={active}
              href={tabHref(k)}
              className={`block border-t-2 px-6 py-5 transition-colors ${focus} ${
                active ? 'border-t-primary bg-muted/30' : 'border-t-transparent hover:bg-muted/40'
              }`}
            >
              <div className="flex items-baseline justify-between">
                <span
                  className={`font-mono text-[10px] uppercase tracking-[0.2em] ${
                    active ? 'text-primary' : 'text-muted-foreground'
                  }`}
                >
                  {KIND_EN[k]}
                </span>
                {s.recent30 > 0 && (
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    +{s.recent30} 近30日
                  </span>
                )}
              </div>
              <div className="mt-3 flex items-baseline gap-3">
                <span className="qp-serif text-lg">{KIND_LABEL[k]}</span>
                <span className="qp-serif text-[34px] font-semibold leading-none">
                  {s.total.toLocaleString('zh-CN')}
                </span>
              </div>
              <div className="mt-2.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                {k === 'stock' && s.markets && s.markets.length > 0
                  ? s.markets
                      .map((m) => `${MARKET_LABEL[m.market] ?? m.market} ${m.count.toLocaleString('zh-CN')}`)
                      .join(' · ')
                  : KIND_NOTE[k]}
              </div>
            </Link>
          )
        })}
      </div>

      {/* 顶部筛选栏 — 仪器面板式: 微标签在控件上方, GET 表单与翻页共用参数 */}
      <form
        data-rise="3"
        action="/admin/securities"
        method="get"
        className="flex flex-wrap items-end gap-x-5 gap-y-3 rounded-lg border border-border bg-card px-5 py-4"
      >
        <input type="hidden" name="tab" value={pageData.kind} />
        <span className="pb-2 font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
          筛选 Filter
        </span>
        {pageData.kind === 'stock' && (
          <>
            <Field label="市场 Market">
              <select
                name="mkt"
                defaultValue={pageData.mkt}
                className="h-9 rounded-md border border-border bg-card px-2 text-sm outline-none focus:border-ring"
              >
                <option value="">全部</option>
                <option value="SH">上交所</option>
                <option value="SZ">深交所</option>
                <option value="BJ">北交所</option>
              </select>
            </Field>
            <Field label="行业 Industry">
              <select
                name="ind"
                defaultValue={pageData.ind}
                className="h-9 max-w-44 rounded-md border border-border bg-card px-2 text-sm outline-none focus:border-ring"
              >
                <option value="">全部行业</option>
                {filterOptions.industries.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="板块 Board">
              <input
                type="text"
                name="bd"
                list="concept-options"
                defaultValue={pageData.bd}
                placeholder="模糊匹配"
                className="h-9 w-44 rounded-md border border-border bg-card px-2 text-sm outline-none placeholder:text-muted-foreground/60 focus:border-ring"
              />
              <datalist id="concept-options">
                {filterOptions.concepts.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
            </Field>
          </>
        )}
        <Field label="代码 / 名称">
          <input
            type="search"
            name="q"
            defaultValue={pageData.q}
            placeholder="模糊匹配"
            className="h-9 w-56 rounded-md border border-border bg-card px-3 text-sm outline-none placeholder:text-muted-foreground/60 focus:border-ring"
          />
        </Field>
        <button
          type="submit"
          className={`h-9 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 ${focus}`}
        >
          筛选
        </button>
        <Link
          href={`/admin/securities?tab=${pageData.kind}`}
          className={`pb-2 text-sm text-muted-foreground hover:text-foreground hover:underline ${focus}`}
        >
          重置
        </Link>
        <span className="ml-auto pb-2 font-mono text-[11px] tabular-nums text-muted-foreground">
          共 {pageData.total.toLocaleString('zh-CN')} 条
        </span>
      </form>

      {/* 列表 — 代码可跳行情页; 股票带板块列 (截断, 悬浮看全部) */}
      <section data-rise="3" className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-foreground/15 text-left font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                <th className="px-5 py-3 font-normal">代码 Code</th>
                <th className="px-3 py-3 font-normal">名称 Name</th>
                {pageData.kind === 'etf' ? (
                  <th className="px-4 py-3 font-normal">跟踪指数</th>
                ) : (
                  <th className="px-4 py-3 font-normal">市场</th>
                )}
                {pageData.kind === 'stock' && (
                  <>
                    <th className="w-[9%] px-4 py-3 font-normal">行业</th>
                    <th className="w-[28%] px-4 py-3 font-normal">板块</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody className="font-mono tabular-nums">
              {pageData.rows.map((r) => (
                <tr
                  key={r.code}
                  className="border-b border-border/40 transition-colors last:border-b-0 hover:bg-muted/40 hover:shadow-[inset_2px_0_0_0_var(--color-primary)]"
                >
                  <td className="px-5 py-3">
                    <a href={hrefOf(pageData.kind, r.code)} className={`font-semibold text-primary hover:underline ${focus}`} title="跳转行情页">
                      {r.code}
                    </a>
                  </td>
                  <td className="px-3 py-3 font-sans">
                    {r.name ?? <span className="text-muted-foreground">待回填</span>}
                  </td>
                  {pageData.kind === 'etf' ? (
                    <td className="px-4 py-3 font-sans text-muted-foreground">{r.tracks ?? '—'}</td>
                  ) : (
                    <td className="px-4 py-3 font-sans text-muted-foreground">{marketLabel(r.market)}</td>
                  )}
                  {pageData.kind === 'stock' && (
                    <>
                      <td className="px-4 py-3 font-sans">
                        {r.boards?.industry ?? <span className="text-muted-foreground">—</span>}
                      </td>
                      <td className="max-w-0 px-4 py-3">
                        {r.boards && r.boards.concepts.length > 0 ? (
                          <div
                            className="truncate font-sans text-xs text-muted-foreground"
                            title={`概念：${r.boards.concepts.join('、')}`}
                          >
                            {r.boards.concepts.join(' · ')}
                          </div>
                        ) : (
                          <span className="font-sans text-muted-foreground">—</span>
                        )}
                      </td>
                    </>
                  )}
                </tr>
              ))}
              {pageData.rows.length === 0 && (
                <tr>
                  <td
                    colSpan={pageData.kind === 'stock' ? 5 : 3}
                    className="px-5 py-12 text-center font-sans text-muted-foreground"
                  >
                    没有匹配的证券 — 调整筛选条件或重置后再试
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 翻页 — 保留顶部全部筛选参数 */}
      <div data-rise="3" className="flex flex-wrap items-center justify-end gap-3">
        <nav className="flex flex-wrap items-center gap-1 text-sm" aria-label="分页">
          {pageData.page > 1 && (
            <Link href={pageHref(1)} className={`px-2.5 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground ${focus}`}>
              首页
            </Link>
          )}
          {pageData.page > 1 && (
            <Link href={pageHref(pageData.page - 1)} className={`px-2.5 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground ${focus}`}>
              上一页
            </Link>
          )}
          <span className="px-2 font-mono text-[11px] tabular-nums text-muted-foreground">
            第 {pageData.page} / {totalPages} 页
          </span>
          {pageData.page < totalPages && (
            <Link href={pageHref(pageData.page + 1)} className={`px-2.5 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground ${focus}`}>
              下一页
            </Link>
          )}
          {pageData.page < totalPages && (
            <Link href={pageHref(totalPages)} className={`px-2.5 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground ${focus}`}>
              末页
            </Link>
          )}
          {/* 指定页跳转 — GET 表单, page 参数服务端钳制 */}
          <form action="/admin/securities" method="get" className="ml-3 flex items-center gap-1.5">
            <input type="hidden" name="tab" value={pageData.kind} />
            <input type="hidden" name="q" value={pageData.q} />
            <input type="hidden" name="mkt" value={pageData.mkt} />
            <input type="hidden" name="ind" value={pageData.ind} />
            <input type="hidden" name="bd" value={pageData.bd} />
            <input
              type="number"
              name="page"
              min={1}
              max={totalPages}
              placeholder="页码"
              aria-label="跳转页码"
              className="h-9 w-20 rounded-md border border-border bg-card px-2.5 text-sm tabular-nums outline-none placeholder:text-muted-foreground/60 focus:border-ring"
            />
            <button
              type="submit"
              className={`h-9 rounded-md border border-border px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground ${focus}`}
            >
              跳转
            </button>
          </form>
        </nav>
      </div>
    </div>
  )
}
