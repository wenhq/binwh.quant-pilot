---
title: "数据库设计文档"
type: docs
date: 2026-11-06
---

# 数据库设计文档

> ## 迁移注记（2026-11-06）
>
> 本文档由旧系统 `D:\project\binwh.quant-pilot`（Python FastAPI + SQLAlchemy/Alembic）的 `docs/database-design.md` 迁移改写而来，描述新系统 `D:\project\binwh.quant-pilot-next`（Next.js + OpenSaaS Stack + better-auth + Prisma）连接**同一个生产库**（阿里云 RDS `stockdb`）的持久层现状。逐条变更：
>
> 1. **技术底座整体替换**（§1.2）：SQLAlchemy/Alembic → Prisma 7（`@prisma/adapter-mariadb`，`db.provider='mysql'`）+ OpenSaaS `generate` + `prisma db push`；包管理 pnpm。
> 2. **旧表删除三张**：`users`、`invitations`、`system_settings` 已 DROP。数据备份：`prisma/legacy/legacy-auth-backup.json`（users/invitations）、`prisma/legacy/system-settings-backup.json`；`registration_open=false` 已迁入 `qp_setting`。
> 3. **新认证四表**（better-auth 管理，opensaas list 映射 + 访问控制）：`user`（标准 better-auth 列 + 应用扩展 `role`/`nickname`/`isActive`）、`session`、`account`、`verification`。旧 `users` 用户已迁入 `user`（§3.1/3.1a/3.1b/3.1c）。
> 4. **新业务两表**（opensaas list 定义，见 `opensaas.config.ts` 的 ApiLog/SystemSetting）：`qp_log` 审计日志（§3.16a）、`qp_setting` 键值配置（§3.16，替代 `system_settings`）。
> 5. **`alembic_version` 表留存**：历史遗留；Prisma 侧以 `AlembicVersion` 模型映射，唯一目的是防止 `db push` 把它当未声明对象删除。Alembic 迁移体系不再使用（§1.4/§6.2）。
> 6. **15 张领域行情表一列/一索引未动**：`stocks`、`stock_daily_klines`、`stock_weekly_klines`、`stock_monthly_klines`、`indices`、`index_daily_klines`、`etfs`、`etf_daily_klines`、`funds`、`fund_daily_klines`、`instruments`、`indicator_values`、`regime_runs`、`regime_states`、`import_errors`。其表结构明细（§3.2–3.14、3.17、3.18）与设计决策（§4.1–4.6）**保留旧文档原文**；新系统经 `prisma/legacy-models.ts` 1:1 映射（`db.extendPrismaSchema` 注入生成 schema），DDL 基准快照为 `prisma/legacy/schema.sql`。撰写时的交叉核对发现原文三处与 DDL 不符，见 §6.3。
> 7. **新增设计决策**：§4.7 双数据面、§4.8 旧表禁改铁律、§4.9 qp_log 防刷聚合与保留、§4.10 `qp_` 前缀命名约定。
> 8. **业务现状**：旧系统的导入管线/指标计算/regime 训练**尚未移植**；行情以只读接口服务（服务端 session 校验后经 `lib/prisma.ts` 查询）。
> 9. 表数 18 → **22**（15 领域 + user/session/account/verification + qp_log/qp_setting + alembic_version）。

## 1. 概述

### 1.1 设计目标

本文档描述 binwh.quant-pilot-next 的持久层设计。数据库层服务于四条核心链路（见 `requirements.md`）：行情数据自动同步（FR-DATA）、技术指标计算与存储（FR-IND）、市场状态识别（FR-REGIME）、用户认证（FR-AUTH）。设计上优先保证三点：

1. **写入幂等**：重复导入、调度重试、断点续传均不产生重复行、不损坏既有数据（FR-DATA-009 / NFR-REL-003），由表级唯一键 + `ON DUPLICATE KEY UPDATE` 实现；
2. **结构贴合数据形态**：四类标的的日线数据结构天然异构（基金无 OHLCV、指数无复权因子），不强行合并成单一宽表；
3. **可追溯**：每次模型训练落 run 记录与逐日状态，每张库表可追溯至需求 ID（NFR-MAINT-001）。

**迁移后现状（2026-11-06）**：上述目标 1/2/3 中涉及领域表的约束在新系统继续成立（表一列未动）。四条链路中，FR-DATA/FR-IND/FR-REGIME 的**写入侧**（导入调度、指标计算、regime 训练）尚未移植，行情以只读接口服务；FR-AUTH 由 better-auth 接管（§3.1 系）；新增审计（qp_log）与运行时配置（qp_setting）两张业务表。

### 1.2 技术底座（迁移后，以运行时为准）

| 项目 | 内容 |
|------|------|
| 数据库 | MySQL，阿里云 RDS 托管实例，库名 `stockdb`（FR-DEPLOY-002；与旧系统同一实例） |
| 应用栈 | Next.js 16.4.5（App Router）+ OpenSaaS Stack 0.41 + better-auth 1.7.16 + pnpm |
| ORM/客户端 | Prisma 7，驱动适配器 `@prisma/adapter-mariadb`（`db.provider = 'mysql'`）；PrismaClient 经 `opensaas.config.ts` 的 `prismaClientConstructor` 用适配器构造，`lib/prisma.ts` 单例导出 |
| schema 生成 | `pnpm generate`（opensaas）：`opensaas.config.ts`（认证四表 + qp_log/qp_setting）经 `db.extendPrismaSchema` 拼接 `prisma/legacy-models.ts`（领域表 1:1 映射）→ 生成 `prisma/schema.prisma` + `.opensaas/`（类型、lists、context） |
| 建表/变更 | `pnpm db:push`（prisma db push，声明式对齐生产库）。**输出必须无 drop / data loss**，否则立即中止（铁律见 4.8） |
| 事务 | Prisma 交互式事务（`$transaction`）由服务层显式使用，无全局 autocommit 假设 |

Prisma 类型 → MySQL 类型映射（下文**新表**列定义表格使用 MySQL 侧类型；**领域表**沿用旧文档的 MySQL 类型，来源为 DDL 快照）：

| Prisma 类型 | MySQL 类型 |
|------|------|
| `String`（无 `@db.*` 标注） | `VARCHAR(191)` |
| `Int` | `INT` |
| `Boolean` | `TINYINT(1)` |
| `DateTime @default(now())` | `DATETIME(3)` |
| `Decimal @db.Decimal(p, s)` | `DECIMAL(p, s)`（legacy 表） |
| `BigInt` | `BIGINT`（legacy 表） |
| `Json` | `JSON`（legacy 表） |
| `DateTime @db.Date` | `DATE`（legacy 表） |

> 新表（user/session/account/verification/qp_log/qp_setting）的列/索引说明以 `opensaas.config.ts` 与生成产物 `prisma/schema.prisma` 为唯一依据；MySQL 侧精确 DDL（如 `DATETIME(3)` 精度、`VARCHAR(191)` 长度、表字符集）按 Prisma mysql provider 默认映射推导，**未逐列 `SHOW CREATE TABLE` 复核**【待定】。

### 1.3 连接串（占位符示例）

```env
# Prisma 侧（adapter-mariadb 直接消费 DATABASE_URL）
DATABASE_URL=mysql://user:pass@host:3306/stockdb
# better-auth 会话密钥（.env，另设）
BETTER_AUTH_SECRET=<openssl rand -base64 32>
```

> 真实主机、账号、口令一律经 `.env` 注入（FR-DEPLOY-003 / NFR-SEC-004），文档与代码仓库中不得出现；认证 URL 默认 `http://localhost:3000`。
>
> **utf8mb4 注意事项（沿旧文档结论，见 4.5）**：2026-09-23 起 `stockdb` 库级默认字符集已是 utf8mb4，存量 16 表（含已删三表）全部为 `utf8mb4_general_ci`。旧系统在 aiomysql 连接串上显式追加的 `?charset=utf8mb4` 是 PyMySQL 方言参数，新栈无此写法——连接层字符集协商由 mariadb 驱动默认处理，`db push` 新建表继承库级 utf8mb4 默认【待定：新表实际字符集未直连复核】。

### 1.4 `alembic_version` 表的处置

- **表仍在库里**：一行一列（`version_num VARCHAR(32)` 主键），记录旧 Alembic 体系的最后版本，纯属历史遗留。
- **Prisma 侧必须映射它**：`prisma/legacy-models.ts` 定义了 `AlembicVersion` 模型（`@@map("alembic_version")`）。原因：`prisma db push` 是声明式对齐——生成 schema 里不存在的表会被视为漂移对象而尝试 DROP；把它映射进来即"声明我们knowing保留"，`db push` 输出保持干净。
- **Alembic 不再使用**：迁移体系整体改为 `opensaas generate` + `prisma db push`（§6.2）；Alembic 迁移脚本随旧项目废弃，表结构（含分区）以 `prisma/legacy/schema.sql` 的 DDL 快照为准。

### 1.5 与需求文档的追溯关系

每张领域表在"表结构明细"中标注追溯的需求 ID，取自 `requirements.md` 的 FR-DATA-xxx / FR-IND-xxx / FR-REGIME-xxx / FR-AUTH-xxx，只列与该表结构直接相关的条目（宁少勿滥）。共追溯 27 个不同的 FR-ID。**迁移说明**：FR-AUTH-xxx 原指向旧 `users`/`invitations`/`system_settings` 的条目，在新系统中由 better-auth 体系与 qp_setting 承接，但新表章节不再逐条挂旧 FR-ID（属迁移后新增能力）；领域表（FR-DATA/FR-IND/FR-REGIME）的追溯关系不变。

---

## 2. 架构

### 2.1 ER 总览

```mermaid
erDiagram
    stocks               ||--o{ stock_daily_klines   : "stock_id (逻辑关联·分区表无外键)"
    stocks               ||--o{ stock_weekly_klines  : "stock_id (ON DELETE CASCADE)"
    stocks               ||--o{ stock_monthly_klines : "stock_id (ON DELETE CASCADE)"
    indices              ||--o{ index_daily_klines   : "index_id (ON DELETE CASCADE)"
    etfs                 ||--o{ etf_daily_klines     : "etf_id (ON DELETE CASCADE)"
    funds                ||--o{ fund_daily_klines    : "fund_id (ON DELETE CASCADE)"
    regime_runs          ||--o{ regime_states        : "run_id (ON DELETE CASCADE)"
    user                 ||--o{ session              : "userId (ON DELETE CASCADE)"
    user                 ||--o{ account              : "userId (ON DELETE CASCADE)"
```

物理外键共以上八组（旧系统为"领域七组 + users→invitations"；迁移后 users→invitations 随两表删除消失，新增认证两组，`stocks → stock_daily_klines` 修正为逻辑关联——该表为 RANGE 分区表，MySQL 分区表不支持外键，DDL 实况见 `prisma/legacy/schema.sql`，原文表述与此不符之处见 §6.3）。其余为**逻辑关联**（无外键约束）：

- `instruments` — 独立全局代码目录，用 `code` 主键与四张元信息表按 code 对应，不持有任何 OHLCV 外键；
- `indicator_values` — 用 `(asset_type, code)` 字符串组合对应元信息表，不设外键（原因见 4.2/设计意图）；
- `import_errors` — 仅记录 `asset_type + code` 字符串，不指向任何表；
- `qp_setting` — 键值表，不引用任何表；
- `qp_log` — `userId`/`userEmail` 为字符串弱引用 `user.id`/`user.email`，**不设外键**（日志需在用户被删后仍留存；且登录失败场景用户可能根本不存在）；
- `verification` — `identifier` 逻辑对应 `user.email`（邮箱验证/找回密码令牌），不设外键；
- `user` — 领域表不引用用户（无租户隔离需求）。

### 2.2 表分组

