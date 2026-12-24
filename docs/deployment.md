---
title: "部署文档"
type: docs
date: 2026-11-06
---

# 部署文档

> **迁移注记（2026-11-06）**：本文档由旧系统部署文档（v1.0–v1.3）按新架构重写迁移而来。旧方案——docker compose 双容器（nginx 反代 frontend + FastAPI uvicorn backend）、alembic 迁移脚本——对新系统**已作废**，替代关系一句话：**compose 双容器 → 单一 Next.js node 进程；容器内 nginx 反代 → 可选的外置反代；uvicorn `--workers 1` → `next start` 单进程；alembic → `prisma db push`（只建新表，旧行情表禁改）**。旧文档中仍然成立的 RDS 白名单、utf8mb4、时区、SSH 隧道等经验已改写保留（§3.2 / §9 / §10）。
>
> 事实源：`package.json`、`next.config.js`、`.env.example`、`opensaas.config.ts`、`prisma/legacy-models.ts`、`prisma/legacy/schema.sql`、`pnpm-workspace.yaml`、`lib/api-guard.ts`。已验证与规划未验证的内容在文中逐一标注。

## 1. 概述与文档定位

本文档是 **QuantPilot（新架构，quant-pilot-next）的部署手册**。系统形态：单一 Next.js 16.4.5 应用（App Router / Turbopack），基于 OpenSaaS Stack 0.41 + better-auth 1.7.16 + Prisma 7（`@prisma/adapter-mariadb`），直连既有阿里云 RDS MySQL `stockdb`。

### 1.1 当前态（已验证）

- 仅在 **Windows 开发机**上以 `pnpm dev` 运行（http://localhost:3000），直连阿里云 RDS `stockdb`。
- 双数据面：认证数据走 opensaas list（`user` / `session` / `account` / `verification` 四张 auth 表 + `qp_log` / `qp_setting`）；行情数据走 `prisma/legacy-models.ts` 手写的 Prisma 模型映射旧表（`stocks`、`stock_daily_klines`、`indices`、`etfs` 等 17 张 + `alembic_version`），只读。
- 仓库根目录**没有** Dockerfile / docker-compose / .dockerignore / nginx 配置（已逐一核实），无 CI/CD，无任何容器化痕迹——这是有意为之，不是遗漏。

### 1.2 目标态（规划，未验证）

一台 Linux 服务器，node 单进程 `next start` 监听 3000（建议仅回环 + 外置反代 / SSH 隧道访问，沿旧文档思路），数据库仍是同一个阿里云 RDS `stockdb`，不需要在服务器上跑任何 schema 操作。**生产部署尚未实际搭建**，第 6 节整节为草案。

### 1.3 部署物一览

| 组件 | 载体 | 说明 |
| --- | --- | --- |
| quant-pilot-next | node 进程（`next start`） | 页面 SSR + better-auth（`/api/auth/*`）+ 行情 API（`/api/market/*`）+ 管理台（`/admin`）全在一个进程 |
| MySQL | 阿里云 RDS 托管实例（不部署） | 库名 `stockdb`，utf8mb4；新表 6 张由 `pnpm db:push` 创建；旧行情表只读、永不被 ALTER |
| 定时任务 / 数据导入进程 | **无【待迁移】** | 旧系统的 akshare/国信导入、指标重算、market regime 调度器在 Python 服务层，尚未移植到本项目 |

## 2. 部署架构总览

### 2.1 旧拓扑（已作废，仅供背景）

旧系统为 docker compose 双容器：frontend（nginx:alpine，绑宿主机回环 80，`/api/` 反代到 backend）+ backend（FastAPI + uvicorn 单 worker，进程内跑定时调度器），MySQL 用阿里云 RDS。**该方案对新系统整体作废**，细节不再保留，完整存档见旧文档。仍需知道的只有一点：旧系统下线与否决定行情数据还有没有自动更新来源（见 §11 L-2）。

### 2.2 新拓扑

