import { PrismaClient } from '@/.opensaas/prisma-client/client.ts'
import { PrismaMariaDb } from '@prisma/adapter-mariadb'

// 行情/legacy 表专用客户端(与 opensaas context 的实例分离)。
// 仅限服务端代码在完成 session 校验后使用,见 CLAUDE.md「双数据面」。
const globalForPrisma = globalThis as unknown as { prisma?: InstanceType<typeof PrismaClient> }

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    adapter: new PrismaMariaDb(process.env.DATABASE_URL || 'mysql://root@localhost:3306/stockdb'),
  })

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma
