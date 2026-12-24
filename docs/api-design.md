---
title: "接口设计文档"
type: docs
date: 2026-11-06
---

# 接口设计文档

> **迁移注记（2026-11-06）**：本文档由旧系统（`D:\project\binwh.quant-pilot`，FastAPI + Vue，接口文档 v2.5）迁移改写而来，**以本仓库（quant-pilot-next）的实际代码为准**。事实源：`app/api/**/route.ts`（市场数据 7 条路由）、`lib/api-guard.ts`、`lib/market.ts`、`lib/indicators.ts`、`lib/logger.ts`、`lib/auth.ts`、`lib/api-client.ts`、`lib/actions/*.ts`、`opensaas.config.ts`、`prisma/legacy-models.ts`。
>
> 架构性替代关系一览：
>
> - 旧 FastAPI REST（35 端点）→ Next.js App Router route handlers（市场数据 7 条）+ better-auth 认证端点（`/api/auth/*`）+ `/admin` 管理台（React Server Actions，无 REST 管理接口）。
> - 旧 JWT 双 token（access 15 分钟 + refresh 7 天，axios 401 单飞刷新）→ better-auth 持久 cookie session（7 天有效、自动续期），前端无需任何刷新调度代码。
> - 旧用户名密码登录 → 邮箱 + 密码登录（better-auth email/password）。
> - 旧运维/导入/训练类端点（sync、import、train 等）的业务逻辑尚未移植，标【待迁移】，最终形态未定。
> - 旧文档中仍准确的领域语义（字段含义、复权规则、指标口径、缓存策略）已沿用到本文对应小节。

## 1. 概述

- **风格**：Next.js 16 App Router route handlers + JSON。资源以名词路径表达（`/api/market/stock/600519`），目前全部为 GET 查询；触发类操作（同步、导入、训练）待迁移，落地后形态未定（【待迁移】，见第 8 节）。
- **统一前缀**：`/api`。`/api/market/*` 为本应用手写的市场数据路由；`/api/auth/*` 由 better-auth 的 catch-all handler（`app/api/auth/[...all]/route.ts` → `lib/auth.ts` 的 `auth.handler`）承接全部认证端点。
- **数据格式**：请求与响应均为 `application/json`；会话凭证走 httpOnly Cookie（better-auth 管理，见第 2 节）。
- **同源**：前后端同一 Next.js 进程，无反向代理、无 CORS 配置（取代旧系统 nginx 反代 `/api/` 与 Vite dev proxy 的拓扑）。
- **端点总数**：市场数据 7 条（全部需登录）+ better-auth 认证端点（动态一组，见 6 节）+ 管理 1 条 REST（`GET /api/admin/reports/stats` 研报监控，见 7.1）+ `/admin` 管理台 Server Actions（见第 7 节）。
- **技术栈**：Next.js 16（App Router）+ React 19 + OpenSaaS Stack 0.41（`@opensaas/stack-auth`）+ better-auth 1.7（实装 1.7.16）+ Prisma 7（`@prisma/adapter-mariadb`）+ 阿里云 RDS MySQL `stockdb`。
- **两大数据平面**：
  - **Auth（OpenSaaS lists）**：`User`/`Session`/`Account`/`Verification` + 本应用自建的 `ApiLog`（映射 `qp_log`）与 `SystemSetting`（映射 `qp_setting`），定义于 `opensaas.config.ts`，只能经生成的 context（`context.db.*`）访问，访问控制由 list 的 `access.operation` 规则强制执行。
  - **市场数据（legacy 表）**：`stocks`/`stock_daily_klines`/`stock_weekly_klines`/`stock_monthly_klines`/`indices`/`index_daily_klines`/`etfs`/`etf_daily_klines`/`indicator_values`/`regime_runs`/`regime_states` 等，由 `prisma/legacy-models.ts` 手写映射，经 `lib/prisma.ts` 的生成客户端查询，仅限**已做 session 校验的服务端代码**调用（`lib/market.ts` 全部标注 `server-only`）。

| 模块 | 代码位置 | 前缀 | 端点数 |
| --- | --- | --- | --- |
| 市场数据 | `app/api/market/**/route.ts` | `/api/market` | 7（GET） |
| 用户认证 | `app/api/auth/[...all]/route.ts` + `lib/auth.ts` | `/api/auth` | better-auth 动态一组 |
| 管理 | `app/admin/[[...admin]]/page.tsx`（AdminUI）+ `lib/actions/*.ts` + `app/api/admin/reports/stats/route.ts` | `/admin`（页面）+ `/api/admin` | 1（GET，研报监控）+ Server Actions |
| 业务运维（导入/训练/同步） | 未移植 | — | 【待迁移】 |

## 2. 认证机制

### 2.1 机制概述

- **better-auth email/password + 持久 cookie session**，无 JWT、无显式 refresh 端点：会话由服务端 `Session` 表（OpenSaaS list）持久化，浏览器持有 httpOnly 会话 Cookie；有效期内访问自动续期（better-auth 滚动更新机制），过期才需重新登录。旧系统的 access/refresh 双 token 与 401 单飞刷新整层机制被替代删除。
- 密码哈希、邮箱验证（`requireConfirmation: true`）、密码重置均由 better-auth 内置流程承担（`opensaas.config.ts` 的 `authPlugin` 配置：`minPasswordLength: 8`，`passwordReset.enabled: true`）。
- 会话读取：`lib/auth.ts::getSession()` → 返回 OpenSaaS 形状的 `Session`（含 `sessionFields: ['userId','email','name','role']`）。`role`/`nickname`/`isActive` 是 User 表上的应用扩展字段，经 better-auth `customSession` 插件每请求从库中回查注入（`opensaas.config.ts`）——角色变更/停用即时生效（等价于旧系统"角色不进 token、每请求现查"的设计）。
- **业务 API 守卫**：`lib/api-guard.ts::guard(request)`，所有 `/api/market/*` 路由第一行调用。无 session → `401 {"detail": "Not authenticated"}`；每次调用（含未登录）写一条审计日志（见 2.5）。
- **页面守卫**：`app/(app)/layout.tsx` 对整个登录区布局做 `getSession()`，未登录 `redirect('/sign-in')`；`/admin` 由 AdminUI 自身按 list ACL 限制。

### 2.2 认证时序（cookie session）