| 分组 | 表 | 职责 |
|------|----|------|
| 认证（better-auth） | `user` `session` `account` `verification` | 账户/凭据关联/会话/验证令牌；better-auth 全权管理，opensaas list 映射 + 访问控制（§3.1 系） |
| 审计 | `qp_log` | API 调用/登录/登出/登录失败日志，登录失败防刷聚合，按保留天数自动清理（§3.16a） |
| 配置 | `qp_setting` | 运行时键值配置：注册开关、日志保留天数（§3.16） |
| 行情·元信息 | `stocks` `indices` `etfs` `funds` | 四类标的的元信息与代码唯一性锚点 |
| 行情·日线 | `stock_daily_klines` `index_daily_klines` `etf_daily_klines` `fund_daily_klines` | 各类标的的日级时间序列（OHLCV / 净值） |
| 行情·周期线 | `stock_weekly_klines` `stock_monthly_klines` | 个股周/月线（期末因子归一 raw，仅股票；见 3.17/3.18 与 4.3） |
| 行情·注册表 | `instruments` | 跨资产类别的统一代码目录（code → 类型/市场/数据源/分类/跟踪关系） |
| 指标 | `indicator_values` | MACD/RSI/Bollinger/Keltner/ATR 指标宽表，一行 = (资产, 代码, 交易日) |
| 状态 | `regime_runs` `regime_states` | 市场状态识别的训练运行记录与逐日状态序列 |
| 运维 | `import_errors` | 批量导入失败记录，支撑断点续传与导入进度展示 |
| 遗留 | `alembic_version` | 旧 Alembic 版本账，仅留存防 db push 误删（§1.4） |
| 跨项目共享 | `tasks` | 通用后台任务队列（binwh.report-crawler 与本项目共用；§3.19/§4.11）。另有 report-crawler 的 `reports` / `reports_forecast` 两张业务表同库共存（归该项目文档管） |

> **注意**：不存在名为 `assets` 的表；四张日线表的外键分别指向各自的元信息表（`stock_id → stocks.id`、`index_id → indices.id`、`etf_id → etfs.id`、`fund_id → funds.id`），并非指向统一父表。其中 `stock_daily_klines` 因分区表限制实际无外键（见 2.1/6.3）。

---

## 3. 表结构明细

共 **22 张表**：opensaas 管理 6 张（user/session/account/verification/qp_log/qp_setting，camelCase 列名，由 `opensaas generate` + `db push` 创建）+ 领域表 15 张（§3.2–3.14、3.17、3.18，**一列未动**，snake_case 列名）+ 遗留 1 张（alembic_version）。列定义表格格式沿用：**列名 | 类型 | 可空 | 默认 | 说明**。其中"默认"区分数据库默认（`DEFAULT xxx`，DDL 中真实存在）与 ORM 侧默认（Prisma `@default(cuid())`/`@updatedAt` 仅在客户端 insert/update 时生成，DDL 无对应默认值；旧文档的"Python 侧默认"同理）。

> 领域表各节末尾的"外键表文件：`backend/app/models/*.py`"是旧系统 SQLAlchemy 模型的历史标注，旧仓库已删除、不再可查；新系统的结构真源是 `prisma/legacy/schema.sql`（DDL 快照）与 `prisma/legacy-models.ts`（Prisma 映射模型），二者与生产库逐列一致。领域表章节正文保留旧文档原文，其中涉及旧仓库路径的引用一律按本注记理解。

### 3.1 user（better-auth 用户表，替代旧 `users`）

**用途**：注册用户账户。better-auth 标准列 + 本应用扩展列（role/nickname/isActive），由 `authPlugin()` 的 `extendUserList.fields` 声明。个人平台场景，通常个位数行；旧 `users` 表用户已迁入本表（备份 `prisma/legacy/legacy-auth-backup.json`）。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | VARCHAR(191) | 否 | Prisma 侧 cuid | 主键（better-auth 字符串 ID 体系，非自增整数——与旧 `users.id INT` 不同） |
| name | VARCHAR(191) | 否 | — | 显示名 |
| email | VARCHAR(191) | 否 | — | 登录邮箱，`UNIQUE`；邮箱+密码登录（`minPasswordLength: 8`，`requireConfirmation: true`） |
| emailVerified | TINYINT(1) | 否 | false | 邮箱已验证标记 |
| image | VARCHAR(191) | 是 | NULL | 头像 URL |
| role | VARCHAR(191) | 否 | `'user'` | **应用扩展**。`admin` / `user`（select 字段）；create/update 仅 admin（普通用户不能自封/自改角色） |
| nickname | VARCHAR(191) | 是 | NULL | **应用扩展**。昵称 |
| isActive | TINYINT(1) | 否 | true | **应用扩展**。是否启用（checkbox） |
| createdAt | DATETIME(3) | 否 | now() | 创建时间 |
| updatedAt | DATETIME(3) | 否 | now()（@updatedAt） | 更新时间（Prisma 客户端维护） |

- **主键**：`id`；**唯一键**：`email`
- **关联**：被 `session.userId`、`account.userId` 外键引用（CASCADE，见 3.1a/3.1b）；admin UI 中以只读 relationship 展示用户的 sessions/accounts（`removeAction: 'none'`）
- **访问控制**（opensaas list `operation` 规则）：query 需登录（`isSignedIn`）；update/delete 为本人或 admin；`role` 字段级 create/update 仅 admin。拒绝是静默的（单条 null / 列表空）
- **customSession 注入（关键实现细节）**：better-auth 的 `session.user` 只含标准列；`role`/`nickname`/`isActive` 是本表扩展列，必须经 better-auth 的 `customSession` 插件每次从库中补进 session——否则 `sessionFields: ['role']` 解析不到，`isAdmin` 等访问规则永远失效（`opensaas.config.ts` 的 `betterAuthPlugins`）
- **首用户**：新系统首个注册用户应提升为 admin（`scripts/seed-admin.ts`），其余注册默认 `user`；注册是否开放由 `qp_setting.registration.open` 控制（§3.16）

### 3.1a session

**用途**：better-auth 会话表。登录成功一行，登出/过期删除；`databaseHooks` 在 create/delete 后写 qp_log（§3.16a）。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | VARCHAR(191) | 否 | Prisma 侧 cuid | 主键 |
| token | VARCHAR(191) | 否 | — | 会话令牌，`UNIQUE` |
| expiresAt | DATETIME(3) | 否 | — | 过期时间 |
| ipAddress | VARCHAR(191) | 是 | NULL | 创建会话的来源 IP |
| userAgent | VARCHAR(191) | 是 | NULL | 创建会话的 UA |
| userId | VARCHAR(191) | 否 | — | 外键 → `user.id`，`ON DELETE CASCADE` |
| createdAt / updatedAt | DATETIME(3) | 否 | now() | 时间戳 |

- **主键**：`id`；**唯一键**：`token`；**二级索引**：`userId`
- **列名映射**：Prisma `userId @map("userId")`（DDL 列名即 camelCase `userId`）

### 3.1b account

**用途**：better-auth 账号关联表（oauth/credential 账号与 user 的绑定）。本应用当前仅启用邮箱+密码，但表结构为 better-auth 标准全集，未来接 OAuth 无需改表。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | VARCHAR(191) | 否 | Prisma 侧 cuid | 主键 |
| accountId | VARCHAR(191) | 否 | — | provider 侧账号 ID |
| providerId | VARCHAR(191) | 否 | — | provider 标识（如 `credential`） |
| accessToken | VARCHAR(191) | 是 | NULL | 访问令牌 |
| refreshToken | VARCHAR(191) | 是 | NULL | 刷新令牌 |
| accessTokenExpiresAt | DATETIME(3) | 是 | NULL | 访问令牌过期时间 |
| refreshTokenExpiresAt | DATETIME(3) | 是 | NULL | 刷新令牌过期时间 |
| scope | VARCHAR(191) | 是 | NULL | 授权范围 |
| idToken | VARCHAR(191) | 是 | NULL | OIDC id token |
| password | VARCHAR(191) | 是 | NULL | better-auth 标准列（账号额外凭据） |
| userId | VARCHAR(191) | 否 | — | 外键 → `user.id`，`ON DELETE CASCADE` |
| createdAt / updatedAt | DATETIME(3) | 否 | now() | 时间戳 |

- **主键**：`id`；**二级索引**：`userId`

### 3.1c verification

**用途**：better-auth 验证令牌表。支撑邮箱验证（`requireConfirmation: true`）与密码找回（`passwordReset` 已启用）的一次性令牌。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | VARCHAR(191) | 否 | Prisma 侧 cuid | 主键 |
| identifier | VARCHAR(191) | 否 | — | 验证目标标识（邮箱地址），有索引 |
| value | VARCHAR(191) | 否 | — | 令牌值 |
| expiresAt | DATETIME(3) | 否 | — | 过期时间 |
| createdAt / updatedAt | DATETIME(3) | 否 | now() | 时间戳 |

- **主键**：`id`；**二级索引**：`identifier`
- **关联**：无外键；`identifier` 逻辑对应 `user.email`

### 3.2 stocks

**用途**：股票元信息。标的池中沪深300成分股（按总市值降序构建，FR-DATA-006）导入时逐只 upsert。
**追溯**：FR-DATA-001、FR-DATA-005、FR-DATA-006、FR-DATA-011。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | INT AUTO_INCREMENT | 否 | — | 主键，即日线表的 `stock_id` |
| code | VARCHAR(16) | 否 | — | 股票代码（如 `600519`），`UNIQUE` + 索引 |
| name | VARCHAR(64) | 是 | NULL | 股票名称 |
| market | VARCHAR(16) | 是 | NULL | 市场（SH/SZ/BJ，由代码段推断） |

- **主键**：`id`；**唯一键/索引**：`code`（UNIQUE + INDEX）
- **关联**：被 `stock_daily_klines.stock_id` 外键引用，级联删除
- **外键表文件**：`backend/app/models/stock.py`

### 3.3 stock_daily_klines

**用途**：股票日线 OHLCV + 复权因子。
**追溯**：FR-DATA-001、FR-DATA-009（唯一键支撑 upsert 幂等导入）、FR-DATA-011。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| stock_id | INT | 否 | — | 主键之一；外键 → `stocks.id`，`ON DELETE CASCADE` |
| trade_date | DATE | 否 | — | 主键之一；交易日期；**分区键**（按年 RANGE 分区） |
| open | DECIMAL(12,3) | 否 | — | 开盘价（不复权原始价） |
| close | DECIMAL(12,3) | 否 | — | 收盘价（不复权原始价） |
| high | DECIMAL(12,3) | 否 | — | 最高价（不复权原始价） |
| low | DECIMAL(12,3) | 否 | — | 最低价（不复权原始价） |
| volume | BIGINT | 否 | Python 侧 `0` | 成交量（**股**；2026-09-23 全市场初始化后统一为股，此前文档误记"手"） |
| amount | DECIMAL(20,3) | 是 | NULL | 成交额（元） |
| adj_factor | DECIMAL(12,6) | 是 | NULL | 累计复权因子（后复权=价×factor，前复权=价×factor/latest）；复权价的存储策略见 4.3 |
| pre_close | DECIMAL(12,3) | 是 | NULL | 交易所口径昨收（除权日为**除权参考价**，不可由 OHLC 推导，故落库）；2026-09-23 新增 |
| status | VARCHAR(16) | 是 | NULL | 当日事件标记：`trade` / `suspend` / `XD` / `XR` / `DR` / `N`（上市首日）；停牌行照常入库（close=preclose、volume=0）；2026-09-23 新增 |

