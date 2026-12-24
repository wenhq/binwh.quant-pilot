import type { ReactNode } from 'react'

/**
 * 登记簿 (Register) 共享部件 — 管理台统一设计语言 (专业 · 冷静):
 *
 * - 色彩只留墨与藏蓝 (语义告警色除外): 激活/主操作藏蓝, 其余灰阶 + 发丝线;
 * - 报头 = 登记簿编目卡: 3px 藏蓝书脊 + 等宽眉线 + 宋体标题 + 台账行;
 * - 统计数字用宋体老式数字 (Georgia text figures), 像登记册上的钢笔字;
 * - 筛选字段 = 仪器面板式: 等宽微标签置于控件上方。
 * 纯展示组件 (无 hooks / 无副作用), server 与 client 两侧均可引用。
 * 使用方: /admin/securities · /admin/valuation · /admin/reports。
 */

/** 键盘焦点环 (共享常量, 与登记簿圆角口径一致) */
export const focusRing =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring rounded-sm'

/** 筛选字段: 等宽微标签置于控件上方 (仪器面板式标注) */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="font-mono text-[9px] uppercase tracking-[0.18em] text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

/**
 * 报头 — 登记簿编目卡: 藏蓝书脊 + 眉线 + 宋体标题 (+ 右侧动作区) + 台账行。
 * 台账行是全簿状态的一行等宽登记 (label + 值, 发丝点分隔), 编码页面核心事实。
 */
export function RegisterHeader({
  eyebrow,
  title,
  description,
  ledger,
  actions,
}: {
  eyebrow: string
  title: string
  description?: string
  /** 台账行条目: [标签, 值]; 值以墨色强调, 标签灰阶 */
  ledger?: { label: string; value: string }[]
  actions?: ReactNode
}) {
  return (
    <header data-rise="1" className="border-b border-border border-l-[3px] border-l-primary pb-6 pl-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.28em] text-muted-foreground">{eyebrow}</p>
          <h1 className="qp-serif mt-3 text-[28px] font-bold leading-tight tracking-tight">{title}</h1>
          {description !== undefined && (
            <p className="mt-2 max-w-[36em] text-[13px] leading-relaxed text-muted-foreground">{description}</p>
          )}
        </div>
        {actions !== undefined && <div className="flex flex-col items-end gap-2">{actions}</div>}
      </div>
      {ledger !== undefined && ledger.length > 0 && (
        <p className="mt-5 font-mono text-[11px] tracking-wide text-muted-foreground">
          {ledger.map((it, i) => (
            <span key={it.label}>
              {i > 0 && <span className="mx-2 text-border">·</span>}
              {it.label} <span className="text-foreground">{it.value}</span>
            </span>
          ))}
        </p>
      )}
    </header>
  )
}

/**
 * 指标格 — 发丝线分隔的统计带内一格。宋体老式数字;
 * 状态色只留在真正告警的格 (warn 黄 / alarm 红, 值左侧 4px 色条),
 * 涨跌 delta 沿用行情纸面红涨绿跌口径。
 */
export function StatCell({
  label,
  value,
  sub,
  delta,
  tone,
}: {
  label: string
  value: string
  sub?: string
  delta?: { text: string; dir: 'up' | 'down' }
  tone?: 'up' | 'down' | 'warn' | 'alarm'
}) {
  const valueClass =
    tone === 'warn'
      ? 'text-warning'
      : tone === 'alarm'
        ? 'text-destructive'
        : tone === 'up'
          ? 'text-[color:var(--qp-up)]'
          : tone === 'down'
            ? 'text-[color:var(--qp-down)]'
            : ''
  return (
    <div className="border-b border-border px-5 py-4 last:border-b-0 lg:border-b-0 lg:border-l lg:first:border-l-0">
      <p className="font-mono text-[10px] tracking-[0.18em] text-muted-foreground">{label}</p>
      <div className="mt-2 flex items-center gap-2">
        {tone === 'warn' && (
          <span aria-hidden className="inline-block h-4 w-1 shrink-0 rounded-full bg-warning" />
        )}
        {tone === 'alarm' && (
          <span aria-hidden className="inline-block h-4 w-1 shrink-0 rounded-full bg-destructive" />
        )}
        <p className={`qp-serif text-[32px] font-semibold leading-none ${valueClass}`}>{value}</p>
      </div>
      {delta !== undefined && (
        <p
          className={`mt-1.5 font-mono text-[11px] tabular-nums ${
            delta.dir === 'up' ? 'text-[color:var(--qp-up)]' : 'text-[color:var(--qp-down)]'
          }`}
        >
          {delta.text}
        </p>
      )}
      {sub !== undefined && <p className="mt-1.5 text-xs text-muted-foreground">{sub}</p>}
    </div>
  )
}
