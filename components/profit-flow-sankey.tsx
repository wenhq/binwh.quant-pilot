'use client'

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type UIEvent as ReactUIEvent,
} from 'react'
import { fmtFlowAmount, type FlowLinkKind, type FlowNode, type FlowNodeKind, type ProfitFlow } from '@/lib/profit-flow'
import {
  FLOW_SUB_DELTA,
  flowMinWidth,
  layoutProfitFlow,
  type FlowLayout,
  type PlacedLink,
  type PlacedNode,
} from '@/lib/profit-flow-layout'

export type { ProfitFlow }

/**
 * 利润流向图 (手绘 SVG 桑基图) — 客户端组件, 只画服务端下发的 ProfitFlow 模型。
 * 版式与定标见 lib/profit-flow-layout.ts; 模型与口径见 lib/profit-flow.ts。
 * 配色参照「How X Makes Money」: 利润主干 = 绿, 支出 = 红, 收入来源 = 四色 (其余灰), 营业总收入 = 墨色;
 * 浅/深色取值见 app/theme.css 的 --qp-flow-*。
 * 交互: 悬停/聚焦节点或流带出 tooltip (金额 + 占比 + 说明), 无关部分压暗;
 * 窗口放不下时横向滚动 (窄屏退化为明细表); 明细表随时可展开 (图表的数据对照)。
 */

/** 标签字号候选 (px): 取第一个在给定宽度内放得下的 */
const FONT_SIZES = [12, 11]
/** 容器窄于此宽度又放不下 → 明细表 (更宽的容器横向滚动) */
const SCROLL_MIN = 760
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace'
/** 与页面正文同一无衬线字体栈 (SVG 内显式声明, 不依赖工具类) */
const SANS = 'ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"'

const NODE_VAR: Record<FlowNodeKind, string> = {
  profit: 'var(--qp-flow-profit-node)',
  cost: 'var(--qp-flow-cost-node)',
  // 亏损缺口 = 支出色加斜纹, 另配 ⚠ 与「亏损」字样, 不单靠颜色
  loss: 'var(--qp-flow-cost-node)',
}
const RIBBON_VAR: Record<FlowLinkKind, string> = {
  profit: 'var(--qp-flow-profit-ribbon)',
  cost: 'var(--qp-flow-cost-ribbon)',
  loss: 'var(--qp-flow-cost-ribbon)',
  source: 'var(--qp-flow-other)',
}
const sourceVar = (tone: number | null): string =>
  tone === null ? 'var(--qp-flow-other)' : `var(--qp-flow-source-${tone + 1})`
/** 节点条: 收入来源按色序; 营业总收入 = 墨色; 其余按职能 */
function nodeFill(n: FlowNode): string {
  if (n.role === 'source') return sourceVar(n.tone)
  if (n.id === 'revenue') return 'var(--qp-flow-revenue-node)'
  return NODE_VAR[n.kind]
}
const ribbonFill = (kind: FlowLinkKind, tone: number | null): string =>
  kind === 'source' ? sourceVar(tone) : RIBBON_VAR[kind]
/** 标签名称行的文字色: 支出与亏损 = 成本红; 营业总收入 = 正文墨; 其余主干与流入 = 利润绿; 收入来源 = 正文墨 */
function nameInk(n: FlowNode): string {
  if (n.role === 'cost' || n.kind === 'loss') return 'var(--qp-flow-cost-text)'
  if (n.role === 'spine' || n.role === 'inflow') {
    return n.id === 'revenue' ? 'var(--color-foreground)' : 'var(--qp-flow-profit-text)'
  }
  return 'var(--color-foreground)'
}

/** 悬停时无关流带的不透明度 */
const RIBBON_LO = 0.16

const LEGEND: { text: string; swatches: string[] }[] = [
  { text: '收入来源', swatches: [1, 2, 3, 4].map((t) => `var(--qp-flow-source-${t})`) },
  { text: '利润', swatches: ['var(--qp-flow-profit-node)'] },
  { text: '成本支出', swatches: ['var(--qp-flow-cost-node)'] },
]

type Hover = { kind: 'node'; index: number } | { kind: 'link'; index: number }

interface TipLine {
  text: string
  /** 说明性文字 (弱化); 否则是占比 (正文色) */
  muted: boolean
}

