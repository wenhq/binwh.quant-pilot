export type UserRole = 'admin' | 'user'

export interface UserInfo {
  id: number
  username: string
  is_active: boolean
  role: UserRole
  email: string | null
  nickname: string | null
}

export interface AdminUserRow {
  id: number
  username: string
  role: UserRole
  is_active: boolean
  created_at: string
}

/** PATCH /admin/users/{id} 的实际响应(不含 created_at) */
export interface AdminUserPatchResult {
  id: number
  username: string
  role: UserRole
  is_active: boolean
}

export interface AdminSettings {
  registration_open: boolean
  wechat_login_enabled: boolean
}

export interface WechatBindStatus {
  bound: boolean
  wechat_nickname: string | null
}

export type InvitationStatus = 'pending' | 'used' | 'expired' | 'revoked'

export interface InvitationRow {
  id: number
  note: string | null
  status: InvitationStatus
  created_at: string | null
  expires_at: string
}

export interface CreateInvitationResult {
  id: number
  token: string
  expires_at: string
  note: string | null
}
