export type UserRole = 'admin' | 'user'

export interface UserInfo {
  id: number
  username: string
  is_active: boolean
  role: UserRole
}

export interface AdminUserRow {
  id: number
  username: string
  role: UserRole
  is_active: boolean
  created_at: string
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

export interface AdminSettings {
  registration_open: boolean
}