interface TipInfo {
  head: string
  value: string
  lines: TipLine[]
  /** 图内坐标 (px) */
  anchor: { x: number; y: number }
}

const r2 = (v: number): number => Math.round(v * 100) / 100

/** 占比的基数节点: 节点自带的 baseId (小计没有 → undefined, 其占比以利润率文字代替) */
const shareBase = (flow: ProfitFlow, n: FlowNode): FlowNode | undefined =>
  n.baseId === null ? undefined : flow.nodes.find((b) => b.id === n.baseId)

const shareLine = (value: number, base: FlowNode): TipLine => {
  const share = (value / base.value) * 100
  return { text: `占${base.label} ${share < 0.1 ? '<0.1' : share.toFixed(1)}%`, muted: false }
}

/** 收入来源的口径说明 (图例行); 没有拆收入来源 → null */
function sourceCaption(flow: ProfitFlow): string | null {
  if (flow.source.kind === 'segment') return `收入来源：主营构成（${flow.source.basis ?? '主营构成'}）`
  if (flow.source.kind === 'estimate') {
    return `收入来源（估算）：按${flow.source.refLabel ?? '更早报告期'}的${flow.source.basis ?? ''}构成折算`
  }
  if (flow.source.kind === 'statement') return '收入来源：利润表科目'
  return null
}

function nodeTip(flow: ProfitFlow, layout: FlowLayout, i: number): TipInfo | null {
  const p = layout.nodes[i]
  if (p === undefined) return null
  const n = p.node
  const base = shareBase(flow, n)
  const box = p.label.box
  const head =
    n.role === 'spine'
      ? n.id === 'revenue'
        ? n.label
        : `小计 · ${n.label}`
      : n.role === 'source'
        ? `收入来源 · ${n.label}`
        : n.label
  return {
    head,
    value: `${fmtFlowAmount(n.value)} 亿元`,
    lines: [
      ...(n.role === 'spine' && n.sub !== null ? [{ text: n.sub, muted: false }] : []),
      ...(base === undefined ? [] : [shareLine(n.value, base)]),
      ...(n.estimated === true ? [{ text: '估算：结构取自更早报告期的主营构成', muted: true }] : []),
      ...(n.detail === null ? [] : [{ text: n.detail, muted: true }]),
    ],
    // tooltip 停在标签靠外的一端: 标签在节点左侧 / 小计 (标签在上方, 右对齐) → 左缘; 支出标签 (右侧) → 右缘
    anchor: { x: p.label.anchor === 'start' ? box.x + box.w : box.x, y: box.y + box.h / 2 },
  }
}

/** 流带上的一点 (tooltip 锚点): 横向流带取两端上沿中点, 纵向流带取中线中点 */
function linkMid(l: PlacedLink): { x: number; y: number } {
  if (l.vertical) return { x: (l.sx0 + l.tx1) / 2, y: (l.sy0 + l.ty0) / 2 }
  return { x: (l.x0 + l.x1) / 2, y: (l.sy0 + l.ty0) / 2 }
}

function linkTip(flow: ProfitFlow, l: PlacedLink): TipInfo | null {
  const src = flow.nodes.find((n) => n.id === l.link.source)
  const dst = flow.nodes.find((n) => n.id === l.link.target)
  if (src === undefined || dst === undefined) return null
  // 占比基数: 流向支出项 → 该支出项的基数 (上一小计); 其余 (汇入小计) → 来源自身的基数
  const base = shareBase(flow, dst.role === 'cost' || l.link.kind === 'loss' ? dst : src)
  return {
    head: `${src.label} → ${dst.label}`,
    value: `${fmtFlowAmount(l.link.value)} 亿元`,
    lines: base === undefined ? [] : [shareLine(l.link.value, base)],
    anchor: linkMid(l),
  }
}

function ribbonPath(l: PlacedLink): string {
  if (l.vertical) {
    // 纵向: 梯形 (两端槽位同宽时即直带)
    return `M ${r2(l.sx0)} ${r2(l.sy0)} L ${r2(l.sx1)} ${r2(l.sy0)} L ${r2(l.tx1)} ${r2(l.ty0)} L ${r2(l.tx0)} ${r2(l.ty0)} Z`
  }
  const xm = r2((l.x0 + l.x1) / 2)
  const sy0 = r2(l.sy0)
  const sy1 = r2(l.sy1)
  const ty0 = r2(l.ty0)
  const ty1 = r2(l.ty1)
  return `M ${r2(l.x0)} ${sy0} C ${xm} ${sy0} ${xm} ${ty0} ${r2(l.x1)} ${ty0} L ${r2(l.x1)} ${ty1} C ${xm} ${ty1} ${xm} ${sy1} ${r2(l.x0)} ${sy1} Z`
}