```mermaid
sequenceDiagram
    participant FE as 前端 (React Server Action)
    participant SRV as Next.js 服务端 (better-auth)

    FE->>SRV: signInAction({email, password})  ← /sign-in 页表单
    SRV->>SRV: auth.api.signInEmail(...)
    SRV-->>FE: 成功<br/>Set-Cookie: better-auth.session_token (HttpOnly)
    Note over SRV: qp_log 记一条 type=login

    FE->>SRV: GET /api/market/etfs（浏览器自动携带 Cookie）
    SRV->>SRV: guard() → getSession()
    SRV-->>FE: 200 业务数据（qp_log 记一条 type=api）

    Note over FE,SRV: —— 会话过期前自动续期（无需前端干预）——

    FE->>SRV: GET /api/auth/get-session
    SRV-->>FE: 200 { session, user(含 role/nickname/isActive) }

    FE->>SRV: signOutAction() → POST /api/auth/sign-out
    SRV-->>FE: Cookie 失效<br/>Note over SRV: qp_log 记一条 type=logout
```

要点：

- **前端登录/注册/改密/重置不直接走 HTTP**：`/sign-in`、`/sign-up`、`/forgot-password`、`/reset-password` 页面的表单经 **React Server Actions**（`lib/actions/auth.ts::signInAction` 等）在服务端调 `auth.api.*`，Cookie 经 better-auth 的 `nextCookies` 插件在 action 内落盘（ADR-0020，见代码注释）。`/api/auth/*` HTTP 端点保留给 API 客户端/脚本直调（POST 需同源 Origin 头，见 2.4）。
- **Origin 校验**：better-auth 默认对 POST 请求做 Origin 校验（项目未配置 `trustedOrigins`），跨源 POST 被拒绝（403 `Invalid origin`）。本系统全站同源，正常前端调用不受影响；用 curl/脚本直调 `/api/auth/*` 的 POST 时需携带与站点一致的 `Origin` 头。

### 2.3 Cookie 属性

| Cookie 名 | 用途 | HttpOnly | SameSite | Secure | 有效期 |
| --- | --- | --- | --- | --- | --- |
| `better-auth.session_token` | 会话凭证（服务端 Session 表的引用） | 是 | Lax（better-auth 默认） | 按部署协议自动（未显式配置） | 7 天，滑动续期（better-auth 默认 `expiresIn`/`updateAge`，项目未覆盖；精确值【待定】） |

- 以上均为 better-auth 默认值（`opensaas.config.ts` 未覆盖 `cookiePrefix`/`secureCookies` 等项），确切行为以 better-auth 1.7 为准。
- 登出（`/api/auth/sign-out`）删除会话 Cookie 并删除服务端 Session 行，即时失效（等价旧 NFR-SEC-005）。

### 2.4 频率限制

- better-auth 内置 rate limit，默认启用；设环境变量 `DISABLE_RATE_LIMITING=true` 可整体关闭（`opensaas.config.ts` 中 `rateLimit.enabled` 读取该变量）。
- 窗口与各端点限额沿用 better-auth 内置默认策略（本项目未覆盖，具体数值【待定】）；超限返回 429。

### 2.5 审计日志（qp_log）

所有认证事件与市场 API 调用写入 `qp_log` 表（OpenSaaS `ApiLog` list，字段：`type`/`createdAt`/`userId`/`userEmail`/`method`/`path`/`status`/`ip`/`userAgent`/`detail`/`count`）。写入由 `lib/logger.ts::writeApiLog` 完成（raw Prisma，故意绕过 opensaas 访问控制，因为普通用户的请求也要记日志），**fire-and-forget**：写日志失败只打 console，不影响业务流程。

| type | 触发点 | 关键字段 |
| --- | --- | --- |
| `api` | `guard()` 每次拦截 `/api/market/*` 调用（**未登录也记**） | `status=401`（未登录）/ `null`（已登录放行，非业务结果码）、`method`、`path`、`ip`（`x-forwarded-for` 首值或 `x-real-ip`）、`userAgent` |
| `login` | better-auth `databaseHooks.session.create.after`（任何产生 session 的路径，含 `auth.api` 内部调用） | `userId`、`userEmail`、session 的 `ipAddress`/`userAgent` |
| `logout` | better-auth `databaseHooks.session.delete.after` | `userId`、`ip`、`userAgent` |
| `login_failed` | better-auth `hooks.after`：`/sign-in/email` 返回 APIError 时 | `userEmail`（请求体解析）、`detail`（`HTTP <状态码>`）、`ip` |

- **登录失败聚合**：同 `email+ip` 在 10 分钟窗口内只保留一条记录，重复失败 `count` 累加并刷新时间（`lib/logger.ts` 的 `LOGIN_FAIL_WINDOW_MS`）——防高频试错刷爆日志表。无反代取不到真实 IP 时以 `'unknown'` 占位，聚合仍按 email 生效。
- **日志生命周期**：保留天数存 `qp_setting` 键 `log.retention.days`（默认 5 天，`lib/settings.ts`）；管理台 ApiLog 列表页打开时与"清理过期日志"批量动作都会执行 `purgeExpiredLogs()`。
- 日志只增不改：管理台仅可查询/删除（见第 7 节 ACL）。

### 2.6 鉴权矩阵

| 区域 | 鉴权 |
| --- | --- |
| `GET /api/market/*`（7 条，见第 5 节） | 需登录：`guard()` 无 session → `401 {"detail":"Not authenticated"}`（同时记 qp_log 一条 `status=401`） |
| `/api/auth/*`（better-auth 端点） | 端点自带（sign-in/sign-up/forget/reset 公开；get-session/change-password/sign-out 需会话；POST 另受 Origin 校验） |
| `/admin/**`（AdminUI） | 按 list ACL：多数 list 需 admin（见第 7 节） |
| `GET /api/admin/reports/stats`（研报监控，见 7.1） | 需 admin：`guard()` 无 session → `401 {"detail":"Not authenticated"}`；已登录非 admin → `403 {"detail":"需要管理员权限"}` |
| `/`、`/stock`、`/etf`、`/indicators`、`/profile`（`app/(app)/`） | 需登录：layout `redirect('/sign-in')` |
| `/sign-in`、`/sign-up`、`/forgot-password`、`/reset-password` | 公开 |

## 3. 通用约定

### 3.1 响应包裹格式

**无统一包裹**。成功即 `200` + 业务 JSON。错误统一为 `{"detail": "<信息>"}`（与旧系统错误体形状一致，文案多为英文/代码内字符串）。

### 3.2 错误映射（`lib/api-guard.ts::errorResponse`）