- **主键**：`(stock_id, trade_date)`（业务键直做主键）——2026-09-23 分区改造时移除自增代理键 `id`（全仓库无代码引用；MySQL 分区表要求所有唯一键包含分区键，业务键本就唯一，无需代理键）
- **分区**：按年 RANGE（`p_early` 1990 开市前守卫 + `p1990`~`p2099` 按年全量预建 + `p_max` 2099 后守卫，存量与未来年份逐年落位、越界脏数据兜底而非报错），迁移 `f309eff12ca0`；当前查询全走 PK 索引点查，分区为未来分钟线/亿级数据预留（取舍记录见迁移 docstring）
- **二级索引**：`ix_trade_date`——分区表不支持全局二级索引，该局部索引配合分区裁剪支撑全市场截面查询（选股器/市场状态特征：`WHERE trade_date` 无 `stock_id` 时避免分区全扫）
- **关联**：`stock_id → stocks.id`（CASCADE）
- **外键表文件**：`backend/app/models/kline.py`

### 3.4 indices

**用途**：指数元信息，含核心宽基指数、港股指数，以及国债收益率/汇率等宏观代理（当作伪指数入库，如 `US10Y`、`USDCNY`）。
**追溯**：FR-DATA-001、FR-DATA-005。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | INT AUTO_INCREMENT | 否 | — | 主键 |
| code | VARCHAR(32) | 否 | — | 指数代码（如 `000300`、`HSI`、`US10Y`），`UNIQUE` + 索引；长度 32 以容纳 `HSTECH` 等字符代码 |
| name | VARCHAR(64) | 是 | NULL | 指数名称 |
| market | VARCHAR(16) | 是 | NULL | 市场（SH/SZ/HK/CN/US/FX） |

- **主键**：`id`；**唯一键/索引**：`code`（UNIQUE + INDEX）
- **关联**：被 `index_daily_klines.index_id` 外键引用（CASCADE）
- **外键表文件**：`backend/app/models/index.py`

### 3.5 index_daily_klines

**用途**：指数日线 OHLCV。指数无需复权，**无 `adj_factor` 列**。
**追溯**：FR-DATA-001、FR-DATA-009、FR-DATA-011。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | INT AUTO_INCREMENT | 否 | — | 主键 |
| index_id | INT | 否 | — | 外键 → `indices.id`，`ON DELETE CASCADE`，有索引 |
| trade_date | DATE | 否 | — | 交易日期 |
| open | DECIMAL(12,3) | 否 | — | 开盘价（宏观代理类为点位/收益率值） |
| close | DECIMAL(12,3) | 否 | — | 收盘价 |
| high | DECIMAL(12,3) | 否 | — | 最高价 |
| low | DECIMAL(12,3) | 否 | — | 最低价 |
| volume | BIGINT | 否 | Python 侧 `0` | 成交量 |
| amount | DECIMAL(20,3) | 是 | NULL | 成交额 |

- **主键**：`id`
- **唯一键**：`uq_index_date (index_id, trade_date)`
- **二级索引**：`index_id`
- **关联**：`index_id → indices.id`（CASCADE）
- **外键表文件**：`backend/app/models/index.py`

### 3.6 etfs

**用途**：ETF 元信息（核心宽基 ETF + 行业/主题 ETF）。
**追溯**：FR-DATA-001、FR-DATA-005、FR-DATA-012（`tracks` 支撑 ETF 列表的"跟踪指数"展示）。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | INT AUTO_INCREMENT | 否 | — | 主键 |
| code | VARCHAR(16) | 否 | — | ETF 代码（如 `510300`），`UNIQUE` + 索引 |
| name | VARCHAR(64) | 是 | NULL | ETF 名称 |
| tracks | VARCHAR(128) | 是 | NULL | 跟踪标的（指数代码或描述，如 `000300`、`HSTECH`） |

- **主键**：`id`；**唯一键/索引**：`code`（UNIQUE + INDEX）
- **关联**：被 `etf_daily_klines.etf_id` 外键引用（CASCADE）
- **外键表文件**：`backend/app/models/etf.py`

### 3.7 etf_daily_klines

**用途**：ETF 日线 OHLCV + 复权因子。ETF 是标的池主要品种。
**追溯**：FR-DATA-001、FR-DATA-009、FR-DATA-011、FR-DATA-012（最新价/涨跌幅由最近两日 `close` 计算）。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | INT AUTO_INCREMENT | 否 | — | 主键 |
| etf_id | INT | 否 | — | 外键 → `etfs.id`，`ON DELETE CASCADE`，有索引 |
| trade_date | DATE | 否 | — | 交易日期 |
| open | DECIMAL(14,6) | 否 | — | 开盘价（6 位小数，见 5.3 精度表） |
| close | DECIMAL(14,6) | 否 | — | 收盘价 |
| high | DECIMAL(14,6) | 否 | — | 最高价 |
| low | DECIMAL(14,6) | 否 | — | 最低价 |
| volume | BIGINT | 否 | Python 侧 `0` | 成交量 |
| amount | DECIMAL(22,6) | 是 | NULL | 成交额 |
| adj_factor | DECIMAL(14,6) | 是 | NULL | 复权因子 |

- **主键**：`id`
- **唯一键**：`uq_etf_date (etf_id, trade_date)`
- **二级索引**：`etf_id`
- **关联**：`etf_id → etfs.id`（CASCADE）
- **外键表文件**：`backend/app/models/etf.py`

### 3.8 funds

**用途**：公募基金元信息。净值型品种，不参与指标计算与状态识别特征。
**追溯**：FR-DATA-001（四类标的之一）。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | INT AUTO_INCREMENT | 否 | — | 主键 |
| code | VARCHAR(16) | 否 | — | 基金代码，`UNIQUE` + 索引 |
| name | VARCHAR(64) | 是 | NULL | 基金名称 |
| fund_type | VARCHAR(32) | 是 | NULL | 类型（股票型/混合型/债券型…） |

- **主键**：`id`；**唯一键/索引**：`code`（UNIQUE + INDEX）
- **关联**：被 `fund_daily_klines.fund_id` 外键引用（CASCADE）
- **外键表文件**：`backend/app/models/fund.py`

### 3.9 fund_daily_klines

**用途**：基金净值历史。**无 OHLCV**，仅单位净值与累计净值。
**追溯**：FR-DATA-001、FR-DATA-009。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | INT AUTO_INCREMENT | 否 | — | 主键 |
| fund_id | INT | 否 | — | 外键 → `funds.id`，`ON DELETE CASCADE`，有索引 |
| trade_date | DATE | 否 | — | 净值日期 |
| unit_nav | DECIMAL(12,4) | 是 | NULL | 单位净值 |
| acc_nav | DECIMAL(12,4) | 是 | NULL | 累计净值 |

- **主键**：`id`
- **唯一键**：`uq_fund_date (fund_id, trade_date)`
- **二级索引**：`fund_id`
- **关联**：`fund_id → funds.id`（CASCADE）
- **外键表文件**：`backend/app/models/fund.py`

### 3.10 instruments

**用途**：跨资产类别的统一代码目录（universe 构建时导入前 upsert 写入，`backend/app/services/data/importer.py` 的 `_upsert_instrument`）。回答"给定 code：是什么、走哪个源、属于什么类、跟踪谁"。
**追溯**：FR-DATA-005（预定义标的池的持久化形态）、FR-DATA-012（跟踪指数）。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| code | VARCHAR(32) | 否 | — | **主键**（非自增），全局唯一，跨 index/etf/stock/fund 不复用 |
| name | VARCHAR(64) | 是 | NULL | 标的名称 |
| asset_type | VARCHAR(16) | 否 | — | 类型：`index`/`etf`/`stock`/`fund`，有索引 |
| market | VARCHAR(16) | 是 | NULL | 市场：SH/SZ/BJ/HK/US/CN/FX |
| category | VARCHAR(32) | 是 | NULL | 分类：宽基/科技/消费/国债/汇率… |
| data_source | VARCHAR(64) | 是 | NULL | 取数源/接口描述；优先 universe 配置，无则回填实际命中源 |
| tracks_index | VARCHAR(32) | 是 | NULL | ETF 跟踪的指数 code |
| note | VARCHAR(128) | 是 | NULL | 备注 |

- **主键**：`code`（业务主键，String，非自增）
- **唯一键/索引**：`asset_type`（普通索引，按类型筛选）
- **关联**：无外键；`tracks_index` 与 `indices.code`、`code` 与四张元信息表的 `code` 均为逻辑对应
- **外键表文件**：`backend/app/models/instrument.py`

### 3.11 indicator_values

**用途**：技术指标宽表，一行汇聚 (asset_type, code, adjust_mode, trade_date) 下全部指标。导入完成后按标的**全量重算并整体替换**（先删该标的该模式的全部行再插，`scheduler.py` 的 `_recalc_indicators`，对应 FR-IND-007 / AC-06）。
**追溯**：FR-IND-001/002/003/004/005（五类指标持久化）、FR-IND-006（复权因子在读取期使用，见 4.3/4.7）、FR-IND-007（整体更新）、FR-IND-008（按标的查询）。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | INT AUTO_INCREMENT | 否 | — | 主键 |
| asset_type | VARCHAR(8) | 否 | — | 资产类型：`stock`/`index`/`etf`（fund 不算指标），有索引 |
| code | VARCHAR(32) | 否 | — | 标的代码（字符串，非外键，见 4.2），有索引 |
| adjust_mode | VARCHAR(8) | 否 | — | 计算所用复权口径：`forward`/`none`（ETF=forward、指数=none）。**2026-09-22 增补**：此前无此列，指标与请求复权口径脱钩的缺陷见 4.7 |
| trade_date | DATE | 否 | — | 交易日期，有索引 |
| macd_dif | DECIMAL(14,6) | 是 | NULL | MACD DIF |
| macd_dea | DECIMAL(14,6) | 是 | NULL | MACD DEA |
| macd_hist | DECIMAL(14,6) | 是 | NULL | MACD 柱 |
| rsi | DECIMAL(8,4) | 是 | NULL | RSI（0–100，4 位小数足够） |
| boll_upper | DECIMAL(14,6) | 是 | NULL | Bollinger 上轨 |
| boll_mid | DECIMAL(14,6) | 是 | NULL | Bollinger 中轨 |
| boll_lower | DECIMAL(14,6) | 是 | NULL | Bollinger 下轨 |
| keltner_upper | DECIMAL(14,6) | 是 | NULL | Keltner 上轨 |
| keltner_mid | DECIMAL(14,6) | 是 | NULL | Keltner 中轨 |
| keltner_lower | DECIMAL(14,6) | 是 | NULL | Keltner 下轨 |
| atr | DECIMAL(14,6) | 是 | NULL | ATR(14) |

- **主键**：`id`
- **唯一键**：`uq_indicator_asset_date (asset_type, code, adjust_mode, trade_date)` —— 防重复写入的兜底约束（当前写入路径为整体替换，此约束保证任何路径下不出现重复行）
- **二级索引**：`asset_type`、`code`、`trade_date` 各自独立索引
- **关联**：无外键，`(asset_type, code)` 逻辑对应元信息表
- **外键表文件**：`backend/app/models/indicator.py`

### 3.12 regime_runs

**用途**：一次"特征工程 → PCA → HMM → LogisticRegression"训练的快照元数据（按市场 A/HK 独立建模）。由 `backend/app/services/market_regime/persist.py` 的 `save_run` 写入。
**追溯**：FR-REGIME-001（按市场独立建模 → `market` 列）、FR-REGIME-002（管线算法 → `algorithm`/`classifier` 列）、FR-REGIME-003（超参 → `params` 列）、FR-REGIME-004（运行记录落库）。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | INT AUTO_INCREMENT | 否 | — | 主键，即 `regime_states.run_id` |
| market | VARCHAR(16) | 否 | — | 市场：`A` / `HK` |
| algorithm | VARCHAR(32) | 是 | NULL | 聚类算法：`hmm` / `gmm` / `kmeans` |
| classifier | VARCHAR(32) | 是 | NULL | 状态分类器：`logistic` 等 |
| params | JSON | 是 | NULL | 训练超参快照（HMM 状态数、PCA 方差比例、随机种子等） |
| metrics | JSON | 是 | NULL | 评估指标（KS / ROC-AUC / 轮廓系数） |
| trained_at | DATETIME | 否 | `CURRENT_TIMESTAMP` | 训练时间，`server_default=func.now()` |