/** 细流带 (厚度不足 1.5px) 加一条中线, 保证看得见 */
const spinePath = (l: PlacedLink): string => {
  if (l.vertical) {
    const x = r2((l.sx0 + l.sx1) / 2)
    return `M ${x} ${r2(l.sy0)} L ${x} ${r2(l.ty0)}`
  }
  const xm = r2((l.x0 + l.x1) / 2)
  const a = r2((l.sy0 + l.sy1) / 2)
  const b = r2((l.ty0 + l.ty1) / 2)
  return `M ${r2(l.x0)} ${a} C ${xm} ${a} ${xm} ${b} ${r2(l.x1)} ${b}`
}
const ribbonThin = (l: PlacedLink): boolean =>
  l.vertical ? Math.min(l.sx1 - l.sx0, l.tx1 - l.tx0) < 1.5 : Math.min(l.sy1 - l.sy0, l.ty1 - l.ty0) < 1.5

/** ⚠ 图标: 亏损提示不单靠颜色 */
function WarnIcon() {
  return (
    <svg aria-hidden width="14" height="14" viewBox="0 0 14 14" className="mt-0.5 shrink-0">
      <path d="M7 1.4 13.1 12.2H0.9Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M7 5.2v3.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="7" cy="10.5" r="0.7" fill="currentColor" />
    </svg>
  )
}

/** 图内亏损标签行首的 ⚠ (与 WarnIcon 同形), 占位已计入标签包围盒 */
function WarnGlyph({ x, y }: { x: number; y: number }) {
  return (
    <g transform={`translate(${r2(x)} ${r2(y - 7)})`} fill="none" stroke="currentColor" strokeWidth="1.3">
      <path d="M7 1.4 13.1 12.2H0.9Z" strokeLinejoin="round" />
      <path d="M7 5.2v3.4" strokeLinecap="round" />
      <circle cx="7" cy="10.5" r="0.7" fill="currentColor" stroke="none" />
    </g>
  )
}

function Legend() {
  return (
    <>
      {LEGEND.map((item) => (
        <span key={item.text} className="inline-flex items-center gap-1.5">
          <span aria-hidden className="inline-flex gap-0.5">
            {item.swatches.map((c) => (
              <span key={c} className="h-2.5 w-2 rounded-[2px]" style={{ background: c }} />
            ))}
          </span>
          {item.text}
        </span>
      ))}
    </>
  )
}

/** 截断处说明: 亏损截断 (⚠ + 文字) 或小计未披露; 其后小计以文字列出 */
function TailLines({ flow }: { flow: ProfitFlow }) {
  const t0 = flow.tail[0]
  if (t0 === undefined) return null
  const fmt = (v: number | null): string => (v === null ? '未披露' : fmtFlowAmount(v))
  const rest = flow.tail.slice(1)
  return (
    <div className="mt-3 space-y-0.5 text-xs leading-relaxed">
      {flow.deficit ? (
        <p className="flex items-start gap-1.5 text-destructive">
          <WarnIcon />
          <span>
            {t0.label}为负（{fmt(t0.value)} 亿元）：收入与各项流入已不够覆盖支出，流向图到此为止。
          </span>
        </p>
      ) : (
        <p className="text-muted-foreground">{t0.label}未披露，流向图到此为止。</p>
      )}
      {rest.length > 0 && (
        <p className="text-muted-foreground">
          其后：{rest.map((t) => `${t.label} ${fmt(t.value)}`).join(' · ')}（亿元）
        </p>
      )}
    </div>
  )
}

interface FlowTableRow {
  key: string
  label: string
  type: string
  value: string
  share: string
  subtotal: boolean
  loss: boolean
}

