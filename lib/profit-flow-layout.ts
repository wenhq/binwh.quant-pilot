/**
 * 利润流向图几何 — 纯函数 (无 React 无 DOM): 把 ProfitFlow 模型排成桑基图。
 *
 * 版式 (左 → 右, 支出列与利润主干交替):
 *   [收入来源] 营业总收入 │ [营业成本] 毛利 │ [费用与减值] 营业利润 │ [营业外支出·所得税] 净利润
 *   │ [少数股东损益] 归母净利润 │ [分红·利息] 留存收益
 *   · 利润主干 (小计) 是一条自左向右逐级变细、微微上扬的绿带; 标签在小计右沿之上 (名称 / 金额 / 利润率,
 *     右对齐, 向左伸到流带上方), 相邻两个小计的标签互不压盖。
 *   · 每一级的支出项紧挨着挂在本级主干带下方 (上一小计与下一小计之间), 自上而下叠成一列; 各级支出列相隔两列,
 *     上下可以重叠 (不逐级下移成阶梯, 主干才占得到图高); 标签在节点右侧 (名称 / 金额 / 占营收):
 *     流带自节点左缘进、节点不向右流出, 标签不压流带。
 *   · 流入项紧贴它汇入的小计正下方, 以竖直流带汇入小计底部, 标签在节点左侧 (与左侧支出列的标签同处一格, 水平错开)。
 *   · 不汇入小计的流入项 (补足本级支出的流入项; 亏损截断时的流入项与亏损缺口) 挂在上一小计下方,
 *     接在汇入上一小计的流入项之后, 向右流进支出项。
 *   · 收入来源在营业总收入左侧, 标签在节点左侧; 整组与营业总收入条顶对齐 (比它矮时垂直居中)。
 *   · 供给与需求自上而下配平 (见 lib/profit-flow.ts 的 fill / supplementPlan), 流带两端再各按对端位置排槽 (小计的入边贴顶);
 *     流带一律自左向右, 常规情形下互不交叉、不压标签。
 *   · 纵向二分定标: 营业总收入条在图高预算内尽量高 (标签行距不随定标缩小); 横向按各列最长标签分配列距,
 *     给定宽度放不下 → fits=false (调用方横向滚动或改用明细表)。
 * 本模块可被客户端组件 import, 不得引入 server-only / prisma。
 */
import { fmtFlowAmount, type FlowLink, type FlowNode, type ProfitFlow } from './profit-flow'

export interface HitBox {
  x: number
  y: number
  w: number
  h: number
}

export type LabelRole = 'name' | 'amount' | 'sub'

export interface LabelLine {
  text: string
  role: LabelRole
}

export interface PlacedLabel {
  lines: LabelLine[]
  /** 文本锚点 x */
  x: number
  /** 各行中线 y (与 lines 对应) */
  lineY: number[]
  anchor: 'start' | 'end'
  /** 文字块包围盒 (按估宽; 亏损标签含行首警示图标的占位) */
  box: HitBox
}

export interface PlacedNode {
  node: FlowNode
  /** 节点条: 左上角与宽高 */
  x: number
  y: number
  w: number
  h: number
  label: PlacedLabel
  /** 命中区 (节点条一块、标签一块): 与其他节点的命中区互不重叠 */
  hits: HitBox[]
}

export interface PlacedLink {
  link: FlowLink
  /** 横向流带: 自源节点右沿流到目标节点左沿 */
  x0: number
  x1: number
  /** 源端上下沿 / 目标端上下沿 */
  sy0: number
  sy1: number
  ty0: number
  ty1: number
  /** 纵向流带 (同列: 流入项自下方汇入正上方的小计): 自源节点上沿流到目标节点下沿, sx / tx 为两端的左右沿 */
  vertical: boolean
  sx0: number
  sx1: number
  tx0: number
  tx1: number
}