| 状态码 | 语义 | 触发场景 |
| --- | --- | --- |
| 400 | 业务规则拒绝（`MarketError` 默认 status） | `asset_type` 非 etf/index/stock（`"asset_type must be etf/index/stock"`）；个股有记录但无该周期数据（`"该代码暂无{period}行情数据: {code}"`） |
| 401 | 未认证 | `guard()` 无 session（`"Not authenticated"`，取代旧中文文案"未认证"等） |
| 404 | 资源不存在 | `"股票代码不存在: {code}"` / `"Index not found"` / `"ETF not found"` / `"Stock not found"` / `"No kline data"` / `"无 {market} 的 run"` |
| 500 | 服务端错误 | 非 `MarketError` 的未捕获异常（console.error 后返回 `"Internal server error"`） |

实现细节：

- `MarketError`（`lib/market.ts`）携带 `status`，`errorResponse` 原样映射为 `{detail: message, status}`；其余异常一律 500，不泄露内部信息。
- **无 422**：Next.js route handler 不做 pydantic 式参数校验。参数非法的处理方式是**静默回退**（见 3.3），与旧系统 422 行为不同。
- 409（防重入）当前不存在——导入/训练端点未迁移，迁移时需自行设计。

### 3.3 数值参数约定（`lib/api-guard.ts::intParam`）

`intParam(v, fallback, max = 5000)`：

- 参数缺失、非数字（`NaN`）→ 取 `fallback`（**不报错**，旧系统返回 422）；
- 解析成功后截断到 `[0, 5000]`（旧系统无上限截断）。

各端点 `limit` 语义：

| 端点 | 默认 | 上限 | 特殊语义 |
| --- | --- | --- | --- |
| `/api/market/stock/{code}` | **250**（旧为 100，差异） | 5000 | 无 `start`/`end` 时取最近 N 根再反转为升序；`limit=0` = 全量历史；**给了 `start`/`end` 时 `limit` 被完全忽略**（返回整个区间，旧系统仅作上限，差异） |
| `/api/market/etf/{code}`、`/api/market/index/{code}` | 120（同旧） | 5000 | 最近 N 根反转为升序；`limit=0` → `take 0` 返回空数组（不报错；与个股路由的 0=全部**不一致**，调用方注意） |
| `/api/market/indicators/{assetType}/{code}` | 120（同旧） | 5000 | `limit=0` → 无 K 线读出 → `404 No kline data` |
| `/api/market/regime/{market}` | 100（同旧） | 5000 | `limit=0` → `states: []`（run 存在则仍 200） |
| `/api/market/stocks/search` | 固定 20（**未暴露 limit 参数**，旧可调，差异） | — | — |

排序语义与旧一致：内部按 `trade_date` 倒序取最近 N 条后反转为升序（响应末位为最新交易日）。

### 3.4 日期与数值格式

| 字段类别 | 格式 | 示例 |
| --- | --- | --- |
| K 线 `trade_date` | `"YYYY-MM-DD"`（UTC ISO 截断） | `"2026-08-28"` |
| `trained_at`（regime） | **ISO 8601 UTC 全串**（旧为本地时间 `"YYYY-MM-DD HH:MM:SS"`，差异） | `"2026-08-31T07:05:00.000Z"` |
| 价格类 | number；个股 K 线 OHLC 四舍五入 4 位、`amount` 2 位（`lib/market.ts` 的 `r4`/`r2`）；指数/ETF K 线为 Decimal 直转 number（不额外取整） | `13.42` |
| `volume` | number（库内 BigInt 直转） | `2345600` |
| 空值 | JSON `null`（无 NaN） | `"amount": null` |

### 3.5 复权口径（沿用旧领域语义）

- `adjust_mode`：`forward`（前复权，默认）/ `backward`（后复权）/ `none`。
- 前复权 `×(f / 窗口内最新 f)`，后复权 `×f`；OHLC 与 `amount` 同步缩放，`volume` 不变；任一因子缺失（全窗无因子或末位因子为 0/null）→ 按不复权处理（等价旧 FR-IND-006）。
- 前复权基准为**返回窗口内最后一根的因子**（读取期现场计算，与旧 `kline_query` 语义一致）。

## 4. 旧端点 → 新去向总表

旧系统 35 个端点（下表 36 行 = 旧矩阵 35 行 + `21b`，profile GET/PATCH 拆两行）的逐条去向：

