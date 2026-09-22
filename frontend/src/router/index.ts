import { createRouter, createWebHashHistory } from 'vue-router'
import PrivateRoute from '../components/PrivateRoute.vue'
import Login from '../views/Login.vue'
import Register from '../views/Register.vue'
import Dashboard from '../views/Dashboard.vue'
import EtfView from '../views/EtfView.vue'
import IndicatorView from '../views/IndicatorView.vue'
import AdminView from '../views/AdminView.vue'
import ProfileView from '../views/ProfileView.vue'
import WechatResultView from '../views/WechatResultView.vue'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/login', name: 'Login', component: Login, meta: { public: true } },
    { path: '/register', name: 'Register', component: Register, meta: { public: true } },
    { path: '/wechat-result', name: 'WechatResult', component: WechatResultView, meta: { public: true } },
    {
      path: '/',
      component: PrivateRoute,
      children: [
        { path: '', name: 'Dashboard', component: Dashboard },
        { path: 'etf', name: 'Etf', component: EtfView },
        { path: 'indicators', name: 'Indicators', component: IndicatorView },
        { path: 'admin', name: 'Admin', component: AdminView },
        { path: 'profile', name: 'Profile', component: ProfileView },
      ],
    },
  ],
})

export default router
