import api from './index'
import type { UserInfo, WechatBindStatus } from '../types/auth'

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

export async function getWechatLoginUrl(intent: 'login' | 'bind' = 'login'): Promise<{ url: string }> {
  const { data } = await api.get('/auth/wechat/login-url', { params: { intent } })
  return data
}

export async function getWechatBindStatus(): Promise<WechatBindStatus> {
  const { data } = await api.get('/auth/wechat/bind-status')
  return data
}

export async function unbindWechat(password: string) {
  // 解绑须验证登录密码:微信建号账号的密码为随机不可知值,验证不过即阻止(防失去唯一登录方式)
  await api.delete('/auth/wechat/unbind', { data: { password } })
}
