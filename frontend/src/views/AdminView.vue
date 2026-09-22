<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Modal, message } from 'ant-design-vue'
import { authState, setUser } from '../stores/auth'
import { getMe } from '../api/auth'
import {
  createInvitation,
  deleteUser,
  getInvitations,
  getSettings,
  getUsers,
  resetUserPassword,
  revokeInvitation,
  updateSettings,
  updateUser,
} from '../api/admin'
import type { AdminUserRow, InvitationRow, UserRole } from '../types/auth'

const isAdmin = computed(() => authState.user?.role === 'admin')
const activeTab = ref('users')

function detailOf(e: any, fallback: string): string {
  return e?.response?.data?.detail || fallback
}

// ---- 用户管理 ----
const users = ref<AdminUserRow[]>([])
const usersLoading = ref(false)

const roleOptions = [
  { label: '管理员', value: 'admin' },
  { label: '普通用户', value: 'user' },
]

const userColumns = [
  { title: 'ID', key: 'id', dataIndex: 'id', width: 60 },
  { title: '用户名', key: 'username', dataIndex: 'username' },
  { title: '角色', key: 'role', width: 130 },
  { title: '状态', key: 'is_active', width: 110 },
  { title: '创建时间', key: 'created_at', width: 170 },
  { title: '操作', key: 'action', width: 150 },
]

function formatTime(value: string | null): string {
  if (!value) return '-'
  // 邀请时间为 naive UTC 序列化(带 Z 后缀)→ 转本地时间展示;
  // users.created_at 为数据库服务器时间(无后缀)→ 原样展示,两套时钟语义不同
  if (value.endsWith('Z')) {
    return new Date(value).toLocaleString('zh-CN', { hour12: false })
  }
  return value.replace('T', ' ').slice(0, 16)
}

function isSelf(record: AdminUserRow): boolean {
  return authState.user?.id === record.id
}

async function loadUsers() {
  usersLoading.value = true
  try {
    users.value = await getUsers()
  } catch (e: any) {
    message.error(detailOf(e, '加载用户列表失败'))
  } finally {
    usersLoading.value = false
  }
}

async function refreshSelf() {
  // 自我降级/停用后同步本地角色,菜单与权限即时反映(避免"菜单还在但全 403"的假死)
  try {
    setUser(await getMe())
  } catch {
    authState.user = null
  }
}

async function applyUserPatch(record: AdminUserRow, payload: { role?: UserRole; is_active?: boolean }) {
  try {
    const updated = await updateUser(record.id, payload)
    Object.assign(record, updated)
    if (isSelf(record)) await refreshSelf()
  } catch (e: any) {
    message.error(detailOf(e, '操作失败'))
    await loadUsers() // 乐观更新失败,以服务端为准回滚
  }
}

function onRoleChange(record: AdminUserRow, role: string) {
  if (role === record.role) return
  const apply = () => applyUserPatch(record, { role: role as UserRole })
  if (isSelf(record)) {
    Modal.confirm({
      title: '修改自己的角色',
      content: role === 'user' ? '确认放弃自己的管理员权限吗?' : '确认将自己的角色改回管理员吗?',
      okText: '确认',
      cancelText: '取消',
      onOk: apply,
      onCancel: loadUsers,
    })
  } else {
    apply()
  }
}

function onActiveChange(record: AdminUserRow, checked: boolean) {
  const apply = () => applyUserPatch(record, { is_active: checked })
  if (isSelf(record)) {
    Modal.confirm({
      title: '停用自己',
      content: '确认停用自己的账号吗?停用后将立即退出且无法再登录。',
      okText: '确认',
      cancelText: '取消',
      onOk: apply,
      onCancel: loadUsers,
    })
  } else {
    apply()
  }
}

// ---- 删除与重置密码(U3) ----

const resetResultOpen = ref(false)
const resetUsername = ref('')
const resetTempPassword = ref('')

function handleDeleteUser(record: AdminUserRow) {
  Modal.confirm({
    title: '删除用户',
    content: `确认物理删除用户「${record.username}」吗?其创建的邀请将一并删除,此操作不可恢复。`,
    okText: '删除',
    okType: 'danger',
    cancelText: '取消',
    onOk: async () => {
      try {
        await deleteUser(record.id)
        message.success('已删除')
        await loadUsers()
      } catch (e: any) {
        message.error(detailOf(e, '删除失败'))
      }
    },
  })
}

