@AGENTS.md

## 补充：OpenSaaS / Prisma 细则

> 本文件只做 AGENTS.md 的补充；规则冲突时以 AGENTS.md 为准。

本项目基于 **OpenSaaS Stack** 与 **Better-auth**（`@opensaas/stack-auth`）。数据分两条面：

- **认证面（OpenSaaS lists）**：`User`/`Session`/`Account`/`Verification`（`authPlugin()`），以及 `qp_log`、`qp_setting` 等，均在 `opensaas.config.ts` 中定义。只能通过生成的 context（`context.db.*`）访问，由其强制执行访问控制。`pnpm generate` 产出 `.opensaas/` 下的 Prisma schema、类型与 context。
- **旧数据面（legacy tables）**：`stocks`、`stock_daily_klines`、`indices`、`etfs`、`funds`、`instruments`、`indicator_values`、`regime_*`、`system_settings`、`import_errors`、`alembic_version` 等既存表，由 **`prisma/legacy-models.ts`** 手写 Prisma 模型 1:1 映射，经 `db.extendPrismaSchema` 注入。它们**不走** OpenSaaS lists/访问控制，只能用 `lib/prisma.ts` 的生成 client 在服务端、过 session 校验后查询。旧的 Python 服务 `D:\project\binwh.quant-pilot\backend` 已归档，仅供查阅，不再修改。

### 细则（原 CLAUDE.md 规则 1–10 合并）

1. **认证表走 context**：`import { getContext } from '@/.opensaas/context'`，再用 `context.db.user...`；直接 Prisma 访问会绕过访问控制。
2. **旧数据走 `lib/prisma.ts`**，且只在服务端、session 校验后（`const context = await getContext(); if (!context.session) ...`）；禁止在客户端组件或未鉴权路由调用。
3. **访问控制用 session 判定**：access 检查收到 `{ session }`，匿名即 `session === null`。
4. **每个 OpenSaaS list 必须有 access control**（`access.operation`），返回 boolean 或 Prisma filter。
5. **拒绝是静默的**：被拒操作返回 `null`（单条）或 `[]`（多条），不抛错；写入前必须判空。
6. **不用 `any`、不做类型强转**，依赖生成类型。
7. **list 名在 config 中用 PascalCase**（`Post`），context 中用 camelCase（`context.db.post`）。
8. **数据库是 MySQL**：适配器为 `@prisma/adapter-mariadb` 的 `PrismaMariaDb`，用 `DATABASE_URL` 连接串（`mysql://user:pass@host:3306/stockdb`）构造；`db.provider = 'mysql'`；不要用 SQLite 适配器。
9. **环境变量**：`BETTER_AUTH_SECRET`（`openssl rand -base64 32`）、`DATABASE_URL` 放 `.env`（示例见 `.env.example`，真实值永不入库）；auth URL 默认 `http://localhost:3000`。
10. **Decimal / BigInt**：旧模型中价格为 Prisma `Decimal`（decimal.js），成交量为 `BigInt`；不在计算层随意转 `number`，在视图层格式化。

**旧表 DDL**：改任何 legacy 模型前先对照 `prisma/legacy/schema.sql`（真源快照，详 `docs/database-design.md`）；`pnpm db:push` 输出里出现 drop / data loss 即视为事故，必须停止并说明。

### 改动循环

- 仅改业务代码：改完跑 `scripts\gate.ps1`（tsc + 守卫）。
- 改了 `opensaas.config.ts`：先 `pnpm generate` 再看类型；确认 `pnpm db:push` 不会动旧表（只应涉及 OpenSaaS 自有表），最后 `pnpm dev` 验证。数据库是生产共享库，`db:push` 前务必核对输出。
- 仅本地 `pnpm dev`，无生产部署。

### 更多帮助

- OpenSaaS Stack Claude Code 插件（可选）：`/plugin marketplace add OpenSaasAU/stack`，`/plugin install opensaas-stack@opensaas-stack-marketplace`。
- 本机 MCP 配置 `.claude/settings.json` 已 gitignore（个人工具配置不入库）；文档：https://stack.opensaas.au/docs/how-to/claude-code
