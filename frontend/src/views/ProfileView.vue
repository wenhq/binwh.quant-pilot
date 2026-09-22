<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { message } from 'ant-design-vue'
import { authState, setUser } from '../stores/auth'
import { changePassword, getMe, updateProfile } from '../api/auth'

const profileSaving = ref(false)
const profileForm = reactive({ email: '', nickname: '' })

const pwdForm = reactive({ oldPassword: '', newPassword: '', confirmPassword: '' })
const pwdSaving = ref(false)

function detailOf(e: any, fallback: string): string {
  return e?.response?.data?.detail || fallback
}

async function refreshSelf() {
  setUser(await getMe())
  profileForm.email = authState.user?.email ?? ''
  profileForm.nickname = authState.user?.nickname ?? ''
}

onMounted(async () => {
  await refreshSelf()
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
    message.error(detailOf(e, '保存失败'))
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
    message.error(detailOf(e, '修改失败'))
  } finally {
    pwdSaving.value = false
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
    </a-tabs>
  </a-card>
</template>
