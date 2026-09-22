import api from './index'
import type {
  AdminSettings,
  AdminUserPatchResult,
  AdminUserRow,
  CreateInvitationResult,
  InvitationRow,
  UserRole,
} from '../types/auth'

export async function getUsers(): Promise<AdminUserRow[]> {
  const { data } = await api.get('/admin/users')
  return data.users
}

export async function updateUser(
  id: number,
  payload: { role?: UserRole; is_active?: boolean },
): Promise<AdminUserPatchResult> {
  const { data } = await api.patch(`/admin/users/${id}`, payload)
  return data
}

export async function getInvitations(): Promise<InvitationRow[]> {
  const { data } = await api.get('/admin/invitations')
  return data.invitations
}

export async function createInvitation(note: string | null): Promise<CreateInvitationResult> {
  const { data } = await api.post('/admin/invitations', { note })
  return data
}

export async function revokeInvitation(id: number): Promise<void> {
  await api.post(`/admin/invitations/${id}/revoke`)
}

export async function deleteUser(id: number): Promise<void> {
  await api.delete(`/admin/users/${id}`)
}

export async function resetUserPassword(id: number): Promise<{ id: number; username: string; temporary_password: string }> {
  const { data } = await api.post(`/admin/users/${id}/reset-password`)
  return data
}

export async function getSettings(): Promise<AdminSettings> {
  const { data } = await api.get('/admin/settings')
  return data
}

export async function updateSettings(payload: {
  registration_open?: boolean
  wechat_login_enabled?: boolean
}): Promise<AdminSettings> {
  const { data } = await api.patch('/admin/settings', payload)
  return data
}
