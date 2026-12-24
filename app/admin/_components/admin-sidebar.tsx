import { NavLink, UserMenu, formatListName } from '@opensaas/stack-ui'
import { getUrlKey } from '@opensaas/stack-core'
import Link from 'next/link'

/**
 * 管理台共享中文侧栏 (server component, 纯链接树 — 不加 'use client';
 * NavLink/UserMenu 为脚手架提供的客户端组件, 由服务端直接渲染即可)。
 *
 * 从 admin catch-all 页抽取, 供两类页面共用:
 * - /admin/[[...admin]] (opensaas 脚手架页, 经 navigation 槽传入 AdminUI)
 * - /admin/reports 等静态管理页 (非 opensaas list, 自建轻量页)
 *
 * 页面级逻辑 (日志清理、AdminUI serverAction 等) 留在各页面, 不进本组件。
 */

/** list key → 中文菜单 + 图标 (新 list 未映射时回退到 formatListName)。
 * Reports 不是 opensaas list, 经 FIXED_ITEMS 固定挂载, 仅借用此处的中文名与图标。 */
const LIST_META: Record<string, { label: string; icon: React.ReactNode }> = {
  User: { label: '用户', icon: <SvgIcon d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" circle /> },
  Session: { label: '会话', icon: <SvgIcon d="M12 6v6l4 2" circle /> },
  Account: { label: '账号', icon: <SvgIcon d="m21 2-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 1 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4" /> },
  Verification: { label: '验证', icon: <SvgIcon d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1 1 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1zm-11 5 2 2 4-4" /> },
  ApiLog: { label: '日志', icon: <SvgIcon d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7zM14 2v5h5M10 9H8M16 13H8M16 17H8" /> },
  SystemSetting: { label: '系统配置', icon: <SvgIcon d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4" /> },
  /** 报纸 (lucide newspaper): 研报数据固定入口 */
  Reports: { label: '研报数据', icon: <SvgIcon d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2M18 14h-8M15 18h-5M10 6h8v4h-8V6Z" /> },
  /** 数据库 (lucide database): 证券管理固定入口 (管理台默认页) */
  Securities: { label: '证券管理', icon: <SvgIcon d="M12 8c4.97 0 9-1.785 9-4s-4.03-4-9-4-9 1.785-9 4 4.03 4 9 4Z M21 12c0 2.21-4.03 4-9 4s-9-1.79-9-4 M3 20c0 2.21 4.03 4 9 4s9-1.79 9-4" /> },
  /** 滑杆 (lucide sliders-horizontal): 估值参数固定入口 */
  ValuationSetting: { label: '估值参数', icon: <SvgIcon d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4" /> },
  /** 计算器 (lucide calculator): 估值计算表固定入口 */
  Valuation: { label: '估值计算', icon: <SvgIcon d="M4 4h16M4 4v16a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V4M4 4a1 1 0 0 1 1-1h4a2 2 0 0 1 2 2v4M14 3h7M14 8h7M9 17l-2 2M15 17l2 2" /> },
}

/** 侧栏两层结构: 分组标题 → 子项。新 list 加进对应组即可归组 */
const LIST_GROUPS: { label: string; lists: string[] }[] = [
  { label: '数据', lists: [] },
  { label: '账号数据', lists: ['User', 'Session', 'Account', 'Verification'] },
  { label: '系统', lists: ['ApiLog', 'SystemSetting'] },
]

/** 非 list 的固定入口 (不受 listKeys 过滤): 静态路由页, 不走脚手架 AdminUI。
 * active 按 currentPath 前缀判断 — catch-all 页传 deriveCurrentPath() 的 /xxx,
 * 静态页传自身前缀 (如 '/reports')。
 * 「数据」组按数据流排序: 证券代码簿 → 研报入库 → 估值参数 (配置) → 估值计算 (产出)。 */
const FIXED_ITEMS: { group: string; key: string; href: string; activePrefix: string }[] = [
  { group: '数据', key: 'Securities', href: '/admin/securities', activePrefix: '/securities' },
  { group: '数据', key: 'Reports', href: '/admin/reports', activePrefix: '/reports' },
  { group: '数据', key: 'ValuationSetting', href: '/admin/valuation-setting', activePrefix: '/valuation-setting' },
  { group: '数据', key: 'Valuation', href: '/admin/valuation', activePrefix: '/valuation' },
]

/** 极简线性图标 (lucide path 数据, 不引依赖) */
function SvgIcon({ d, circle = false }: { d: string; circle?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
      aria-hidden
    >
      {circle && <circle cx="12" cy="12" r="10" />}
      <path d={d} />
    </svg>
  )
}

export interface AdminSidebarProps {
  /** 生效的 opensaas list key 集合 (来自 config.lists), 用于过滤分组内菜单项 */
  listKeys: string[]
  /** 当前路径: catch-all 页为 deriveCurrentPath() 的 /xxx; 静态页传自身前缀 (如 '/reports') */
  currentPath: string
  userName: string
  userEmail: string
  /** 登出 server action — 页面级职责, 由页面注入 */
  onSignOut: () => Promise<void>
}

/** 中文侧栏: 结构与内置 Navigation 一致, 样式随 .qp-theme 主题 */
export function AdminSidebar({ listKeys, currentPath, userName, userEmail, onSignOut }: AdminSidebarProps) {
  return (
    <nav className="sticky top-0 flex h-screen w-64 flex-col border-r border-border bg-card">
      <div className="border-b border-border p-6">
        <Link href="/" className="flex items-center gap-2.5">
          <span aria-hidden className="qp-seal">
            量
          </span>
          <span className="font-heading text-lg font-bold tracking-tight">Quant Pilot 管理台</span>
        </Link>
      </div>
      <div className="flex-1 space-y-1 overflow-y-auto p-4">
        {LIST_GROUPS.map((group) => {
          const fixedItems = FIXED_ITEMS.filter((f) => f.group === group.label)
          const items = group.lists.filter((k) => listKeys.includes(k))
          if (fixedItems.length === 0 && items.length === 0) return null
          return (
            <div key={group.label} className="pb-2">
              <p className="px-3 pb-2 pt-3 font-mono text-[9px] uppercase tracking-[0.2em] text-muted-foreground">
                {group.label}
              </p>
              {fixedItems.map((item) => {
                const meta = LIST_META[item.key]
                return (
                  <NavLink
                    key={item.key}
                    href={item.href}
                    active={currentPath.startsWith(item.activePrefix)}
                    icon={meta?.icon}
                  >
                    {meta?.label ?? item.key}
                  </NavLink>
                )
              })}
              {items.map((listKey) => {
                const urlKey = getUrlKey(listKey)
                const meta = LIST_META[listKey]
                return (
                  <NavLink
                    key={listKey}
                    href={`/admin/${urlKey}`}
                    active={currentPath.startsWith(`/${urlKey}`)}
                    icon={meta?.icon}
                  >
                    {meta?.label ?? formatListName(listKey)}
                  </NavLink>
                )
              })}
            </div>
          )
        })}
        {/* 未归组的 list 兜底显示, 避免新增 list 漏在侧栏外 (已作固定入口的不重复显示) */}
        {listKeys
          .filter(
            (k) =>
              !LIST_GROUPS.some((g) => g.lists.includes(k)) &&
              !FIXED_ITEMS.some((f) => f.key === k),
          )
          .map((listKey) => {
            const urlKey = getUrlKey(listKey)
            const meta = LIST_META[listKey]
            return (
              <NavLink
                key={listKey}
                href={`/admin/${urlKey}`}
                active={currentPath.startsWith(`/${urlKey}`)}
                icon={meta?.icon}
              >
                {meta?.label ?? formatListName(listKey)}
              </NavLink>
            )
          })}
        <div className="pt-4">
          <NavLink href="/" icon={<span className="qp-seal block h-4 w-4 text-[10px] leading-4">量</span>}>
            返回系统
          </NavLink>
        </div>
      </div>
      <UserMenu userName={userName} userEmail={userEmail} onSignOut={onSignOut} />
    </nav>
  )
}
