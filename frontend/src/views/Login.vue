<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { message } from 'ant-design-vue'
import { WechatOutlined } from '@ant-design/icons-vue'
import { login, getWechatLoginUrl } from '../api/auth'

const router = useRouter()
const loading = ref(false)
const formData = ref({ username: '', password: '' })

// 微信登录入口仅在服务端开关+凭据就绪时展示(login-url 403 则隐藏)
const wechatReady = ref(false)
const wechatLoading = ref(false)

onMounted(async () => {
  try {
    await getWechatLoginUrl()
    wechatReady.value = true
  } catch {
    wechatReady.value = false
  }
})

async function handleWechatLogin() {
  // 点击时取 URL:state Cookie TTL 10 分钟,预取缓存的链接放久了会因 state 过期而失败
  wechatLoading.value = true
  try {
    const { url } = await getWechatLoginUrl()
    window.location.href = url
  } catch (e: any) {
    message.error(e?.response?.data?.detail || '微信登录未开启')
    wechatReady.value = false
    wechatLoading.value = false
  }
}

async function handleLogin() {
  if (!formData.value.username || !formData.value.password) {
    message.error('请填写用户名和密码')
    return
  }
  loading.value = true
  try {
    await login(formData.value.username, formData.value.password)
    message.success('登录成功')
    router.push('/')
  } catch (e: any) {
    message.error(e?.response?.data?.detail || '登录失败')
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="login-page">
    <a-card title="QuantPilot 登录" style="width: 400px; margin: 0 auto">
      <a-form layout="vertical" @submit.prevent="handleLogin">
        <a-form-item label="用户名" name="username" required>
          <a-input v-model:value="formData.username" placeholder="请输入用户名" size="large" />
        </a-form-item>
        <a-form-item label="密码" name="password" required>
          <a-input-password v-model:value="formData.password" placeholder="请输入密码" size="large" />
        </a-form-item>
        <a-form-item>
          <a-button type="primary" html-type="submit" :loading="loading" block size="large">登录</a-button>
        </a-form-item>
        <a-divider v-if="wechatReady" plain style="margin: 4px 0 12px">或</a-divider>
        <a-form-item v-if="wechatReady">
          <a-button block size="large" style="background: #07c160; color: #fff" :loading="wechatLoading" @click="handleWechatLogin">
            <WechatOutlined /> 微信扫码登录
          </a-button>
        </a-form-item>
        <div class="register-link">
          还没有账号？<RouterLink to="/register">立即注册</RouterLink>
        </div>
      </a-form>
    </a-card>
  </div>
</template>

<style scoped>
.login-page {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 100vh;
  background: #f0f2f5;
}
.register-link {
  text-align: center;
  color: #666;
}
</style>