- **主键**：`id`
- **索引**：无除主键外的二级索引；按市场过滤 run 时由全表扫描承担（run 量级极小，见第 5 节）
- **关联**：被 `regime_states.run_id` 外键引用，级联删除——删除 run 即删除其全部状态序列
- **外键表文件**：`backend/app/models/market_regime.py`

### 3.13 regime_states

**用途**：某次训练 run 下每个交易日的状态标签、概率与特征快照。由 `save_states` **先删后插覆盖式**写入（保证同 run 重跑幂等）。
**追溯**：FR-REGIME-004（逐日状态持久化）、FR-REGIME-005（按市场查询逐日状态序列）、FR-REGIME-007（训练模块可选加载——状态查询直接读本表，hmmlearn 缺失时仍可服务）。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | INT AUTO_INCREMENT | 否 | — | 主键 |
| run_id | INT | 否 | — | 外键 → `regime_runs.id`，`ON DELETE CASCADE`，有索引 |
| trade_date | DATE | 否 | — | 交易日期 |
| state_label | INT | 否 | — | 状态标签（0=平静 / 1=动荡，默认 3 状态聚类下可扩展更多标签） |
| state_prob | FLOAT | 是 | NULL | 进入动荡期概率 |
| features_snapshot | JSON | 是 | NULL | 当日特征/主成分快照（numpy 类型经序列化转原生 JSON） |

- **主键**：`id`
- **唯一键**：`uq_run_date (run_id, trade_date)` —— 同一 run 内日期不重复
- **二级索引**：`run_id`（外键索引，取某 run 全序列的主路径）
- **关联**：`run_id → regime_runs.id`（CASCADE）
- **外键表文件**：`backend/app/models/market_regime.py`

> 模型类 docstring 中"Schema 预留，本数据层计划不写入"的注释已过时：`persist.py` 的 `save_run`/`save_states` 已在训练管线中实际写入这两张表。以代码现状为准。

### 3.14 import_errors

**用途**：批量导入失败记录（断点续传）。失败标的入此表；重试端点取 `retried_at IS NULL` 的记录重跑，**成功后**回写 `retried_at`。
**追溯**：FR-DATA-007（失败记录 + 按失败记录重试）、FR-DATA-014（导入进度查询展示完成/失败情况）。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | INT AUTO_INCREMENT | 否 | — | 主键 |
| asset_type | VARCHAR(16) | 否 | — | 资产类型：`stock`/`index`/`etf`/`fund`，有索引 |
| code | VARCHAR(32) | 否 | — | 标的代码，有索引 |
| source | VARCHAR(16) | 是 | NULL | 数据源：`akshare` / `guosen` 等 |
| error_msg | VARCHAR(512) | 是 | NULL | 错误摘要（可读原因，AC-12） |
| created_at | DATETIME | 否 | `CURRENT_TIMESTAMP` | 失败发生时间，`server_default=func.now()` |
| retried_at | DATETIME | 是 | NULL | 最近一次重试**成功**的时间；**NULL 即待重试**，兼具状态与时间戳双重语义 |

- **主键**：`id`
- **二级索引**：`asset_type`、`code`（待重试查询按这两维过滤）
- **关联**：无外键（失败发生时目标行可能尚不存在）
- **外键表文件**：`backend/app/models/import_log.py`

**重试语义（2026-09-22 修正）**：`retried_at` 只在重试导入**成功**时回写；重试仍失败则保持 NULL（并更新 `error_msg`），记录回到待重试池。同一 `(asset_type, code)` 若已存在 `retried_at IS NULL` 的待重试记录，新失败**不再插新行**，而是更新既有行的 `error_msg`（去重，防止反复失败堆积多行）。`retried_at` 的"已处理/待处理"语义由此保持单调：非 NULL ⇒ 该标的当前数据正常。

### 3.15 invitations —— 已删除（2026-11-06）

邀请注册链接表（token 哈希、创建人/兑换人外键等）。随认证体系迁移**整表 DROP**：用户管理改由 better-auth 负责，邀请注册机制未迁入（注册控制改由 `qp_setting.registration.open` 承担）。数据备份：`prisma/legacy/legacy-auth-backup.json`（与旧 `users` 一并备份）。

### 3.16 qp_setting（系统配置，替代旧 `system_settings`）

**用途**：运行时键值配置，键唯一（opensaas `SystemSetting` list，`db.map: 'qp_setting'`）。业务代码经 `lib/settings.ts` 读写（如日志保留天数 `log.retention.days`、开放注册 `registration.open`）；管理台"系统配置"页增改。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | VARCHAR(191) | 否 | Prisma 侧 cuid | 主键（代理键） |
| key | VARCHAR(191) | 否 | — | 配置键，`UNIQUE`（唯一索引）；点分层次命名（`registration.open`、`log.retention.days`） |
| value | VARCHAR(191) | 否 | — | 配置值（字符串，如 `"false"`、`"5"`） |
| label | VARCHAR(191) | 否 | — | 管理台展示名（如"日志保留天数"） |
| description | VARCHAR(191) | 是 | NULL | 管理台说明文字 |
| createdAt | DATETIME(3) | 否 | now() | 创建时间（`db.timestamps: true`） |
| updatedAt | DATETIME(3) | 否 | now()（@updatedAt） | 更新时间 |

- **主键**：`id`；**唯一键**：`key`
- **访问控制**：query/create/update 仅 admin；**delete 未定义 = 访问引擎默认拒绝**（配置只增改不删），且列表页不渲染删除勾选/批量删除
- **种子数据（2026-11-06 已入库）**：

| key | value | 语义 |
|-----|-------|------|
| `registration.open` | `false` | 是否开放注册（迁移自旧 `system_settings.registration_open`；关闭） |
| `log.retention.days` | `5` | qp_log 保留天数（默认 5，见 3.16a/4.9） |

- **与旧 `system_settings` 的差异**：主键由业务键 `setting_key` 改为 `id` 代理键 + `key` 唯一索引；新增 `label`/`description` 管理台展示列与时间戳；值列长度 16 → 191；键命名从下划线（`registration_open`）改为点分层次（`registration.open`）。旧表数据备份于 `prisma/legacy/system-settings-backup.json`。

### 3.16a qp_log（审计日志，新增）

**用途**：API 调用与认证事件审计日志（opensaas `ApiLog` list，`db.map: 'qp_log'`）。**写入不经 opensaas create**——全部走 raw prisma（`lib/logger.ts` 的 `writeApiLog`，故意绕过访问控制：普通用户乃至匿名请求的 API 调用也需要记日志）；管理台只可查看/删除，另有"清理过期日志"批量动作。写失败只打日志，**不影响业务流程**。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | VARCHAR(191) | 否 | Prisma 侧 cuid | 主键 |
| type | VARCHAR(191) | 否 | `'api'` | 日志类型（select），四种取值见下表 |
| createdAt | DATETIME(3) | 否 | now() | 事件时间（登录失败聚合时会刷新，见 count 语义） |
| userId | VARCHAR(191) | 是 | NULL | 相关用户 id（字符串弱引用 `user.id`，无外键） |
| userEmail | VARCHAR(191) | 是 | NULL | 相关用户邮箱（登录失败时可能为攻击者猜测的任意邮箱），有索引 |
| method | VARCHAR(191) | 是 | NULL | HTTP 方法（api 型） |
| path | VARCHAR(191) | 是 | NULL | 请求路径（api 型） |
| status | INT | 是 | NULL | HTTP 状态码（api 型 / login_failed 的 detail 亦记） |
| ip | VARCHAR(191) | 是 | NULL | 来源 IP；无反代时取不到则记 `'unknown'` 占位 |
| userAgent | VARCHAR(191) | 是 | NULL | User-Agent |
| detail | VARCHAR(191) | 是 | NULL | 详情（如登录失败原因 `HTTP 401`） |
| count | INT | 是 | 1 | 聚合计数：同 email+ip 10 分钟窗口内重复登录失败累加，见下 |

- **主键**：`id`；**二级索引**：`createdAt`、`type`、`userEmail`（各单列非唯一索引，支撑时间排序/类型筛选/按邮箱排查）
- **四种 type 语义与写入路径**：

| type | 语义 | 写入方 |
|------|------|--------|
| `api` | 接口调用（受 `lib/api-guard.ts` 守卫的行情等 API 请求） | api-guard 中间件 → `writeApiLog` |
| `login` | 登录成功（每次 session 创建） | better-auth `databaseHooks.session.create.after` |
| `logout` | 登出（session 销毁） | better-auth `databaseHooks.session.delete.after` |
| `login_failed` | 登录失败（仅 `/sign-in/email` 返回 APIError 时；成功路径不记） | better-auth `hooks.after`（HTTP 管道层） |

  databaseHooks 覆盖所有产生/销毁 session 的路径（`auth.api` 内部调用也生效）。取 IP 时优先 `x-forwarded-for` 首段，其次 `x-real-ip`，均无则 `'unknown'`。
- **count 聚合语义（防刷，仅 login_failed）**：`writeApiLog` 对 login_failed 且有 email+ip 时，先查同 `(type, userEmail, ip)` 且 `createdAt ≥ now − 10 分钟` 的既有行——命中则 **count + 1、刷新 createdAt、覆盖 detail**，不插新行；未命中才插新行（count=1）。效果：每个 email+ip 组合每 10 分钟至多 1 行，攻击者高频试错不会刷爆日志表（详见 4.9）。其余三种 type 恒插新行，count 恒为 1。
- **保留策略**：`qp_setting.log.retention.days`（默认 5 天，未配置/非法值回退 5）——删除 `createdAt < now − N 天` 的全部行。两个触发点：① 管理台打开日志页顺带清理（模块级节流，每 1 小时至多跑一次，`app/admin/[[...admin]]/page.tsx`）；② 管理台列表页批量动作"清理过期日志"（admin only，走 `purgeExpiredLogs`，因 context.db 代理无 deleteMany 且为整体清理而非针对选中行，故用 raw prisma）。
- **访问控制**：query/delete 仅 admin；**create/update 省略规则 = 默认拒绝**——行由系统写入，管理台不可手改/手造，仅可查看与删除。

### 3.17 stock_weekly_klines

**用途**：个股周线（2026-09-23 全市场行情初始化新增，由日线聚合物化，见 `backend/scripts/import_stocks_from_parquet.py` + `backend/app/services/data/aggregation.py`）。
**追溯**：FR-DATA-001、FR-DATA-009（唯一键支撑幂等重灌）。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| stock_id | INT | 否 | — | 主键之一；外键 → `stocks.id`，`ON DELETE CASCADE` |
| trade_date | DATE | 否 | — | 主键之一；**周内最后一个有成交的交易日**（非日历周五；跨年周归其周五所在周） |
| open | DECIMAL(12,3) | 否 | — | 周内首个有成交日的开盘价 × 期末因子归一比 |
| close | DECIMAL(12,3) | 否 | — | 周内最后有成交日的收盘价（归一比为 1，即真实未复权价） |
| high | DECIMAL(12,3) | 否 | — | 归一后周最高价 |
| low | DECIMAL(12,3) | 否 | — | 归一后周最低价 |
| volume | BIGINT | 否 | Python 侧 `0` | 周成交量合计（股，不缩放；停牌日剔除） |
| amount | DECIMAL(20,3) | 是 | NULL | 周成交额合计（元，同价格口径缩放） |
| adj_factor | DECIMAL(12,6) | 是 | NULL | 周内最后有成交日的累计复权因子（归一锚点） |