| # | 旧端点 | 去向 | 说明 |
| --- | --- | --- | --- |
| 1 | GET /api/health | 已废弃 | 新架构无应用层健康端点；部署探活由平台/进程层承担。如容器编排需要可再补一条 route |
| 2 | GET /api/auth/registration-status | 待迁移 | 配置键已迁至 `qp_setting` 的 `registration.open`（`lib/settings.ts::REGISTRATION_OPEN_KEY`）；注册开关的查询端点与注册页门控逻辑未实现 |
| 3 | POST /api/auth/register | 已实现（新形态） | better-auth `POST /api/auth/sign-up/email` + 前端 `signUpAction`；改用邮箱注册，需邮箱验证（`requireConfirmation: true`）。旧邀请门控部分见 #15–17 |
| 4 | POST /api/auth/login | 已实现（新形态） | better-auth `POST /api/auth/sign-in/email` + `signInAction`；用户名登录改为邮箱登录 |
| 5 | POST /api/auth/refresh | 已废弃 | better-auth 持久会话自动续期，无显式 refresh 端点与前端刷新代码 |
| 6 | POST /api/auth/logout | 已实现（新形态） | better-auth `POST /api/auth/sign-out` + `signOutAction`；同时删服务端 Session 行 |
| 7 | GET /api/auth/me | 已实现（新形态） | better-auth `GET /api/auth/get-session`，返回 `{session, user}`，user 含 `role`/`nickname`/`isActive`（customSession 注入） |
| 8 | POST /api/auth/change-password | 已实现（新形态） | better-auth `POST /api/auth/change-password` + `changePasswordAction`（body：`currentPassword`/`newPassword`） |
| 9 | GET /api/auth/profile | 已实现（新形态） | `/profile` 页面 + 会话信息（`get-session` / `(app)/layout` 注入的用户数据），无独立 REST 端点 |
| 10 | PATCH /api/auth/profile | 已实现（新形态） | `lib/actions/profile.ts` Server Actions：`updateNicknameAction`、`updateUsernameAction`（改 `name`，非登录邮箱），走 `context.db.user` 访问控制（self-or-admin） |
| 11 | GET /api/admin/users | 由 /admin 管理台提供 | AdminUI `User` list（含 role/nickname/isActive 扩展字段与 Session/Account 关联视图） |
| 12 | PATCH /api/admin/users/{id} | 由 /admin 管理台提供 | AdminUI User 编辑（Server Actions）；role 字段仅 admin 可改；旧"最后管理员保护"规则是否保留【待定】 |
| 13 | DELETE /api/admin/users/{id} | 由 /admin 管理台提供 | AdminUI User 删除；访问规则 self-or-admin（`opensaas.config.ts`） |
| 14 | POST /api/admin/users/{id}/reset-password | 已废弃 | 由用户自助流程替代（`/forgot-password` → 邮件 → `/reset-password`，better-auth `forget-password`/`reset-password` 端点）；管理员代重置密码【待定】 |
| 15 | POST /api/admin/invitations | 待迁移 | 新系统用 better-auth 邮箱验证（`Verification` list）承接"控制谁能注册"的一部分；邀请链接机制（token 明文一次性下发、SHA-256 存储）无对应实现 |
| 16 | GET /api/admin/invitations | 待迁移 | 同上 |
| 17 | POST /api/admin/invitations/{id}/revoke | 待迁移 | 同上 |
| 18 | GET /api/admin/settings | 由 /admin 管理台提供 | AdminUI `SystemSetting` list（表 `qp_setting`；现有键：`registration.open`、`log.retention.days`） |
| 19 | PATCH /api/admin/settings | 由 /admin 管理台提供 | AdminUI SystemSetting 编辑；删除被 ACL 禁止 |
| 20 | POST /api/data/sync/{stock_code} | 待迁移 | akshare 同步管线未移植 |
| 21 | GET /api/data/stock/{code}/daily | 已实现（新路径） | `GET /api/market/stock/{code}`，见 5.2 |
| 21b | GET /api/data/stocks/search | 已实现（新路径） | `GET /api/market/stocks/search`，见 5.1 |
| 22 | POST /api/data/import/batch | 待迁移 | 批量导入器（限速/熔断/防重入）未移植 |
| 23 | POST /api/data/import/retry | 待迁移 | 失败重试管线未移植（`import_errors` 表仍在） |
| 24 | GET /api/data/import/progress | 待迁移 | 进度轮询随导入器一并设计 |
| 25 | GET /api/data/index/{code}/daily | 已实现（新路径） | `GET /api/market/index/{code}`，见 5.4 |
| 26 | GET /api/data/etf/{code}/daily | 已实现（新路径） | `GET /api/market/etf/{code}`，见 5.3（响应不再含 `adj_factor`） |
| 27 | GET /api/data/etfs | 已实现（新路径） | `GET /api/market/etfs`，见 5.5（返回裸数组） |
| 28 | GET /api/indicators/{t}/{c}/macd | 已废弃 | 并入合并接口 `GET /api/market/indicators/{assetType}/{code}`（MACD 字段内含），单指标端点不再单设 |
| 29 | GET /api/indicators/{t}/{c}/rsi | 已废弃 | 同上 |
| 30 | GET /api/indicators/{t}/{c}/boll | 已废弃 | 同上 |
| 31 | GET /api/indicators/{t}/{c}/all | 已实现（新路径） | `GET /api/market/indicators/{assetType}/{code}`，见 5.6（不再支持指标参数覆盖） |
| 32 | POST /api/market_regime/train/{market} | 待迁移 | HMM 训练管线（hmmlearn）未移植；查询端点可继续读旧训练产物 |
| 33 | POST /api/market_regime/train_all | 待迁移 | 同上 |
| 34 | GET /api/market_regime/states/{market} | 已实现（新路径） | `GET /api/market/regime/{market}`，见 5.7 |
| 35 | GET /api/market_regime/runs/{market} | 待迁移 | 未实现新端点（`regime_runs` 表仍映射可用）；查询历史 run 的暴露方式【待定】 |

统计：**已实现 14**（7 条市场 REST + 7 条认证/资料类新形态）、**由 /admin 管理台提供 5**、**待迁移 11**、**已废弃 6**。

## 5. 市场数据接口明细（已实现 7 条）

以下规格逐条提取自 route handler 与 `lib/market.ts` 实现。全部满足：**需登录**（`guard()`，401 详见 3.2）；每次调用记 qp_log 一条 `type=api`。

### 5.1 GET /api/market/stocks/search

代码联想搜索（按代码前缀；股票名称大面积为 NULL，故只按代码维度搜索——沿用旧领域语义）。

- **路径参数**：无。
- **查询参数**：

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `q` | string | `""` | 代码前缀；须为纯数字且 ≤6 位；空/非数字/超长一律返回 `[]`（不报 400，与旧一致） |

  `limit` 未暴露，固定取 20 条（差异：旧端点可调）。

- **成功响应** `200`——**裸数组**（差异：旧为 `{"stocks": [...]}` 包裹），按 code 升序：

```json
[
  { "code": "600000", "name": null, "market": "SH" },
  { "code": "600519", "name": "贵州茅台", "market": "SH" }
]
```

- **错误响应**：401（未登录）；无其他业务错误。

### 5.2 GET /api/market/stock/{code}

个股 K 线（日/周/月，读取期现场复权）。

- **路径参数**：`code`（A 股 6 位代码，如 `"600519"`）。
- **查询参数**：

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `period` | string | `daily` | `daily`/`weekly`/`monthly`，分别读 `stock_daily_klines`/`stock_weekly_klines`/`stock_monthly_klines`；**非法值静默回退 `daily`**（差异：旧返回 400） |
| `adjust_mode` | string | `forward` | `forward`/`backward`/`none`；**非法值静默回退 `forward`**（差异：旧返回 400） |
| `limit` | int | **250** | 见 3.3；`0` = 全量；给区间时被忽略 |
| `start` | date | 无 | 起始日（闭区间），`YYYY-MM-DD` |
| `end` | date | 无 | 结束日（闭区间） |

  区间不做"起始 ≤ 结束"校验：非法区间的表现是查不到行 → 400 无数据（差异：旧有专门 400 文案）；日期串格式非法的行为【待定】（构造 Invalid Date 后由 Prisma 层抛错 → 500，未验证）。

- **成功响应** `200`（数据升序，末位最新；OHLC 4 位小数、amount 2 位）：

```json
{
  "stock_code": "600519",
  "name": "贵州茅台",
  "market": "SH",
  "period": "daily",
  "adjust_mode": "forward",
  "data": [
    {
      "trade_date": "2026-08-28",
      "open": 1400.5,
      "high": 1418.6,
      "low": 1395.2,
      "close": 1412.0,
      "volume": 2345600,
      "amount": 3319000000.0
    }
  ]
}
```

  `name`/`market` 可为 `null`。周月线为"期末因子归一 raw"存储，读取期套用同一复权引擎（沿用旧语义）。`volume` 单位股、`amount` 单位元。