export interface FlowLayout {
  /** 图内容宽 (px): 放得下时 ≤ 传入宽度 (流带行程有上限); 放不下时 = 最小自然宽 (调用方横向滚动) */
  width: number
  height: number
  fontSize: number
  /** px / 亿元 */
  scale: number
  nodes: PlacedNode[]
  links: PlacedLink[]
  /** 给定宽度内放得下 (无需横向滚动) */
  fits: boolean
}

/** 主干与支出项的节点条宽 */
export const FLOW_BAR_W = 14
/** 收入来源的节点条宽 */
export const FLOW_SOURCE_BAR_W = 12
/** 节点条与标签的间距 */
export const FLOW_LABEL_PAD = 6
/** 标签第三行 (占比小字) 比正文小多少 px */
export const FLOW_SUB_DELTA = 1.5
/** 图高预算 (上下边距之间): 首帧占位高度用 */
export const FLOW_HEIGHT_BUDGET = 640
/** 亏损标签行首警示图标的占位宽 (含与文字的间距) */
export const FLOW_WARN_W = 14

/** 上下相邻两节点条的最小间距 */
const GAP = 7
/** 上下相邻的两块标签 (支出项 / 流入项各自成列) 之间的最小间隙: 没有间隙时读成一整块 */
const LABEL_STACK = 4
/** 标签行高 = 字号 × LINE */
const LINE = 1.25
/** 节点条最小可见厚度 */
const MIN_BAR = 2.5
/** 标签之间的最小水平间隙 */
const LABEL_GAP = 8
/**
 * 相邻两列之间流带的水平行程 [最小, 最大] (最小值还会按标签宽度抬高, 见 runMin):
 * 收入来源 → 营业总收入 / 小计 → 支出项 / 支出项 → 下一小计 / 小计 → 小计
 */
const RUN0: [number, number] = [44, 110]
const RUN1: [number, number] = [24, 56]
const RUN2: [number, number] = [38, 120]
const RUN_DIRECT: [number, number] = [48, 120]
const MARGIN_X = 8
const MARGIN_TOP = 8
const MARGIN_BOTTOM = 8
/** 图高预算 (上下边距之间) */
const HEIGHT_TARGET = 640
/** 营业总收入条的高度上限 (px); 改动时同步 lib/profit-flow.ts 的 SCALE_CAP */
const BAR_CAP = 440
/** 主干每过一级上扬的距离: 营业总收入条的 RISE_SHARE, 至多 RISE_MAX */
const RISE_SHARE = 0.02
const RISE_MAX = 8
/** 命中区在节点条 / 标签外留的余量 */
const HIT_PAD = 2
/** 估宽余量 (真实字体与估算的出入) */
const WIDTH_SLOP = 1.04

/** 文字宽度估算: 汉字与全角 = 1 字宽, 等宽数字/字母 0.6, 标点更窄 */
export function textWidth(text: string, size: number): number {
  let w = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c > 0x2e7f) w += size
    else if (c === 32) w += size * 0.28
    else if (c === 46 || c === 44) w += size * 0.3
    else if (c === 40 || c === 41) w += size * 0.36
    else if (c === 45) w += size * 0.42
    else w += size * 0.6
  }
  return w
}

interface LabelMetrics {
  lines: LabelLine[]
  /** 各行行高 (与 lines 对应) */
  heights: number[]
  w: number
  h: number
}

/** 标签各行文字与文字块大小: 名称 / 金额 / (有则加) 占比小字 */
function labelMetrics(node: FlowNode, size: number): LabelMetrics {
  const sub = size - FLOW_SUB_DELTA
  const amount = fmtFlowAmount(node.value)
  const lines: LabelLine[] = [
    { text: node.label, role: 'name' },
    { text: amount, role: 'amount' },
  ]
  let w = Math.max(textWidth(node.label, size), textWidth(amount, size))
  if (node.sub !== null) {
    lines.push({ text: node.sub, role: 'sub' })
    w = Math.max(w, textWidth(node.sub, sub))
  }
  if (node.kind === 'loss') w += FLOW_WARN_W
  const heights = lines.map((l) => (l.role === 'sub' ? sub : size) * LINE)
  return { lines, heights, w: w * WIDTH_SLOP + 2, h: heights.reduce((a, b) => a + b, 0) }
}