- **主键**：`(stock_id, trade_date)` 业务键（与日线同构，无代理 id；量级小不分区）；**二级索引**：`trade_date`（截面查询）
- **存储口径（重要）**：OHLC/amount 为**期末因子归一 raw**——聚合前组内每行价格先乘 `adj_factor_day / 周末 adj_factor`，使"周线复权 == 日线逐日复权后重采样"严格成立（否则跨除权周的周 open 与 close 不连续）。还原真实未复权价 = 存储值 ÷ 归一比（归一比可由日线 `adj_factor` 重算，信息不丢）。停牌行（volume=0）不参与聚合，整周停牌自然无 bar。读取期复权与日线一致：乘 `adj_factor/latest` 为前复权，乘 `adj_factor` 为后复权（`indicators/adjust.py`）。
- **外键表文件**：`backend/app/models/kline.py`

### 3.18 stock_monthly_klines

**用途**：个股月线。结构与存储口径与 3.17 完全一致（`trade_date` 为月内最后一个有成交的交易日），仅聚合粒度不同（自然月）；主键同为业务键 `(stock_id, trade_date)`。
**追溯**：FR-DATA-001、FR-DATA-009。

列定义同 3.17（列名/类型/可空/默认逐列相同，`trade_date` 语义替换为"月内最后有成交日"）。

- **主键**：`id`；**唯一键**：`uq_stock_date (stock_id, trade_date)`；**二级索引**：`stock_id`
- **外键表文件**：`backend/app/models/kline.py`

### 3.19 tasks —— 通用任务表（跨项目共享，2026-11-08 新增）

**用途**：跨项目的后台任务队列。窄核心（身份/状态/生命周期）+ `task_type` 分发键 + `payload JSON` 装载各 handler 参数。首批消费者：binwh.report-crawler（`task_type='sina_report'`，payload 为 `{"stock_code": "...", "mode": "full|latest"}`）。
**归属**：由 binwh.report-crawler 发起（其 v6，将该项目自建的 `scrape_tasks` 通用化改名而来，非本项目领域表、不受 §4.8 禁改约束），定义与演进规则记录于本文件；使用方只通过 `task_type` 命名空间读写自己的行。
**追溯**：binwh.report-crawler/docs/database.md §2、§5 决策表（v6）。

| 列名 | 类型 | 可空 | 默认 | 说明 |
|------|------|------|------|------|
| id | BIGINT | 否 | auto_increment | 代理主键；认领按 id 先投先跑 |
| task_type | VARCHAR(50) | 否 | — | handler 分发键，各项目自管命名（本项目未来用 `qp_*` 前缀类型名） |
| status | VARCHAR(20) | 否 | `'pending'` | `pending / running / done / failed` |
| payload | JSON | 是 | NULL | handler 自定义参数；MySQL 8 JSON 函数查询（`payload->>'$.key'`） |
| error | TEXT | 是 | NULL | failed 原因摘要（使用方自管截断） |
| created_at | DATETIME | 是 | CURRENT_TIMESTAMP | |
| started_at | DATETIME | 是 | NULL | 认领时间；**各 worker 以它做 stale 回收时钟**（阈值自管） |
| finished_at | DATETIME | 是 | NULL | done/failed 时写入 |

- **主键**：`id`；**二级索引**：`idx_type_status (task_type, status)`（认领主路径）
- **并发约定**：多项目 worker 共存，认领必须 `SELECT ... ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED` + 同事务 UPDATE 置 running（MySQL 8 的 UPDATE 无 SKIP LOCKED 子句，两步完成）
- **铁律衔接**：本表（及 `reports` / `reports_forecast`）**必须映射进 Prisma 生成 schema**，否则 `db push` 按 §4.8 保障 3 视为漂移对象尝试删除——见 §4.11（已于 2026-11-15 补齐）
- **引擎/字符集**：InnoDB / utf8mb4 / utf8mb4_0900_ai_ci（建表方显式声明，与 §4.5 结论一致）

> 【迁移核对注记】本节末尾三行索引/主键描述为旧文档残留，与 DDL 实况不符：`stock_monthly_klines` 实况主键即业务键 `(stock_id, trade_date)`，二级索引为 `ix_stock_monthly_klines_trade_date`，与 3.17 同构（本节首句"主键同为业务键"及 DDL 快照为准，详见 6.3）。


---

## 4. 关键设计决策

### 4.1 行情导入为何用 `ON DUPLICATE KEY UPDATE`（upsert）而非先查后插

批量导入与每日同步（FR-DATA-009 / FR-DATA-010 / NFR-REL-003）都要求幂等。实现选择：

- **先 SELECT 再 INSERT/UPDATE**：每个标的需要一次额外往返，且在并发导入（限并发 2）与调度重试并存时存在竞态窗口，仍可能撞唯一键报错；要彻底防重还得捕获异常重试，代码复杂。
- **整表先删后插**：日线是追加型时序，删除重插会放大 binlog 与锁开销，且失败时破坏既有数据，违反 NFR-REL-003"不损坏既有数据"。
- **`INSERT ... ON DUPLICATE KEY UPDATE`（SQLAlchemy `mysql_insert().on_duplicate_key_update()`）**：单条语句、单次往返、数据库侧原子判定冲突，重复导入时已有行被最新值覆盖，天然满足 AC-03（行数不变、值为最后一次导入值）。

该方案的前提是存在明确的冲突判定键——即每张日线表的命名唯一约束 `uq_*_date`（`stock_id, trade_date` 等）。更新列集合刻意**排除** `(asset_id, trade_date)` 本身，只更新 OHLCV/amount/adj_factor。

两个不使用 ODKU 的例外，各有原因：

- **`indicator_values`、`regime_states` 采用"先删后插"**：二者语义是"整体替换"（FR-IND-007 要求旧行被整体替换；`save_states` 要求同 run 重跑覆盖），不是逐行合并；且测试环境用 SQLite（不支持 MySQL 方言的 `on_duplicate_key_update`），先删后插可跨方言工作，唯一键仅作兜底防重。
- **`instruments` upsert**：MySQL 下用 ODKU（`_upsert_instrument`），SQLite 测试下降级为 select + update/insert——字典行数少（≤ 数百），降级路径的往返开销可忽略。

> 【迁移注记】以上为旧系统导入管线的写入决策；该管线尚未移植到新系统，但表结构（唯一键 `uq_*_date` 等）未动，未来移植时这些前提依旧成立。

### 4.2 四类标的为何各建表，`instruments` 又为何独立存在

**各建表的"为什么"**：四类标的的日线结构真实异构——基金只有净值（无 OHLCV）、指数无复权因子、ETF 价格需要 6 位小数、股票/指数 3 位。若合并为单表 + `asset_type` 列：

- 会出现大量按类型"永远为 NULL"的列（fund 行的 OHLCV、index 行的 adj_factor），表结构失去自解释性；
- 唯一键必须变成 `(asset_type, asset_id, trade_date)` 之类的三列复合键，四类标的的 `id` 还得分段互斥或引入统一资产表，`ON DUPLICATE KEY UPDATE` 的冲突语义随之变绕；
- DECIMAL 精度只能统一取最高（14,6），白白放大存储。

分表后每张表获得精确结构 + 独立命名唯一键，ODKU 幂等导入直接可用。代价是"按 code 跨类型查"需要知道类型——这正是 `instruments` 存在的理由。

**`instruments` 的"为什么"**：它是**代码目录**而非资产父表，不承载 OHLCV 外键。导入流程需要"给定 code → 知道类型/市场/走哪个数据源"的快速映射来分发取数方法；`code` 直接做主键（非自增），因为 code 本身全局唯一且是所有外部交互的自然键（数据源、API、universe 配置都用 code）。它与四张元信息表按 code 逻辑对应（`Instrument.code` 注释明确"跨 index/etf/stock 不复用"），即使元信息表尚未建行，字典也可先写，两边解耦演进。`tracks_index`、`category` 等扩展属性放在字典侧，不侵入各元信息表。

同理，`indicator_values` 用 `(asset_type, code)` 字符串而非外键：指标重算先于元信息存在时不阻塞；指标 API 按 code 直接查、免一次 asset_id 解析 JOIN；代价是失去引用完整性——由 universe/导入流程保证 code 一致性，唯一键兜底防重。

### 4.3 复权模式存储策略：K 线存原始价 + 因子；指标按 `adjust_mode` 分桶落库

K 线表存的是**未复权原始价 + `adj_factor` 复权因子列**；`adjust_mode`（`forward`/`backward`/`none`，默认 `forward`）对 K 线只是**读取期参数**（`routers/indicators.py` 现场调 `adjust()`）。

**指标表是例外（2026-09-22 增补）**：`indicator_values` 预计算的结果与复权口径强耦合——MACD/Boll 等直接作用于价格，因子一变全部历史指标值都变，无法"读取期现场还原"。因此指标表带 `adjust_mode` 列并入唯一键（见 3.11），同一标的可按口径分桶各存一份（当前调度器只写 ETF=forward、指数=none 两桶）。指标 API 读取时按请求 `adjust_mode` 过滤，无匹配桶时回退实时计算。

原因：前复权价不是稳定数据——每次除权除息后，全部历史前复权价都会变化。若落库复权价，每次除权都得重写全表；落因子则只需在读取/计算时按 `adjust_mode` 现场还原任意模式（`indicators.py` 中 `df["adj_factor"].notna()` 时才应用 `adjust()`），一次因子更新即可支撑前复权/后复权/不复权三种视图。指数无分红除权，故无因子列；基金净值本身无需复权。

### 4.4 软删除：无

领域表均无 `is_deleted`/`deleted_at` 之类软删除列，删除均为物理删除（【迁移注记】新增的 user/session/account/verification/qp_log/qp_setting 同样无软删除列）：

- 行情/指标数据可从数据源随时重灌，删除不损失不可再生信息；
- 元信息与日线、run 与 states 均为 CASCADE 级联删除，父子同删不留孤儿（【迁移核对注记】`stock_daily_klines` 实况无外键，删除 stocks 不会级联删其日线，见 6.3）；
- 唯一"删除语义"出现在 `import_errors.retried_at`——用 NULL/非 NULL 表达待处理/已处理，不做物理删除，保留失败历史供排查（见 4.1 的例外说明与 3.14）。

单用户研究场景没有审计/回收站需求，引入软删除只会让所有查询多一个 `WHERE is_deleted=0` 负担。（新系统的审计需求由 qp_log 承担——记录"发生了什么"，而非软删除保留"被删的数据"。）

### 4.5 字符集：**utf8mb4**（2026-09-23 已从 utf8mb3 迁移对齐约定）

**设计意图**：标的名称、分类、错误摘要均为中文，且 `note`/`error_msg` 可能混入数据源返回的特殊字符，理论上 `VARCHAR` 侧应为 utf8mb4（4 字节，完整 BMP+增补平面），避免插入生僻字或 emoji 时报 `Incorrect string value`。

**RDS 实况（2026-09-23 迁移后）**：16 张表已全部转换为 `utf8mb4_general_ci`（与原 utf8mb3_general_ci 同族，比较语义不变），库默认字符集同步调整为 utf8mb4——此后 `create_all` 新表自动继承 utf8mb4。**迁移前**的状态（留档）：16 张表全部 utf8mb3（3 字节 UTF-8，无法表示增补平面字符），成因有二：

1. **ORM 模型未显式声明表级 `mysql_charset`**（`backend/app/models/` 下无任何 charset 声明），新表字符集完全继承 `stockdb` 库级默认值；
2. **`.env` 的连接串未带 `?charset=utf8mb4`**（本文档 1.3 的示例带了，真实 `.env` 当时没有）——**已于 2026-09-23 补齐**，连接层显式协商 utf8mb4。

**隐蔽点**：连接串缺 charset 时 aiomysql/PyMySQL 会按 utf8mb4 与服务器协商，因此连接层与 `create_all` 均不报错；失败只发生在**写入 4 字节字符**时，表现为 `Incorrect string value` 而非连不上库。