- **错误响应**：`404 {"detail": "股票代码不存在: 600519"}`；`400 {"detail": "该代码暂无daily行情数据: 600519"}`（代码在库但该周期无数据）。

### 5.3 GET /api/market/etf/{code}

ETF 日 K 线。

- **路径参数**：`etf_code`（如 `"510300"`）。
- **查询参数**：`limit`（int，默认 120，clamp 0..5000；`0` 返回空数组）。
- **成功响应** `200`（升序；数值 Decimal 直转，不额外取整；**不含 `adj_factor`**——差异：旧端点行内带复权因子）：

```json
{
  "etf_code": "510300",
  "name": "沪深300ETF",
  "tracks": "沪深300",
  "data": [
    { "trade_date": "2026-08-28", "open": 3.91, "close": 3.95, "high": 3.96, "low": 3.9, "volume": 4567800, "amount": 18000000.0 }
  ]
}
```

- **错误响应**：`404 {"detail": "ETF not found"}`。

### 5.4 GET /api/market/index/{code}

指数日 K 线。

- **路径参数**：`index_code`（如 `"000300"` 沪深300；库里另有 000001/399001/399006 等）。
- **查询参数**：`limit`（int，默认 120，clamp 0..5000；`0` 返回空数组）。
- **成功响应** `200`（升序；`amount` 常为 null）：

```json
{
  "index_code": "000300",
  "name": "沪深300",
  "data": [
    { "trade_date": "2026-08-28", "open": 4200.1, "close": 4215.7, "high": 4222.0, "low": 4190.3, "volume": 198765000, "amount": null }
  ]
}
```

- **错误响应**：`404 {"detail": "Index not found"}`。

### 5.5 GET /api/market/etfs

全量 ETF 列表 + 最新收盘与日涨跌幅（无 K 线的 ETF 跳过——沿用旧语义）。

- **路径/查询参数**：无。
- **成功响应** `200`——**裸数组**（差异：旧为 `{"etfs": [...]}` 包裹），按 code 升序，`change_pct` 四舍五入 2 位：

```json
[
  { "code": "510300", "name": "沪深300ETF", "tracks": "沪深300", "latest_close": 3.95, "change_pct": 0.51 }
]
```

- **错误响应**：401；标的池为空时返回 `[]`。

### 5.6 GET /api/market/indicators/{assetType}/{code}

K 线 + 全部技术指标一次返回（前端图表渲染主接口，对应旧 `/indicators/{t}/{c}/all`）。指标含 MACD / RSI / Bollinger / Keltner / ATR 五类。

- **路径参数**：

| 参数 | 取值 | 说明 |
| --- | --- | --- |
| `assetType` | `etf` / `index` / `stock` | 其他值 `400 {"detail": "asset_type must be etf/index/stock"}` |
| `code` | 标的代码 | 如 `"510300"` / `"000300"` / `"600519"` |

- **查询参数**：

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `limit` | int | 120 | 最近 N 个交易日（clamp 0..5000） |
| `adjust_mode` | string | 按类型解析：`etf=forward`，`index/stock=none`（与旧调度器缓存写入口径一致） | 传非法值等同未传（回退缺省解析）；决定读哪个缓存桶与实时计算口径 |

  **差异**：旧端点的 `macd_fast/macd_slow/macd_signal/rsi_period/boll_period/boll_std` 参数覆盖**不再支持**，计算参数固定为默认值（`lib/indicators.ts`：MACD 12/26/9，RSI 14，BOLL 20/±2.0σ，Keltner 20/×1.5，ATR 14）。

- **取数双通道**（沿用旧语义）：优先读 `indicator_values` 预计算表（按 `assetType+code+adjustMode` 取最近 `limit` 条）；**任一缓存记录存在**即判定命中（`source: "db"`），K 线窗口内缺该日期的缓存行 → 指标字段为 `null`（K 线仍在）；无缓存 → 全量实时计算（`source: "realtime"`）。
- **成功响应** `200`（升序；实时值四舍五入：MACD/BOLL/Keltner/ATR 4 位、RSI 2 位）：

```json
{
  "code": "510300",
  "adjust_mode": "forward",
  "data": [
    {
      "trade_date": "2026-08-28",
      "open": 3.91, "high": 3.96, "low": 3.9, "close": 3.95, "volume": 4567800,
      "macd_dif": 0.0321, "macd_dea": 0.0287, "macd_hist": 0.0068,
      "rsi": 56.32,
      "boll_upper": 4.02, "boll_mid": 3.93, "boll_lower": 3.84,
      "keltner_upper": 4.05, "keltner_mid": 3.94, "keltner_lower": 3.83,
      "atr": 0.0521
    }
  ],
  "source": "db"
}
```

- **错误响应**：`400` asset_type 非法；`404` 标的不存在（`"ETF not found"` / `"Index not found"` / `"Stock not found"`）或无 K 线（`"No kline data"`）。
- **指标口径**（`lib/indicators.ts`，复刻旧 `ta.py`）：MACD DIF=EMA(fast)−EMA(slow)、DEA=EMA(signal)(DIF)、HIST=(DIF−DEA)×2；RSI Wilder 平滑（ewm alpha=1/period）；BOLL 中轨 SMA、上下轨 ±std_dev×样本标准差（ddof=1）；TR 首行取 high−low，Keltner/ATR 滚动窗口未满返回 null。

### 5.7 GET /api/market/regime/{market}

某市场**最新一次 run** 的逐日状态序列（供图表着色与人工对照）。读取的是旧 Python 管线训练落库的产物（`regime_runs`/`regime_states`）；训练端点见【待迁移】。

- **路径参数**：`market`（如 `"A"` / `"HK"`；不校验枚举，库内无该市场 run 即 404）。
- **查询参数**：`limit`（int，默认 100，clamp 0..5000；返回最近 N 个交易日状态，升序）。
- **成功响应** `200`：

```json
{
  "market": "A",
  "run_id": 7,
  "trained_at": "2026-08-31T07:05:00.000Z",
  "algorithm": "hmm",
  "metrics": { "accuracy": 0.62, "ks": 0.41, "silhouette": 0.35, "episode_coverage": 0.88 },
  "states": [
    { "trade_date": "2026-08-28", "state_label": 0, "state_prob": 0.93 }
  ]
}
```

  字段语义沿用旧文档：`state_label` 为 HMM 簇编号（int，0..n_states−1；"平静/动荡"语义由调用方结合 metrics 与行情解释）；`state_prob` 为后验概率（可为 null）。`metrics` 为库内 JSON 原样透传。**差异**：`trained_at` 为 ISO 8601 UTC 全串（旧为服务器本地时间字符串）。