/** 明细表: 按列 (收入来源 → 支出项 → 小计 → 流入项) 列出每个节点, 截断处其后的小计也列出 */
function tableRows(flow: ProfitFlow): FlowTableRow[] {
  const rank: Record<FlowNode['role'], number> = { source: 0, cost: 0, spine: 0, inflow: 1 }
  const nodes = [...flow.nodes].sort((a, b) => a.column - b.column || rank[a.role] - rank[b.role] || a.seq - b.seq)
  const rows: FlowTableRow[] = nodes.map((n) => {
    const base = shareBase(flow, n)
    return {
      key: n.id,
      label: n.estimated === true ? `${n.label}（估算）` : n.label,
      type:
        n.role === 'source'
          ? '收入来源'
          : n.role === 'cost'
            ? '支出'
            : n.role === 'spine'
              ? '小计'
              : n.kind === 'loss'
                ? '亏损'
                : '流入',
      value: fmtFlowAmount(n.value),
      share: n.role === 'spine' ? (n.sub ?? '—') : base === undefined ? '—' : shareLine(n.value, base).text,
      subtotal: n.role === 'spine',
      loss: n.kind === 'loss',
    }
  })
  for (const t of flow.tail) {
    rows.push({
      key: `tail-${t.label}`,
      label: t.label,
      type: '小计（未画出）',
      value: t.value === null ? '未披露' : fmtFlowAmount(t.value),
      share: '—',
      subtotal: true,
      loss: false,
    })
  }
  return rows
}

