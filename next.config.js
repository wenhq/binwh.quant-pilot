/** @type {import('next').NextConfig} */
const nextConfig = {
  serverExternalPackages: ['@prisma/client', 'better-sqlite3'],
  transpilePackages: ['@opensaas/stack-ui', '@opensaas/stack-core', '@opensaas/stack-auth'],
  // 允许从服务器 IP 跨源访问 dev 资源(HMR 等), 否则 Mac 通过 IP 访问时会话无法建立
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
}
// eslint-disable-next-line no-undef
module.exports = nextConfig