- **错误响应**：`404 {"detail": "无 A 的 run"}`——该市场从未训练。

## 6. 认证端点简表（better-auth）

`/api/auth/*` 由 catch-all handler 暴露 better-auth 全部内置端点。下表为主要端点（请求体字段取自 `lib/actions/auth.ts` 对 `auth.api.*` 的实际调用参数；响应序列化细节以 better-auth 1.7 为准【待定】）。POST 端点均要求同源 `Origin` 头（见 2.2）。

| 端点 | 方法 | 请求体 | 行为 |
| --- | --- | --- | --- |
| `/api/auth/sign-in/email` | POST | `{ email, password }` | 邮箱+密码登录；成功 `Set-Cookie` 会话 Cookie 并创建 Session 行（qp_log 记 `login`）；失败返回 better-auth 标准 APIError（4xx，具体码以 better-auth 为准，qp_log 记 `login_failed` 并按 email+ip 聚合） |
| `/api/auth/sign-up/email` | POST | `{ name, email, password }` | 注册（密码最短 8 位）；`requireConfirmation: true` → 需完成邮箱验证后方可登录。首个管理员由 `scripts/seed-admin.ts` 提升，普通注册默认 `user` 角色 |
| `/api/auth/sign-out` | POST | 无 | 删除会话（Cookie + 服务端 Session 行；qp_log 记 `logout`） |
| `/api/auth/get-session` | GET | 无（凭 Cookie） | 返回 `{ session, user }`；user 含 `role`/`nickname`/`isActive`（customSession 注入）。无会话返回空/null——取代旧 `/auth/me` |
| `/api/auth/forget-password` | POST | `{ email, redirectTo }` | 发起密码重置邮件（`redirectTo` 指回 `/reset-password`） |
| `/api/auth/reset-password` | POST | `{ token, newPassword }` | 凭邮件 token 重置密码 |
| `/api/auth/change-password` | POST | `{ currentPassword, newPassword }` | 修改密码（需会话） |
| 其余（`update-user`、`list-sessions`、`revoke-session`、验证邮件相关等） | — | — | better-auth 内置，未在本项目前端使用；完整清单以 better-auth 1.7 文档为准【待定】 |

## 7. 管理接口（/admin 管理台为主 + 一条监控 REST 端点）

管理功能以 `/admin`（OpenSaaS AdminUI，`app/admin/[[...admin]]/page.tsx`）经 **React Server Actions** 直接做 CRUD 为主，访问控制由各 list 的 `access.operation` 规则执行（拒绝是静默的：写操作返回 null，调用方需判空）；例外是研报入库监控的只读刷新端点 `GET /api/admin/reports/stats`（2026-12-06 新增，见 7.1）。六个 list：

| List | 表 | ACL（opensaas.config.ts 实测） | 说明 |
| --- | --- | --- | --- |
| `User` | better-auth User | query 需登录；update/delete **self-or-admin**；`role` 字段 create/update 仅 admin（防自封/自提权）；isActive/nickname 可改 | 旧 admin/users 三端点 + 旧 profile 管理的承接面；User 详情页内嵌 Session/Account 关联只读视图 |
| `Session` | better-auth Session | authPlugin 内置（以生成配置为准【待定】） | 会话审计/吊销入口 |
| `Account` | better-auth Account | authPlugin 内置【待定】 | 凭证账户行 |
| `Verification` | better-auth Verification | authPlugin 内置【待定】 | 邮箱验证 token（取代旧邀请机制的相邻功能） |
| `ApiLog` | `qp_log` | query/delete 仅 admin；**create/update 无规则 = 默认拒绝**（只许系统写入，管理台不可手改/手造，仅可查/删） | 见 2.5；列表页带"清理过期日志"批量动作（按 `log.retention.days`） |
| `SystemSetting` | `qp_setting` | query/create/update 仅 admin；**delete 无规则 = 默认拒绝**（配置只可增改，不可删） | 现有键：`registration.open`、`log.retention.days` |

### 7.1 GET /api/admin/reports/stats（研报入库监控，admin only）

研报监控页 `/admin/reports` 的刷新端点（2026-12-06 新增）：一次返回健康概览、最新入库流水、管道任务三块只读聚合。数据层 `lib/reports-admin.ts`（server-only），全程 SELECT，**无任何写操作**。

- **方法/权限**：GET；第一行 `guard(request)`（session 校验 + qp_log 审计，每次调用记一条 `type=api`，未登录也记 `status=401`）。无 session → `401 {"detail":"Not authenticated"}`；已登录非 admin → `403 {"detail":"需要管理员权限"}`。
- **路径/查询参数**：无。
- **成功响应** `200`：`{ overview, recent, pipeline }`——

```json
{
  "overview": {
    "totalAll": 369560,
    "totalAnalyzed": 369560,
    "analyzedShare": 100.0,
    "todayCount": 1523,
    "yesterdayCount": 2871,
    "latestIngestAt": "2026-12-06T03:02:11.000Z",
    "latestIngestAgeMinutes": 42,
    "sevenDayCount": 19298,
    "sevenDayStocks": 231,
    "dailyCounts": [
      { "date": "2026-11-23", "count": 1405 },
      { "date": "2026-12-06", "count": 1523 }
    ]
  },
  "recent": [
    {
      "id": 369560,
      "stockCode": "600519",
      "stockName": "贵州茅台",
      "title": "……（研报标题原文，可 null）",
      "broker": "中信证券",
      "rating": "买入",
      "ratingTier": "buy",
      "targetPrice": "23.94",
      "publishDate": "2026-12-05",
      "createdAt": "2026-12-06T03:02:11.000Z",
      "analyzed": 1,
      "forecastCount": 4
    }
  ],
  "pipeline": {
    "windowHours": 24,
    "summary": [
      { "status": "done", "count": 5120, "hasError": 0 }
    ],
    "recent": [
      {
        "id": 998,
        "taskType": "sina_report",
        "status": "done",
        "createdAt": "2026-12-06T03:02:05.000Z",
        "startedAt": "2026-12-06T03:02:06.000Z",
        "finishedAt": "2026-12-06T03:02:09.000Z",
        "durationSeconds": 3,
        "error": null
      }
    ]
  }
}
```

  （`recent` 固定最新 50 篇、`pipeline.recent` 最近 20 条、`dailyCounts` 固定 14 天，示例均截取。）

字段说明（与 `lib/reports-admin.ts` 的 `ReportOverview`/`LatestPublishedRow`/`PipelineView` 类型一一对应）：