function labelMetricsOf(flow: ProfitFlow, size: number): Map<string, LabelMetrics> {
  return new Map(flow.nodes.map((n) => [n.id, labelMetrics(n, size)]))
}

type ColKind = 'source' | 'spine' | 'side'

interface Col {
  kind: ColKind
  /** 小计在最上, 其余按 seq */
  nodes: FlowNode[]
  /** 节点条旁的标签宽: source = 来源标签 (左侧); side = 支出标签 (右侧); spine = 流入项标签 (左侧) */
  labelW: number
  /** spine: 小计自身标签的宽 (右对齐在节点条右沿之上) */
  trunkW: number
}

const spineFirst = (a: FlowNode, b: FlowNode): number =>
  (a.role === 'spine' ? 0 : 1) - (b.role === 'spine' ? 0 : 1) || a.seq - b.seq

/** 按列归拢节点 (列号升序), 并量出各列的标签宽 */
function columnsOf(flow: ProfitFlow, size: number): Col[] {
  const metrics = labelMetricsOf(flow, size)
  const cols: Col[] = []
  for (const node of flow.nodes) {
    let c = cols[node.column]
    if (c === undefined) {
      c = {
        kind: node.role === 'cost' ? 'side' : node.role === 'source' ? 'source' : 'spine',
        nodes: [],
        labelW: 0,
        trunkW: 0,
      }
      cols[node.column] = c
    }
    if (node.role === 'spine') c.kind = 'spine'
    c.nodes.push(node)
    const w = metrics.get(node.id)?.w ?? 0
    if (node.role === 'spine') c.trunkW = Math.max(c.trunkW, w)
    else if (node.role !== 'inflow') c.labelW = Math.max(c.labelW, w)
  }
  for (const c of cols) {
    if (c === undefined) continue
    if (c.kind === 'spine') {
      for (const n of c.nodes) if (n.role === 'inflow') c.labelW = Math.max(c.labelW, metrics.get(n.id)?.w ?? 0)
    }
    c.nodes.sort(spineFirst)
  }
  return cols.filter((c): c is Col => c !== undefined)
}

/** 列自身的宽: 节点条 + (支出列) 间距 + 最长标签 */
const colWidth = (c: Col): number =>
  c.kind === 'source' ? FLOW_SOURCE_BAR_W : c.kind === 'side' ? FLOW_BAR_W + FLOW_LABEL_PAD + c.labelW : FLOW_BAR_W

/**
 * 两列之间流带的最小行程。除流带本身外还要装下落在这一段里的文字:
 *   小计 → 支出项 / 支出项 → 小计 两段合起来, 要让后一个小计的标签 (右对齐在其节点条右沿) 不压前一个小计的标签;
 *   支出项 → 小计 一段还要并排装下支出项右侧的标签 (列宽里已计) 与小计下方流入项左侧的标签 (隔 LABEL_GAP)。
 */
function runMin(from: Col, to: Col): number {
  // 小计下方流入项的标签贴在小计条左侧: 左邻一列紧挨着时, 这段流带还要装得下这块标签 (并与支出标签隔开)
  const inflowRoom = to.labelW > 0 ? FLOW_LABEL_PAD + LABEL_GAP + to.labelW : 0
  if (from.kind === 'source') return Math.max(RUN0[0], inflowRoom)
  if (from.kind === 'side') {
    return Math.max(RUN2[0], inflowRoom, to.trunkW + LABEL_GAP - 2 * FLOW_BAR_W - RUN1[0])
  }
  if (to.kind === 'side') return RUN1[0]
  return Math.max(RUN_DIRECT[0], to.trunkW + LABEL_GAP - FLOW_BAR_W, inflowRoom)
}

/** 富余宽度最多再给这段流带加多少 */
const runGive = (from: Col, to: Col): number =>
  from.kind === 'source'
    ? RUN0[1] - RUN0[0]
    : from.kind === 'side'
      ? RUN2[1] - RUN2[0]
      : to.kind === 'side'
        ? RUN1[1] - RUN1[0]
        : RUN_DIRECT[1] - RUN_DIRECT[0]