**修复方向（两件事需同时做，仅做其一无效）**：
1. 连接串显式补 `?charset=utf8mb4`（`backend/.env`、根目录 `.env.example`、`backend/.env.example`、docker-compose 的环境变量）；
2. 逐表 `ALTER TABLE ... CONVERT TO CHARACTER SET utf8mb4`（存量库无法靠 `create_all` 自动变更，见 6.2 无迁移体系的风险）。

在此修复前，`note`/`error_msg`/股票名称遇到特殊字符仍可能写入失败。数值列（DECIMAL/INT/DATE）不受字符集影响。

> 【迁移注记】上述"修复"于旧系统内已完成（库默认与 16 表均 utf8mb4），留档不改写。新系统：领域表未动、仍为 utf8mb4；新表由 `db push` 创建，继承库级 utf8mb4 默认，实际字符集未逐表复核【待定】。

### 4.6 时区存储约定

- 存量领域表的 `DATETIME` 列（`regime_runs.trained_at`、`import_errors.created_at/retried_at`）为**无时区 naive 值**，由 `server_default=func.now()` 产生，即**数据库服务器时区**（RDS 实例时区，读取方须按同一时区解释）；
- **例外——旧用户管理三表**（`users`/`invitations`/`system_settings`，**已于 2026-11-06 随迁移删除**，本段留档）：时间列由 Python 写入 naive UTC（`datetime.now(UTC)` 去时区），过期比较也用 Python 侧 `now()` 作绑定参数而非 SQL `NOW()`。原因：容器时区（Asia/Shanghai）、Python（UTC）与 RDS 时区三者并存，`expires_at` 若与 SQL `NOW()` 比较会产生数小时漂移；邀请有效期判定必须时钟一致（plan 2026-09-21-001 KTD11）。展示层拿到 ISO 字符串按"原样 UTC 值"解释；
- **新系统时间列**：user/session/account/verification/qp_log/qp_setting 的 `createdAt`/`updatedAt`/`expiresAt` 等均为 Prisma `DateTime`（MySQL `DATETIME(3)`，毫秒精度），由应用侧生成（`@default(now())`/`@updatedAt`/显式 `new Date()`），不依赖 DB 服务器时钟——旧"双时钟漂移"问题在新表不复现；
- 所有 `trade_date` 为 `DATE`，语义是**上海时区的交易日**（A 股日历，调度器按上海时间 15:05 触发同步，FR-DATA-010；周末跳过，节假日由"数据源无数据自然跳过"兜底，不建交易日历表）；
- 数据导入侧（pandas `Timestamp`）统一在写入前转为 `date`，杜绝 datetime 带时区混入 DATE 列。

**已知技术债（2026-09-22 记录，暂不修；随旧表冻结一并冻结）**：上述两套口径并存——`server_default=func.now()` 的列落在 RDS 服务器时区，Python 写入的列落在 naive UTC。`import_errors.retried_at`（Python `datetime.now()` 本地时区）与 `created_at`（DB `CURRENT_TIMESTAMP`）之间也不严格可比。短期缓解：API 层序列化时间字段时统一附加时区说明；根治需统一改为 Python 写 naive UTC 并迁移存量值，涉及存量数据换算，单独立项处理。

---

### 4.7 双数据面：opensaas list（带访问控制）与 legacy 映射模型（服务端自控）

**决策**：新系统的库表分两个数据面，读写路径与安全模型截然不同：

| | 面 1：认证/审计/配置 | 面 2：领域行情数据 |
|---|---|---|
| 表 | user、session、account、verification、qp_log、qp_setting | 15 张领域表 + alembic_version |
| 定义处 | `opensaas.config.ts` 的 authPlugin lists / lists | `prisma/legacy-models.ts`（`db.extendPrismaSchema` 注入） |
| 访问方式 | `context.db.user...`（opensaas 生成 context，camelCase） | `lib/prisma.ts` 导出的生成 PrismaClient |
| 访问控制 | 访问引擎逐操作执行 `access.operation` 规则（isSignedIn/isAdmin），**拒绝是静默的**（单条 null / 列表 []），写入必须判空 | **不走 opensaas 访问控制**；约束在服务端代码：先 `getContext()` 校验 session，无 session 即拒绝，再查库 |
| 允许的调用方 | 服务端（admin UI、server actions、auth 流程） | 仅服务端代码；**绝不**在客户端组件或未认证路由调用 |

**为什么行情不建成 opensaas list**：① opensaas list 按自身字段体系管理表结构，与"旧行情表结构冻结"（4.8）直接冲突；② 行情表需要的不是逐操作 CRUD 门禁，而是"整族表只读 + 结构不可变"的一揽子约束；③ legacy 模型只需读路径，经生成的 PrismaClient 已足够（Decimal/BigInt/Json 原生映射）。qp_log 的写入是刻意的例外——`writeApiLog` 用 raw prisma 绕过 opensaas（匿名 API 请求也要记日志），读/删仍收在 admin 的 list 规则内（见 3.16a）。

### 4.8 「旧表禁改」铁律及其工程保障

**铁律**：15 张领域表与 `alembic_version` **一列、一索引都不动**——它们承载 1,400 万+ 行生产行情数据，且旧系统（binwh.quant-pilot）在过渡期内仍可能回读此库；任何结构漂移都可能触发线上 ALTER 或数据重写。

工程上有四层保障：

1. **模型与 DDL 逐列一致**：`prisma/legacy-models.ts` 按 `prisma/legacy/schema.sql`（RDS DDL 基准快照，2026-11-06 导出）1:1 编写，列类型/可空/`@map`/索引名（如 `uq_index_date`、`ix_trade_date`）与线上完全一致；模型区头部注明"禁止改动列/索引定义"。
2. **db push 输出人工审查**：`pnpm db:push` 前必须先 `pnpm generate` 并审查生成 schema 的 diff；push 输出中出现 **drop / data loss 字样即中止**，回查是 legacy 模型写偏还是生成物异常。
3. **未声明对象 = 漂移**：`prisma db push` 做声明式对齐，生成 schema 里不存在的表会被当作多余对象尝试删除——这正是 `alembic_version` 必须有 `AlembicVersion` 模型映射的原因（§1.4），也是所有现存领域表必须全部精确映射进生成 schema 的原因：**只有出现在 schema 里的表才是受保护的**。
4. **注入点单一**：legacy 模型只有一个入口（`opensaas.config.ts` 的 `db.extendPrismaSchema: (schema) => schema + '\n' + legacyPrismaModels`），不存在第二份可能失同步的 schema 来源。

结构性风险如实记录：Prisma 分区表支持有限——`stock_daily_klines` 的 RANGE 分区在 legacy 模型中**不表达**（模型只声明列与索引，分区是"模型外事实"）；因此全新环境用 `db push` 重建该表会得到**无分区**的同列表，只有从 DDL 快照/迁移脚本建表才带分区。生产库永不重建，此差异仅影响全新环境自举【待定：如需在新环境复刻分区，须以 `prisma/legacy/schema.sql` 的建表语句为准】。

### 4.9 qp_log 防刷聚合设计与保留策略

**威胁模型**：登录失败日志若逐次一行，攻击者对 `/sign-in/email` 的暴力试错（每次一个 HTTP 请求）会以每秒数十行的速度写爆日志表。

**聚合设计**（`lib/logger.ts`，`LOGIN_FAIL_WINDOW_MS = 10 分钟`）：

- 仅 `type='login_failed'` 且 email 与 ip 均非空时走聚合：查同 `(userEmail, ip)` 10 分钟窗口内的既有行，命中则 `count += 1`、`createdAt` 刷新为当前时间、`detail` 覆盖，**不插新行**；
- 窗口判定以行的 `createdAt` 为准，刷新后的行"续命"——持续攻击者每 email+ip 至多 **1 行/10 分钟（6 行/小时）**，且 count 完整记录尝试次数，审计信息不丢；
- 无反向代理时取不到 `x-forwarded-for`/`x-real-ip`，ip 记 `'unknown'` 占位——聚合退化为按 email 单维，防刷仍生效；
- 其他三种 type（api/login/logout）恒插新行、count=1：api 调用次数本身就是要统计的信号，登录成功/登出天然低频，无聚合必要。

**保留策略**（`lib/settings.ts` + `app/admin/[[...admin]]/page.tsx`）：

- 保留天数存 `qp_setting.log.retention.days`（默认 5，未配置/非法/小于 1 回退 5）——运维可在线调，无需改代码重启；
- 清理为 `deleteMany({ createdAt < now − N 天 })`，两个触发点：管理台打开日志页**顺带**清理（模块级节流变量，每 1 小时至多执行一次，避免管理员反复刷新页面放大删除压力）+ 管理台批量动作手动清理（admin only）；
- **不设定时任务**：个人平台的日志页打开频率已足够触发清理，省去一个 cron 依赖；代价是长期无人登录管理台时日志会超期滞留（无害，下次打开即清）。

**失败隔离**：写日志与清理日志均 try/catch，失败只 console.error，绝不影响被审计的业务请求/认证流程。

### 4.10 `qp_` 前缀命名约定

新系统创建的业务表统一 `qp_` 前缀（quant-pilot）：`qp_log`、`qp_setting`，后续新表沿用。目的：

- 与**旧行情表**（无前缀、复数名词：stocks、indices…）、**better-auth 标准表**（小写单数：user、session、account、verification）三个世代/归属的表放在同一库里，看表名即知"哪一代建的、归哪个体系管、能否改结构"；
- `prisma db push` 审查输出时，`qp_*` 与 auth 表之外的任何差异都立即可疑；
- opensaas list 名（ApiLog/SystemSetting）→ 物理表名（qp_log/qp_setting）经 `db.map` 显式声明，应用层命名与库层命名解耦。

---

### 4.11 跨项目共享表约定（tasks 等）

`tasks`（§3.19）是 stockdb 里第一张**跨项目共享基础设施表**，与既有三个世代的命名/托管规则并立：

- **第四世代命名**：无前缀（`tasks`）——不是本项目业务表（不适用 §4.10 `qp_` 约定；本项目未来使用时 task_type 取 `qp_*` 前缀类型名做命名空间），也不是旧行情领域表（不适用 §4.8 对 15 张领域表的禁改约束）。后续跨项目共享表沿用此模式：**无前缀 + 定义记录于本文件**。
- **结构演进两项目同步**：tasks 的列/索引变更需两个使用方协调（使用方 worker 停机窗口内做幂等迁移）；payload 内部键的变化各项目自管，不需要同步。
- **命名空间隔离**：各项目只通过 `task_type` 读写自己的行；状态机（stale 回收阈值、重试语义）由各使用方 worker 自管，不写进表语义。
- **Prisma 映射保护（硬性）**：`tasks` / `reports` / `reports_forecast` 三张共存表都必须映射进生成 schema（`legacy-models.ts` 同款做法），否则 `db push` 按 §4.8 保障 3 把未声明对象当漂移删除。【已于 2026-11-15 补齐：`legacy-models.ts` 映射 Report / ReportForecast / Task 三模型（与 DDL 逐列一致，`analyzed` 为裸 tinyint→`Int @db.TinyInt`、默认值用 `dbgenerated`、无 FK 不加 `@relation`），此后 `db push` 恢复安全】

---

## 5. 容量与性能估算

### 5.1 规模假设

| 参数 | 取值 | 依据 |
|------|------|------|
| 固定标的池 | 33（13 指数 + 6 宽基 ETF + 14 行业 ETF） | `services/data/universe.py` |
| 个股池 | ≤ 300（沪深300成分股，按市值降序，实际常按需取前 N） | FR-DATA-006 |
| 交易日/年 | ≈ 250 | A 股日历 |
| 单标的历史 | 10 年 ≈ 2 500 行 | NFR-PERF-004 同量级 |
| 单行体积（含索引摊销） | 日线 ≈ 150 B；指标行 ≈ 200 B；状态行（含 JSON 快照）≈ 1–2 KB | 列宽估算 |

