<script setup lang="ts">
import { computed, ref } from 'vue'
import { authState } from '../stores/auth'

const isAdmin = computed(() => authState.user?.role === 'admin')
const activeTab = ref('users')
</script>

<template>
  <a-result v-if="!isAdmin" status="403" title="无权限" sub-title="该页面仅管理员可访问" />
  <a-card v-else title="用户管理">
    <a-tabs v-model:activeKey="activeTab">
      <a-tab-pane key="users" tab="用户管理">
        <p>用户列表（U6 实现）</p>
      </a-tab-pane>
      <a-tab-pane key="invitations" tab="邀请管理">
        <p>邀请管理（U6 实现）</p>
      </a-tab-pane>
      <a-tab-pane key="settings" tab="注册设置">
        <p>注册设置（U6 实现）</p>
      </a-tab-pane>
    </a-tabs>
  </a-card>
</template>