/** 最左一列之前留给标签的宽: 收入来源的标签 / (没有收入来源时) 首个小计向左伸出的标签 */
const leadOf = (first: Col | undefined): number =>
  first === undefined
    ? 0
    : first.kind === 'source'
      ? FLOW_LABEL_PAD + first.labelW
      : first.kind === 'spine'
        ? // 没有收入来源时, 首个小计 (亏损截断的亏损节点等) 下方流入项的标签也在这一列的左侧
          Math.max(first.trunkW - FLOW_BAR_W, first.labelW > 0 ? FLOW_LABEL_PAD + first.labelW : 0)
        : 0

/** 给定字号下的最小内容宽: 左侧标签 + 各列 (节点条 + 间距 + 最长标签) + 各段最短流带行程; 容器比它窄就放不下 */
export function flowMinWidth(flow: ProfitFlow, fontSize: number): number {
  const cols = columnsOf(flow, fontSize)
  let w = 2 * MARGIN_X + leadOf(cols[0]) + cols.reduce((a, c) => a + colWidth(c), 0)
  for (let k = 1; k < cols.length; k++) {
    const from = cols[k - 1]
    const to = cols[k]
    if (from !== undefined && to !== undefined) w += runMin(from, to)
  }
  return w
}

const heightOf = (n: FlowNode, s: number): number => Math.max(n.value * s, MIN_BAR)
/** 第一条流入项与小计条之间至少留这么高的竖直流带 (条比标签高时只有 GAP, 看不出是「汇入」) */
const INFLOW_RUN_MIN = 22

interface Vertical {
  /** 节点条顶边 y */
  top: Map<string, number>
  /** 最高处 / 最低处 (含标签) */
  min: number
  max: number
}

/**
 * 纵向排布 (标签行距不随定标 s 缩小):
 *   主干顶边逐级上扬 → 收入来源与营业总收入条顶对齐 → 逐段: 支出项自 [主干带下沿] 起向下叠 (成列的标签之间留间隙),
 *   汇入小计的流入项自 [本小计底 + 汇入它的横向流带探下来的一截] 起隔一段竖直流带向下叠,
 *   不汇入小计的流入项 (补足本级支出 / 亏损截断) 自 [上一小计条底 + 探下来的一截, 汇入它的流入项标签底] 较低者起向下叠。
 */