function handleResetPassword(record: AdminUserRow) {
  Modal.confirm({
    title: '重置密码',
    content: `将为「${record.username}」生成新的临时密码,原密码立即失效。`,
    okText: '重置',
    cancelText: '取消',
    onOk: async () => {
      try {
        const result = await resetUserPassword(record.id)
        resetUsername.value = result.username
        resetTempPassword.value = result.temporary_password
        resetResultOpen.value = true
      } catch (e: any) {
        message.error(detailOf(e, '重置失败'))
      }
    },
  })
}

async function copyResetPassword() {
  try {
    await navigator.clipboard.writeText(resetTempPassword.value)
    message.success('已复制')
    return
  } catch {
    // http 部署(非安全上下文)回退
  }
  const ta = document.createElement('textarea')
  ta.value = resetTempPassword.value
  document.body.appendChild(ta)
  ta.select()
  document.execCommand('copy')
  ta.remove()
  message.success('已复制')
}

// ---- 邀请管理 ----
const invitations = ref<InvitationRow[]>([])
const invitationsLoading = ref(false)

const inviteColumns = [
  { title: 'ID', key: 'id', dataIndex: 'id', width: 60 },
  { title: '备注', key: 'note', dataIndex: 'note' },
  { title: '状态', key: 'status', width: 100 },
  { title: '创建时间', key: 'created_at', width: 170 },
  { title: '过期时间', key: 'expires_at', width: 170 },
  { title: '操作', key: 'action', width: 90 },
]

const statusMeta: Record<string, { color: string; text: string }> = {
  pending: { color: 'processing', text: '待使用' },
  used: { color: 'default', text: '已使用' },
  expired: { color: 'warning', text: '已过期' },
  revoked: { color: 'error', text: '已撤销' },
}

// ---- 邀请链接本机缓存 ----
// 服务端只存 SHA-256 哈希、明文 token 仅创建响应出现一次(user-lifecycle-plan.md KTD6),
// 因此"事后再次复制"只能靠前端:创建时把 token 按 id 缓存到本浏览器 localStorage,
// 列表页对仍待使用的邀请随时重拼完整链接。换浏览器/清站点数据后缓存丢失,
// 此时只能撤销重建(后端契约不变,数据库无需任何改动)。
const INVITE_STORE_KEY = 'quantpilot.invite_tokens'

interface InviteTokenEntry {
  token: string
  expires_at: string
}

function loadInviteStore(): Record<string, InviteTokenEntry> {
  try {
    const raw = localStorage.getItem(INVITE_STORE_KEY)
    return raw ? (JSON.parse(raw) as Record<string, InviteTokenEntry>) : {}
  } catch {
    return {}
  }
}

function saveInviteToken(id: number, entry: InviteTokenEntry) {
  const store = loadInviteStore()
  store[String(id)] = entry
  localStorage.setItem(INVITE_STORE_KEY, JSON.stringify(store))
}

/** 邀请 id → 完整注册链接(仅含本浏览器有缓存的条目) */
const inviteLinks = computed<Record<number, string>>(() => {
  const store = loadInviteStore()
  const map: Record<number, string> = {}
  for (const inv of invitations.value) {
    const entry = store[String(inv.id)]
    if (entry) {
      map[inv.id] = `${window.location.origin}/#/register?invite=${entry.token}`
    }
  }
  return map
})

/** 清理已失效(已用/已撤销/已过期)或已从列表消失的缓存条目 */
function pruneInviteStore() {
  const store = loadInviteStore()
  const live = new Map(invitations.value.map((i) => [i.id, i.status]))
  let changed = false
  for (const key of Object.keys(store)) {
    if (live.get(Number(key)) !== 'pending') {
      delete store[key]
      changed = true
    }
  }
  if (changed) localStorage.setItem(INVITE_STORE_KEY, JSON.stringify(store))
}

const inviteModalOpen = ref(false)
const inviteNote = ref('')
const inviteCreating = ref(false)
const linkModalOpen = ref(false)
const lastLink = ref('')
const lastExpiresAt = ref('')