| 块 | 字段 | 语义 |
| --- | --- | --- |
| overview | `totalAll` / `totalAnalyzed` / `analyzedShare` | reports 全表行数 / `analyzed=1` 行数 / 后者占比百分数（两位小数） |
| overview | `todayCount` / `yesterdayCount` | 上海自然日当日/昨日入库数（SQL 侧 `CURDATE()`，见下「时间口径」） |
| overview | `latestIngestAt` / `latestIngestAgeMinutes` | 最新一篇入库时间与距今分钟数（钳非负）；空库为 null |
| overview | `sevenDayCount` / `sevenDayStocks` | 近 7 个自然日入库篇数 / 覆盖股票数 |
| overview | `dailyCounts` | 近 14 天每日入库 `{date, count}`，升序、空日补 0、末位 = DB 今天 |
| recent[] | `stockCode` / `stockName` | 报告股票代码与 stocks 表简称映射（缺名/无代码为 null） |
| recent[] | `rating` / `ratingTier` | 券商评级原文 / 归一化档位（buy/outperform/neutral/underperform/sell/unrated，`lib/rating.ts`） |
| recent[] | `targetPrice` / `publishDate` | 目标价（字符串原样）/ 发布日期 `"YYYY-MM-DD"` |
| recent[] | `createdAt` / `analyzed` / `forecastCount` | 入库时间（ISO）/ 分析标记 / reports_forecast 该报行数（groupBy 计数） |
| pipeline | `windowHours` / `summary[]` | 统计窗口（固定 24 小时）/ 近 24h 按 status 聚合（`count` 条数、`hasError` 为 error 非空条数），按 count 降序 |
| pipeline.recent[] | `durationSeconds` / `error` | started→finished 秒数（缺一为 null）/ 错误摘要（截 200 字符，无错为 null） |

- **时间口径（重要）**：库内 `reports.created_at`/`tasks.*` 存的是上海墙钟 naive（DDL 默认 `CURRENT_TIMESTAMP` 落库），本端点返回的 `latestIngestAt`/`createdAt`/`startedAt`/`finishedAt` 已减 8h 归一为**真实 UTC 时刻**的 ISO 8601 串；`dailyCounts[].date`/`publishDate` 为墙钟日期 `"YYYY-MM-DD"`。口径详情见 `docs/session.md` 第 9 节。
- **错误响应**：`401`（未登录）、`403`（非 admin）；聚合抛错时 `errorResponse` 兜底 `500 {"detail":"Internal server error"}`。
- **性能**：36.9 万行 reports 下三聚合合计实测 <1.5s（`created_at` 无索引，全表扫但 RDS 缓冲池热；监控页默认 60s 自动刷新）。

## 8. 待迁移端点（形态未定）

以下旧端点的业务逻辑尚未移植到新项目，最终接口形态未定（是否保留 REST 触发式、改 Server Action、或交给外部任务调度，均待设计）：

- **数据同步/导入**：`POST /api/data/sync/{stock_code}`、`POST /api/data/import/batch`、`POST /api/data/import/retry`、`GET /api/data/import/progress`——旧 akshare 抓取 + 限速/熔断/防重入管线（待迁移，按现有接口与数据库设计重新实现）。
- **regime 训练**：`POST /api/market_regime/train/{market}`、`POST /api/market_regime/train_all`、`GET /api/market_regime/runs/{market}`——hmmlearn 管线与训练历史查询。查询端点 5.7 已可读旧训练产物，但无法在新系统触发重训。
- **注册开关查询**：`GET /api/auth/registration-status`（配置键已迁 `qp_setting`，端点与门控未实现）。
- **邀请机制**：`POST/GET /api/admin/invitations`、`POST .../revoke`。

迁移时应保留的旧领域语义：分页截断（超量不报错、截到上限）、防重入 409（同任务运行中再触发）、训练 run 追加式记录、导入失败 `retried_at` 断点续传等——这些语义在旧系统已验证，移植时按同等语义重新实现，具体细节以移植时的设计文档为准。

## 9. 前端调用约定

取代旧文档的「前端 axios 契约」。新前端无 axios、无拦截器、无 token 刷新代码：

- **客户端组件 → API**：统一走 `lib/api-client.ts::apiGet<T>(url)`——同源 `fetch`（Cookie 自动携带），非 2xx 时解析响应体 `detail` 抛 `Error`（无 detail 则 `请求失败 (状态码)`）；展示层用 `errText(e)` 取文案。目前仅 GET 封装。
- **Server Component / Server Action → 数据层**：服务端代码在 `getSession()` 校验后**直接调 `lib/market.ts` 的函数**（`getStockKlines`/`getEtfList`/…），不经 HTTP 自调用——这是新架构的首选路径（省一次序列化往返）；route handler 是给客户端组件/外部调用方用的薄封装。
- **认证操作**：登录/注册/改密/重置/登出一律经 Server Actions（`lib/actions/auth.ts`），浏览器不直接请求 `/api/auth/*`（ADR-0020）。
- **错误展示**：401（会话过期）目前无全局拦截——`(app)` 布局在导航/刷新时兜底重定向 `/sign-in`；`apiGet` 抛出的 detail 直接由页面展示。若后续需要可加统一 401 处理【待定】。

已建页面对端点的实际消费：

| 前端模块 | 调用 |
| --- | --- |
| `components/stock-search.tsx` | `GET /api/market/stocks/search?q=` |
| `app/(app)/page.tsx`（仪表盘） | `GET /api/market/index/{code}?limit=250`、`GET /api/market/regime/A?limit=250`（状态色带 + 切换标记） |
| `app/(app)/stock/page.tsx` | `GET /api/market/stock/{code}?period=&adjust_mode=&limit=`（窗口 120/250/500/全部） |
| `app/(app)/etf/page.tsx` | `GET /api/market/etfs`、`GET /api/market/etf/{code}?limit=250` |
| `app/(app)/indicators/page.tsx` | `GET /api/market/indicators/{assetType}/{code}?limit=&adjust_mode=` |
| `app/(app)/profile/page.tsx` | `updateNicknameAction` / `updateUsernameAction`（Server Actions，无 HTTP） |
| `/sign-in`、`/sign-up`、`/forgot-password`、`/reset-password` | `signInAction` 等 Server Actions（无 HTTP） |

## 10. 关键设计决策

### 10.1 httpOnly Cookie session（沿用并简化）

旧系统选择 httpOnly Cookie 的理由（防 XSS 窃取、浏览器自动携带）全部延续；better-auth 的持久服务端会话进一步消灭了 refresh token 与前端刷新调度（旧 5.1/5.5 节讨论的 access/refresh claims 同构问题随之消失）。代价与对策：跨源部署需在 better-auth 配置 `trustedOrigins`（当前全站同源，未配置）；CSRF 依赖 SameSite=Lax + Origin 校验。

### 10.2 参数校验从"拒绝"改为"回退"

旧 FastAPI/pydantic 对非法参数返回 422/400；新 route handler 采用 `intParam` 静默回退默认值、`period`/`adjust_mode` 非法值静默取默认。理由：行情页的控件都是受控枚举，正常前端不会产生非法值；回退策略让接口对手滑调用更宽容。**调用方契约需按 3.3 表格理解**，不要依赖 4xx 来发现参数错误。若后续需要严格校验，应在 route handler 显式添加。

### 10.3 鉴权失败与登录失败的状态码语义分离

- 业务 API 未登录：统一 `401 {"detail":"Not authenticated"}`（`guard()`）。
- 登录失败（凭证错误）：better-auth 标准 APIError（由 better-auth 决定状态码），经 Server Action 转成 `{success:false,error}`，前端不依赖具体状态码。旧系统"登录失败故意用 400 避免触发 401 刷新"的权衡（旧 5.2 节）在新架构中不存在——没有 401 拦截器可以被误触发。

### 10.4 limit=0 的语义不一致（已知留白）

个股路由 `limit=0` = 全量（沿旧语义），而 etf/index/indicators/regime 路由 `limit=0` 是 `take 0`（空结果或 404）。这是 `intParam` 统一 clamp 与旧"个股特例"叠加的结果；调用方应避免传 0（前端窗口控件中"全部"仅对个股路由发送 `limit=0`）。如需统一，可在各 route 显式处理。

### 10.5 审计日志绕过访问控制（有意为之）

`writeApiLog` 用 raw Prisma 直写 `qp_log`，不经 opensaas context——因为普通用户的 API 请求/登录事件也必须留痕，而 ApiLog list 的 ACL 只允许 admin 查询。写入点是 better-auth hooks 与 `guard()`，业务代码不直接调用。

## 11. 验证记录

- **提取方式**：逐文件通读 `app/api/market/**/route.ts` 7 个 handler 与 `lib/api-guard.ts`（guard/errorResponse/intParam）、`lib/market.ts`（全部响应形状、错误消息与状态码、复权与缓存逻辑）、`lib/indicators.ts`（指标口径与默认参数）、`lib/logger.ts` + `opensaas.config.ts`（审计日志 hooks、rate limit、customSession、六个 list 的 ACL）、`lib/auth.ts` 与 `lib/actions/{auth,profile}.ts`（认证调用链）、`lib/api-client.ts` 与 `app/(app)/**` 页面（前端消费清单）。
- **未验证、标注【待定】的行为**：better-auth 内置端点的完整清单与精确响应序列化；会话 Cookie 精确有效期/续期参数（better-auth 默认值未覆盖）；rate limit 的窗口与限额数值；`Session`/`Account`/`Verification` 三个 list 的具体 ACL（authPlugin 生成，未逐条核对）；`start`/`end` 传非法日期串的行为；旧"最后管理员保护"规则在 AdminUI 中的保留情况。
- **文档中不含任何真实凭据**；数据库连接串以 `.env` 的 `DATABASE_URL` 为准，不在本文档展开。

## 12. 变更日志

| 日期 | 版本 | 变更说明 |
| --- | --- | --- |
| 2026-12-06 | v3.3 | 新增管理 REST 端点 `GET /api/admin/reports/stats`（研报入库监控，admin only 只读聚合：overview 健康概览含 14 天日计数 / recent 最新 50 篇流水含评级归一档位与预测行数 / pipeline 近 24h 任务聚合 + 最近 20 条；guard 审计 + 非 admin 403），见 7.1。配套页面 `/admin/reports` 与数据层 `lib/reports-admin.ts`；时间口径：库内为上海墙钟 naive 存储端点返回真实 UTC ISO（详见 session.md 第 9 节）。回归 `scripts/verify-report-monitor.mts` 13 断言 + 2 条件项（抓出并修复 `$queryRaw` 数组 IN 恒 0 bug）。 |
| 2026-11-15 | v3.2 | 新增第 9/10 条市场端点（研报消费层）：`GET /api/market/reports/{code}/consensus?window=0|90|180|365`（目标价统计 + 归一化评级分布 + 盈利预测按年一致预期）与 `GET /api/market/reports/{code}/timeline?start&end&broker&limit&order`（个股机构观点时间线，评级归一化 + 目标价解析）。归一化引擎 lib/rating.ts（446 种原始评级→5 档+未评级，含信心后缀/短长期/A-H 三维派生）。回归 scripts/verify-reports.mts 11 断言。 |
| 2026-11-15 | v3.1 | 新增第 8 条市场端点 `GET /api/market/valuation/{code}`（FCFF 估值变化曲线：逐月一致预期折现的每股内在价值 vs 前复权月收盘 + 最新一期分解；可选 query 覆盖 r/g/reinvest/horizon/window，范围见路由注释；数据源 reports/reports_forecast）。回归 scripts/verify-valuation.mts。 |
| 2026-11-06 | v3.0 | 迁移到 quant-pilot-next 并全文按新代码重写：技术栈改为 Next.js 16 route handlers + better-auth 1.7 + OpenSaaS 0.41；新增「旧端点 → 新去向」总表（36 行：已实现 14 / admin 承接 5 / 待迁移 11 / 废弃 6）；市场数据 7 条端点完整规格（`/api/market/stocks/search`、`stock/{code}`、`etf/{code}`、`index/{code}`、`etfs`、`regime/{market}`、`indicators/{assetType}/{code}`）；鉴权章节重写为 better-auth cookie session（sign-in → set-cookie → get-session → sign-out、rate limit/DISABLE_RATE_LIMITING、Origin 校验、qp_log 审计）；管理章节改为 /admin AdminUI + Server Actions（六 list ACL）；前端章节改为 fetch/Server Action 调用约定；删除 JWT/refresh/axios 401 单飞等旧机制（替代关系见文首迁移注记）。主要行为差异：个股 limit 默认 100→250 且上限 5000、给 start/end 时 limit 失效、非法参数静默回退（无 422）、etfs/search 返回裸数组、ETF K 线不含 adj_factor、regime trained_at 改 ISO 8601 UTC、指标参数不可覆盖。旧仓库 v1.0–v2.5 历史随旧项目废弃，不再保留。 |
