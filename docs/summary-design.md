---
title: "概要设计文档"
type: docs
date: 2026-11-06
---

# 概要设计文档

> 本文档是 quant-pilot-next 的概要设计：讲清楚系统长什么样（架构、模块清单、横切约定），不展开模块内部实现细节。部署运维细节另见 `docs/deployment.md`，数据库与接口设计文档同在 `docs/` 下。旧系统（FastAPI + Vue3）的详细设计不在本文复制——已实现部分按新代码写实；待迁移模块只列清单，将来移植时按现有数据库设计与已实现接口重新设计。按 2026-11-06 代码现状撰写，未确认的实现标【待定】，不编造。

## 迁移注记（2026-11-06）

1. **载体更换**：旧 FastAPI + Vue3 SPA 双容器 → 单一 Next.js 应用（App Router + React 19 + OpenSaaS Stack 0.41 + better-auth 1.7 + Prisma 7 adapter-mariadb + TailwindCSS 4 + pnpm，TS strict 无 `any`/断言）。数据库不变：同一阿里云 RDS `stockdb`。
2. **文档定位**：本文由旧系统详细设计文档迁移压缩而来，概要级；旧 KDD/TD 编号续用并精炼标注现状（§6/§7）。
3. **认证替换**：自研 JWT 双 token + 邀请制 → better-auth session cookie（邀请机制未迁移；`registration.open` 键已落库但暂无消费方，见 TD-16）。旧 `users`/`invitations`/`system_settings` 表已删（备份在 `prisma/legacy/`），新增 `qp_log`/`qp_setting` 两表。
4. **已实现**：认证全链路、管理台、审计日志、行情只读 API 7 条、行情前端五页（仪表盘/个股/ETF/指标/个人设置）与指标实时计算的 TS 复刻。
5. **范围决策（2026-12-04）**：数据源接入、批量导入、scheduler 定时同步、market_regime ML 训练全部取消（§3.2）——库内行情数据为静态存量，TD-14 的"旧服务维持数据"依赖随之解除。指标写入侧已完成移植（lib/recalc.ts / lib/adjust.ts / lib/aggregation.ts，verify-indicators.mts 回归通过）；RSI 口径修正（ewm alpha=1/period，原实现误用 span）。

## 1. 概述与代码地图

### 1.1 定位与读者

读者为维护本项目的工程师（含 AI 代理）。原则：概要级——每模块只说"职责 + 关键约定 + 状态"；实现细节查代码；技术债如实记录（§7）。

### 1.2 代码地图（仓库根相对路径）

```
├── opensaas.config.ts            # 配置中心: authPlugin(better-auth 选项/钩子/ACL) + ApiLog/SystemSetting list + legacy 模型注入
├── app/
│   ├── layout.tsx · theme.css    # 根布局; .qp-theme「行情纸面」主题 token（红涨绿跌/藏蓝/宋体/朱印 + 暗色）
│   ├── (app)/                    # 登录保护路由组: layout(服务端重定向) + page(仪表盘) + stock/ + indicators/ + etf/ + profile/
│   ├── sign-in|sign-up|forgot-password|reset-password/page.tsx   # better-auth 表单页（公开）
│   ├── admin/[[...admin]]/       # AdminUI 挂载(仅 admin; 中文两层分组侧栏; 日志页顺带清理过期日志 1h 节流) + loading.tsx
│   └── api/
│       ├── auth/[...all]/route.ts        # better-auth handler（GET/POST）
│       └── market/                        # 行情路由 ×7: stocks/search · stock/[code] · etfs · etf/[code] ·
│                                          #   index/[code] · indicators/[assetType]/[code] · regime/[market]
├── components/                   # kline-chart · indicator-chart · app-nav · stock-search · segmented · page-header · profile-forms
├── lib/
│   ├── auth.ts                   # better-auth 实例 + getSession()
│   ├── prisma.ts                 # 行情/legacy Prisma 客户端（globalThis 单例; 服务端专用）
│   ├── market.ts                 # 行情数据层('server-only': MarketError/复权/K线/ETF列表/指标页/regime 查询)
│   ├── indicators.ts             # 五类指标 TS 纯函数（复刻旧 ta.py 口径）
│   ├── valuation.ts              # FCFF 估值引擎 (纯函数: 缺失字段推导 + 逐月折现)
│   ├── reports.ts                # 研报数据层 (只读 reports/reports_forecast, 装配估值曲线)
│   ├── rating.ts                 # 评级归一化 (446 种 → 5 档 + 信心/短长期/A-H 维度)
│   ├── consensus.ts              # 一致预期聚合 (目标价/评级分布/分年预测)
│   ├── api-guard.ts              # guard() 登录校验+审计 · errorResponse · intParam
│   ├── api-client.ts             # 客户端 apiGet/errText
│   ├── logger.ts                 # qp_log 写入（登录失败 10min 聚合）
│   ├── settings.ts               # qp_setting 读写 + purgeExpiredLogs
│   └── actions/                  # server actions: auth · users · profile
├── prisma/
│   ├── legacy-models.ts          # 15 个旧表 1:1 Prisma 映射（禁改铁律，KDD-14）
│   └── legacy/                   # schema.sql(DDL 快照基准) + 删表前备份 JSON ×2
├── scripts/                      # 23 个脚本: 回归 ×2(e2e-logging/verify-acl) + 迁移/种子/校验/运维探针（§3.1）
├── .opensaas/                    # pnpm generate 生成物（context/types/prisma-client），不入库
└── .env.example · package.json · CLAUDE.md
```

