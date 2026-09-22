import api from './index'
import type { UserInfo } from '../types/auth'

export async function login(username: string, password: string) {
  const { data } = await api.post('/auth/login', { username, password })
  return data
}

export async function register(username: string, password: string, inviteToken?: string | null) {
  const payload: Record<string, string> = { username, password }
  if (inviteToken) payload.invite_token = inviteToken
  const { data } = await api.post('/auth/register', payload)
  return data
}

export async function getMe(): Promise<UserInfo> {
  const { data } = await api.get('/auth/me')
  return data
}

export async function logout() {
  await api.post('/auth/logout')
}

/** 公开端点:注册开关状态(登录页显隐注册入口、注册页兜底提示) */
export async function getRegistrationStatus(): Promise<{ registration_open: boolean }> {
  const { data } = await api.get('/auth/registration-status')
  return data
}

export async function changePassword(oldPassword: string, newPassword: string) {
  const { data } = await api.post('/auth/change-password', {
    old_password: oldPassword,
    new_password: newPassword,
  })
  return data
}

export async function updateProfile(payload: { email?: string | null; nickname?: string | null }) {
  const { data } = await api.patch('/auth/profile', payload)
  return data as { username: string; email: string | null; nickname: string | null }
}