async function loadInvitations() {
  invitationsLoading.value = true
  try {
    invitations.value = await getInvitations()
    pruneInviteStore() // 失效邀请的缓存一并清掉,避免 localStorage 无限增长
  } catch (e: any) {
    message.error(detailOf(e, '加载邀请列表失败'))
  } finally {
    invitationsLoading.value = false
  }
}

async function handleCreateInvitation() {
  inviteCreating.value = true
  try {
    const result = await createInvitation(inviteNote.value.trim() || null)
    // 明文 token 仅此一次:前端拼完整链接展示,并缓存供事后再次复制
    saveInviteToken(result.id, { token: result.token, expires_at: result.expires_at })
    lastLink.value = `${window.location.origin}/#/register?invite=${result.token}`
    lastExpiresAt.value = result.expires_at
    inviteModalOpen.value = false
    inviteNote.value = ''
    linkModalOpen.value = true
    await loadInvitations()
  } catch (e: any) {
    message.error(detailOf(e, '创建邀请失败'))
  } finally {
    inviteCreating.value = false
  }
}

async function copyLink() {
  try {
    await navigator.clipboard.writeText(lastLink.value)
    message.success('已复制')
    return
  } catch {
    // http 部署(非安全上下文)下剪贴板 API 不可用,回退 execCommand
  }
  const ta = document.createElement('textarea')
  ta.value = lastLink.value
  document.body.appendChild(ta)
  ta.select()
  document.execCommand('copy')
  ta.remove()
  message.success('已复制')
}

/** 列表页"复制链接":从本机缓存重拼完整链接(仅 pending 且有缓存时可用) */
async function copyInviteLink(record: InvitationRow) {
  const link = inviteLinks.value[record.id]
  if (!link) return
  try {
    await navigator.clipboard.writeText(link)
    message.success('已复制')
    return
  } catch {
    // http 部署(非安全上下文)下剪贴板 API 不可用,回退 execCommand
  }
  const ta = document.createElement('textarea')
  ta.value = link
  document.body.appendChild(ta)
  ta.select()
  document.execCommand('copy')
  ta.remove()
  message.success('已复制')
}

function handleRevoke(record: InvitationRow) {
  Modal.confirm({
    title: '撤销邀请',
    content: '撤销后该链接立即失效,此操作不影响已注册的用户。',
    okText: '撤销',
    okType: 'danger',
    cancelText: '取消',
    onOk: async () => {
      try {
        await revokeInvitation(record.id)
        message.success('已撤销')
        await loadInvitations()
      } catch (e: any) {
        message.error(detailOf(e, '撤销失败'))
      }
    },
  })
}

// ---- 注册设置 ----
const registrationOpen = ref(true)

async function loadSettings() {
  try {
    const s = await getSettings()
    registrationOpen.value = s.registration_open
  } catch (e: any) {
    message.error(detailOf(e, '加载设置失败'))
  }
}

async function onRegistrationOpenChange(checked: boolean) {
  try {
    const s = await updateSettings({ registration_open: checked })
    registrationOpen.value = s.registration_open
    message.success(s.registration_open ? '已开放注册' : '已关闭注册(仅邀请可注册)')
  } catch (e: any) {
    await loadSettings() // 失败回滚开关状态
    message.error(detailOf(e, '设置失败'))
  }
}

onMounted(() => {
  if (!isAdmin.value) return
  loadUsers()
  loadInvitations()
  loadSettings()
})
</script>

