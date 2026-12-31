/** @type {import('next').NextConfig} */
const nextConfig = {
  serverExternalPackages: ['@prisma/client', 'better-sqlite3'],
  transpilePackages: ['@opensaas/stack-ui', '@opensaas/stack-core', '@opensaas/stack-auth'],
  // 允许从本机局域网 IP 跨源访问 dev 资源(HMR 等), 否则其他设备通过 IP 访问时会话无法建立
  // (IP 不入库: 设 QP_DEV_ORIGIN, 多个用逗号分隔)
  allowedDevOrigins: [
    '127.0.0.1',
    'localhost',
    ...(process.env.QP_DEV_ORIGIN ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  ],
}
// eslint-disable-next-line no-undef
module.exports = nextConfig
