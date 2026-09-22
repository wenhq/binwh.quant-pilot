---
title: "feat: 用户生命周期管理 — 角色权限 + 注册门控 + 邀请链接 + 账号维护"
type: feat
status: completed
date: 2026-09-21
updated: 2026-09-22
plan_id: user-lifecycle
supersedes:
  - docs/plans/archive/2026-09-21-001-feat-user-management-plan.md
  - docs/plans/archive/2026-09-22-001-feat-user-profile-wechat-login-plan.md
project: binwh.QuantPilot
module: auth
depth: standard
---

## Summary

在 JWT httpOnly cookie 认证体系之上交付完整的用户生命周期管理能力，分两轮迭代：

- **第一轮**：`users` 引入 admin/user 两级角色；注册开关存 DB（关闭后公开注册被拒，仅凭有效邀请链接可注册）；邀请链接由管理员后台生成、手动复制发送，一次性使用、默认 7 天有效、仅存 SHA-256 哈希；管理员用户管理 API 与前端三标签管理页。
- **第二轮**：管理端删除用户与管理员重置密码；自助修改密码与个人资料（email/nickname）；`/auth/me` 扩展返回资料字段。

两轮均已上线。第二轮曾规划微信扫码登录（独立身份表 + OAuth 全流程 + 功能开关），完整实现后**于同月（2026-09-22）整体撤下**——开放平台"网站应用扫码登录"需企业/个体工商户主体 + 300 元认证，而当前部署为无备案域名的 http 单机，资质与回调域均未就绪。撤下说明见 [§ 撤下：微信扫码登录](#撤下微信扫码登录)。

---

## Problem Frame

第一轮起点：`/auth/register` 永远开放，任何访客都能注册；`users` 表无角色概念，登录者之间无权限差异；项目没有邮件基础设施，无法做"邮箱邀请"。

第一轮交付后仍缺：管理员无法删除账号或为忘记密码的用户重置；用户自己无法改密码、无法维护邮箱等资料；登录方式仅有用户名密码。

---

## Requirements

### 角色与权限

- R1. `users` 表新增 `role` 字段（`admin` / `user`），ORM 默认 `user`；存量用户经一次性迁移脚本回填为 `admin`
- R2. 全新部署（users 表为空）时首个注册用户自动成为 `admin`
- R3. `require_admin` 依赖守卫全部管理端点；已认证但非 admin 返回 403（401 仅用于凭证问题，避免触发前端无谓的 refresh）
- R4. `/auth/me` 返回 `role`（前端用户状态的唯一权威来源）
- R5. 角色变更与停用即时生效：被停用用户的下一个 API 请求返回 401；登录接口对禁用用户返回 403"账号已被禁用"（与 400 凭证错误区分）
- R6. `/auth/me` 返回增加 `email`、`nickname`

### 注册开关与邀请

- R7. 注册开关存 `system_settings` 键值表，键缺失视为开放；管理端可随时切换
- R7a. `GET /api/auth/registration-status`（公开只读）：返回 `{registration_open}`，登录页据此显隐"立即注册"入口、注册页据此禁填并提示（仅暴露单个布尔值，判定语义与 register 完全一致）
- R8. 开关关闭时，不带邀请的公开注册返回 403"注册已关闭，请使用邀请链接"
- R9. 携带有效邀请的注册不受开关限制；邀请一次性使用、默认 7 天有效（配置可调）、可撤销
- R10. 邀请仅存 SHA-256 哈希（唯一索引）；完整链接只在创建响应中出现一次，由前端拼接 `/#/register?invite=<token>` 并展示
- R11. 兑换顺序：用户名唯一性预检（400"用户名已存在"）→ 原子条件更新兑换（影响行数必须为 1）→ 创建用户（role=user），三步同一事务；邀请失效（过期/已用/已撤销/不存在）统一返回 400"邀请链接无效或已过期"
- R12. 注册接口不接受 `role` / `is_active` 字段（防提权）；邀请注册一律创建 `user`

### 管理端 API

- R13. `GET /api/admin/users` — 用户列表（id / username / role / is_active / created_at / email）
- R14. `PATCH /api/admin/users/{id}` — 改角色 / 启停，接受 `{role?}` 与/或 `{is_active?}`；按**组合结果**判定最后管理员保护（若使 active admin 数归零则 400"系统至少需要保留一名管理员"）；未知 id 返回 404；空 body 原样返回 200
- R15. 邀请端点：`POST /api/admin/invitations` 创建（返回 `{id, token, expires_at}`，token 明文仅此一次）；`GET /api/admin/invitations` 列表（状态推导优先级：已使用 > 已撤销 > 已过期 > 待使用）；`POST /api/admin/invitations/{id}/revoke` 撤销（对已用/已撤销幂等返回 200）
- R16. `GET/PATCH /api/admin/settings` — 读写 `registration_open`（公开侧只读镜像见 R7a）
- R17. `DELETE /api/admin/users/{id}` 物理删除：同时删除该用户创建的邀请（`invitations.created_by` 外键无级联，随删），将其兑换过的邀请 `used_by` 置 NULL（保留"已使用"历史）；未知 id 404
- R18. 删除沿用最后管理员保护：不能删除最后一个 active admin（加锁读模式与改角色一致）；删除自己亦受此保护
- R19. `POST /api/admin/users/{id}/reset-password`：生成随机临时密码，仅在该响应中返回一次（与邀请 token 同模式：服务端只存 bcrypt 哈希）；对任何存在的用户可执行（含自己）；未知 id 404

### 自助：改密码与资料

- R20. `POST /api/auth/change-password`：验证原密码（错误 400"原密码错误"）→ 更新新密码（长度沿用 6–128 校验）
- R21. `users` 表新增 `email`（VARCHAR(320) 可空、唯一——MySQL 允许多个 NULL）、`nickname`（VARCHAR(64) 可空）
- R22. `GET/PATCH /api/auth/profile`：查看/更新自己的 `email` 与 `nickname`；email 格式校验、重复 400"邮箱已被使用"

### 前端管理界面

- R23. 仅 admin 可见"管理"侧边菜单（`PrivateRoute.vue` 条件渲染）；非 admin 直达 `#/admin` 渲染 403 结果页（沿用现有 `a-result` 模式，不引入全局路由守卫）
- R24. 用户管理标签页：行内角色下拉 + 启停开关，乐观更新、失败回滚并提示；对自己一行的操作需二次确认，成功后刷新本地用户状态（角色/菜单同步）；删除与重置密码操作带确认弹窗
- R25. 邀请管理标签页：创建弹窗（备注、展示有效期）→ 一次性完整链接弹窗（复制按钮，含 http 环境回退）；列表展示状态/备注/创建时间/过期时间；撤销需确认
- R26. 注册设置标签页：注册开关切换
- R27. `Register.vue` 读取 `?invite=` 查询参数随注册提交，后端错误如实展示；无邀请时经 R7a 探测注册状态，关闭则禁填表单并提示
- R28. `/#/profile` 个人设置页（改密码 + 资料表单），Header 增"个人设置"入口（所有登录用户可见，非 admin 也有）

### 文档与配置

- R29. 设计文档五件套（requirements / database-design / api-design / detailed-design / deployment）与 `AGENTS.md` 同步更新；新增 `invitation_expire_days: int = 7` 进 `config.py` 与 `backend/.env.example`

---

## Key Technical Decisions

### 第一轮

- KTD1. **角色存 DB，不进 JWT。** `get_current_user` 本就每请求查库（`backend/app/core/dependencies.py`），role 变更/停用天然即时生效；JWT 保持 `{sub, exp}` 不动，不扩大现有 TD-02（无 typ claim）的改动面。
- KTD2. **403 表达"已认证但无权限"。** 前端 axios 拦截器仅对 401 触发 refresh + 跳登录（`frontend/src/api/index.ts`），权限拒绝若用 401 会引发无谓刷新循环；403 直落到页面错误展示。
- KTD3. **schema 交付沿用本仓库现状：`create_all` + 一次性幂等脚本。** 新表（invitations、system_settings）由启动时 `create_all` 自动建；存量 `users.role` 由 `backend/scripts/migrate_user_management.py` 补列并回填 admin。Alembic 正式化是 TD-01 的既有课题（见 Deferred）。
- KTD4. **首用户即管理员 + 存量回填，双路径保证任何部署都有 admin。** 注册时查 users 表为空 → role=admin；存量部署由迁移脚本 `UPDATE users SET role='admin'` 回填。邀请路径不触发首用户逻辑（能创建邀请就说明 admin 已存在）。
- KTD5. **注册开关用 DB 键值表而非环境变量。** 管理页需要运行时切换；env 方案需重启，且 compose 未映射的变量不进容器（deployment.md §4.3 已知行为）。键缺失默认开放，免去 seed 步骤。
- KTD6. **邀请 token：`secrets.token_urlsafe(32)` 生成，SHA-256 哈希落库。** 库泄露不泄露可用邀请；明文只在创建响应出现一次——列表不可再复制是哈希落库的自然代价，补救路径是撤销 + 重建（OWASP 忘记密码清单同款做法，高熵 token 不需加盐，也不用 bcrypt——慢哈希是为低熵秘密设计的）。
- KTD7. **兑换原子性 + 用户名预检在前。** MySQL REPEATABLE READ 下"先查后改"有并发双花窗口，必须用条件 UPDATE（`WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > :now`）检查影响行数；用户名预检放在兑换之前，否则重名用户会收到"邀请无效"并无限重试（且错误回滚不该烧掉邀请）。
- KTD8. **单一注册端点。** `/auth/register` 增加可选 `invite_token` 字段，邀请优先于开关判断；不新增 `/register/invite` 端点，前端注册表单逻辑只有一条路径。
- KTD9. **最后管理员保护在服务端，按 PATCH 组合结果判定。** 目标当前是 active admin 且修补后不再是 → 统计排除目标后的其他 active admin 数，为 0 则拒绝。自我降级/停用同样被此规则覆盖，无需单独的"禁止自操作"规则。
- KTD10. **前端权限用组件级守卫。** 仓库没有全局 `beforeEach`，`meta.public` 是死配置；沿用 `PrivateRoute` 的组件级模式（菜单条件渲染 + AdminView 内 403 结果页）。服务端 `require_admin` 才是权威。全局守卫重构列入 Deferred。
- KTD11. **时间统一 naive UTC，Python 写入、Python 比较。** 容器 TZ 是 Asia/Shanghai、Python 用 `datetime.now(UTC)`、RDS 时区未知——三套钟并存会使 `expires_at > NOW()` 出现数小时偏差。新表时间列由 Python 写入 naive UTC，条件更新用 Python 侧 now() 作绑定参数，不用 SQL `NOW()`；`expires_at` 返回给前端做状态渲染。

### 第二轮

- KTD12. **重置密码 = 管理员生成临时密码。** 无邮件基础设施下唯一零依赖方案；临时密码 `secrets.token_urlsafe(12)` 级别、仅在响应出现一次，服务端只存 bcrypt 哈希——与邀请 token 同一"一次性展示"信任模式。找回密码在引入邮件前以"联系管理员"为准。
- KTD13. **删除 = 物理删除 + 引用清理。** 仓库无软删除约定（database-design §4.4）；`created_by` 邀请随删、`used_by` 置 NULL 保历史。被删用户已签发的 JWT 因无状态至过期前仍"可携带"，但 `get_current_user` 查库即 401——无需吊销机制。最后管理员保护复用第一轮的加锁读（当前读）模式，防并发互删清零。
- KTD14. **资料列进 users 表（email 可空唯一）。** `email`：`String(320)`、nullable、`unique=True`（MySQL 可空唯一允许多 NULL）；`nickname`：`String(64)` nullable。冲突判定走唯一索引 IntegrityError → 400 归一，与邀请兑换同模式。
- KTD15. **改密码后其余会话仍有效。** 无状态 JWT 无服务端会话表（TD-02），改密只换哈希、不动既有 token；已在 api-design 显式声明该语义，避免误以为有"全端踢下线"能力。

### 撤下：微信扫码登录

- KTD16. **以独立 `user_identities` 表实现，随后整体撤下；表与配置键均不保留。** `(provider, openid)` 唯一索引作真值源、未来可无结构变更接入其他提供商；state 存 httpOnly SameSite=Lax Cookie（必须是 Lax——微信顶层跳回属跨站顶层 GET，Strict 会丢 cookie）防 CSRF；首登遵循注册开关、绑定为主路径；开关默认关 + 凭据可热配。撤下时由 `scripts/migrate_user_management.py` 幂等清除 `user_identities` 表，`wechat_login_enabled` 键未落库即撤，`system_settings` 保持单键。
- KTD17. **撤下原因是资质前置不可达，不是技术失败。** 微信"网站应用扫码登录"需企业/个体工商户主体 + 300 元认证，回调域名需 ICP 备案 + HTTPS；当前 http 单机部署三者皆无。若后续获得资质，按本篇需求 R30–R36 重新实施即可（实现细节完整保留于被取代的第二轮计划原文）。

---

## High-Level Technical Design

### 组件与数据流

```mermaid
flowchart LR
  subgraph FE[Vue 3 前端]
    PR[PrivateRoute<br>菜单按角色渲染]
    AV[AdminView<br>用户/邀请/设置 三标签页]
    REG[Register.vue<br>读取 invite 参数]
    PV[ProfileView<br>改密 + 资料]
    ST[auth store<br>user.role]
  end
  subgraph BE[FastAPI 后端]
    AUTH["/auth/*  register 门控<br>change-password / profile<br>+ /me 返回 role"]
    ADM["/admin/*  require_admin 守卫<br>users / invitations / settings"]
    DEP[core/dependencies.py<br>get_current_user → require_admin]
  end
  subgraph DB[(MySQL)]
    U[users + role<br>+ email/nickname]
    INV[invitations]
    SS[system_settings]
  end
  PR --> AV
  AV -->|axios| ADM
  REG -->|axios| AUTH
  PV -->|axios| AUTH
  ADM --> U
  ADM --> INV
  ADM --> SS
  AUTH --> U
  AUTH --> INV
  AUTH --> SS
  DEP --> U
  ST -.-> PR
```

### 注册决策流程

```mermaid
flowchart TB
  A["POST /auth/register"] --> B{body 带 invite_token?}
  B -->|否| C{注册开关开放?<br>键缺失=开放}
  C -->|关闭| E["403 注册已关闭，请使用邀请链接"]
  C -->|开放| D
  B -->|是| D[用户名唯一性预检]
  D -->|已存在| F["400 用户名已存在<br>（邀请不被消耗）"]
  D -->|可用| G{邀请路径?}
  G -->|是| H[原子兑换: 条件 UPDATE<br>影响行数必须为 1]
  H -->|失败| I["400 邀请链接无效或已过期"]
  H -->|成功| J["创建用户 role=user"]
  G -->|否| K{users 表为空?}
  K -->|是| L["创建用户 role=admin"]
  K -->|否| J
  L --> M["201 提交事务<br>（预检+兑换+插入同一事务）"]
  J --> M
```

### 删除用户的引用清理

```mermaid
flowchart TB
  A["DELETE /admin/users/{id}"] --> B{最后一名 active admin?}
  B -->|是| C["400 系统至少需要保留一名管理员"]
  B -->|否| D[加锁读目标行]
  D --> E[删除其创建的邀请<br>created_by 无级联]
  E --> F[置空其兑换引用<br>used_by = NULL]
  F --> G["删除 users 行 → 201<br>（同一事务）"]
```

### 邀请生命周期

```mermaid
stateDiagram-v2
  [*] --> 待使用: 管理员创建（明文链接仅此一次）
  待使用 --> 已使用: 注册成功（原子兑换）
  待使用 --> 已撤销: 管理员撤销（幂等）
  待使用 --> 已过期: 超过 expires_at
  已使用 --> [*]
  已撤销 --> [*]
  已过期 --> [*]
```

展示状态按 已使用 > 已撤销 > 已过期 > 待使用 优先级推导（状态是推导值，不落列）。

---

## 撤下：微信扫码登录

**状态：已于 2026-09-22 整体撤下。** 本节为历史注记，正文需求见下方保留清单。

撤下的范围与后果：

- 端点：`/api/auth/wechat/login-url`、`/callback`、`/bind`、`/unbind` 四端点全部移除，api-design 端点计数由 38 → 34（FR-AUTH-023 作废）
- 数据：`user_identities` 表经 `scripts/migrate_user_management.py` 幂等**DROP**（表数维持 16，未长期驻留）；`wechat_login_enabled` 键未落库即撤，`system_settings` 回到单键 `registration_open`
- 前端：登录页微信入口、`/#/wechat-result` 结果页、ProfileView 微信绑定区块、docker-compose 与 `.env.example` 的 `WECHAT_OPEN_APPID/SECRET/CALLBACK_BASE_URL` 三项凭据全部移除
- 测试：193 → 180 用例（wechat 相关用例随功能一并删除）

撤下原因与决策（KTD16/KTD17）：资质前置（企业主体 + 300 元认证 + 备案回调域名 + HTTPS）在当前 http 单机部署下不可达，属外部依赖阻塞而非技术缺陷；已实现代码不留半成品。若资质就绪，需求 R30–R36 与全部技术决策仍有效，可直接按被取代的第二轮计划原文（`docs/plans/archive/2026-09-22-001-...md`）重启实施。

**撤下时保留的需求快照**（原文 R8–R14，仅作重新实施时的基线）：

- R30. 新表 `user_identities`：`user_id` FK 无级联、`provider` 默认 `'wechat'`、`openid` 唯一、`unionid` 可空索引、`nickname`、`bound_at`；`(provider, openid)` 唯一
- R31. 凭据三项（`WECHAT_OPEN_APPID` / `WECHAT_OPEN_SECRET` / `WECHAT_CALLBACK_BASE_URL`）+ `system_settings` 键 `wechat_login_enabled`（键缺失=关闭）；凭据缺失或开关关闭时入口不可用
- R32. `GET /api/auth/wechat/login-url`：qrconnect 授权 URL + `state` 写 httpOnly SameSite=Lax Cookie（TTL 10 分钟）
- R33. `GET /api/auth/wechat/callback`：校验 state（比对后即清）→ code 换 token/openid → 拉 userinfo → 按 `(provider, openid)` 查绑定：已绑定签发双 JWT 并 302；未绑定见 R34；code 无效 302 带错误状态
- R34. 未绑定身份：注册开关开放 → 自动建号（`wx_<openid 前 12 位>` 用户名、随机不可登录密码哈希、role=user）并绑定登录；关闭 → 拒绝创建
- R35. `POST /api/auth/wechat/bind`（需登录）：绑定到当前账号，已被他人绑定则 400；`DELETE /api/auth/wechat/unbind`：解绑自己
- R36. 前端：登录页入口（开关开启才显示）、`/#/wechat-result` 结果页、ProfileView 微信绑定/解绑

**撤下时放弃的后续项**：小程序码中继 / 第三方 IdP（无资质时的替代登录路径）、管理员强制解绑、unionid 跨应用账号归一（当前单应用仅 openid 足够）。

---

## Scope Boundaries

### 本计划包含（两轮合计）

- 后端：users.role + email/nickname 列、invitations 与 system_settings 两表 + 迁移脚本、require_admin、register 门控与邀请兑换、admin 用户/邀请/设置/删除/重置端点、change-password 与 profile、登录禁用拒绝、/me 扩展
- 前端：管理页三标签页（含删除/重置操作）、菜单按角色渲染、Register.vue 邀请参数、ProfileView、类型与 API 层
- 配置与文档：config.py / .env.example / 设计五件套 / AGENTS.md / 全量回归

### Deferred to Follow-Up Work

- Alembic 迁移体系正式化（TD-01，async 模板 + baseline，替换 create_all）
- python-jose → PyJWT、passlib → pwdlib 迁移（FastAPI 官方教程已切换；现有哈希兼容）
- 邀请多次数使用（max_uses）、单邀请自定义有效期
- 注册接口限流（当前规模下公开注册本身就是所有者的显式选择）
- 全局路由守卫（router.beforeEach）重构
- 管理员操作审计日志、找回密码（依赖邮件基础设施）、密码强度策略升级（当前沿用 6–128 长度）
- 微信扫码登录重新实施（见 § 撤下：微信扫码登录，前置是企业主体资质 + 备案域名）

### Outside this product's identity

- 多租户 / 细粒度权限矩阵（沿用既有边界，仅两级角色）
- 其他 OAuth 提供商（GitHub/Google 等）
- 多因素认证、JWT 服务端会话吊销
- 移动端适配

---

## Implementation Units

> 两轮迭代的原始实现单元（Goal / Dependencies / Files / Approach / Test scenarios / Verification）
> 完整保留在被取代的两篇计划原文中：
> 第一轮见 `docs/plans/archive/2026-09-21-001-feat-user-management-plan.md`（U1 模型与迁移脚本 → U2 注册门控 → U3 权限基础 → U4 邀请/设置端点 → U5 前端接入层 → U6 管理页 → U7 文档与回归）；
> 第二轮见 `docs/plans/archive/2026-09-22-001-feat-user-profile-wechat-login-plan.md`（U1 资料列与身份表 → U2 自助改密与资料 → U3–U8 删除/重置/前端/回归；其中微信相关单元不实施）。
> 落地后实际编排：U1 → U2/U3 并行 → U4 → U5 → U6 → U7；第二轮为独立小迭代（删除 reset-profile 五个端点 + ProfileView）。
> 执行顺序图与依赖关系见原文 U7 之后的 "Dependencies and Sequencing"。

---

## Dependencies and Sequencing

```
U1 (模型+迁移脚本)
 ├─→ U2 (注册门控与兑换) ─┐
 └─→ U3 (权限基础+用户管理) ─┼→ U4 (邀请/设置端点) → U5 (前端接入层) → U6 (管理页) → U7 (文档+回归)
                            ┘
```

- U2 与 U3 均只依赖 U1，可并行
- U5 依赖的 API 契约在本计划中已完全定义，可与 U2–U4 并行开发，联调排在 U4 之后
- U7 收尾并做全量回归

---

## Risks & Dependencies

- **生产迁移顺序（最高风险）**：新代码的任何 `User` 查询都含 role / email 列，缺列 = 登录/注册/管理全挂。缓解：脚本幂等且先 `create_all` 后 ALTER（老代码运行时执行无害）；deployment.md §5.2 写明"先脚本后镜像"。回滚路径：ALTER 加列对老代码向后兼容，出问题时回滚镜像即可，数据库无需回退
- **测试隔离**：共享内存 SQLite 全 session 复用 + 清理后空表首注册变 admin，两类次序耦合会让 403 断言间歇性失败。缓解：清理 fixture 扩展到两张新表 + "需要普通用户先 seed"约定
- **时钟错位**：三套钟（容器上海 / Python UTC / RDS 未知时区）并存使过期比较漂移数小时。缓解：KTD11 统一 naive UTC，Python 写入 Python 比较
- **一次性链接不可找回**：管理员丢了邀请链接只能撤销重建。这是哈希落库的既定产品语义，管理页与 deployment 文档写明
- **http 部署剪贴板 API 不可用**：`navigator.clipboard` 仅安全上下文可用，复制按钮带 `execCommand` 回退
- **python-jose 维护状态**：CVE-2024-33663/33664 已在 3.4.0 修复（现锁 3.5.0），仓库已固定 `algorithms=["HS256"]`；VulnCheck 对 3.5.0 仍有 DER-HMAC 混淆报告，PyJWT 迁移列入 Deferred 跟踪
- **bcrypt/passlib pin**：`bcrypt>=4.0.1,<4.1` 已正确规避 passlib 1.7.4 兼容问题，本计划不动

---

## Sources & Research

- OWASP Forgot Password / Session Management / Business Logic Cheat Sheet — 邀请 token 熵与哈希落库、原子 check-then-act、统一失败消息
- MySQL InnoDB 事务隔离级别文档 — REPEATABLE READ 快照读导致的并发双花与条件 UPDATE 对策
- FastAPI 官方文档（Security / Advanced Dependencies）— require_admin 链式依赖、401/403 分工
- Vue Router 4 导航守卫文档 — 组件级守卫沿用决策依据
- pytest-asyncio 1.x changelog — `asyncio_default_fixture_loop_scope` 配置
- python-jose GHSA-28pv-f4g7-364j / NVD CVE-2024-33663、CVE-2024-33664 — 依赖下限依据
- 微信开放平台"网站应用扫码登录"官方资质要求（2026-09 核实）— 需企业/个体工商户主体 + 300 元认证，个人不可申请；构成撤下决策依据
- 仓库内先例：`docs/detailed-design.md`（TD-01/TD-02）、`docs/deployment.md` §5.2（create_all 局限）、`docs/plans/archive/2026-07-03-002-feat-auth-and-vue3-frontend-plan.md`（认证体系与计划格式先例）