```mermaid
flowchart LR
    subgraph ws["用户工作站"]
        U["浏览器 / curl"]
    end
    subgraph srv["部署服务器（规划，未搭建）"]
        R["外置反代（可选）<br/>TLS 终结 / 仅绑回环"]
        N["quant-pilot-next<br/>next start · node 单进程 · :3000<br/>SSR 页面 + /api/auth/* + /api/market/* + /admin"]
    end
    RDS["阿里云 RDS MySQL<br/>stockdb · utf8mb4 · lower_case_table_names=1"]
    U -- "http://127.0.0.1:3000（本机或 SSH 隧道）" --> N
    U -- "https://<域名>（规划）" --> R
    R -- "proxy_pass http://127.0.0.1:3000" --> N
    N -- "Prisma 7 + @prisma/adapter-mariadb<br/>mysql://.../stockdb" --> RDS
```

关键事实：

- **node 单进程承载全部**：没有第二个后端容器、没有前端静态服务器、没有调度器进程。
- **业务逻辑服务层未移植【待迁移】**：数据导入、指标重算、market regime pipeline 都还在旧 Python 代码里。新系统目前是「行情数据只读展示 + 用户认证 + 日志/配置管理」。
- **反代是可选的**：`next start` 自己即可对外服务；反代的用途是 TLS 终结与「不直接暴露 3000」（见 §6.3 / §10.2）。

### 2.3 关键设计点（对部署的影响）

| 设计点 | 现状（已核实） | 对部署的影响 |
| --- | --- | --- |
| 单进程 node | `next start` 一个进程；无进程内定时任务 | 没有旧系统「uvicorn 必须 workers=1」那种硬约束；重启进程即全站重启，无状态可丢（数据全在 RDS） |
| schema 变更走 `prisma db push` | 无 alembic、无生产迁移流程 | push 只在**开发机**跑，服务器不跑任何 schema 操作（§5.2 纪律） |
| 旧行情表只读 | `prisma/legacy-models.ts` 与 `prisma/legacy/schema.sql`（DDL 快照）一一对应 | db push 的输出永远不该对旧行情表出现 ALTER/DROP；出现即事故，立即中止 |
| Turbopack 持久缓存 | dev 模式编译产物跨重启保留 | 改了服务端代码行为没变时，删 `.next` 再启动（§5.3 / §9 Q3） |
| 表名一律小写 | RDS `lower_case_table_names=1` | 模型与 SQL 全用小写表名，Linux 部署不受影响 |
| 时间存 UTC 墙钟 | 沿旧约定，库内 DATETIME 按 UTC 写 | 服务器 TZ 不影响存储；raw SQL 绑定 Date 参数有 8 小时坑（§9 Q7） |

## 3. 前置条件

### 3.1 运行环境

| 项 | 开发机（已验证） | 生产服务器（规划） |
| --- | --- | --- |
| 系统 | Windows（当前唯一已验证环境） | Linux x86_64 建议（Ubuntu/Debian 均可） |
| Node.js | **≥ 20.9 为硬性要求**（next 16.4.5 的 engines 约束，已核实）；项目 `@types/node` 锚定 26，建议 20/22/26 LTS | 同左 |
| pnpm | 已实测 pnpm 12；构建脚本审批清单在 `pnpm-workspace.yaml`（`@prisma/engines` / `prisma` / `esbuild`） | 同左 |
| 端口 | 3000（dev 默认） | 3000，或反代后仅绑回环 |
| 资源 | — | 估计 ≥ 1 GB 内存、≥ 2 GB 磁盘（node_modules + .next；未实测，首次部署回填） |
| 工具 | git、openssl（生成 `BETTER_AUTH_SECRET`） | 同左 |

### 3.2 阿里云 RDS（最容易翻车的一步）