### 5.2 行数与体积量级

| 表 | 行数估算 | 体积量级 |
|----|---------|---------|
| 四张元信息表 + instruments | ≤ 7,000（5,830 全市场个股 + 33 固定池 + 字典） | < 1 MB |
| `stock_daily_klines`（2026-09-23 全市场初始化后） | **14,461,349**（5,830 只 × 2010-2026，含停牌行） | **≈ 3–4 GB**（含索引） |
| `stock_weekly_klines` / `stock_monthly_klines` | 297.9 万 / 70.9 万 | 合计 ≈ 0.5–1 GB |
| `index_daily_klines` / `etf_daily_klines` / `fund_daily_klines` | 33 × 2 500 ≈ 8 万 | < 20 MB |
| indicator_values | ≤ 68 万 × 复权桶数（当前 1–2 桶：ETF=forward、指数=none；若未来同标的存多口径则成倍增长；个股 5,830 只全量回填将再增数百万行） | 100–300 MB（未含个股回填） |
| regime_runs | 每次训练 +1~2 行 | 可忽略 |
| regime_states | 每次全量重训 ≈ 2 市场 × 2 500 行 ≈ 5 000 行 | ≈ 5–10 MB/次（JSON 快照放大） |
| import_errors | 与失败标的数同阶（数百/年） | 可忽略 |

结论：2026-09-23 全市场个股行情初始化后，总体量从"GB 以下"升至 **≈ 5 GB**（binlog 放大另计）。`stock_daily_klines` 按年 RANGE 分区（`f309eff12ca0`）——决策依据：并非当前查询需要（全走 PK 索引点查），而是为分钟线/亿级数据预留结构；周月线表量级小不分。单实例 RDS MySQL 无需应用层分表；后续增量按每日 +5,830 行线性增长（约 +1 GB/年），需关注 binlog/磁盘的水位。

### 5.3 精度即容量：DECIMAL 选型

| 表 | 价格 | 成交额 | 理由 |
|----|------|--------|------|
| stock/index_daily_klines | DECIMAL(12,3) | DECIMAL(20,3) | A 股价格 3 位小数；指数点位 + 宏观代理值同精度 |
| etf_daily_klines | DECIMAL(14,6) | DECIMAL(22,6) | 低净值债券/货币 ETF 需 6 位小数表达 |
| fund_daily_klines | DECIMAL(12,4)（净值） | — | 公募净值惯例 4 位小数 |

### 5.3a 单位规范（库级约定，2026-09-23 确立）

**volume 一律为股、amount 一律为元**——所有资产类（stock/index/etf）、所有数据源入口（初始化导入、多源 registry、未来增量同步）写入前必须换算到该口径，禁止在表内混用"手/千元"等源生单位：

- 各源换算责任：parquet 初始化源 volume 手×100、amount 千元×1000（`scripts/import_stocks_from_parquet.py: apply_unit_conversion`）；akshare 东财/腾讯源 volume 手×100；baostock 源原生即股/元；未来新数据源接入时先核实源单位再入库。
- 存量实测（2026-09-23 核对）：45.5 万行（109 只沪深300）已为股/元口径（`amount/volume ≈ close` 全库成立），无需迁移。
- 校验锚点：`amount / volume` 应落在该标的股价量级内——若出现 <1 的比值即为混入手口径的污染信号。
- 周/月线表（3.17/3.18）同口径：volume 股（不缩放）、amount 元（随价格口径缩放）。

### 5.4 regime_states 的增长形态（需要关注的一张表）

`regime_states` 不是"逐日 +1"式增长：每次训练一次性写入**整个训练窗口**的逐日状态，且历史 run 的 states 默认保留（可追溯 FR-REGIME-004/005）。因此增长正比于 **训练次数 × 窗口长度**：若每天对 A/HK 两市场各重训一次，年增 ≈ 2 × 2 500 × 250 ≈ 125 万行、GB 级 JSON 快照。控制手段：`features_snapshot` 按需写入（可 NULL）；旧 run 可整体删除（CASCADE 随 run 删 states）；按市场查询接口只读最新 run，读路径不受历史膨胀影响。

### 5.5 索引支撑的查询路径

| 查询 | 命中索引 | 对应需求 |
|------|---------|---------|
| 单标的日期区间日线（主路径） | `uq_*_date` 最左前缀 `asset_id` + `trade_date` 范围扫描 | FR-DATA-011 / NFR-PERF-001（1 年 ≤250 根，P95 < 1s） |
| 按 code 查元信息/字典 | `code` UNIQUE | FR-DATA-012 |
| 按 code 查指标序列 | `uq_indicator_asset_date` 最左前缀 `(asset_type, code)` + 日期范围 | FR-IND-008 / NFR-PERF-004（全量重算 ≤10s 的读入路径） |
| 某市场最新状态 | `regime_states.run_id` 索引（取最新 run 后按 run 取全序列） | FR-REGIME-005 |
| 待重试失败记录 | `import_errors.asset_type`/`code` | FR-DATA-007 |

唯一键同时承担"防重 + 查询"双重职责，无冗余二级索引；所有表合计索引数保持在最小集。

### 5.6 qp_log 的增长形态与保留策略（迁移后新增）

qp_log 是全库唯一**自动收缩**的表——增长形态按 type 分化，保留策略兜底：

| type | 增长形态 | 量级 |
|------|---------|------|
| `api` | 与受守卫接口的调用量成正比（每请求一行，无聚合）；个人平台按登录用户日常使用计，日均数百~千行级【估算】 | ≈ 0.5 MB/天（行宽 ≈ 0.5 KB 含索引） |
| `login` / `logout` | 与会话数同阶：每用户每天个位数行 | 可忽略 |
| `login_failed` | **聚合后**上限 = 攻击 (email, ip) 组合数 × 6 行/小时（见 4.9）；正常情况近零 | 暴力扫描 1 万组合持续 1 小时的最坏情况 ≈ 6 万行 ≈ 30 MB，且被保留天数截断 |

以默认保留 5 天计，稳态 ≈ 1 万行、≈ 3–5 MB；即使放开到 30 天也仅 ≈ 15 MB。三个索引（createdAt/type/userEmail）在该量级下全部覆盖扫描需求，无需分区/归档。若未来开放多用户或公网访问导致 api 型日志上涨，优先调整 `log.retention.days`，再考虑对 api 型也做窗口聚合。

---

## 6. 验证记录

### 6.1 旧系统核对方式（2026-08-31，历史留档）

以 ORM 源码为唯一权威，逐表静态比对：

1. **逐表比对**：通读 `backend/app/models/` 下当时全部 10 个模型文件（user / stock / kline / index / etf / fund / instrument / indicator / market_regime / import_log），将本文档当时 14 张表的列名、类型、可空性、默认值、唯一约束名、索引与 `mapped_column`/`UniqueConstraint` 定义逐一核对，不一致处以 ORM 为准修正；
2. **驱动核实**：`backend/.env` 的 `DATABASE_URL` scheme 为 `mysql+aiomysql://`（核对时已脱敏，凭据不入文档）；venv `aiomysql/_scm_version.py` 确认版本 0.3.2；`requirements.txt` 无 aiomysql、无 asyncmy；
3. **写入路径核实**：`services/data/importer.py`（ODKU 批量 upsert、instruments upsert）、`services/scheduler.py`（每日同步 upsert、indicator_values 先删后插）、`services/market_regime/persist.py`（run/states 写入）逐一确认，修正旧文档"regime 表未写入"的过时表述；
4. **迁移体系核实**：`backend/alembic/` 仅有空 `__init__.py`，仓库无 `alembic.ini`/`env.py`/`versions/`；`alembic==1.13.3` 虽在 requirements 中，但迁移体系未初始化。

### 6.2 迁移体系现状（2026-11-06：Alembic → opensaas generate + prisma db push）

**现状**：schema 真源是两份声明式配置——`opensaas.config.ts`（认证四表 + qp_log/qp_setting 的字段/索引/访问规则）与 `prisma/legacy-models.ts`（领域表 + alembic_version 的 1:1 映射）。变更流程：

```
改 opensaas.config.ts / prisma/legacy-models.ts
  → pnpm generate     # 生成 prisma/schema.prisma + .opensaas/（类型、lists、context）
  → 审查生成 schema diff（重点：legacy 区不得有任何变化）
  → pnpm db:push      # 声明式对齐生产库；输出必须无 drop / data loss
  → pnpm dev          # 应用 + 管理台
```

**`alembic_version` 的留存原因**：表是旧体系版本账（最后一行指向旧基线 `f309eff12ca0` 之后的版本），删除它无收益且有风险（旧系统过渡期回读、且 `db push` 需要它是"已声明对象"才不会尝试 DROP）。因此 `legacy-models.ts` 以 `AlembicVersion` 模型（`version_num VARCHAR(32)` 主键）显式映射保住它；**Alembic 本身不再使用**——不新增 revision、不执行 upgrade，新环境也不会再 init Alembic。

**与 Alembic 体系的关键差异（如实记录）**：

- 无版本账/迁移脚本：`db push` 直接把库对齐到 schema 声明的终态，不产生可逐个回放的迁移文件；回滚依赖 git（配置回退 → 再 push）；
- `db push` 会按 diff 生成 ALTER/INDEX 语句并需人工确认输出——这既是灵活性也是风险点，故有 4.8 的输出审查铁律；
- 多环境（全新库 vs 生产 RDS）的 schema 一致性靠"同一份生成 schema"保证，但 `stock_daily_klines` 的**分区结构不在 Prisma 模型表达范围内**，全新库 push 出的该表无分区（见 4.8）；
- 旧 Alembic 基线迁移随旧项目废弃；分区结构（含 1990-2100 年度分区与 p_max）已由 `prisma/legacy/schema.sql` 的 DDL 快照完整保留，全新库建分区表以该快照为准（另见 4.8）。

**旧体系沿革（留档）**：2026-09-21/22 的两次结构变更（用户管理列/表、indicator 分桶）发生在 Alembic 引入前，以一次性幂等脚本交付（`migrate_user_management.py`、`migrate_indicator_adjust_mode.py`）；2026-09-23 Alembic 正式化（async 模板，基线 `5c4d1caf927b` 覆盖当时 16 表，存量 RDS `stamp head`），随后分区改造/全市场初始化各一条迁移。该体系随 2026-11-06 迁移整体停用。

### 6.3 历史验证记录