function placeVertical(flow: ProfitFlow, cols: Col[], s: number, metrics: Map<string, LabelMetrics>): Vertical {
  const hOf = (n: FlowNode): number => heightOf(n, s)
  const lhOf = (n: FlowNode): number => metrics.get(n.id)?.h ?? 0
  /** 上下相邻两节点条的间距: 至少 GAP, 且两块标签 (各自以节点条垂直居中) 之间至少隔 LABEL_STACK */
  const gapBetween = (a: FlowNode, b: FlowNode): number =>
    Math.max(GAP, (lhOf(a) + lhOf(b) - hOf(a) - hOf(b)) / 2 + LABEL_STACK)
  /** 节点条顶边到上方参照线的距离: 至少 GAP, 且标签块整体落在参照线之下 LABEL_STACK */
  const clearBelow = (n: FlowNode): number => Math.max(GAP, (lhOf(n) - hOf(n)) / 2 + LABEL_STACK)

  const top = new Map<string, number>()
  const spines: FlowNode[] = []
  for (const c of cols) {
    const t = c.nodes[0]
    if (c.kind === 'spine' && t !== undefined && t.role === 'spine') spines.push(t)
  }
  const root = spines[0]
  if (root === undefined) return { top, min: 0, max: 0 }

  // 主干顶边: 末级最高 (自左向右微微上扬)
  const rise = Math.min(RISE_MAX, flow.revenue * s * RISE_SHARE)
  spines.forEach((t, j) => top.set(t.id, (spines.length - 1 - j) * rise))

  // 收入来源: 与营业总收入条顶对齐; 整组比营业总收入条矮时垂直居中
  const srcCol = cols[0]
  if (srcCol !== undefined && srcCol.kind === 'source') {
    const src = srcCol.nodes
    let group = 0
    src.forEach((nd, i) => {
      if (i > 0) group += gapBetween(src[i - 1] ?? nd, nd)
      group += hOf(nd)
    })
    let cursor = (top.get(root.id) ?? 0) + Math.max((hOf(root) - group) / 2, 0)
    src.forEach((nd, i) => {
      if (i > 0) cursor += gapBetween(src[i - 1] ?? nd, nd)
      top.set(nd.id, cursor)
      cursor += hOf(nd)
    })
  }

  const byId = new Map(flow.nodes.map((n) => [n.id, n]))
  /** 横向出边整块在节点条上垂直居中: 第一条出边 (留在主干上的那一段) 的上沿相对节点条顶的偏移 */
  const offOf = (nd: FlowNode): number => {
    let out = 0
    for (const l of flow.links) if (l.source === nd.id && byId.get(l.target)?.column !== nd.column) out += l.value * s
    return Math.max(0, (hOf(nd) - out) / 2)
  }
  /**
   * 汇入小计的横向流带在它来源一端探到小计条底以下的深度 (小计左下方的标签要避开):
   * 主干带自左向右上扬, 它在上一小计一端的下沿可能低于小计条底; 收入来源组比营业总收入条长时, 来源条伸出条底
   */
  const dipOf = (p: FlowNode): number => {
    const bottom = (top.get(p.id) ?? 0) + hOf(p)
    let dip = 0
    for (const l of flow.links) {
      if (l.target !== p.id) continue
      const from = byId.get(l.source)
      if (from === undefined || from.column === p.column) continue
      dip = Math.max(dip, (top.get(from.id) ?? 0) + (from.role === 'spine' ? offOf(from) : 0) + l.value * s - bottom)
    }
    return dip
  }

  // 逐段: 支出项紧挨着挂在本级主干带下方 (各级支出列相隔两列, 上下可以重叠)
  spines.forEach((p, j) => {
    const host = spines[j + 1] ?? p
    const sideCol = cols[p.column + 1]
    const costs = sideCol !== undefined && sideCol.kind === 'side' ? sideCol.nodes : []
    const column = cols[p.column]?.nodes ?? []
    // 汇入本列小计的流入项 (竖直流带进小计底部); 其余流入项不汇入它
    const joins = (nd: FlowNode): boolean => flow.links.some((l) => l.source === nd.id && l.target === p.id)
    // 留在主干上的那一段 (本小计 → 下一小计) 的厚度: 支出项从它的下沿起
    let band = 0
    for (const l of flow.links) if (l.source === p.id && l.target === host.id) band += l.value * s

    let cursor = (top.get(p.id) ?? 0) + offOf(p) + band
    costs.forEach((c, i) => {
      cursor += i === 0 ? clearBelow(c) : gapBetween(costs[i - 1] ?? c, c)
      top.set(c.id, cursor)
      cursor += hOf(c)
    })

    // 挂在 p 下方但不汇入 p 的流入项 (补足本级支出的流入项; 亏损截断时的流入项与亏损缺口):
    // 自 [p 的条底 + 探下来的那一截] 与已排好的流入项的标签底中较低者起向下叠 (汇入 p 的流入项在上一段已排好, 原位不动)
    const footOf = (nd: FlowNode): number => {
      const t = top.get(nd.id) ?? 0
      return Math.max(t + hOf(nd), t + hOf(nd) / 2 + lhOf(nd) / 2)
    }
    let below = (top.get(p.id) ?? 0) + hOf(p) + dipOf(p)
    let lowest: FlowNode | null = null
    for (const nd of column) {
      if (nd.role !== 'inflow' || !top.has(nd.id)) continue
      below = Math.max(below, footOf(nd))
      lowest = lowest === null || (top.get(nd.id) ?? 0) > (top.get(lowest.id) ?? 0) ? nd : lowest
    }
    for (const nd of column) {
      if (nd.role !== 'inflow' || joins(nd)) continue
      below += lowest === null ? clearBelow(nd) : gapBetween(lowest, nd)
      top.set(nd.id, below)
      below += hOf(nd)
      lowest = nd
    }
    if (host === p) return

    // 汇入小计的流入项: 紧贴小计下方, 再让开探到小计条底以下的那一截横向流带
    let under = (top.get(host.id) ?? 0) + hOf(host) + dipOf(host)
    let above: FlowNode | null = null
    for (const nd of cols[host.column]?.nodes ?? []) {
      if (nd.role !== 'inflow' || !flow.links.some((l) => l.source === nd.id && l.target === host.id)) continue
      under += above === null ? Math.max(clearBelow(nd), INFLOW_RUN_MIN) : gapBetween(above, nd)
      top.set(nd.id, under)
      under += hOf(nd)
      above = nd
    }
  })

  let min = Infinity
  let max = -Infinity
  for (const n of flow.nodes) {
    const t = top.get(n.id)
    if (t === undefined) continue
    const lh = lhOf(n)
    // 小计的标签在节点条之上; 其余节点的标签以节点条垂直居中
    // 条比标签高时 (高大的支出项 / 流入项) 以条为准, 节点条不探出图外
    const head = n.role === 'spine' ? t - FLOW_LABEL_PAD - lh : Math.min(t, t + hOf(n) / 2 - lh / 2)
    const foot = n.role === 'spine' ? t + hOf(n) : Math.max(t + hOf(n), t + hOf(n) / 2 + lh / 2)
    min = Math.min(min, head)
    max = Math.max(max, foot)
  }
  return { top, min: Number.isFinite(min) ? min : 0, max: Number.isFinite(max) ? max : 0 }
}