| 项 | 要求 |
| --- | --- |
| 实例 | MySQL 5.7+ / 8.0，与运行机器网络可达（同地域 ECS 优先走 RDS **内网地址**，更稳更快） |
| 库 | 已存在的 `stockdb`，**全库 utf8mb4**（2026-09-23 已从 utf8mb3 迁完，别再动字符集）；`lower_case_table_names=1` |
| 账号 | 具备 SELECT/INSERT/UPDATE/DELETE/CREATE/ALTER/INDEX 权限（`db push` 建新表需要 DDL 权限；建议生产运行账号收回 DDL、另备一个仅开发机使用的 push 账号——规划） |
| **白名单** | **必须在 RDS 控制台白名单（IP 白名单/安全组）中放行运行机器的出口 IP**。RDS 默认拒绝一切未放行来源，这是最常见的失败点：白名单没放行时应用起不来，表现为 `Can't connect to MySQL server` / 连接超时（见 §9 Q1）。注意放行的是机器的**公网出口 IP**（走内网地址则配 VPC/内网白名单组）；开发机 IP 与未来的生产服务器 IP 都要加 |

新表（`user` / `session` / `account` / `verification` / `qp_log` / `qp_setting`）由 `pnpm db:push` 创建，无需手工建表；旧行情表已存在且**永不被 ALTER**。

### 3.3 本地开发机（保留）

本地开发机（Windows）继续保留，职责：

1. **schema 变更唯一执行地**：改 `opensaas.config.ts` 后在开发机跑 `pnpm generate` + `pnpm db:push`（§5.2 纪律），生产服务器不碰 schema；
2. 应急排查：直连 RDS 核对表结构与数据（`pnpm db:studio` 或任意 SQL 客户端）。

相应地，开发机出口 IP 必须在 RDS 白名单内（见 3.2）。

## 4. 环境变量说明

配置在仓库根 `.env`（**已 gitignored**：`.gitignore` 忽略 `.env` 与 `.env*.local`；`.env.example` 是模板）。`next dev` 与 `next start` 均自动读取根 `.env`，改动后需**重启进程**生效。

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | **是** | MySQL 连接串：`mysql://<用户名>:<口令>@<RDS主机>.mysql.rds.aliyuncs.com:3306/stockdb`。要点：① 协议固定 `mysql://`（`PrismaMariaDb` adapter 接受 mysql URL；**不要从旧系统照抄 `mysql+aiomysql://`**，那是 SQLAlchemy 方言）；② 库名固定 `stockdb`（`.env.example` 里的 `quant_pilot` 只是模板示例值）；③ 口令含 `@ : / # ?` 等特殊字符时需 URL 编码；④ 凭据只放 `.env`——不进命令行、不进文档、不进仓库 |
| `BETTER_AUTH_SECRET` | **是** | better-auth 会话签名密钥，强随机：`openssl rand -base64 32`（对应旧系统的 `JWT_SECRET_KEY`）。**禁止默认值/弱值上生产**：泄露等于登录态可伪造；每个环境独立生成不复用；轮换后所有已登录会话失效需重新登录 |
| `BETTER_AUTH_URL` | 否（默认 `http://localhost:3000`） | auth 端点基址，也是 better-auth 判定 Origin 是否同源的基准。生产部署改为实际访问地址（见 §6.4） |
| `NEXT_PUBLIC_APP_URL` | 否 | 站点公开地址。注意：`NEXT_PUBLIC_*` 变量在 **build 时内联进客户端产物**，改值必须重新 `pnpm build`，不是纯运行时变量 |
| `BETTER_AUTH_TRUSTED_ORIGINS` | 否 | 逗号分隔的额外可信 origin。better-auth 的 POST 端点校验 `Origin` 头，跨源访问 `/api/auth/*`（脚本/curl 直打、非同源域名）不配会 403（§9 Q4） |
| `DISABLE_RATE_LIMITING` | 否 | `true` 关闭 better-auth 内建限流。**仅开发/测试用**；生产勿设（见 §9 Q5） |

另外 `.env.example` 注释着可选的 OAuth 凭据（`GITHUB_CLIENT_ID/SECRET`、`GOOGLE_CLIENT_ID/SECRET`），当前未启用，用到再填。

## 5. 本地开发启动（当前唯一已验证的运行方式）

### 5.1 首次安装与启动