| 验证时间 | 数据库 | 结果 |
|----------|--------|------|
| **2026-11-06** | stockdb（同一 RDS） | **迁移核对**：① qp_log / qp_setting 已由 `db push` 建表，索引（createdAt/type/userEmail；key 唯一）与 §3.16/3.16a 一致；② 种子数据两条已入（`registration.open=false`、`log.retention.days=5`）；③ e2e 测试 23/23 通过、访问控制（ACL）用例 14/14 通过；④ 旧表 users/invitations/system_settings 已 DROP（备份 `prisma/legacy/legacy-auth-backup.json`、`prisma/legacy/system-settings-backup.json`）；⑤ DDL 基准快照 `prisma/legacy/schema.sql` 导出（2026-11-06 00:50 UTC），与 `prisma/legacy-models.ts` 逐表一致。**静态交叉核对发现旧文档三处与 DDL 不符（领域表正文按迁移约定保留原文，此处注明）**：㈠ §2.1/§3.2/§3.3 称 `stock_daily_klines.stock_id` 为外键 ON DELETE CASCADE——DDL 实况该表为 RANGE 分区表、**无外键**（MySQL 分区表不支持外键，`legacy-models.ts` 注释明确"仅 stock_id 列关联"）；本文 ER 图（§2.1）已按 DDL 修正，§3.3 正文保留原文。㈡ §3.18 末尾"主键 `id`/唯一键 `uq_stock_date`/二级索引 `stock_id`"三条为陈旧残留——DDL 实况主键即业务键 `(stock_id, trade_date)`、二级索引 `ix_stock_monthly_klines_trade_date`，与 §3.17 同构（该节首句"主键同为业务键"及 DDL 为准）。㈢ §3.11 `adjust_mode` 的 DDL 默认值为 `'forward'`（`DEFAULT 'forward'`），原文"默认"列记"—"（正文 §4.3 已述默认 forward）。另：§3.11"缺陷见 4.7"为旧文档悬空引用（旧 §4 至 4.6 止，所指内容实际在 §4.3；本版 §4.7 已是新决策"双数据面"）；变更日志 2026-09-23 分区条目"p2000~p2099、无 pmax 兜底"与 DDL 实况（p1990~p2099 + `p_max`）不符，以 §3.3/DDL 为准；`schema.sql` 快照导出先于三表 DROP，故其中仍含 users/invitations/system_settings 的 DDL 段（`legacy-models.ts` 已无其映射，正文 §3.15/3.16 亦按已删除处理）。**未直连复核项**【待定】：新表（user/session/account/verification/qp_log/qp_setting）的 MySQL 精确 DDL（DATETIME(3)/VARCHAR(191)/表字符集）、qp_setting 种子行的 label/description 文案。 |
| 2026-09-23 | stockdb（阿里云 RDS MySQL 8.0.36） | 字符集迁移复核：16 表全部 `utf8mb4_general_ci`（`scripts/migrate_charset_utf8mb4.py` CONVERT + 库默认调整，幂等复验通过）；连接串已带 `charset=utf8mb4`。 |
| 2026-09-22 | stockdb（阿里云 RDS MySQL 8.0.36） | **16 张表实况核对**：逐表 `SHOW CREATE TABLE` + `information_schema.TABLES`。列名/类型/可空性/命名唯一键/外键与 `ON DELETE CASCADE`/二级索引与本文档（进而与 ORM）**全部一致**；`users` 确有 `role`/`email`/`nickname`，`created_at` 为 `DEFAULT (now())`。**发现三处偏差并已修正本文档**：① 全部表字符集为 `utf8mb3` 而非文档声称的 utf8mb4（根因：`.env` 连接串未带 charset + 模型未声明 `mysql_charset`）；② `invitations` 存在 `created_by`/`used_by` 两个手建索引（ORM 未声明 `index=True`，非 create_all 产物）；③ 变更日志残留已撤下的 `user_identities` 幽灵条目。**未修**（需改连接串 + 存量 ALTER，见 4.5 修复方向） |
| 核对工具 | `backend/scripts/inspect_rds_schema.py`（一次性诊断脚本，只读 `SHOW CREATE TABLE` + `information_schema`，不写数据；从 `.env` 读连接串）。可随时重跑复核。新系统等价物：`prisma/legacy/schema.sql` 快照 |
| 2026-07-20 | stockdb（阿里云 RDS MySQL） | 14 张表结构与 ORM 比对一致（`DESCRIBE` + `SHOW INDEX` 逐表核对；`created_at`/`trained_at` 为 `DEFAULT_GENERATED now()`，`is_active` 映射 `tinyint(1)`） |
| 2026-08-31 | 本文档重写 | 以 ORM 源码逐表静态核对为准（见 6.1），未直连数据库；驱动表述修正为 aiomysql 0.3.2 |

---

## 7. 变更日志

| 日期 | 说明 |
|------|------|
| **2026-11-15** | **FCFF 估值消费层上线 + §4.11 Prisma 映射待办闭环**：`legacy-models.ts` 新增 Report / ReportForecast / Task 三模型（跨项目共享表，只读消费）；新增估值引擎 `lib/valuation.ts`（纯函数）与数据层 `lib/reports.ts`，API `/api/market/valuation/[code]`，个股页估值曲线卡。回归 `scripts/verify-valuation.mts` 18/18。 |
| **2026-11-08** | **跨项目共享任务表 `tasks` 落地**（binwh.report-crawler v6 发起，两项目用户同一人决策）：该爬虫项目 2026-11-06 自建的 `scrape_tasks`（非领域表，不受 §4.8 约束）通用化改名 `tasks`——窄核心 + `task_type` 命名空间 + `payload JSON`（原 stock_code/mode 搬入 payload），同批 `forecast` → `reports_forecast`；新增 §3.19 表定义、§4.11 跨项目共享表约定、§2.2 分组加"跨项目共享"。**迁移待执行**（report-crawler 侧 `scripts/db_apply.py` migrate_v6，幂等；执行后按 §6 惯例直连核对 `SHOW CREATE TABLE`）。⚠ Prisma 映射保护未补（§4.11 待办），补齐前该项目避免跑 `db push`。 |
| **2026-11-06** | **迁移至 binwh.quant-pilot-next**（Next.js 16.4.5 + OpenSaaS Stack 0.41 + better-auth 1.7.16 + Prisma 7 / `@prisma/adapter-mariadb` + pnpm），连接同一 RDS `stockdb`。表数 18 → 22：**删 3 表**（users/invitations/system_settings，备份 `prisma/legacy/legacy-auth-backup.json` + `prisma/legacy/system-settings-backup.json`，`registration_open=false` 迁入 qp_setting）；**新增 6 表**（better-auth 的 user/session/account/verification + qp_log/qp_setting，§3.1 系/§3.16/§3.16a）；`alembic_version` 经 `AlembicVersion` 模型留存（§1.4）。**15 张领域表一列未动**：`prisma/legacy-models.ts` 按 DDL 快照 `prisma/legacy/schema.sql` 1:1 映射、`db.extendPrismaSchema` 注入生成 schema，领域表章节（§3.2–3.14/3.17/3.18）与决策（§4.1–4.6）保留原文。迁移体系 Alembic → `opensaas generate` + `prisma db push`（§1.2/§6.2）。新增决策 §4.7 双数据面、§4.8 旧表禁改铁律、§4.9 qp_log 防刷聚合、§4.10 qp_ 前缀约定；新增容量 §5.6；ER 图加入认证两组外键并修正 stock_daily_klines 为逻辑关联（§2.1，依据 DDL，见 §6.3 交叉核对）。验证：qp_log/qp_setting 建表与种子入库、e2e 23/23、ACL 14/14（§6.3）。导入/指标/regime 业务逻辑尚未移植，行情为只读接口。 |
| 2026-09-23（分区改造） | **`stock_daily_klines` 按年 RANGE 分区**（决策: 先分区再导入全市场数据）：主键改为业务键 `(stock_id, trade_date)`——MySQL 分区表要求所有唯一键含分区键，自增代理键 `id` 全仓库无引用随改造移除（§3.3 同步改写）；冗余索引 `ix_stock_daily_klines_stock_id` 删除（PK 最左前缀覆盖）；分区布局 `p_early` + `p2000`~`p2099` 按年全量预建（存量与未来逐年落位，无 pmax 兜底）。已知取舍（当前查询全走 PK 点查、分区不提速；recalc 单股全历史跨分区略慢；全新环境 create_all 不带分区以迁移为准）见迁移 `f309eff12ca0` docstring。周/月线表量级小不分。（注：分区布局描述与 DDL 实况不符，见 §6.3。） |
| 2026-09-23 | **全市场个股行情初始化**：表数 16 → 18（新增 §3.17 `stock_weekly_klines`、§3.18 `stock_monthly_klines`）；§3.3 `stock_daily_klines` 新增 `pre_close`（交易所口径昨收/除权参考价）与 `status`（trade/suspend/XD/XR/DR/N）两列，`volume` 单位修正为**股**（原文档误记"手"）。数据源 `data/all_stocks_daily.parquet`（5,830 只含退市股/北交所，2010-01-04 ~ 2026-09-10，14,461,349 行），经 `backend/scripts/import_stocks_from_parquet.py` ODKU 幂等导入；周/月线由日线按**期末因子归一**口径物化（`services/data/aggregation.py`，跨除权周期线复权与日线重采样严格一致，见 3.17）。§2.1 ER 增两组外键、§2.2 表分组增"行情·周期线"、§5.2 容量结论更新为 ≈5 GB、新增 §5.3a 单位规范（volume=股/amount=元 库级约定）。迁移 `28ee5b91dc68`。前/后复权仍为查询期动态计算（4.3），未物化。 |
| 2026-09-22（晚，第二轮） | **设计缺陷修复四项**：① §3.11 `indicator_values` 新增 `adjust_mode VARCHAR(8) NOT NULL` 并入唯一键（→ `uq_indicator_asset_date (asset_type, code, adjust_mode, trade_date)`），消除"K 线按请求复权、指标读缓存不区分口径"的不一致；§4.3 同步改写。② §3.14 `import_errors` 重试语义修正：`retried_at` 仅重试成功时回写、失败保持 NULL，且同 `(asset_type, code)` 待重试记录去重更新而非插新行。③ §4.6 补记双时钟（DB 服务器时区 vs naive UTC）技术债。④ 导入/训练后台任务防重入（API 层语义，详见 api-design §4.2/§4.4）。存量 RDS 由 `backend/scripts/migrate_indicator_adjust_mode.py` 幂等迁移。 |
| 2026-09-22（晚） | **RDS 实况核对**：直连 stockdb 逐表比对 `SHOW CREATE TABLE`（MySQL 8.0.36）。列/类型/可空/唯一键/外键/索引与 ORM 全部一致；修正三处文档与实况不符：§4.5 字符集由"utf8mb4"更正为实况 utf8mb3（成因：连接串未带 charset + 模型未声明 mysql_charset）；§3.15 补录 `invitations` 两个手建外键索引（`created_by`/`used_by`，ORM 未声明 index）；§7 切除 `user_identities` 幽灵条目。见 6.3。 |
| 2026-09-22（早） | 用户功能第二轮：`users` 新增 `email`/`nickname` 资料列（`email` UNIQUE 可空，允许多 NULL）。**注**：同批曾计划新增 `user_identities` 微信身份表与 `wechat_login_enabled` 键，但微信扫码登录已于同日整体撤下（见 api-design v2.3 与 plans/archive/2026-09-22-001），该表与键**均未落地**——正文无 §3.17，RDS 亦无 `user_identities` 表，表数维持 16。 |
| 2026-09-21 | 用户管理功能：表数 14 → 16（新增 §3.15 `invitations`、§3.16 `system_settings`）；`users` 新增 `role` 列；ER 增 `users → invitations` 外键组、表分组新增"用户管理"；§4.6 补充用户管理表 naive UTC 时钟约定（KTD11）；§6.2 更新迁移现状（一次性脚本）。见 docs/plans/archive/2026-09-21-001。 |
| 2026-08-31 | 全面重写（对照 ORM 源码 + requirements.md 基线）。主要修正：① 驱动 asyncmy → aiomysql 0.3.2，连接串示例改为占位符并显式 `charset=utf8mb4`；② 修正 ER 说明中指向不存在的 `assets` 表的笔误（实际外键分别指向 stocks/indices/etfs/funds.id）；③ regime_runs/regime_states 由"Schema 预留不写入"更正为已由 `persist.py` 实际写入（save_states 先删后插覆盖式）；④ 列定义表格统一为"列名/类型/可空/默认/说明"，区分数据库默认与 Python 侧默认，补齐命名唯一约束 `uq_*`；⑤ 每表新增需求追溯（25 个 FR-ID）；⑥ 新增设计决策"为什么"（ODKU 幂等、分表 vs instruments、复权存储、软删除有无、字符集、时区）；⑦ 新增容量与性能估算、无迁移体系（create_all 直建）的现状与风险。 |
| 2026-07-20 | 初版，从 ORM 模型整理并入库验证（14 张表）。 |
