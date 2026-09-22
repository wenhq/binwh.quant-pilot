<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { message } from 'ant-design-vue'
import { authState, setUser } from '../stores/auth'
import { changePassword, getMe, getWechatBindStatus, getWechatLoginUrl, unbindWechat, updateProfile } from '../api/auth'

const profileSaving = ref(false)
const profileForm = reactive({ email: '', nickname: '' })

const pwdForm = reactive({ oldPassword: '', newPassword: '', confirmPassword: '' })
const pwdSaving = ref(false)

const wechat = reactive({ bound: false, nickname: null as string | null })
const wechatBinding = ref(false)
const unbindOpen = ref(false)
const unbindPassword = ref('')
const unbindSaving = ref(false)

function detailOf(e: any, fallback: string): string {
  return e?.response?.data?.detail || fallback
}

async function refreshSelf() {
  setUser(await getMe())
  profileForm.email = authState.user?.email ?? ''
  profileForm.nickname = authState.user?.nickname ?? ''
}

async function loadBindStatus() {
  try {
    const s = await getWechatBindStatus()
    wechat.bound = s.bound
    wechat.nickname = s.wechat_nickname
  } catch {
    wechat.bound = false
  }
}

onMounted(async () => {
  await refreshSelf()
  await loadBindStatus()
})

async function handleSaveProfile() {
  profileSaving.value = true
  try {
    await updateProfile({
      email: profileForm.email.trim() || null,
      nickname: profileForm.nickname.trim() || null,
    })
    message.success('资料已保存')
    await refreshSelf()
  } catch (e: any) {
    message.error(e?.response?.data?.detail || '保存失败')
  } finally {
    profileSaving.value = false
  }
}

async function handleChangePassword() {
  if (!pwdForm.oldPassword || !pwdForm.newPassword) {
    message.error('请填写原密码和新密码')
    return
  }
  if (pwdForm.newPassword !== pwdForm.confirmPassword) {
    message.error('两次输入的新密码不一致')
    return
  }
  pwdSaving.value = true
  try {
    await changePassword(pwdForm.oldPassword, pwdForm.newPassword)
    message.success('密码已修改')
    pwdForm.oldPassword = pwdForm.newPassword = pwdForm.confirmPassword = ''
  } catch (e: any) {
    message.error(e?.response?.data?.detail || '修改失败')
  } finally {
    pwdSaving.value = false
  }
}

async function handleBindWechat() {
  try {
    wechatBinding.value = true
    const { url } = await getWechatLoginUrl('bind')
    window.location.href = url // 扫码后回到 /#/wechat-result,再从菜单返回本页查看状态
  } catch (e: any) {
    message.error(e?.response?.data?.detail || '微信登录未开启')
    wechatBinding.value = false
  }
}

function handleUnbindWechat() {
  unbindPassword.value = ''
  unbindOpen.value = true
}

async function confirmUnbind() {
  if (!unbindPassword.value) {
    message.error('请输入登录密码')
    return
  }
  unbindSaving.value = true
  try {
    await unbindWechat(unbindPassword.value)
    message.success('已解绑')
    unbindOpen.value = false
    await loadBindStatus()
  } catch (e: any) {
    message.error(e?.response?.data?.detail || '解绑失败')
  } finally {
    unbindSaving.value = false
  }
}
</script>

<template>
  <a-card title="个人设置" style="max-width: 640px; margin: 0 auto">
    <a-tabs>
      <a-tab-pane key="profile" tab="基本资料">
        <a-form layout="vertical" @submit.prevent="handleSaveProfile">
          <a-form-item label="用户名">
            <a-input :value="authState.user?.username" disabled />
          </a-form-item>
          <a-form-item label="昵称">
            <a-input v-model:value="profileForm.nickname" placeholder="昵称(选填)" :maxlength="64" />
          </a-form-item>
          <a-form-item label="邮箱">
            <a-input v-model:value="profileForm.email" placeholder="邮箱(选填)" />
          </a-form-item>
          <a-button type="primary" :loading="profileSaving" @click="handleSaveProfile">保存资料</a-button>
        </a-form>
      </a-tab-pane>

      <a-tab-pane key="password" tab="修改密码">
        <a-form layout="vertical" @submit.prevent="handleChangePassword">
          <a-form-item label="原密码" required>
            <a-input-password v-model:value="pwdForm.oldPassword" placeholder="请输入原密码" />
          </a-form-item>
          <a-form-item label="新密码" required>
            <a-input-password v-model:value="pwdForm.newPassword" placeholder="至少 6 位" />
          </a-form-item>
          <a-form-item label="确认新密码" required>
            <a-input-password v-model:value="pwdForm.confirmPassword" placeholder="再次输入新密码" />
          </a-form-item>
          <a-button type="primary" :loading="pwdSaving" @click="handleChangePassword">修改密码</a-button>
        </a-form>
      </a-tab-pane>

      <a-tab-pane key="wechat" tab="微信绑定">
        <div class="bind-row">
          <div>
            <div class="bind-title">{{ wechat.bound ? '已绑定微信' : '未绑定微信' }}</div>
            <div class="bind-desc">
              {{ wechat.bound ? `微信昵称:${wechat.nickname ?? '-'};绑定后可用微信扫码登录。` : '绑定后可使用微信扫码登录。' }}
            </div>
          </div>
          <a-button v-if="!wechat.bound" type="primary" :loading="wechatBinding" @click="handleBindWechat">
            绑定微信
          </a-button>
          <a-button v-else danger @click="handleUnbindWechat">解绑</a-button>
        </div>

        <a-modal
          v-model:open="unbindOpen"
          title="解绑微信"
          ok-text="解绑"
          ok-type="danger"
          cancel-text="取消"
          :confirm-loading="unbindSaving"
          @ok="confirmUnbind"
        >
          <p class="bind-desc">解绑后将无法使用微信扫码登录该账号。请输入当前登录密码确认。</p>
          <a-input-password v-model:value="unbindPassword" placeholder="登录密码" />
        </a-modal>
      </a-tab-pane>
    </a-tabs>
  </a-card>
</template>

<style scoped>
.bind-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
}
.bind-title {
  font-weight: 500;
}
.bind-desc {
  color: #888;
  font-size: 12px;
}
</style>
