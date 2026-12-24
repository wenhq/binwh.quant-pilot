import { config, list } from '@opensaas/stack-core'
import { checkbox, integer, relationship, select, text, timestamp } from '@opensaas/stack-core/fields'
import { authPlugin } from '@opensaas/stack-auth'
import { customSession } from 'better-auth/plugins'
import type { AccessControl } from '@opensaas/stack-core'
import { PrismaMariaDb } from '@prisma/adapter-mariadb'
import { legacyPrismaModels } from './prisma/legacy-models.ts'
import { prisma } from './lib/prisma.ts'
import { writeApiLog } from './lib/logger.ts'
import { getLogRetentionDays, purgeExpiredLogs } from './lib/settings.ts'

/**
 * Access control helpers
 */

const isSignedIn = ({ session }: Parameters<AccessControl>[0]): boolean => {
  return !!session
}

// role 通过 authPlugin 的 sessionFields 投影进 session
const isAdmin = ({ session }: Parameters<AccessControl>[0]): boolean => {
  return session?.role === 'admin'
}

export { isAdmin, isSignedIn }

/**
 * better-auth hooks.after (AuthMiddleware) 运行时实际收到的中间件上下文。
 * better-call 的 MiddlewareInputContext 类型声明比运行时对象窄 (缺 path/context),
 * 这里按真实形状声明为可选字段, 以 unknown 收窄取值 (不用 any/强转)。
 */
interface AuthHookContext {
  path?: unknown
  body?: unknown
  request?: Request
  context?: { returned?: unknown }
}

/**
 * 从 better-auth 钩子上下文的 body 里安全取 email。
 * hooks.after 的中间件上下文里 body 类型宽松, 用 unknown 收窄取值 (不用 any/强转)。
 */
function readEmail(body: unknown): string | null {
  if (typeof body === 'object' && body !== null && 'email' in body) {
    const v = body.email
    return typeof v === 'string' && v.includes('@') ? v : null
  }
  return null
}

/**
 * OpenSaas Configuration with Better-Auth
 *
 * 架构：本配置只管理 auth 相关的 list（User/Session/Account/Verification）。
 * 行情数据沿用 stockdb 现有表，由 prisma/legacy-models.ts 精确映射，
 * 经 db.extendPrismaSchema 追加进生成的 Prisma schema — 应用代码用生成的
 * PrismaClient 查询（lib/prisma.ts），访问控制在服务端代码里校验 session。
 */