```powershell
pnpm install          # 依赖安装；若 pnpm 提示构建脚本待审批，按 pnpm-workspace.yaml 批准 @prisma/engines / prisma / esbuild
pnpm generate         # opensaas 生成 Prisma schema / 类型 / context（产物在 .opensaas/ 与 prisma/schema.prisma，均 gitignored）
pnpm db:push          # 应用 schema 到 RDS（见 5.2 审查纪律，先读再跑）
pnpm dev              # 开发服务，http://localhost:3000
```

注：`pnpm generate` 会报 3 个 `process` 相关 TS2591 警告——CLI 模板已知问题，非致命，忽略。

### 5.2 db push 审查纪律（最容易翻车的一步之二）

`pnpm db:push`（即 `prisma db push`）直接对生产 RDS 生效，**输出必须逐行审读**：

- **Prisma 7 的 db push 会提议删除库里没有对应 Prisma 模型的表。** stockdb 中保留的每张表都必须有模型：旧行情表 17 张 + `alembic_version` 已在 `prisma/legacy-models.ts` 映射；auth 新表由 opensaas 生成。若你在库里另建了表而不补模型，下次 push 就会提议删它。
- 输出中出现任何 `DROP` / `data loss` / 删表字样 → **立即中止，不要确认**。对照 `prisma/legacy/schema.sql`（DDL 基准快照）排查是不是 legacy 模型漂移，修好模型再跑。
- 正常输出应只含 CREATE（新表）或仅涉及新表的 ALTER。**对旧行情表的任何 ALTER 都是事故**。
- 2026-11-06 已清理过一轮：旧 `users` / `invitations` / `system_settings` 已删除（备份 JSON 在 `prisma/legacy/`），现行白名单就是「6 张新表 + 17 张旧表 + alembic_version」。
- 大改 schema 前（即使自认安全）先打 RDS 快照——没有版本化迁移可回滚。

### 5.3 日常开发与已知的坑

- 改 `opensaas.config.ts` 后的固定循环：`pnpm generate` → `pnpm db:push` → `pnpm dev`。
- **Turbopack 持久缓存会跨 dev 重启保留过期编译产物**：改了服务端模块但行为没变时，删 `.next` 再启动，单纯重启进程不够。PowerShell 下：`Remove-Item -Recurse -Force .next`。
- `package.json` 的 `clean` 脚本是 `rm -rf .turbo .next .opensaas`——Windows PowerShell 跑不动（`rm -rf` 不是合法参数），手动删或用 Git Bash。
- `pnpm db:studio` 可视化查看库（同一 `DATABASE_URL`），排查数据问题常用。

## 6. 生产部署步骤（草案——规划，未验证）

> **本节整节为规划。** 生产部署尚未搭建过，以下步骤是按 Next.js / better-auth / Prisma 的通用行为推导的草案，首次真实部署时逐条验证并回填本文档。

### 6.1 构建与启动

```bash
# 服务器上（规划）
git clone <仓库地址> quant-pilot-next && cd quant-pilot-next
pnpm install
cp .env.example .env && vi .env
#   填 DATABASE_URL（RDS 外网/内网地址）
#   BETTER_AUTH_SECRET：openssl rand -base64 32
#   BETTER_AUTH_URL：改为实际访问地址；NEXT_PUBLIC_APP_URL 同步定值（build 时内联）
pnpm build            # = pnpm generate && next build
pnpm start            # = next start，默认 0.0.0.0:3000，PORT 环境变量可改
```

要点：

- `build` 脚本内含 `generate`，产物为 `.next/` + `.opensaas/` + 生成的 Prisma client。
- `next.config.js` 未开启 `output: 'standalone'`，生产运行需要**完整 node_modules 目录**。因此首次部署建议直接在服务器上 `pnpm build`；「本地 build 后拷 `.next` 跨机运行」未验证，别想当然。
- **服务器上不需要跑 `pnpm db:push`**：表都在 RDS 里（新表由开发机首次 push 建好），运行进程只做 CRUD。
- RDS 白名单先放行服务器出口 IP，再启动（§3.2）。

### 6.2 进程守护（规划）

node 单进程，systemd 或 pm2 二选一（均未验证，按团队习惯）：