function FlowTable({ flow }: { flow: ProfitFlow }) {
  const rows = useMemo(() => tableRows(flow), [flow])
  return (
    <div className="mt-3 overflow-x-auto rounded-md border border-border">
      <table className="w-full min-w-[520px] border-collapse text-xs">
        <thead>
          <tr className="border-b border-border bg-muted/50 text-left text-muted-foreground">
            <th className="px-3 py-1.5 font-normal">科目</th>
            <th className="px-2 py-1.5 font-normal">类型</th>
            <th className="px-2 py-1.5 text-right font-normal">金额(亿元)</th>
            <th className="px-3 py-1.5 text-right font-normal">占比</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.key}
              className={row.subtotal ? 'border-t border-border/60 bg-muted/30 font-medium' : 'border-b border-border/40'}
            >
              <td className="px-3 py-1.5">{row.label}</td>
              <td className={`px-2 py-1.5 ${row.loss ? 'text-destructive' : 'text-muted-foreground'}`}>
                {row.loss && (
                  <span className="inline-flex items-start gap-1">
                    <WarnIcon />
                    {row.type}
                  </span>
                )}
                {!row.loss && row.type}
              </td>
              <td className="px-2 py-1.5 text-right font-mono tabular-nums">{row.value}</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">{row.share}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

interface Props {
  flow: ProfitFlow
  /** 报告期标签 (如「2025年报」) */
  periodLabel: string
  /** 公司名称 (标题首行) */
  name: string
  /** 固定宽度 (px): 静态渲染用; 缺省按容器实测 */
  width?: number
}

export function ProfitFlowSankey({ flow, periodLabel, name, width: fixedWidth }: Props) {
  /** 根节点: 始终挂载, 用来量容器宽 (明细表状态下窗口放宽也能切回流向图) */
  const rootRef = useRef<HTMLDivElement | null>(null)
  /** 横向滚动容器 */
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const hatchId = `qp-flow-hatch-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const [measured, setMeasured] = useState(0)
  const [hover, setHover] = useState<Hover | null>(null)
  const [tip, setTip] = useState<TipInfo | null>(null)
  const [focused, setFocused] = useState<number | null>(null)
  const [showTable, setShowTable] = useState(false)
  const [scrollLeft, setScrollLeft] = useState(0)
  const width = fixedWidth ?? measured

  useEffect(() => {
    if (fixedWidth !== undefined) return
    const el = rootRef.current
    if (el === null) return
    const update = (): void => setMeasured(Math.floor(el.clientWidth))
    update()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update)
      return () => window.removeEventListener('resize', update)
    }
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [fixedWidth])

  // 放得下的最大字号; 都放不下 → 按最小自然宽出图 (横向滚动), 窄屏 → null (明细表)
  const layout = useMemo<FlowLayout | null>(() => {
    if (width < 240) return null
    for (const size of FONT_SIZES) {
      if (flowMinWidth(flow, size) <= width) return layoutProfitFlow(flow, width, size)
    }
    if (width < SCROLL_MIN) return null
    return layoutProfitFlow(flow, 0, FONT_SIZES[FONT_SIZES.length - 1] ?? 11)
  }, [flow, width])
  const ready = fixedWidth !== undefined || measured > 0
  const fallback = ready && layout === null

  const nodeId = (i: number): string | null => layout?.nodes[i]?.node.id ?? null
  // 悬停节点 → 它与相连的节点保持; 悬停流带 → 两端节点保持
  const nodeOn = (i: number): boolean => {
    if (hover === null || layout === null) return true
    const id = nodeId(i)
    if (id === null) return true
    if (hover.kind === 'node') {
      if (hover.index === i) return true
      const other = nodeId(hover.index)
      return (
        other !== null &&
        layout.links.some(
          (l) => (l.link.source === id && l.link.target === other) || (l.link.target === id && l.link.source === other),
        )
      )
    }
    const l = layout.links[hover.index]
    return l !== undefined && (l.link.source === id || l.link.target === id)
  }
  const linkAlpha = (i: number): number => {
    const l = layout?.links[i]
    if (l === undefined) return RIBBON_LO
    if (hover === null) return 1
    const on =
      hover.kind === 'link'
        ? hover.index === i
        : (() => {
            const id = nodeId(hover.index)
            return id !== null && (l.link.source === id || l.link.target === id)
          })()
    return on ? 1 : RIBBON_LO
  }

  const clear = (): void => {
    setHover(null)
    setTip(null)
  }
  /** 指针位置换算到图内坐标 (横向滚动容器的偏移要加回来) */
  const pointerAnchor = (e: ReactPointerEvent<SVGElement>): { x: number; y: number } | null => {
    const el = scrollRef.current
    if (el === null) return null
    const rect = el.getBoundingClientRect()
    return { x: e.clientX - rect.left + el.scrollLeft, y: e.clientY - rect.top }
  }
  const enter = (h: Hover, e: ReactPointerEvent<SVGElement>): void => {
    setHover(h)
    if (layout === null) return
    // 节点: tooltip 停在标签一端 (不随指针抖动); 流带: 先跟随指针
    if (h.kind === 'node') {
      const info = nodeTip(flow, layout, h.index)
      if (info !== null) setTip(info)
      return
    }
    const l = layout.links[h.index]
    const info = l === undefined ? null : linkTip(flow, l)
    const p = pointerAnchor(e)
    if (info !== null) setTip(p === null ? info : { ...info, anchor: p })
  }
  const move = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (hover === null || hover.kind !== 'link') return
    const p = pointerAnchor(e)
    if (p === null) return
    setTip((t) => (t === null ? t : { ...t, anchor: p }))
  }
  // 触屏: 抬手不消失 (只对鼠标在离开时清), 点到空白处再清
  const leave = (e: ReactPointerEvent<SVGElement>): void => {
    if (e.pointerType === 'mouse') clear()
  }
  const backgroundDown = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (!(e.target instanceof Element) || e.target.closest('[data-flow-hit]') === null) clear()
  }
  const focusNode = (i: number): void => {
    setFocused(i)
    setHover({ kind: 'node', index: i })
    if (layout === null) return
    const info = nodeTip(flow, layout, i)
    if (info !== null) setTip(info)
  }
  const onScroll = (e: ReactUIEvent<HTMLDivElement>): void => setScrollLeft(e.currentTarget.scrollLeft)

  const spines = flow.nodes.filter((n) => n.role === 'spine')
  const t0 = flow.tail[0]
  const summary =
    `${periodLabel}利润流向：` +
    spines.map((n) => `${n.label} ${fmtFlowAmount(n.value)} 亿元`).join('，') +
    (flow.deficit && t0 !== undefined ? `。${t0.label}为负，流向图到此截断` : '')
  const caption = sourceCaption(flow)

  // tooltip 挂在不滚动的外层上: 横坐标要扣掉滚动偏移, 靠右半边时改从右缘定位
  const tipStyle: CSSProperties | null =
    tip !== null && layout !== null
      ? {
          ...(tip.anchor.x - scrollLeft > width / 2
            ? { right: width - (tip.anchor.x - scrollLeft) + 14 }
            : { left: tip.anchor.x - scrollLeft + 14 }),
          ...(tip.anchor.y > layout.height - 110
            ? { bottom: layout.height - tip.anchor.y + 12 }
            : { top: tip.anchor.y + 14 }),
        }
      : null

  return (
    <div ref={rootRef}>
      {/* 标题块: 公司名 · 如何赚钱 + 报告期 */}
      <div className="flex items-start justify-between gap-4">
        <h3 className="font-heading text-xl font-bold leading-tight tracking-tight">
          {name}
          <span className="block font-sans text-sm font-medium text-muted-foreground">如何赚钱</span>
        </h3>
        <span className="mt-1 shrink-0 rounded-md border border-border bg-muted/60 px-2 py-0.5 font-mono text-xs tabular-nums text-muted-foreground">
          {periodLabel}
        </span>
      </div>

      {/* 图例 + 收入来源口径 + 单位 + 明细表开关 */}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <Legend />
        <span>单位：亿元</span>
        {caption !== null && <span>{caption}</span>}
        {!fallback && (
          <button
            type="button"
            aria-expanded={showTable}
            onClick={() => setShowTable((v) => !v)}
            className="ml-auto rounded-sm border border-border px-2 py-0.5 text-xs text-foreground hover:bg-muted"
          >
            {showTable ? '收起明细表' : '明细表'}
          </button>
        )}
      </div>

      {fallback ? (
        <p className="mt-3 text-xs text-muted-foreground">当前窗口放不下流向图，先用明细表呈现；放宽窗口即显示流向图。</p>
      ) : layout === null ? (
        // 宽度尚未量出 (首帧): 宽屏先留出图高 (与 lib/profit-flow-layout 的图高预算一致), 免得图表出来时下方内容跳动
        <div className="mt-3 min-[900px]:min-h-[660px]" />
      ) : (
        <div className="relative mt-3">
          <div ref={scrollRef} className="overflow-x-auto" onScroll={onScroll}>
            <svg
              width={layout.width}
              height={layout.height}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              role="img"
              aria-labelledby={`${hatchId}-title`}
              className="block"
              onPointerMove={move}
              onPointerLeave={leave}
              onPointerDown={backgroundDown}
            >
              <title id={`${hatchId}-title`}>{summary}</title>
              <defs>
                {/* 亏损缺口: 支出色加斜纹 */}
                <pattern id={hatchId} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <rect width="6" height="6" fill="var(--qp-flow-cost-node)" />
                  <rect width="3" height="6" fill="var(--qp-flow-cost-ribbon)" />
                </pattern>
              </defs>

              {/* 流带 */}
              <g>
                {layout.links.map((l, i) => {
                  const color = ribbonFill(l.link.kind, l.link.tone)
                  const alpha = linkAlpha(i)
                  return (
                    <g key={`l${i}`}>
                      <path d={ribbonPath(l)} fill={color} fillOpacity={alpha} />
                      {ribbonThin(l) && <path d={spinePath(l)} fill="none" stroke={color} strokeOpacity={alpha} strokeWidth={0.8} />}
                    </g>
                  )
                })}
              </g>

              {/* 节点条 */}
              <g>
                {layout.nodes.map((p, i) => (
                  <rect
                    key={p.node.id}
                    x={r2(p.x)}
                    y={r2(p.y)}
                    width={p.w}
                    height={Math.max(r2(p.h), 1)}
                    rx={Math.min(2, p.h / 2)}
                    fill={p.node.kind === 'loss' ? `url(#${hatchId})` : nodeFill(p.node)}
                    opacity={nodeOn(i) ? 1 : 0.3}
                  />
                ))}
              </g>

              {/* 标签: 名称 / 金额 / 占营收 (小计为利润率) */}
              <g style={{ fontFamily: SANS }}>
                {layout.nodes.map((p, i) => {
                  const ink = nameInk(p.node)
                  const loss = p.node.kind === 'loss'
                  return (
                    <g key={p.node.id} opacity={nodeOn(i) ? 1 : 0.35}>
                      {loss && (
                        <g color="var(--qp-flow-cost-text)">
                          <WarnGlyph x={p.label.box.x} y={p.label.lineY[0] ?? 0} />
                        </g>
                      )}
                      <text textAnchor={p.label.anchor}>
                        {p.label.lines.map((line, k) => (
                          <tspan
                            key={k}
                            x={r2(p.label.x)}
                            y={r2(p.label.lineY[k] ?? 0)}
                            dy="0.35em"
                            fontSize={line.role === 'sub' ? layout.fontSize - FLOW_SUB_DELTA : layout.fontSize}
                            fontWeight={line.role === 'name' ? 600 : line.role === 'amount' ? 500 : 400}
                            fill={
                              line.role === 'name'
                                ? ink
                                : line.role === 'sub'
                                  ? 'var(--color-muted-foreground)'
                                  : 'var(--color-foreground)'
                            }
                            style={line.role === 'amount' ? { fontFamily: MONO } : undefined}
                          >
                            {line.text}
                          </tspan>
                        ))}
                      </text>
                    </g>
                  )
                })}
              </g>

              {/* 键盘焦点环 */}
              {focused !== null && layout.nodes[focused] !== undefined && <FocusRing p={layout.nodes[focused]} />}

              {/* 命中区: 流带两侧各加宽 10px (细节带也够得着); 节点 = 节点条 + 标签 两块 */}
              <g>
                {layout.links.map((l, i) => (
                  <path
                    key={`hl${i}`}
                    data-flow-hit="link"
                    d={ribbonPath(l)}
                    fill="transparent"
                    stroke="transparent"
                    strokeWidth={20}
                    style={{ pointerEvents: 'all' }}
                    onPointerEnter={(e) => enter({ kind: 'link', index: i }, e)}
                    onPointerLeave={leave}
                  />
                ))}
                {layout.nodes.map((p, i) => {
                  const base = shareBase(flow, p.node)
                  const said =
                    `${p.node.label} ${fmtFlowAmount(p.node.value)} 亿元` +
                    (p.node.sub !== null ? `，${p.node.sub}` : '') +
                    (base === undefined ? '' : `，${shareLine(p.node.value, base).text}`)
                  return (
                    <g key={`hn${p.node.id}`}>
                      {p.hits.map((h, k) => (
                        <rect
                          key={k}
                          data-flow-hit="node"
                          x={r2(h.x)}
                          y={r2(h.y)}
                          width={r2(h.w)}
                          height={r2(h.h)}
                          fill="transparent"
                          tabIndex={0}
                          aria-label={said}
                          style={{ outline: 'none' }}
                          onPointerEnter={(e) => enter({ kind: 'node', index: i }, e)}
                          onPointerLeave={leave}
                          onFocus={() => focusNode(i)}
                          onBlur={() => {
                            setFocused(null)
                            clear()
                          }}
                        />
                      ))}
                    </g>
                  )
                })}
              </g>
            </svg>
          </div>

          {tip !== null && tipStyle !== null && (
            <div
              role="tooltip"
              className="pointer-events-none absolute z-20 max-w-[280px] rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
              style={tipStyle}
            >
              <p className="text-muted-foreground">{tip.head}</p>
              <p className="font-mono font-medium tabular-nums">{tip.value}</p>
              {tip.lines.map((line) => (
                <p
                  key={line.text}
                  className={line.muted ? 'max-w-[252px] leading-relaxed text-muted-foreground' : 'tabular-nums'}
                >
                  {line.text}
                </p>
              ))}
            </div>
          )}
        </div>
      )}
      {!fallback && layout !== null && !layout.fits && (
        <p className="mt-1 text-xs text-muted-foreground">图比当前窗口宽，可左右滚动查看。</p>
      )}

      <TailLines flow={flow} />

      {flow.notes.length > 0 && (
        <ul className="mt-3 list-disc space-y-0.5 pl-4 text-xs leading-relaxed text-muted-foreground">
          {flow.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}

      {(showTable || fallback) && <FlowTable flow={flow} />}
    </div>
  )
}

/** 键盘焦点环: 沿命中区 (节点条 + 标签) 的外接矩形画一圈 */
function FocusRing({ p }: { p: PlacedNode }) {
  const first = p.hits[0]
  if (first === undefined) return null
  let x0 = first.x
  let y0 = first.y
  let x1 = first.x + first.w
  let y1 = first.y + first.h
  for (const h of p.hits) {
    x0 = Math.min(x0, h.x)
    y0 = Math.min(y0, h.y)
    x1 = Math.max(x1, h.x + h.w)
    y1 = Math.max(y1, h.y + h.h)
  }
  return (
    <rect
      x={r2(x0 - 3)}
      y={r2(y0 - 3)}
      width={r2(x1 - x0 + 6)}
      height={r2(y1 - y0 + 6)}
      rx={4}
      fill="none"
      stroke="var(--color-ring)"
      strokeWidth={1.5}
      pointerEvents="none"
    />
  )
}