export default config({
  output: {
    buildTarget: 'node',
  },

  db: {
    provider: 'mysql',
    prismaClientConstructor: (PrismaClient) => {
      const adapter = new PrismaMariaDb(process.env.DATABASE_URL || 'mysql://root@localhost:3306/stockdb')
      return new PrismaClient({ adapter })
    },
    // 把现有表的 legacy 模型追加进生成的 Prisma schema（见文件头注释）
    extendPrismaSchema: (schema) => schema + '\n' + legacyPrismaModels,
  },

  plugins: [
    authPlugin({
      emailAndPassword: {
        enabled: true,
        minPasswordLength: 8,
        requireConfirmation: true,
      },

      passwordReset: {
        enabled: true,
      },

      sessionFields: ['userId', 'email', 'name', 'role'],

      // better-auth 的 session.user 只含标准列; role/nickname/isActive 是本应用加在
      // User list 上的扩展字段, 需经 customSession 从库里补进 session,
      // 否则 sessionFields: ['role'] 解析不到, isAdmin 等访问规则会永远失效。
      betterAuthPlugins: [
        customSession(async ({ user }) => {
          const row = await prisma.user.findUnique({
            where: { id: user.id },
            select: { role: true, nickname: true, isActive: true },
          })
          return {
            user: {
              ...user,
              role: row?.role,
              nickname: row?.nickname,
              isActive: row?.isActive,
            },
          }
        }),
      ],

      rateLimit: {
        enabled: process.env.DISABLE_RATE_LIMITING !== 'true',
      },

      // ===== 审计日志 hooks (写入 lib/logger.ts): 登录/登出/登录失败 =====
      // databaseHooks 覆盖所有产生/销毁 session 的路径 (auth.api 内部调用也生效);
      // hooks.after 在 HTTP 管道层面记登录失败 (只在 /sign-in/email 返回 APIError 时)。
      betterAuthOptions: {
        databaseHooks: {
          session: {
            create: {
              after: async (session) => {
                // sessionFields 已把 email 投影进 session 行; 类型上走索引签名, 需收窄
                const email =
                  typeof session.email === 'string'
                    ? session.email
                    : ((await prisma.user.findUnique({ where: { id: session.userId }, select: { email: true } }))
                        ?.email ?? null)
                await writeApiLog({
                  type: 'login',
                  userId: session.userId,
                  userEmail: email,
                  ip: session.ipAddress ?? null,
                  userAgent: session.userAgent ?? null,
                })
              },
            },
            delete: {
              after: async (session) => {
                await writeApiLog({
                  type: 'logout',
                  userId: session.userId,
                  ip: session.ipAddress ?? null,
                  userAgent: session.userAgent ?? null,
                })
              },
            },
          },
        },
        hooks: {
          // 登录失败: 同 email+ip 在 10 分钟窗口内聚合一条 (count 累加), 防刷库 — 见 lib/logger.ts
          after: async (hookCtx: AuthHookContext) => {
            try {
              if (hookCtx.path === '/sign-in/email') {
                const returned: unknown = hookCtx.context?.returned
                // 失败时 returned 是 APIError (带 statusCode); 成功时是 session 对象 — 只记失败
                if (typeof returned === 'object' && returned !== null && 'statusCode' in returned) {
                  const statusCode = typeof returned.statusCode === 'number' ? returned.statusCode : 500
                  const headers = hookCtx.request?.headers
                  // 无反代时取不到 x-forwarded-for, 用 'unknown' 占位保证聚合仍按 email 生效
                  const ip =
                    headers?.get('x-forwarded-for')?.split(',')[0]?.trim() || headers?.get('x-real-ip') || 'unknown'
                  await writeApiLog({
                    type: 'login_failed',
                    userEmail: readEmail(hookCtx.body),
                    ip,
                    userAgent: headers?.get('user-agent') ?? null,
                    detail: `HTTP ${statusCode}`,
                  })
                }
              }
            } catch (e) {
              // 日志失败不影响认证流程
              console.error('[logger] 记录登录失败日志出错:', e)
            }
            // better-auth 1.7 的 runAfterHooks 会无条件读返回值的 headers
            // (mergeResponseHeaders(result.headers)), 钩子必须返回对象而非 undefined。
            return {}
          },
        },
      },

      extendUserList: {
        fields: {
          // 普通用户不能自己改角色（也不能在注册时自封 admin）
          role: select({
            options: [
              { label: 'Admin', value: 'admin' },
              { label: 'User', value: 'user' },
            ],
            defaultValue: 'user',
            ui: { displayMode: 'segmented-control' },
            access: {
              create: isAdmin,
              update: isAdmin,
            },
          }),
          nickname: text(),
          isActive: checkbox({ defaultValue: true }),
          accounts: relationship({
            ref: 'Account.user',
            many: true,
            ui: {
              itemView: {
                columns: ['providerId', 'accountId'],
                removeAction: 'none',
              },
            },
          }),
          sessions: relationship({
            ref: 'Session.user',
            many: true,
            ui: {
              itemView: {
                columns: ['ipAddress', 'userAgent', 'expiresAt'],
                removeAction: 'none',
              },
            },
          }),
        },
      },

      // 新系统首个注册用户应提升为 admin（scripts/seed-admin.ts），
      // 其余注册默认 user。目录仅登录可见；本人或管理员可改/删。
      access: {
        user: {
          operation: {
            query: isSignedIn,
            update: ({ session, item }) =>
              !!session && (session.userId === item.id || session.role === 'admin'),
            delete: ({ session, item }) =>
              !!session && (session.userId === item.id || session.role === 'admin'),
          },
        },
      },
    }),
  ],

  lists: {
    /**
     * 审计日志 (qp_log): API 调用 / 登录 / 登出 / 登录失败。
     * 写入由 better-auth hooks 与 lib/api-guard.ts 完成 (不经 opensaas create),
     * 管理台只可查看/删除 (不可编辑), 另有「清理过期日志」批量动作 (保留天数见 lib/settings.ts)。
     */
    ApiLog: list({
      fields: {
        type: select({
          options: [
            { label: '接口调用', value: 'api' },
            { label: '登录成功', value: 'login' },
            { label: '登录失败', value: 'login_failed' },
            { label: '登出', value: 'logout' },
          ],
          defaultValue: 'api',
          validation: { isRequired: true },
        }),
        createdAt: timestamp({ defaultValue: { kind: 'now' } }),
        userId: text(),
        userEmail: text(),
        method: text(),
        path: text(),
        status: integer(),
        ip: text(),
        userAgent: text(),
        detail: text(),
        count: integer({ defaultValue: 1 }),
      },
      // 日志只能查/删: create/update 省略 = 访问引擎默认拒绝 (checkAccess 无规则即拒) —
      // 行由系统写入 (better-auth hooks + api-guard), 管理台不可手改/手造, 仅可删除。
      // delete 保持 isAdmin (函数) → 列表保留勾选与批量删除。
      access: { operation: { query: isAdmin, delete: isAdmin } },
      db: {
        map: 'qp_log',
        indexes: [{ fields: ['createdAt'] }, { fields: ['type'] }, { fields: ['userEmail'] }],
      },
      ui: {
        listView: {
          initialColumns: ['type', 'userEmail', 'method', 'path', 'status', 'ip', 'createdAt'],
          initialSort: { field: 'createdAt', direction: 'desc' },
          bulkActions: [
            {
              key: 'purge_expired',
              label: '清理过期日志',
              destructive: true,
              hasAccess: isAdmin,
              // 走 purgeExpiredLogs (raw prisma): context.db 代理没有 deleteMany
              // (见 stack-core populateDbDelegate), 且这是按保留策略的整体清理,
              // 不针对选中行; 入口已由 hasAccess + 服务端 dispatch 复检限定 admin。
              handler: async () => {
                const removed = await purgeExpiredLogs()
                const days = await getLogRetentionDays()
                return { message: `已清理 ${removed} 条过期日志 (保留 ${days} 天)` }
              },
            },
          ],
        },
      },
    }),

    /**
     * 估值参数配置 (valuation_setting): 三层 (global/industry/stock) × 参数键 × 时间版本。
     * 时间版本只有 validFrom 一个字段: 某日期的生效值 = 同组 (scope,scopeKey,paramKey) 内
     * validFrom ≤ 该日期 的最后一行; 当前生效 = 组内最大 validFrom。改参数 = 纯插入新行,
     * 不改旧行、历史全留 (撤销覆盖 = 追加 valueNum 为空的新行)。
     * 读取类参数 (如 rf 无风险利率, 季度粒度) 由 Python 同步脚本直接写入;
     * 判断类参数 (riskMultiplier/g 等) 由管理页手配。解析顺序: stock → industry → global → 内置联动。
     */
    ValuationSetting: list({
      fields: {
        scope: select({
          options: [
            { label: '全局', value: 'global' },
            { label: '行业', value: 'industry' },
            { label: '个股', value: 'stock' },
          ],
          validation: { isRequired: true },
        }),
        scopeKey: text(),
        paramKey: text({ validation: { isRequired: true } }),
        valueNum: text(),
        valueStr: text(),
        // TimestampField 不支持 validation (类型层), 必填由 /admin/valuation-setting 页面表单保证
        validFrom: timestamp(),
        source: select({
          options: [
            { label: '手配', value: 'manual' },
            { label: '物化', value: 'derived' },
          ],
          defaultValue: 'manual',
        }),
        note: text(),
      },
      access: { operation: { query: isAdmin, create: isAdmin, update: isAdmin } },
      db: {
        map: 'valuation_setting',
        indexes: [
          { fields: ['scope', 'scopeKey', 'paramKey', 'validFrom'], unique: true },
        ],
      },
      ui: {
        listView: {
          initialColumns: ['scope', 'scopeKey', 'paramKey', 'valueNum', 'validFrom', 'source'],
          initialSort: { field: 'validFrom', direction: 'desc' },
        },
      },
    }),

    /**
     * 系统配置 (qp_setting): 键值配置, 键唯一。业务代码经 lib/settings.ts 读写
     * (如日志保留天数 log.retention.days、开放注册 registration.open)。
     */
    SystemSetting: list({
      fields: {
        key: text({ validation: { isRequired: true } }),
        value: text({ validation: { isRequired: true } }),
        label: text({ validation: { isRequired: true } }),
        description: text(),
      },
      // 配置只可增/改: delete 省略 = 访问引擎默认拒绝; 且 ListView 的 canDeleteList
      // (undefined) = false → 列表页不渲染勾选框/批量删除 (函数型规则反而会显示)。
      access: { operation: { query: isAdmin, create: isAdmin, update: isAdmin } },
      db: {
        map: 'qp_setting',
        timestamps: true,
        indexes: [{ fields: ['key'], unique: true }],
      },
      ui: {
        listView: {
          initialColumns: ['key', 'label', 'value', 'description'],
          initialSort: { field: 'key', direction: 'asc' },
        },
      },
    }),
  },

  ui: {
    basePath: '/admin',
  },
})
