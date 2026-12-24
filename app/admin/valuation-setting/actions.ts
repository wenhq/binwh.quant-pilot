'use server'

import { getContext } from '@/.opensaas/context'
import { getSession } from '@/lib/auth'
import { revalidatePath } from 'next/cache'

/**
 * 估值参数写入 (server actions) — 纯插入, 不提供 update/delete。
 *
 * - 权限: 每次 action 独立重建 session + context 复检 admin (list access 之外的双保险);
 * - context.db 走 OpenSaaS 访问控制, 拒绝是静默的 (返回 null), 必须判空;
 * - 唯一约束 (scope,scopeKey,paramKey,validFrom) 冲突 → 友好提示而非报错堆栈;
 * - 生效日期按 UTC 零点入库, 与「日期粒度版本」语义一致。
 */

export interface InsertRowResult {
  ok: boolean
  error?: string
}

async function adminContext() {
  const session = await getSession()
  if (!session) return null
  const context = await getContext(session)
  const me = await context.db.user.findUnique({ where: { id: session.userId } })
  if (!me || me.role !== 'admin') return null
  return context
}

const isUniqueViolation = (e: unknown): boolean =>
  e instanceof Error && /unique constraint|already exists/i.test(e.message)

/** 作用域字面量收窄 (select 字段在生成类型里是枚举联合, 不接受任意 string) */
const SCOPE_VALUES = ['global', 'industry', 'stock'] as const
type Scope = (typeof SCOPE_VALUES)[number]
const parseScope = (s: string): Scope | null =>
  s === 'global' || s === 'industry' || s === 'stock' ? s : null

/** 新版本登记: 插入一行手配参数 (数值与文本至少一项) */
export async function insertValuationRow(input: {
  scope: string
  scopeKey: string
  paramKey: string
  valueNum: string
  valueStr: string
  validFrom: string
  note: string
}): Promise<InsertRowResult> {
  const context = await adminContext()
  if (!context) return { ok: false, error: '无权限执行此操作' }

  const scope = parseScope(input.scope.trim())
  if (scope === null) return { ok: false, error: '作用域不合法' }
  const scopeKey = scope === 'global' ? null : input.scopeKey.trim()
  if (scope !== 'global' && scopeKey === '') {
    return { ok: false, error: scope === 'industry' ? '行业作用域需填写行业对象' : '个股作用域需填写股票代码' }
  }
  const paramKey = input.paramKey.trim()
  if (paramKey === '') return { ok: false, error: '参数键不能为空' }

  const valueNum = input.valueNum.trim()
  const valueStr = input.valueStr.trim()
  if (valueNum === '' && valueStr === '') {
    return { ok: false, error: '数值与文本至少填一项；撤销已有覆盖请用列表中的「撤销」' }
  }
  if (valueNum !== '' && !Number.isFinite(Number(valueNum))) return { ok: false, error: '数值不是合法数字' }

  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.validFrom.trim())
  if (!m) return { ok: false, error: '生效日期需为 yyyy-MM-dd' }
  const validFrom = new Date(`${input.validFrom.trim()}T00:00:00.000Z`)
  const note = input.note.trim()

  try {
    const created = await context.db.valuationSetting.create({
      data: {
        scope,
        scopeKey,
        paramKey,
        valueNum: valueNum === '' ? null : valueNum,
        valueStr: valueStr === '' ? null : valueStr,
        validFrom,
        source: 'manual',
        note: note === '' ? null : note,
      },
    })
    if (!created) return { ok: false, error: '写入被拒绝（权限或校验未通过）' }
    revalidatePath('/admin/valuation-setting')
    return { ok: true }
  } catch (e) {
    if (isUniqueViolation(e)) {
      return { ok: false, error: `该组在 ${input.validFrom.trim()} 已有版本，换个生效日期` }
    }
    return { ok: false, error: e instanceof Error ? e.message : '写入失败' }
  }
}

/** 撤销覆盖: 追加今日空值行, 使生效值回落到更早版本 (或下层作用域) */
export async function revokeValuationOverride(
  scopeRaw: string,
  scopeKey: string,
  paramKey: string,
): Promise<InsertRowResult> {
  const context = await adminContext()
  if (!context) return { ok: false, error: '无权限执行此操作' }
  const scope = parseScope(scopeRaw)
  if (scope === null) return { ok: false, error: '作用域不合法' }

  const today = new Date().toISOString().slice(0, 10)
  try {
    const created = await context.db.valuationSetting.create({
      data: {
        scope,
        scopeKey: scope === 'global' ? null : scopeKey,
        paramKey,
        valueNum: null,
        valueStr: null,
        validFrom: new Date(`${today}T00:00:00.000Z`),
        source: 'manual',
        note: '撤销覆盖：回落到更早版本或下层作用域',
      },
    })
    if (!created) return { ok: false, error: '写入被拒绝（权限或校验未通过）' }
    revalidatePath('/admin/valuation-setting')
    return { ok: true }
  } catch (e) {
    if (isUniqueViolation(e)) {
      return { ok: false, error: `${today} 已存在该组版本，无法追加撤销行` }
    }
    return { ok: false, error: e instanceof Error ? e.message : '写入失败' }
  }
}
