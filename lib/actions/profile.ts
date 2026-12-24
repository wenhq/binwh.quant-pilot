'use server'

import { getContext } from '@/.opensaas/context'
import { getSession } from '@/lib/auth'

export interface ProfileResult {
  success: boolean
  error?: string
}

/** 更新自己的昵称 — 走 context 访问控制 (update: self-or-admin)。 */
export async function updateNicknameAction(nickname: string): Promise<ProfileResult> {
  const session = await getSession()
  if (!session) return { success: false, error: '未登录' }
  // session 必须显式传给 getContext, 否则 context.session 为 null, 访问控制会静默拒绝
  const context = await getContext(session)
  const trimmed = nickname.trim()
  const updated = await context.db.user.update({
    where: { id: session.userId },
    data: { nickname: trimmed },
  })
  // 访问拒绝时静默返回 null
  if (!updated) return { success: false, error: '没有权限' }
  return { success: true }
}

/**
 * 修改自己的用户名 (登录用邮箱, 改用户名不影响登录)。
 * 规则: 非空 + 全站唯一 (MySQL 列默认 ci 排序, 大小写不敏感)。
 */
export async function updateUsernameAction(name: string): Promise<ProfileResult> {
  const session = await getSession()
  if (!session) return { success: false, error: '未登录' }
  const context = await getContext(session)

  const trimmed = name.trim()
  if (!trimmed) return { success: false, error: '用户名不能为空' }
  if (trimmed.length > 64) return { success: false, error: '用户名最长 64 个字符' }

  // 唯一性: 排除自己之外不能有同名
  const taken = await context.db.user.findFirst({
    where: { name: trimmed, id: { not: session.userId } },
  })
  if (taken) return { success: false, error: '用户名已被占用，请换一个' }

  const updated = await context.db.user.update({
    where: { id: session.userId },
    data: { name: trimmed },
  })
  if (!updated) return { success: false, error: '没有权限' }
  return { success: true }
}