/** 标签位置: 小计 = 右对齐在节点条右沿之上; 支出项 = 节点条右侧; 收入来源 / 流入项 = 节点条左侧; 后三者以节点条垂直居中 */
function placeLabel(node: FlowNode, x: number, y: number, w: number, h: number, m: LabelMetrics): PlacedLabel {
  const anchor: 'start' | 'end' = node.role === 'cost' ? 'start' : 'end'
  const tx = anchor === 'start' ? x + w + FLOW_LABEL_PAD : node.role === 'spine' ? x + w : x - FLOW_LABEL_PAD
  const top = node.role === 'spine' ? y - FLOW_LABEL_PAD - m.h : y + h / 2 - m.h / 2
  const lineY: number[] = []
  let cursor = top
  for (const lh of m.heights) {
    lineY.push(cursor + lh / 2)
    cursor += lh
  }
  return { lines: m.lines, x: tx, lineY, anchor, box: { x: anchor === 'start' ? tx : tx - m.w, y: top, w: m.w, h: m.h } }
}

/** 各节点的命中区: 节点条一块、标签一块, 各外扩 HIT_PAD (细节条也够得着); 同一节点的两块不重叠 */
function hitBoxes(p: PlacedNode): HitBox[] {
  const b = p.label.box
  return [
    { x: p.x - HIT_PAD, y: p.y - HIT_PAD, w: p.w + 2 * HIT_PAD, h: p.h + 2 * HIT_PAD },
    { x: b.x - HIT_PAD, y: b.y - HIT_PAD, w: b.w + 2 * HIT_PAD, h: b.h + 2 * HIT_PAD },
  ]
}

/**
 * @param width  容器宽 (px); 比最小自然宽窄 → 按最小自然宽出图, fits=false
 * @param fontSize  标签字号 (px)
 */