<template>
  <a-result v-if="!isAdmin" status="403" title="无权限" sub-title="该页面仅管理员可访问" />
  <a-card v-else title="用户管理">
    <a-tabs v-model:activeKey="activeTab">
      <a-tab-pane key="users" tab="用户管理">
        <a-table
          :columns="userColumns"
          :data-source="users"
          row-key="id"
          :loading="usersLoading"
          :pagination="false"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'role'">
              <a-select
                :value="record.role"
                size="small"
                style="width: 110px"
                :options="roleOptions"
                @change="(v: string) => onRoleChange(record, v)"
              />
            </template>
            <template v-else-if="column.key === 'is_active'">
              <a-switch
                :checked="record.is_active"
                checked-children="启用"
                un-checked-children="停用"
                @change="(checked: boolean) => onActiveChange(record, checked)"
              />
            </template>
            <template v-else-if="column.key === 'created_at'">
              {{ formatTime(record.created_at) }}
            </template>
            <template v-else-if="column.key === 'action'">
              <a-space>
                <a-button type="link" size="small" @click="handleResetPassword(record)">重置密码</a-button>
                <a-button type="link" danger size="small" @click="handleDeleteUser(record)">删除</a-button>
              </a-space>
            </template>
          </template>
        </a-table>

        <a-modal v-model:open="resetResultOpen" title="密码已重置" :footer="null">
          <a-alert
            type="warning"
            show-icon
            message="临时密码仅显示这一次,请立即复制并告知该用户;建议其登录后尽快自行修改。"
            style="margin-bottom: 12px"
          />
          <p class="modal-hint">用户:{{ resetUsername }}</p>
          <a-typography-paragraph copyable :content="resetTempPassword" class="invite-link" />
          <a-button type="primary" block @click="copyResetPassword">复制临时密码</a-button>
        </a-modal>
      </a-tab-pane>

      <a-tab-pane key="invitations" tab="邀请管理">
        <div class="panel-actions">
          <a-button type="primary" @click="inviteModalOpen = true">生成邀请链接</a-button>
        </div>
        <a-table
          :columns="inviteColumns"
          :data-source="invitations"
          row-key="id"
          :loading="invitationsLoading"
          :pagination="false"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'note'">
              {{ record.note || '-' }}
            </template>
            <template v-else-if="column.key === 'status'">
              <a-tag :color="statusMeta[record.status]?.color">
                {{ statusMeta[record.status]?.text || record.status }}
              </a-tag>
            </template>
            <template v-else-if="column.key === 'created_at'">
              {{ formatTime(record.created_at) }}
            </template>
            <template v-else-if="column.key === 'expires_at'">
              {{ formatTime(record.expires_at) }}
            </template>
            <template v-else-if="column.key === 'action'">
              <a-space>
                <a-button
                  v-if="record.status === 'pending' && inviteLinks[record.id]"
                  type="link"
                  size="small"
                  @click="copyInviteLink(record)"
                >
                  复制链接
                </a-button>
                <a-button
                  v-if="record.status === 'pending'"
                  type="link"
                  danger
                  size="small"
                  @click="handleRevoke(record)"
                >
                  撤销
                </a-button>
              </a-space>
            </template>
          </template>
        </a-table>

        <a-modal
          v-model:open="inviteModalOpen"
          title="生成邀请链接"
          ok-text="生成"
          cancel-text="取消"
          :confirm-loading="inviteCreating"
          @ok="handleCreateInvitation"
        >
          <p class="modal-hint">链接有效期以生成结果展示的过期时间为准（默认 7 天）、仅可使用一次；请从部署站点生成（开发环境会拼出 localhost 链接）。</p>
          <a-input v-model:value="inviteNote" placeholder="备注:邀请对象(选填)" :maxlength="200" />
        </a-modal>

        <a-modal v-model:open="linkModalOpen" title="邀请链接已生成" :footer="null">
          <a-alert
            type="info"
            show-icon
            message="链接已保存至本浏览器,之后可在列表页随时再次复制;换浏览器或清除站点数据后将无法找回(只能撤销重建)。"
            style="margin-bottom: 12px"
          />
          <p class="modal-hint">过期时间:{{ formatTime(lastExpiresAt) }}</p>
          <a-typography-paragraph copyable :content="lastLink" class="invite-link" />
          <a-button type="primary" block @click="copyLink">复制链接</a-button>
        </a-modal>
      </a-tab-pane>

      <a-tab-pane key="settings" tab="注册设置">
        <div class="setting-row">
          <div>
            <div class="setting-title">开放注册</div>
            <div class="setting-desc">关闭后,仅凭有效邀请链接可注册新账号。</div>
          </div>
          <a-switch
            :checked="registrationOpen"
            checked-children="开"
            un-checked-children="关"
            @change="(checked: boolean) => onRegistrationOpenChange(checked)"
          />
        </div>
      </a-tab-pane>
    </a-tabs>
  </a-card>
</template>

<style scoped>
.panel-actions {
  margin-bottom: 16px;
}
.modal-hint {
  color: #888;
  font-size: 12px;
  margin-bottom: 8px;
}
.invite-link {
  word-break: break-all;
}
.setting-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  max-width: 480px;
  padding: 8px 0;
}
.setting-title {
  font-weight: 500;
}
.setting-desc {
  color: #888;
  font-size: 12px;
}
</style>
