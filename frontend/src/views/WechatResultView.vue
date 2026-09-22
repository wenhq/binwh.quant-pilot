<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'

const route = useRoute()
const router = useRouter()

const status = computed(() => (typeof route.query.status === 'string' ? route.query.status : 'error'))

const meta: Record<string, { status: 'success' | 'warning' | 'error'; title: string; desc: string }> = {
  ok: { status: 'success', title: '微信登录成功', desc: '即将进入系统…' },
  created: { status: 'success', title: '微信注册并登录成功', desc: '已为你创建账号，即将进入系统…' },
  closed: { status: 'warning', title: '暂时无法微信登录', desc: '微信登录未开启或注册已关闭，请联系管理员。' },
  conflict: { status: 'error', title: '绑定冲突', desc: '该微信已绑定其他账号。' },
  session_expired: { status: 'warning', title: '登录会话已过期', desc: '从扫码到确认超过了会话有效期，请重新登录后再试。' },
  error: { status: 'error', title: '微信登录失败', desc: '授权失败或链接已过期，请重试。' },
}

const current = computed(() => meta[status.value] ?? meta.error)

onMounted(() => {
  if (status.value === 'ok' || status.value === 'created') {
    setTimeout(() => router.push('/'), 1200)
  }
})
</script>

<template>
  <div class="wechat-result-page">
    <a-result :status="current.status" :title="current.title" :sub-title="current.desc">
      <template #extra>
        <a-button type="primary" @click="router.push('/')">进入系统</a-button>
        <a-button @click="router.push('/login')">返回登录</a-button>
      </template>
    </a-result>
  </div>
</template>

<style scoped>
.wechat-result-page {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 100vh;
  background: #f0f2f5;
}
</style>