export function layoutProfitFlow(flow: ProfitFlow, width: number, fontSize: number): FlowLayout {
  const cols = columnsOf(flow, fontSize)
  const metrics = labelMetricsOf(flow, fontSize)

  // ---- 横向: 列距 = 节点条 + 间距 + 该列标签 + 流带行程; 富余宽度摊给流带 (单段封顶) ----
  const mins: number[] = []
  const caps: number[] = []
  for (let k = 1; k < cols.length; k++) {
    const from = cols[k - 1]
    const to = cols[k]
    if (from === undefined || to === undefined) continue
    mins.push(runMin(from, to))
    caps.push(runGive(from, to))
  }
  const natural = 2 * MARGIN_X + leadOf(cols[0]) + cols.reduce((a, c) => a + colWidth(c), 0) + mins.reduce((a, b) => a + b, 0)
  const fits = natural <= width
  const runs = [...mins]
  let slack = fits ? width - natural : 0
  for (let round = 0; round < 3 && slack > 0.5; round++) {
    const open: number[] = []
    runs.forEach((r, k) => {
      if (r - (mins[k] ?? 0) < (caps[k] ?? 0) - 0.01) open.push(k)
    })
    if (open.length === 0) break
    const share = slack / open.length
    for (const k of open) {
      const add = Math.min(share, (caps[k] ?? 0) - ((runs[k] ?? 0) - (mins[k] ?? 0)))
      runs[k] = (runs[k] ?? 0) + add
      slack -= add
    }
  }
  const xs: number[] = []
  let x = MARGIN_X + leadOf(cols[0])
  cols.forEach((c, k) => {
    xs.push(x)
    x += colWidth(c) + (runs[k] ?? 0)
  })

  // ---- 纵向定标: 营业总收入条先顶到上限, 超出图高预算再二分收缩 ----
  let s = BAR_CAP / flow.revenue
  const extent = (scale: number): number => {
    const v = placeVertical(flow, cols, scale, metrics)
    return v.max - v.min
  }
  if (extent(s) > HEIGHT_TARGET) {
    let lo = 0
    let hi = s
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2
      if (extent(mid) > HEIGHT_TARGET) hi = mid
      else lo = mid
    }
    s = lo
  }
  const v = placeVertical(flow, cols, s, metrics)
  const offsetY = MARGIN_TOP - v.min

  const nodes: PlacedNode[] = flow.nodes.map((node) => {
    const x0 = xs[node.column] ?? MARGIN_X
    const y0 = offsetY + (v.top.get(node.id) ?? 0)
    const h = heightOf(node, s)
    const w = node.role === 'source' ? FLOW_SOURCE_BAR_W : FLOW_BAR_W
    const p: PlacedNode = {
      node,
      x: x0,
      y: y0,
      w,
      h,
      label: placeLabel(node, x0, y0, w, h, metrics.get(node.id) ?? labelMetrics(node, fontSize)),
      hits: [],
    }
    p.hits = hitBoxes(p)
    return p
  })
  const at = new Map(nodes.map((p, i) => [p.node.id, i]))

  // ---- 流带开槽 ----
  // 横向流带: 出边沿源节点右沿、入边沿目标节点左沿, 自上而下; 顺序 = 对端节点的上下位置
  // 纵向流带 (同列的流入项 → 小计): 沿流入项上沿 / 小计下沿, 靠右对齐 (小计的横向入边贴顶, 两者不相扰)
  const outH: number[][] = nodes.map(() => [])
  const inH: number[][] = nodes.map(() => [])
  const outV: number[][] = nodes.map(() => [])
  const inV: number[][] = nodes.map(() => [])
  const vertical = new Set<number>()
  flow.links.forEach((link, i) => {
    const a = at.get(link.source)
    const b = at.get(link.target)
    if (a === undefined || b === undefined) return
    if (nodes[a]?.node.column === nodes[b]?.node.column) {
      vertical.add(i)
      ;(outV[a] ?? []).push(i)
      ;(inV[b] ?? []).push(i)
    } else {
      ;(outH[a] ?? []).push(i)
      ;(inH[b] ?? []).push(i)
    }
  })
  const slotOf = (i: number): number => (flow.links[i]?.value ?? 0) * s
  const cy = (i: number): number => {
    const p = nodes[i]
    return p === undefined ? 0 : p.y + p.h / 2
  }
  const cx = (i: number): number => {
    const p = nodes[i]
    return p === undefined ? 0 : p.x + p.w / 2
  }
  const endOf = (i: number): number => at.get(flow.links[i]?.target ?? '') ?? 0
  /** 流带的终点是否为主干小计 (汇入下一小计的主干带排在该节点出边的最上面) */
  const trunkRank = (i: number): number => (nodes[i]?.node.role === 'spine' ? 0 : 1)
  const startOf = (i: number): number => at.get(flow.links[i]?.source ?? '') ?? 0
  type Span = [number, number]
  const sy = new Map<number, Span>()
  const ty = new Map<number, Span>()
  const sx = new Map<number, Span>()
  const tx = new Map<number, Span>()
  /**
   * 沿节点的一条边顺序开槽。合计小于边长时居中 (条有最小厚度 / 流带比条细); 小计的入边贴顶 (主干带沿顶边走, 底边留给汇入的流入项);
   * 略大于边长时 (小于起画金额、未单独成项的科目) 等比压进边内, 流带不溢出节点。
   */
  const stack = (
    len: number,
    start: number,
    idxs: number[],
    store: Map<number, Span>,
    align: 'start' | 'center' | 'end',
  ): void => {
    const sum = idxs.reduce((acc, i) => acc + slotOf(i), 0)
    const squeeze = sum > len ? len / sum : 1
    const room = len - sum * squeeze
    let off = start + (align === 'end' ? room : align === 'center' ? room / 2 : 0)
    for (const i of idxs) {
      const end = off + slotOf(i) * squeeze
      store.set(i, [off, end])
      off = end
    }
  }
  nodes.forEach((p, k) => {
    const o = outH[k] ?? []
    const inn = inH[k] ?? []
    // 出边顺序: 留在主干上的那一段 (汇入下一小计) 在最上, 其余按对端节点的上下位置 — 两端顺序一致, 流带不交叉;
    // 第一条支出的标签紧贴在主干带下沿之下, 主干带也就不压它
    o.sort((a, b) => trunkRank(endOf(a)) - trunkRank(endOf(b)) || cy(endOf(a)) - cy(endOf(b)))
    inn.sort((a, b) => cy(startOf(a)) - cy(startOf(b)))
    stack(p.h, p.y, o, sy, 'center')
    stack(p.h, p.y, inn, ty, p.node.role === 'spine' ? 'start' : 'center')
    const ov = outV[k] ?? []
    const iv = inV[k] ?? []
    ov.sort((a, b) => cx(endOf(a)) - cx(endOf(b)))
    iv.sort((a, b) => cx(startOf(a)) - cx(startOf(b)))
    stack(p.w, p.x, ov, sx, 'end')
    stack(p.w, p.x, iv, tx, 'end')
  })

  const links: PlacedLink[] = []
  flow.links.forEach((link, i) => {
    const src = nodes[at.get(link.source) ?? -1]
    const dst = nodes[at.get(link.target) ?? -1]
    if (src === undefined || dst === undefined) return
    if (vertical.has(i)) {
      const a = sx.get(i)
      const b = tx.get(i)
      if (a === undefined || b === undefined) return
      links.push({
        link,
        vertical: true,
        x0: 0,
        x1: 0,
        sy0: src.y,
        sy1: src.y,
        ty0: dst.y + dst.h,
        ty1: dst.y + dst.h,
        sx0: a[0],
        sx1: a[1],
        tx0: b[0],
        tx1: b[1],
      })
      return
    }
    const a = sy.get(i)
    const b = ty.get(i)
    if (a === undefined || b === undefined) return
    links.push({
      link,
      vertical: false,
      x0: src.x + src.w,
      x1: dst.x,
      sy0: a[0],
      sy1: a[1],
      ty0: b[0],
      ty1: b[1],
      sx0: 0,
      sx1: 0,
      tx0: 0,
      tx1: 0,
    })
  })

  return {
    width: x + MARGIN_X,
    height: MARGIN_TOP + (v.max - v.min) + MARGIN_BOTTOM,
    fontSize,
    scale: s,
    nodes,
    links,
    fits,
  }
}