```ini
# /etc/systemd/system/quant-pilot-next.service（草案）
[Unit]
Description=quant-pilot-next
After=network-online.target

[Service]
WorkingDirectory=/opt/quant-pilot-next
ExecStart=/usr/bin/pnpm start
Restart=on-failure
User=appuser            # 非 root 运行

[Install]
WantedBy=multi-user.target
```

### 6.3 反向代理与绑定（规划，可选）

- 不想暴露 3000 端口：防火墙只放行回环，远程访问走 SSH 隧道（§10.2，沿旧系统思路）。
- 加反代时（nginx/Caddy/云 SLB）：`proxy_pass http://127.0.0.1:3000`，并注意——
  - **转发正确的 `Host` 头**（better-auth 依据 `BETTER_AUTH_URL` 与 Host/Origin 校验请求，Host 错会引发 403）；
  - 设置 `X-Forwarded-For`：`lib/api-guard.ts` 从该头取客户端 IP 写 `qp_log`，不设则日志里 IP 全是反代/空；
  - 无需旧系统 300s 读超时——新系统没有长耗时同步导入路由（导入服务层未移植）。

### 6.4 HTTPS 要点（规划）

1. TLS 终结放反代/云 SLB/CDN，回源 `127.0.0.1:3000`。
2. `.env` 的 `BETTER_AUTH_URL` / `NEXT_PUBLIC_APP_URL` 改为 https 域名（后者需重新 build），域名加进 `BETTER_AUTH_TRUSTED_ORIGINS`。
3. better-auth 1.7 默认按请求协议处理 cookie 的 Secure 属性；HTTPS 上线后实测核对 `Set-Cookie` 是否带 `Secure`，异常时在 auth 配置显式声明（具体参数以 better-auth 文档为准——未验证）。

## 7. 部署验证清单

| # | 检查项 | 命令 / 操作 | 预期 | 状态 |
| --- | --- | --- | --- | --- |
| 1 | 页面存活 | `curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3000/sign-in` | `200`（登录页路由已核实存在） | 已核实路由，生产环境待验证 |
| 2 | auth 端点 | `curl -s http://127.0.0.1:3000/api/auth/get-session` | `200`；未登录 body 为 `null`，登录后返回 session JSON（better-auth 语义） | 待验证 |
| 3 | 未登录拦截 | `curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3000/api/market/etfs` | `401` `{"detail":"Not authenticated"}`（`lib/api-guard.ts` 已核实） | 已核实代码路径 |
| 4 | 登录 | 浏览器打开 `/sign-in`，用 admin 账号登录 | 进入首页，无 401 弹出 | 开发机已验证 |
| 5 | 行情 API | 登录后请求 `/api/market/etfs` | `200` JSON；内容取决于存量数据（导入未移植，库空则空列表，不代表故障） | 待验证 |
| 6 | 管理台 | 登录后访问 `/admin` | 非 admin 角色不可用（访问控制静默拒绝，详见 §10.3） | 开发机已验证 |
| 7 | RDS 连通 | 看进程日志无 Prisma 连接报错；登录一次后 `qp_log` 有新记录 | — | 待验证 |

**注意：本项目没有 `/api/health` 端点**（已核实全库无 health 路由）。探活用 `/sign-in`（拿 200）或 `/api/auth/get-session`；若将来接 SLB 健康检查或容器探针，建议先补一个轻量 health 路由（规划）。

## 8. 日常运维（按 node 单进程写）

### 8.1 升级发布

```bash
cd quant-pilot-next
git pull
pnpm install          # 依赖有变时
pnpm build
# 重启进程：systemctl restart quant-pilot-next（或 pm2 restart qp-next）
```

- 涉及 `opensaas.config.ts` 的 schema 变更：**先在开发机跑 `pnpm generate` + `pnpm db:push` 并审读输出（§5.2），再升级服务器代码**——顺序不能反（新代码查询新表/新列，库没跟上会全站报错）。
- 进程无状态，数据全在 RDS；会话存 `session` 表，重启不丢登录态。

### 8.2 看日志

