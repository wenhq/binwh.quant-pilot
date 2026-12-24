import 'server-only'

/**
 * 估值参数 (valuation_setting) 数据层 — 视图构建与类型。
 *
 * 模型: 三层作用域 (global/industry/stock) × 参数键 × 时间版本 (纯插入, 历史全留):
 * 某日期的生效值 = 同组 (scope,scopeKey,paramKey) 内 validFrom ≤ 该日期 的最后一行;
 * 当前生效 = 组内最大 validFrom; 撤销覆盖 = 追加 valueNum/valueStr 皆空的新行。
 * OpenSaaS list, 读写一律走 context.db (见 CLAUDE.md 数据面铁律)。
 *
 * 类型供 client 面板 `import type` 引用 (type-only import 不触 'server-only' 运行时限制)。
 */

export interface VRow {
  id: string
  scope: string
  scopeKey: string | null
  paramKey: string
  valueNum: string | null
  valueStr: string | null
  /** ISO 日期 (UTC 零点), 展示取前 10 位 */
  validFrom: string
  source: string
  note: string | null
}

export interface VGroup {
  /** scope|scopeKey|paramKey 复合键 */
  key: string
  scope: string
  scopeKey: string | null
  paramKey: string
  /** 当前生效行 (组内 validFrom 最大) */
  current: VRow
  /** 全部版本, validFrom 降序 (current 为首行) */
  history: VRow[]
  versions: number
}

export interface VBoard {
  groups: VGroup[]
  totalRows: number
  manualRows: number
  derivedRows: number
  scopeGroups: { global: number; industry: number; stock: number }
}

const SCOPE_RANK: Record<string, number> = { global: 0, industry: 1, stock: 2 }

/** prisma 行 (validFrom 为 Date) → 序列化行 (validFrom 为 ISO 串) */
type RawRow = Omit<VRow, 'validFrom'> & { validFrom: Date | null }

export function buildBoard(raw: RawRow[]): VBoard {
  const rows: VRow[] = raw
    .map((r) => ({ ...r, validFrom: (r.validFrom ?? new Date(0)).toISOString() }))
    .sort((a, b) => b.validFrom.localeCompare(a.validFrom) || a.id.localeCompare(b.id))

  const byGroup = new Map<string, VRow[]>()
  for (const r of rows) {
    const key = `${r.scope}|${r.scopeKey ?? ''}|${r.paramKey}`
    const arr = byGroup.get(key)
    if (arr !== undefined) arr.push(r)
    else byGroup.set(key, [r])
  }

  const groups: VGroup[] = [...byGroup.entries()]
    .map(([key, history]) => ({
      key,
      scope: history[0].scope,
      scopeKey: history[0].scopeKey,
      paramKey: history[0].paramKey,
      current: history[0],
      history,
      versions: history.length,
    }))
    .sort(
      (a, b) =>
        (SCOPE_RANK[a.scope] ?? 9) - (SCOPE_RANK[b.scope] ?? 9) ||
        (a.scopeKey ?? '').localeCompare(b.scopeKey ?? '') ||
        a.paramKey.localeCompare(b.paramKey),
    )

  const scopeGroups = { global: 0, industry: 0, stock: 0 }
  let manualRows = 0
  let derivedRows = 0
  for (const g of groups) {
    if (g.scope === 'global') scopeGroups.global++
    else if (g.scope === 'industry') scopeGroups.industry++
    else if (g.scope === 'stock') scopeGroups.stock++
  }
  for (const r of rows) {
    if (r.source === 'manual') manualRows++
    else derivedRows++
  }

  return { groups, totalRows: rows.length, manualRows, derivedRows, scopeGroups }
}
