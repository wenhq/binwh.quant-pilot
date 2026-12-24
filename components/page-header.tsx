/** 页首眉题: 朱红竖条 + 宋体标题 (+ 右侧操作区)。全站页面头部统一设备。 */
export function PageHeader({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children?: React.ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <div className="flex items-baseline gap-3">
        <div className="flex items-center gap-2.5">
          <span aria-hidden className="h-[18px] w-1 shrink-0 translate-y-[2px] rounded-full bg-[var(--qp-up)]" />
          <h1 className="font-heading text-xl font-bold tracking-tight">{title}</h1>
        </div>
        {description && <span className="text-sm text-muted-foreground">{description}</span>}
      </div>
      {children}
    </div>
  )
}