## 2. 系统架构

### 2.1 组件图

```mermaid
graph TB
    subgraph browser["浏览器"]
        RC["React 客户端组件<br/>（图表/表单, fetch 同源 /api/*）"]
    end
    subgraph next["单一 Next.js 应用（node 进程）"]
        RSC["RSC 页面（(app) 组 / 登录页 / /admin）"]
        SA["Server Actions（登录/改密/资料）"]
        API["Route Handlers<br/>/api/auth/[...all] + /api/market/* ×7（guard 统一校验+审计）"]
        AUTH["better-auth（session cookie · customSession 补 role · hooks 审计）"]
        CTX["OpenSaaS 访问引擎 getContext(session)"]
        SVC["服务层 lib/*（market·indicators·settings·logger）"]
    end
    subgraph rds["阿里云 RDS MySQL stockdb"]
        AUT[("auth 面: user/session/account/verification<br/>+ qp_log + qp_setting（opensaas list, 带 ACL）")]
        MKT[("行情面: stocks/indices/etfs/funds/instruments<br/>+ *_daily_klines + indicator_values<br/>+ import_errors/regime_*（legacy 1:1, 无 ACL）")]
    end
    browser --> RSC
    browser --> SA
    browser --> API
    RSC --> CTX
    SA --> AUTH
    API --> AUTH
    API --> SVC
    RSC --> SVC
    CTX --> AUT
    SVC --> MKT
```

要点：单一 Next.js 应用，无独立后端、无 nginx 前置（生产部署未搭建）；外部数据源已决策不接入（2026-12-04），库内行情为静态存量（TD-14 已消解）。

### 2.2 双数据面（KDD-13）

| 面 | 数据 | 访问路径 | 访问控制 |
| --- | --- | --- | --- |
| auth/审计/配置 | User/Session/Account/Verification + ApiLog(`qp_log`) + SystemSetting(`qp_setting`) | `getContext(session)` → `context.db.*`（生成客户端） | 访问引擎：每个 operation 必须有规则，**无规则默认拒绝**，拒绝静默返回 null/[] |
| 行情（legacy） | 15 个旧表 1:1 映射（`prisma/legacy-models.ts` 注入生成 schema） | `lib/prisma.ts` 裸客户端（服务层封装在 `lib/market.ts`，`'server-only'`） | 无引擎介入——调用方必须先过 session 校验（guard/RSC 布局）；legacy 模型**列/索引禁改**（改动会让 `pnpm db:push` ALTER 生产表，KDD-14） |

### 2.3 请求生命周期

- **页面（RSC）**：`(app)` 组请求先过 `app/(app)/layout.tsx`——`getSession()` 为 null → 服务端 `redirect('/sign-in')`；通过后页面组件在服务端直调 `lib/market.ts`（进程内函数调用，零 HTTP）或 `context.db.*`；
- **API**：`/api/auth/[...all]` 转发 better-auth handler；`/api/market/*` 每条路由第一行 `guard(request)`（session 校验 + fire-and-forget 写 qp_log），无 session → `401 {detail}`；业务体 try/catch → `errorResponse`；
- **Server Action**：登录/注册/改密表单 → `lib/actions/auth.ts` 内直接 `auth.api.*`（服务端内部调用，cookie 经 nextCookies 持久化）；失败不抛，返回 `{success:false, error}`；
- **客户端取数**：'use client' 组件用 `apiGet`（原生 fetch 同源 `/api/*`，非 2xx 抛 `Error(detail)`）。

### 2.4 认证链路全貌

1. 登录：`/sign-in` 表单 → `signInAction` → `auth.api.signInEmail` → 校验（口令哈希、rate limit）→ 建 session 行 + httpOnly cookie（`session.create.after` 记 login 日志）；失败 `hooks.after` 记 login_failed（email+ip 10 分钟窗口聚合 count+1）。直接 `POST /api/auth/*` 与 action 两条入口审计等价；
2. role 注入：`sessionFields: ['userId','email','name','role']` + customSession 每次从 user 表回查 role/nickname/isActive——降级/停用即时生效；缺任一环节 `isAdmin` 永远拒绝；
3. 权限判定：页面 = 布局重定向（admin 页再查 role，非 admin 回首页）；API = guard；数据 = 访问引擎（无规则默认拒绝，KDD-15）；
4. 登出：`signOutAction` → 销毁 session 行（记 logout）+ 清 cookie。密码自助：`/forgot-password` → 邮件 token → `/reset-password`（邮件发送配置【待定】，TD-15）。

## 3. 模块清单

### 3.1 已实现模块概要表

| 模块 | 职责一句话 | 关键约定 |
| --- | --- | --- |
| `opensaas.config.ts` | 全部 opensaas/better-auth 配置（选项、钩子、ACL、业务 list、legacy 注入） | 改后跑 `pnpm generate` → `pnpm db:push`（输出逐行审查，KDD-14） |
| `lib/auth.ts` | better-auth 实例 + `getSession()`（sessionFields 运行时读取） | token 仅存 httpOnly cookie；客户端无认证态 |
| `lib/prisma.ts` | legacy 行情 Prisma 客户端 | 仅服务端 session 校验后使用；dev 热重载 globalThis 单例 |
| `lib/market.ts` | 行情数据层：搜索/三表 K 线/ETF 列表/指标页/regime 查询 + 读取期复权 | `'server-only'`；领域异常 `MarketError(message,status)`；Decimal/BigInt 出口统一转 number 并截位 |
| `lib/indicators.ts` | MACD/RSI/BOLL/Keltner/ATR 纯函数（复刻旧口径：hist×2、Wilder、样本标准差、TR 首行 high−low） | 输入输出 `(number|null)[]`，无状态 |
| `lib/valuation.ts` | FCFF 估值引擎（纯函数）：研报预测缺失字段推导（净利↔EPS 经同报股本互推、缺口插值、显性期外衰减）+ 逐月无未来函数折现 | 股本=同报(净利/EPS)中位；FCFF≈净利×(1−再投率)；参数 r/g/再投/显性期可覆盖 |
| `lib/reports.ts` | 研报数据层（只读消费 report-crawler 的 reports/reports_forecast）：估值曲线装配（预测+前复权月线→引擎） | 量纲：净利/营收=亿元、EPS=元 |
| `lib/rating.ts` | 评级归一化纯函数：446 种原始评级→5 档+未评级，派生信心后缀/短期长期/A-H 三维 | 原值不覆盖；多股自由文本→unrated 不猜 |
| `lib/consensus.ts` | 一致预期聚合纯函数：窗口内目标价统计/评级分布/盈利预测按年中位均值 | 实时聚合不物化（量级毫秒级） |
| `lib/reports-admin.ts` | 研报入库监控聚合数据层（server-only 只读）：健康概览 / 最新 50 篇流水（含股票简称、逐报预测行数）/ 近 24h 管道任务 | 时间口径：DB 存上海墙钟 naive（CURRENT_TIMESTAMP 落库），自然日聚合在 SQL 侧 CURDATE()/DATE()，读出「伪 UTC」减 8h 归一；数组 IN 走模型 API（$queryRaw 数组参数静默失配） |
| `lib/api-guard.ts` | 行情路由统一 guard（校验+审计+401）、errorResponse、intParam | 未登录请求也记一条 status=401 的 api 日志 |
| `lib/logger.ts` / `lib/settings.ts` | qp_log 写入与聚合 / qp_setting 读写 + 过期日志清理 | 写日志 fire-and-forget，失败不影响业务 |
| `lib/actions/*` | 登录/注册/重置/改密/登出与用户资料 server actions | 失败返回 `{success:false,error}` 不抛 |
| `app/api/market/*` ×7 | 行情只读 API（清单见 §1.2） | handler 不写业务，一行转发 lib 层 |
| `app/admin/[[...admin]]` | AdminUI 脚手架挂载（原样不 fork，KDD-17） | 仅 admin；中文两层分组侧栏；ApiLog 页打开时顺带清理过期日志（1h 节流） |
| `app/(app)/*` + `components/*` | 行情前端五页与图表/导航组件 | 见 §4 |
| `scripts/*` | 回归 ×2（e2e-logging 23 断言 / verify-acl 14 断言）+ 一次性迁移（旧 auth 表→better-auth、system_settings→qp_setting，均先备份后删表）+ 校验/运维探针 | 详见 §5.5 与脚本头注 |

### 3.2 原待迁移模块（2026-12-04 范围决策后：多数取消，仅指标写入侧完成移植）

| 模块 | 职责一句话 | 状态 |
| --- | --- | --- |
| 数据源接入层（多源 registry） | 对接 baostock/akshare/国信三类免费源，按序回退 + 失败熔断，输出统一 schema 的行情数据 | **已取消 2026-12-04**（外部数据源不接） |
| normalizer / universe | 全源数据统一清洗对齐 schema；维护固定标的池（指数/ETF/沪深300 成分股） | **已取消 2026-12-04** |
| importer 限速批量导入 | 把标的池变成库内 K 线与元数据（并发限速、幂等 upsert、失败记录与断点重试） | **已取消 2026-12-04** |
| 指标写入侧（recalc） | 按口径全量重算并整体替换 indicator_values 缓存桶 | **已移植**：lib/recalc.ts（composeIndicatorFrame/整桶替换，DEFAULT_MODE_BY_TYPE 唯一口径）+ lib/adjust.ts（复权唯一实现）+ lib/aggregation.ts（周/月线期末因子归一聚合）；verify-indicators.mts 13/13 与库内旧值逐位一致。导入取消后无自动触发场景，手动回填入口不建 |
| market_regime ML 训练管线 | 特征 → 降维 → HMM 聚类（防泄漏设计）→ 分类校验 → 落库 regime_runs/regime_states | **已取消 2026-12-04**（hmmlearn 无 TS 等价实现，训练不做；读取侧已由 /api/market/regime 承接，存量数据只读） |
| scheduler 每日同步 | 每交易日收盘后增量同步固定池标的并重算指标（上海时区、跳周末） | **已取消 2026-12-04**（随数据源） |
| 定时/后台任务与运维 CLI | 批量导入、训练触发、存量回填等入口与任务生命周期管理 | **已取消 2026-12-04**（导入/训练均取消；验证类脚本 verify-indicators.mts 保留） |

库内行情数据自 2026-12-04 起为静态存量（TD-14 由"依赖旧服务维持"转为"接受静态"，不再有移植依赖）。

## 4. 前端概要

### 4.1 已实现（以代码实际状态为准）

- **公开页**：`/sign-in`、`/sign-up`、`/forgot-password`、`/reset-password`——`@opensaas/stack-auth/ui` 表单 + server actions，朱印品牌头；
- **行情五页（`(app)` 组，layout 服务端重定向保护）**：仪表盘（指数切换 + 日K + 市场状态色带/切换点标记 + 四摘要卡，仅 A 股）、个股K线（搜索/日周月/复权/窗口）、技术指标（资产类型/代码/复权/五指标开关，多窗格图）、ETF（列表 + 行展开日K 懒加载缓存）、个人设置（用户名/昵称/改密）；
- **管理台**：`/admin` AdminUI 六列表（用户/会话/账号/验证/日志/系统配置），中文两层分组侧栏；
- **研报入库监控页（2026-12-06）**：`/admin/reports`（admin only，只读；静态路由，复用共享侧栏 `app/admin/_components/admin-sidebar.tsx` 的「系统」组固定入口）——A 健康概览四卡 + 近 14 天每日入库 SVG 柱图、B 最新 50 篇流水（入库时间/发布日/代码三过滤 + 评级五档色点 + 逐报预测行数）、C 管道任务折叠区（默认收起）；服务端首屏直调 `lib/reports-admin.ts`（不走 HTTP），客户端经 `GET /api/admin/reports/stats` 60s 自动刷新（默认开可关）；「最近入库」距今 >6h 黄 / >24h 红；**只读铁律**：对 reports/reports_forecast/tasks/stocks 无任何写操作、无操作按钮；
- **图表**：Lightweight Charts 5.2——`kline-chart`（蜡烛红涨绿跌 + 成交量压底 + 状态色带背景 + 方向标记）、`indicator-chart`（v5 panes 多窗格：主图叠加 BOLL/Keltner，子图 MACD/RSI/ATR；null 转 whitespace 点）；
- **主题**：`.qp-theme`「行情纸面」——红涨绿跌（`--qp-up/down`）、藏蓝主色、宋体标题、朱印 `.qp-seal`、暗色双通道（系统偏好 + data-theme 显式）；
- **数据获取**：server component 直调 lib 层；client 组件 `apiGet` 原生 fetch（无 axios、无 401 刷新单飞——session cookie 长效，过期由布局重定向兜底）。

### 4.2 待建/待定页面

| 页面 | 状态 | 备注 |
| --- | --- | --- |
| 仪表盘 HK 市场切换 | 待建 | 依赖 ML 管线移植（现仅 A 股） |
| 邀请注册入口 | 待定 | better-auth 无邀请机制，是否自建待决策 |
| 批量导入触发/进度页 | 待建（随 importer 移植） | §3.2 |
| 训练触发页 | 待建（随 ML 管线移植） | §3.2 |

## 5. 横切设计概要

### 5.1 认证与安全

better-auth 全托管（口令哈希、httpOnly cookie、CSRF、rate limit、服务端 session 可吊销）；role 经 customSession 从库里实时补进 session（降级即时生效）；访问引擎无规则默认拒绝且拒绝静默（null/[]）；机密仅经 `.env`，代码/文档不得出现真实凭据。已知弱化：`registration.open` 未接线（TD-16）、`DISABLE_RATE_LIMITING` 生产误开即关防刷。

### 5.2 配置管理（双层）

- **`.env`（进程级）**：`DATABASE_URL`（两处消费：opensaas prismaClientConstructor 与 lib/prisma.ts）、`BETTER_AUTH_SECRET`、`BETTER_AUTH_URL`/`NEXT_PUBLIC_APP_URL`、`DISABLE_RATE_LIMITING`；
- **`qp_setting`（业务键值，管理台可改即时生效）**：`log.retention.days`（默认 5）、`registration.open`（seed 'false'，暂无消费方）；经 `lib/settings.ts` 读写；
- 旧系统其余运行超参（数据源 key、导入限速/熔断、训练与调度参数）随管线移植再定落点（建议业务可调项进 qp_setting、部署项进 .env）。

### 5.3 日志（console + qp_log 审计）

四类 `type`：`api`（guard 记每条行情 API，含未登录 401）、`login`/`logout`（databaseHooks，覆盖 auth.api 内部调用路径）、`login_failed`（hooks.after，仅 /sign-in/email 返回 APIError 时；同 email+ip 10 分钟窗口聚合一条 count+1）。清理按 `log.retention.days`：管理台日志页打开时（1h 节流）+「清理过期日志」批量动作。**better-auth 1.7 的 after 钩子必须返回 `{}`**，否则全部认证端点 500（KDD-16）。

### 5.4 错误处理

路由层：guard 401 `{detail}` → try/catch → `errorResponse`（`MarketError` 映射自带 status/message；其余 console.error + 500 不泄漏堆栈）。服务层抛 `MarketError` 不感知 HTTP；server action 失败返回 `{success:false,error}`；页面/布局用 redirect；客户端红条展示 `detail`，图表/列表失败静默空态。

### 5.5 测试现状

无单测框架。三层：`pnpm exec tsc --noEmit`（strict 类型即第一道回归）；`scripts/e2e-logging.mjs`（23 断言：日志四类+聚合+清理+管理台，HTTP 端到端，临时改密后恢复）；`scripts/verify-acl.mts`（14 断言：ACL 配置形状 + 访问引擎放行/拒绝）。待建：vitest + 指标/聚合纯函数单测、两脚本聚合进 `pnpm test` 与 CI、build 作发布门禁。

## 6. 关键设计决策（KDD，精炼）

旧编号现状一览：

- KDD-01 进程内调度器 / KDD-11 fire-and-forget 后台任务——随调度移植重新决策（单进程常驻 vs 外部触发器/队列）；
- KDD-02 单 worker——已随迁移消失（调度若迁回，等价"单实例"约束再立）；
- KDD-03 httpOnly Cookie 承载凭证——延续并由 better-auth 加强（服务端 session 可吊销，登出即失效）；
- KDD-04 无全局状态库 / KDD-05 Hash 路由——已随迁移消失（服务端会话 + App Router）；
- KDD-06 测试隔离绝不触生产库——原则延续，隔离载体待定（Prisma 无 create_all）；
- KDD-07 多源熔断进程内不持久化 / KDD-12 幂等写库只有 ODKU 与先删后插两种模式——待迁移沿用（表与 `uq_*` 唯一键都在现库）；
- KDD-08 同步 SDK 线程池 / KDD-10 baostock 主源+跳过东财接口——数据源层是否迁 Node 待定（Python SDK 生态）；
- KDD-09 ML 依赖可选加载——新架构下天然成立（训练不在 node 进程内）。

新增（迁移期）：

- **KDD-13 双数据面**：auth/配置走 opensaas list（强制 ACL），行情走 legacy Prisma 裸客户端（调用方自证 session）——判据：要 ACL/管理台 → list；映射既有生产表 → legacy；
- **KDD-14 legacy 表禁改铁律 + db push 人工审查**：legacy 模型必须与线上 DDL 完全一致（基准 prisma/legacy/schema.sql）；push 输出任何 drop/loss 即停；
- **KDD-15 ACL 省略规则 = 引擎默认拒绝 + UI 隐藏**：禁止删除的正确写法是省略 delete 规则；函数型规则（哪怕恒 false）反而显示删除 UI，点了才静默失败；
- **KDD-16 better-auth 1.7 after 钩子必须返回 `{}`**：框架无条件读返回值 headers，返回 undefined 全部认证端点 500；
- **KDD-17 AdminUI 脚手架原样挂载不 fork**：定制走官方槽位（navigation/bulkActions/listView），升级零冲突；代价是未开槽位 UI 不可改（TD-15）。

## 7. 技术债清单（精炼，含现状）

| 编号 | 债 | 现状 |
| --- | --- | --- |
| TD-01 | 无正式迁移体系 | 被新形态替代：generate + db push，安全靠 KDD-14 人工审查；migrate 基线未初始化 |
| TD-02 | token typ 可互换 | 已随迁移消失（better-auth 托管） |
| TD-03 | 登录失败 400 而非 401 | 已随迁移消失 |
| TD-04 | 后台任务无取消/状态 | 归入待迁移（随管线移植带防重入守卫重建） |
| TD-05 | 401 刷新单飞缺陷 | 已随迁移消失（无拦截器；长效 session） |
| TD-06 | 国信源 TLS 禁校验 | 归入待迁移（随数据源移植必须修复） |
| TD-07 | 依赖清单漂移 | 已随迁移消失（pnpm lock 单权威） |
| TD-08 | 旧 sync_stock 逐行 upsert | 归入待迁移（新 API 不复活该实现） |
| TD-09 | 调度重试语义缺口 + 个股不入每日同步 | 归入待迁移（随迁修复） |
| TD-10 | regime 多状态（K>2）标签语义错位 | **仍存在且移植到新前端**：STATE_NAMES/BAND_COLORS 只映射 0/1，label≥2 灰色「状态 N」 |
| TD-11 | 前端无测试/lint 工具链 | 仍存在（vitest/eslint 均无） |
| TD-12 | 旧前端死代码/契约漂移 | 已随迁移消失（Vue 废弃；IndicatorBar 类型完整） |
| TD-13 | 无自动化测试框架（新） | 仅 tsc + 两回归脚本，无 pnpm test/CI；指标口径回归不设防 |
| TD-14 | 行情数据完整性依赖旧导入（新，高） | **已消解（2026-12-04）**：外部数据源/导入/调度整体取消，库内行情接受为静态存量；不再依赖旧 Python 服务 |
| TD-15 | 脚手架硬编码英文 UI（新） | AdminUI 未开槽位处英文；`requireConfirmation: true` 已开但邮件配置未接，可能阻塞自助注册【待定】 |
| TD-16 | `registration.open` 无消费方 + seed-admin 脚本缺失（新） | 注册门控失效；config 注释引用的 scripts/seed-admin.ts 不存在（首管理员靠迁移脚本/手工 SQL） |
| TD-17 | 小型注释/实现漂移（新，低） | getEtfList 注释称窗口函数实为逐只 take:2（N+1，量级可接受） |

## 8. 验证记录（2026-11-06）

- **代码核对**：通读 `opensaas.config.ts`、`lib/` 全部模块与 actions、`app/` 全部页面与 8 条 route、`components/` ×7、`prisma/legacy-models.ts` 全量（对照 schema.sql 命名）、`package.json`/`.env.example`、两个回归脚本（断言数 23/14 按 check 调用核对）；
- **回归现状**：e2e-logging 23/23 通过；verify-acl 14/14 通过；`pnpm exec tsc --noEmit` 干净；
- **生成/推送约定**：改 opensaas.config.ts 后 `pnpm generate` → `pnpm db:push`，输出逐行审读，任何 drop/loss 即停（KDD-14）；
- **未验证项**：scripts/ 手工探针未逐个执行（按头注归类）；requireConfirmation 邮件链路未实测；生产部署未搭建。

## 9. 变更日志

| 日期 | 说明 |
| --- | --- |
| 2026-11-06 | 初版（概要设计）：由旧系统详细设计文档迁移压缩而来——架构载体更换为 Next.js + OpenSaaS/better-auth/Prisma；已实现/待迁移分列；旧 KDD-01~12 / TD-01~12 精炼标注现状，新增 KDD-13~17、TD-13~17。 |
| 2026-12-04 | 范围决策：数据源/导入/调度/regime ML 训练全部取消（§3.2 重写，TD-14 消解）；指标写入侧完成移植（lib/recalc.ts + lib/adjust.ts + lib/aggregation.ts），RSI 口径修正（ewm alpha=1/period），verify-indicators.mts 13/13 回归通过。 |
| 2026-12-06 | 新增研报入库监控页 `/admin/reports`（admin only，只读，§3.1/§4.1）：lib/reports-admin.ts 聚合数据层 + GET /api/admin/reports/stats 刷新端点 + 管理台共享侧栏（app/admin/_components/admin-sidebar.tsx 自 catch-all 页提取）。时区结论：reports/tasks 时间列为上海墙钟 naive（CURRENT_TIMESTAMP 落库），自然日聚合走 SQL CURDATE()/DATE()，读出伪 UTC 减 8h 归一。verify-report-monitor.mts 13 断言 + 2 条件项通过（抓出 $queryRaw 数组 IN 恒 0 bug 并改 groupBy 修复）。 |