- **进程日志**：stdout/stderr，`journalctl -u quant-pilot-next -f`（或 `pm2 logs`）。Next.js 服务端报错、Prisma 连接错误、`[api/market]` 前缀的 500 都在这里。
- **业务日志在数据库**：`qp_log`（api / login / login_failed / logout 四类），管理台 `/admin/api-log` 查看；登录失败按 email+ip 10 分钟窗口聚合，可用于发现暴力尝试。
- 日志清理：管理台日志页「清理过期日志」（1 小时节流），保留天数读 `qp_setting` 的 `log.retention.days`（当前 5 天）。

### 8.3 重启与停止

`systemctl restart / stop`（或 pm2 等价命令）即可。与旧系统的差异：没有进程内调度器，**不存在「必须优雅停机收尾定时任务」的约束**——直接停也安全。【待迁移】项（数据导入调度）移植后，此结论需重审。

## 9. 故障排查（Q&A）

| # | 现象 | 先查什么 / 原因 / 处理 |
| --- | --- | --- |
| Q1 | 启动即报 `Can't connect to MySQL server` / 连接超时 / `Host ... is not allowed to connect` | **九成是 RDS 白名单没放行本机出口 IP**（§3.2）。先去 RDS 控制台加白名单再重启；其次核对 `DATABASE_URL`：主机/端口/库名 `stockdb`/口令 URL 编码，协议是 `mysql://`——**从旧系统抄 `mysql+aiomysql://` 会直接翻车** |
| Q2 | `pnpm db:push` 输出出现 DROP / data loss 字样 | 立即中止不确认。库里有表没有对应 Prisma 模型，或 legacy 模型与 DDL 漂移（§5.2）。对照 `prisma/legacy/schema.sql` 修模型后再跑 |
| Q3 | 改了服务端代码但 dev 行为没变 | Turbopack 持久缓存保留了过期编译产物。删 `.next` 再启动（PowerShell：`Remove-Item -Recurse -Force .next`），单纯重启进程不够 |
| Q4 | `POST /api/auth/*` 返回 403，报 MISSING/INVALID_ORIGIN | better-auth 校验 `Origin` 头与 `BETTER_AUTH_URL` 不同源。浏览器同源正常访问不会触发；脚本/curl 直打或换了域名访问会。处理：请求带上与 `BETTER_AUTH_URL` 同源的 `Origin` 头，或把来源加进 `BETTER_AUTH_TRUSTED_ORIGINS`（逗号分隔）后重启 |
| Q5 | 登录/注册接口频繁 429 | better-auth 内建限流触发。开发期 `.env` 设 `DISABLE_RATE_LIMITING=true` 关掉；**生产勿关**，先查是不是密码爆破或脚本死循环 |
| Q6 | 中文乱码 / emoji 变问号 | `stockdb` 已全库 utf8mb4（2026-09-23 迁完），正常不应出现。若出现，先确认连接串与驱动配置没被改，**不要去动表结构** |
| Q7 | raw SQL 按时间查询查不到行（差 8 小时） | mariadb 驱动把 `Date` 参数按本地时区序列化，而库按 UTC 墙钟存。绑定参数统一用 UTC 字符串（如 `new Date().toISOString().slice(0,23).replace('T',' ')`），不要传 `Date` 对象 |
| Q8 | `pnpm install` 退出码 1 但看起来装完了 | 可能只是 pnpm 构建脚本待审批的提示（allowBuilds），包实际已装好。核对 `pnpm-workspace.yaml` 审批清单（`@prisma/engines` / `prisma` / `esbuild`）后重跑 |
| Q9 | 生产改了 `.env` 行为没变 | `next start` 只在启动时读 `.env`，改完必须重启进程；`NEXT_PUBLIC_*` 类变量还要重新 `pnpm build` 才进客户端产物 |
| Q10 | `/admin` 能打开但数据全空 / 操作无反应 | 需 admin 角色登录；opensaas 访问控制**静默拒绝**（单条返 null、多条返 []），不是报错。确认账号 role 为 admin 且 customSession 注入正常（代码配置问题，非部署问题） |

## 10. 安全注意事项

### 10.1 机密管理

