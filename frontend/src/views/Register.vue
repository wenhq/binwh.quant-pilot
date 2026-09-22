<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { message } from 'ant-design-vue'
import { getRegistrationStatus, register } from '../api/auth'

const router = useRouter()
const route = useRoute()
const loading = ref(false)
const formData = ref({ username: '', password: '', confirmPassword: '' })

// 邀请链接进入(/#/register?invite=TOKEN):随注册提交,开关关闭时凭此仍可注册
const inviteToken = typeof route.query.invite === 'string' ? route.query.invite : null
// null=查询中;false=已关闭(且无邀请)→ 页面禁填并提示
const registrationClosed = ref<boolean | null>(null)

onMounted(async () => {
  if (inviteToken) return // 邀请注册不受开关限制,无需探测
  try {
    registrationClosed.value = !(await getRegistrationStatus()).registration_open
  } catch {
    registrationClosed.value = false // 探测失败不拦截,由后端 403 兜底
  }
})

async function handleRegister() {
  if (!formData.value.username || !formData.value.password) {
    message.error('请填写用户名和密码')
    return
  }
  if (formData.value.password !== formData.value.confirmPassword) {
    message.error('两次密码不一致')
    return
  }
  loading.value = true
  try {
    await register(formData.value.username, formData.value.password, inviteToken)
    message.success('注册成功，请登录')
    router.push('/login')
  } catch (e: any) {
    message.error(e?.response?.data?.detail || '注册失败')
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="register-page">
    <a-card title="QuantPilot 注册" style="width: 400px; margin: 0 auto">
      <a-alert
        v-if="registrationClosed && !inviteToken"
        type="warning"
        show-icon
        message="注册已关闭"
        description="当前未开放注册，请通过邀请链接注册，或联系管理员。"
        style="margin-bottom: 16px"
      />
      <a-alert
        v-if="inviteToken"
        type="success"
        show-icon
        message="邀请注册"
        description="你通过邀请链接注册，注册成功后即可登录。"
        style="margin-bottom: 16px"
      />
      <a-form layout="vertical" @submit.prevent="handleRegister">
        <a-form-item label="用户名" name="username" required>
          <a-input v-model:value="formData.username" placeholder="请输入用户名" size="large" />
        </a-form-item>
        <a-form-item label="密码" name="password" required>
          <a-input-password v-model:value="formData.password" placeholder="请输入密码" size="large" />
        </a-form-item>
        <a-form-item label="确认密码" name="confirmPassword" required>
          <a-input-password v-model:value="formData.confirmPassword" placeholder="请再次输入密码" size="large" />
        </a-form-item>
        <a-form-item>
          <a-button type="primary" html-type="submit" :loading="loading" block size="large">注册</a-button>
        </a-form-item>
        <div class="login-link">
          已有账号？<RouterLink to="/login">立即登录</RouterLink>
        </div>
      </a-form>
    </a-card>
  </div>
</template>

<style scoped>
.register-page {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 100vh;
  background: #f0f2f5;
}
.login-link {
  text-align: center;
  color: #666;
}
</style>