- 根 `.env` 含全部真实凭据：**永不提交仓库**（`.gitignore` 已忽略 `.env` / `.env*.local`）；服务器上收紧权限 `chmod 600 .env`。
- 任何文档、issue、聊天中只允许占位符形态：`mysql://<用户名>:<口令>@<RDS主机>.mysql.rds.aliyuncs.com:3306/stockdb`。凭据不进命令行参数（`ps` 可见）、不进构建产物。
- `BETTER_AUTH_SECRET` 泄露 = 登录态可伪造。疑似泄露立即 `openssl rand -base64 32` 换新并重启进程（全部会话失效，需重新登录）。

### 10.2 访问通道（SSH 隧道）

沿旧系统思路：生产上不直接暴露 3000 端口，标准远程访问方式是 SSH 本地端口转发，在工作站上执行：

```bash
ssh -L 8080:127.0.0.1:3000 <用户名>@<服务器IP>
# 保持该会话，然后本地浏览器打开 http://127.0.0.1:8080/
```

确需公网/局域网直接访问，必须自行补齐防护（外置反代 + HTTPS + 防火墙白名单，§6.3/§6.4）——单用户自部署形态，公网裸奔前请慎重。

### 10.3 其他

- 管理台 `/admin` 与行情 API 的安全边界在**服务端**（登录校验 + 访问控制静默拒绝）；页面上看不到入口不等于接口不可达，别把「前端藏起来」当防护。
- `qp_log` 记录登录失败（email + ip 聚合），部署后定期看一眼 `/admin/api-log`。

## 11. 已知限制

如实记录（均为现状，未在本仓库处理）：

| 编号 | 限制 | 影响 / 缓解 |
| --- | --- | --- |
| L-1 | **生产部署未搭建** | §6 整节为规划；首次部署逐条验证并回填本文档 |
| L-2 | **服务层未移植【待迁移】** | akshare/国信数据导入、指标重算、market regime pipeline 仍在旧 Python 体系；新系统对行情数据只读。旧 Python 服务停摆期间，行情数据无自动更新来源 |
| L-3 | 无版本化迁移体系：schema 变更靠 `prisma db push`（`prisma migrate` 脚本存在但未启用生产流程） | push 直接改生产库结构且不可回滚；必须开发机审读输出后执行（§5.2），大改前打 RDS 快照 |
| L-4 | 无 `/api/health` 端点 | 探活用 `/sign-in` 或 `/api/auth/get-session`；接 SLB/容器探针前建议补 health 路由（规划） |
| L-5 | `next.config.js` 未开 `output: 'standalone'` | 生产运行需完整 node_modules，部署包较大；跨机拷贝 `.next` 未验证，首次部署在服务器上 build |
| L-6 | `clean` 脚本（`rm -rf`）在 Windows PowerShell 无效 | 开发机手动删 `.next` / `.opensaas`，或用 Git Bash |
| L-7 | 单实例规划，未做多实例验证 | better-auth 会话在 DB（理论上可多实例），但未验证；扩容先纵向 |
| L-8 | 开发期已知坑（Turbopack 缓存、better-auth Origin 403、限流、时区参数绑定） | 见 §5.3 与 §9，均已定位并有既定处理办法 |

## 12. 变更日志

| 日期 | 版本 | 变更说明 |
| --- | --- | --- |
| 2026-11-06 | v2.0 | 迁移重写：旧 Docker Compose 双容器方案（nginx + FastAPI/uvicorn + alembic）作废，改为 Next.js 16.4.5 单进程（OpenSaaS Stack 0.41 / better-auth 1.7.16 / Prisma 7 + @prisma/adapter-mariadb 直连 RDS stockdb）。保留改写：RDS 白名单经验（§3.2）、SSH 隧道（§10.2）、utf8mb4/时区排查（§9）。新增：db push 审查纪律、Turbopack 缓存、better-auth Origin 403、限流条目。生产部署章节（§6）标注为规划未验证。旧项目前史（v1.0–v1.3，2026-08-31 ~ 2026-09-22）随旧项目废弃，不再保留。 |
