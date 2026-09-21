---
title: "feat: 用户管理 — 角色权限 + 注册开关 + 邀请链接"
type: feat
date: 2026-09-21
---

## Summary

在现有 JWT httpOnly cookie 认证体系上增加用户管理：users 表引入 admin/user 两级角色，新增管理员专用 API（用户列表、角色分配、启用/停用）与前端管理页；注册开关存数据库（关闭后公开注册被拒，仅凭有效邀请链接可注册）；邀请链接由管理员在后台生成、手动复制发送，一次性使用、默认 7 天有效、仅存哈希。

---

## Problem Frame

当前 `/auth/register` 永远开放，任何访客都能注册；`users` 表只有 `username / hashed_password / is_active / created_at`，没有角色概念，登录者之间无任何权限差异；项目没有邮件基础设施，无法做"邮箱邀请"。

用户需要：控制谁能注册（注册开关）、把注册权定向发给指定的人（邀请链接，手动送达）、以及一个能管理既有用户（分配角色、停用）的管理界面。三项决策已确认：邀请链接**手动复制发送**（不引入 SMTP）；角色模型取**两级 admin/user**；本次**包含前端管理页面**。

---

## Requirements

### 角色与权限

- R1. `users` 表新增 `role` 字段（`admin` / `user`），ORM 默认 `user`；存量用户经一次性迁移脚本回填为 `admin`
- R2. 全新部署（users 表为空）时首个注册用户自动成为 `admin`
- R3. `require_admin` 依赖守卫全部管理端点；已认证但非 admin 返回 403（401 仅用于凭证问题，避免触发前端无谓的 refresh）
- R4. `/auth/me` 返回 `role`（前端用户状态的唯一权威来源）
- R5. 角色变更与停用即时生效：被停用用户的下一个 API 请求返回 401；登录接口对禁用用户返回 403"账号已被禁用"（与 400 凭证错误区分）

### 注册开关与邀请

- R6. 注册开关存 `system_settings` 键值表，键缺失视为开放；管理端可随时切换
- R7. 开关关闭时，不带邀请的公开注册返回 403"注册已关闭，请使用邀请链接"
- R8. 携带有效邀请的注册不受开关限制；邀请一次性使用、默认 7 天有效（配置可调）、可撤销
- R9. 邀请仅存 SHA-256 哈希（唯一索引）；完整链接只在创建响应中出现一次，由前端拼接 `/#/register?invite=<token>` 并展示
- R10. 兑换顺序：用户名唯一性预检（400"用户名已存在"）→ 原子条件更新兑换（影响行数必须为 1）→ 创建用户（role=user），三步同一事务；邀请失效（过期/已用/已撤销/不存在）统一返回 400"邀请链接无效或已过期"
- R11. 注册接口不接受 `role` / `is_active` 字段（防提权）；邀请注册一律创建 `user`

### 管理端 API

- R12. `GET /api/admin/users` — 用户列表（id / username / role / is_active / created_at）
- R13. `PATCH /api/admin/users/{id}` — 改角色 / 启停，接受 `{role?}` 与/或 `{is_active?}`；按**组合结果**判定最后管理员保护（若使 active admin 数归零则 400"系统至少需要保留一名管理员"）；未知 id 返回 404；空 body 原样返回 200
- R14. 邀请端点：`POST /api/admin/invitations` 创建（返回 `{id, token, expires_at}`，token 明文仅此一次）；`GET /api/admin/invitations` 列表（状态推导优先级：已使用 > 已撤销 > 已过期 > 待使用）；`POST /api/admin/invitations/{id}/revoke` 撤销（对已用/已撤销幂等返回 200）
- R15. `GET/PATCH /api/admin/settings` — 读写 `registration_open`

### 前端管理界面

- R16. 仅 admin 可见"管理"侧边菜单（`PrivateRoute.vue` 条件渲染）；非 admin 直达 `#/admin` 渲染 403 结果页（沿用现有 `a-result` 模式，不引入全局路由守卫）
- R17. 用户管理标签页：行内角色下拉 + 启停开关，乐观更新、失败回滚并提示；对自己一行的操作需二次确认，成功后刷新本地用户状态（角色/菜单同步）
- R18. 邀请管理标签页：创建弹窗（备注、展示有效期）→ 一次性完整链接弹窗（复制按钮，含 http 环境回退）；列表展示状态/备注/创建时间/过期时间；撤销需确认
- R19. 注册设置标签页：注册开关切换
- R20. `Register.vue` 读取 `?invite=` 查询参数随注册提交，后端错误如实展示

### 文档与配置

- R21. 设计文档五件套（requirements / database-design / api-design / detailed-design / deployment）与 `AGENTS.md` 同步更新；新增 `invitation_expire_days: int = 7` 进 `config.py` 与 `backend/.env.example`

---

## Key Technical Decisions

- KTD1. **角色存 DB，不进 JWT。** `get_current_user` 本就每请求查库（`backend/app/core/dependencies.py`），role 变更/停用天然即时生效；JWT 保持 `{sub, exp}` 不动，不扩大现有 TD-02（无 typ claim）的改动面。
- KTD2. **403 表达"已认证但无权限"。** 前端 axios 拦截器仅对 401 触发 refresh + 跳登录（`frontend/src/api/index.ts`），权限拒绝若用 401 会引发无谓刷新循环；403 直落到页面错误展示。
- KTD3. **schema 交付沿用本仓库现状：`create_all` + 一次性幂等脚本。** 新表（invitations、system_settings）由启动时 `create_all` 自动建；存量 `users.role` 由 `backend/scripts/migrate_user_management.py` 补列并回填 admin。Alembic 正式化是 TD-01 的既有课题，不在本计划展开（见 Deferred）。
- KTD4. **首用户即管理员 + 存量回填，双路径保证任何部署都有 admin。** 注册时查 users 表为空 → role=admin；存量部署由迁移脚本 `UPDATE users SET role='admin'` 回填。邀请路径不触发首用户逻辑（能创建邀请就说明 admin 已存在）。
- KTD5. **注册开关用 DB 键值表而非环境变量。** 管理页需要运行时切换；env 方案需重启，且 compose 未映射的变量不进容器（deployment.md §4.3 已知行为）。键缺失默认开放，免去 seed 步骤。
- KTD6. **邀请 token：`secrets.token_urlsafe(32)` 生成，SHA-256 哈希落库。** 库泄露不泄露可用邀请；明文只在创建响应出现一次——列表不可再复制是哈希落库的自然代价，补救路径是撤销 + 重建（OWASP 忘记密码清单同款做法，高熵 token 不需加盐，也不用 bcrypt——慢哈希是为低熵秘密设计的）。
- KTD7. **兑换原子性 + 用户名预检在前。** MySQL REPEATABLE READ 下"先查后改"有并发双花窗口，必须用条件 UPDATE（`WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > :now`）检查影响行数；用户名预检放在兑换之前，否则重名用户会收到"邀请无效"并无限重试（且错误回滚不该烧掉邀请）。
- KTD8. **单一注册端点。** `/auth/register` 增加可选 `invite_token` 字段，邀请优先于开关判断；不新增 `/register/invite` 端点，前端注册表单逻辑只有一条路径。
- KTD9. **最后管理员保护在服务端，按 PATCH 组合结果判定。** 目标当前是 active admin 且修补后不再是 → 统计排除目标后的其他 active admin 数，为 0 则拒绝。自我降级/停用同样被此规则覆盖，无需单独的"禁止自操作"规则。
- KTD10. **前端权限用组件级守卫。** 仓库没有全局 `beforeEach`，`meta.public` 是死配置；沿用 `PrivateRoute` 的组件级模式（菜单条件渲染 + AdminView 内 403 结果页）。服务端 `require_admin` 才是权威。全局守卫重构列入 Deferred。
- KTD11. **时间统一 naive UTC，Python 写入、Python 比较。** 容器 TZ 是 Asia/Shanghai、Python 用 `datetime.now(UTC)`、RDS 时区未知——三套钟并存会使 `expires_at > NOW()` 出现数小时偏差。新表时间列由 Python 写入 naive UTC，条件更新用 Python 侧 now() 作绑定参数，不用 SQL `NOW()`；`expires_at` 返回给前端做状态渲染。

---

## High-Level Technical Design

### 组件与数据流

```mermaid
flowchart LR
  subgraph FE[Vue 3 前端]
    PR[PrivateRoute<br>菜单按角色渲染]
    AV[AdminView<br>用户/邀请/设置 三标签页]
    REG[Register.vue<br>读取 invite 参数]
    ST[auth store<br>user.role]
  end
  subgraph BE[FastAPI 后端]
    AUTH["/auth/*  register 门控<br>+ /me 返回 role"]
    ADM["/admin/*  require_admin 守卫"]
    DEP[core/dependencies.py<br>get_current_user → require_admin]
  end
  subgraph DB[(MySQL)]
    U[users + role]
    INV[invitations]
    SS[system_settings]
  end
  PR --> AV
  AV -->|axios| ADM
  REG -->|axios| AUTH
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

## Scope Boundaries

### 本计划包含

- 后端：users.role + 两张新表 + 迁移脚本、require_admin、/auth/register 门控与邀请兑换、/admin 全套管理端点、登录禁用拒绝、/auth/me 返回 role
- 前端：管理页三标签页、菜单按角色渲染、Register.vue 邀请参数支持、类型与 API 层
- 配置与文档：config.py / .env.example / 设计五件套 / AGENTS.md / 全量回归

### Deferred to Follow-Up Work

- Alembic 迁移体系正式化（TD-01，async 模板 + baseline，替换 create_all）
- python-jose → PyJWT、passlib → pwdlib 迁移（FastAPI 官方教程已切换；现有哈希兼容）
- 邀请多次数使用（max_uses）、单邀请自定义有效期
- 注册接口限流（当前规模下公开注册本身就是所有者的显式选择）
- 全局路由守卫（router.beforeEach）重构
- 管理员操作审计日志、找回密码

### Outside this product's identity

- 多租户 / 细粒度权限矩阵（沿用既有边界，本次仅两级角色）
- OAuth / SSO / 微信登录
- 移动端适配

---

## Open Questions

无阻塞问题。三个方向性分叉已确认：邀请手动复制发送、两级角色、含前端管理页。以下默认已采纳：

- 邀请有效期走 `config.py`（env 可调），不进管理界面设置 tab
- 邀请失效统一 400，与开关关闭的 403 可区分（两者都不触发前端 refresh）
- 首注册并发竞态（两人同时成为 admin）接受，不做的唯一索引体操；所有者可事后降级
- 保留对自我行的操作入口 + 二次确认弹窗，服务端最后管理员保护兜底

---

## System-Wide Impact

- `/auth/register` 行为变化：新增 403（开关关闭）与 400（邀请失效）分支；`/auth/login` 新增禁用 403 分支——api-design §3.2 首次引入 403 语义
- `users` 表结构变更：**生产部署必须先跑迁移脚本再切镜像**，否则新代码所有 `User` 查询因缺列而失败（登录/注册全挂，不是降级）
- 前端 `UserInfo` 类型新增 `role`，所有消费 user 的组件类型联动
- `AGENTS.md` 表数 14→16、测试计数更新
- docker-compose 无需新增必填环境变量（开关在 DB；`invitation_expire_days` 可选映射，默认值即可）

---

## Implementation Units

### U1. 数据模型与一次性迁移脚本

**Goal:** 三处数据结构（users.role、invitations、system_settings）+ 存量迁移脚本 + 依赖下限提升

**Requirements:** R1, R6（存储侧）, R8（expires 字段）, R9（哈希列）

**Dependencies:** 无（起点）

**Files:**
- `backend/app/models/user.py` — 新增 `role` 列
- `backend/app/models/invitation.py` — 新建 Invitation 模型
- `backend/app/models/system_setting.py` — 新建 SystemSetting 模型
- `backend/app/models/__init__.py` — 导出新模型（`create_all` 依赖此注册）
- `backend/scripts/migrate_user_management.py` — 新建幂等迁移脚本
- `backend/pyproject.toml` — `python-jose[cryptography]>=3.4.0` 下限提升（CVE-2024-33663/33664 修复线；现锁 3.5.0 已满足，仅抬声明下限）
- `backend/tests/test_models.py` — 扩展

**Approach:**
- `role`：`String(16)`、`nullable=False`、`default="user"`、`server_default="user"`（不使用 sa.Enum——MySQL ENUM 的 ALTER 很痛苦）
- Invitation：`id` PK；`token_hash` String(64) 唯一索引；`note` String(200) 可空；`created_by` FK users.id；`created_at` / `expires_at`（索引）/ `used_by` FK 可空 / `used_at` / `revoked_at` 可空；时间列遵循 KTD11
- SystemSetting：`setting_key` String(64) PK；`setting_value` String(16)；`updated_at`
- 迁移脚本：先 `create_all`（建两张新表，老代码运行时执行也无害）→ 检查 `users.role` 列不存在则 `ALTER TABLE users ADD COLUMN role VARCHAR(16) NOT NULL DEFAULT 'user'` + `UPDATE users SET role='admin'`；幂等，可重复执行

**Patterns to follow:**
- 模型沿用 `Mapped[]` + `mapped_column` 风格与中文行内注释（见 `backend/app/models/import_log.py`）
- 脚本风格见 `backend/scripts/backfill_indicators.py`

**Test scenarios:**
- Happy: 新建 User 不传 role → 默认 `user`；显式可设 `admin`
- Happy: Invitation 创建后各字段往返正确
- Edge: 相同 `token_hash` 二次插入触发唯一约束
- Happy: SystemSetting 键值写入、读取、更新
- Edge: 迁移脚本连续执行两次不报错、不重复回填（幂等）

**Verification:** `uv run pytest tests/test_models.py -v` 全部通过

---

### U2. 注册门控与邀请兑换（/auth/register 改造）

**Goal:** 实现注册决策顺序（开关 → 预检 → 兑换 → 插入）与首用户 admin 规则

**Requirements:** R2, R7, R8, R10, R11

**Dependencies:** U1

**Files:**
- `backend/app/schemas/auth.py` — RegisterRequest 增加可选 `invite_token`
- `backend/app/services/auth/invitations.py` — 新建：`hash_token`、校验与原子兑换逻辑
- `backend/app/routers/auth.py` — register 按判定顺序重构
- `backend/tests/test_auth_router.py` — 扩展

**Approach:**
- 判定顺序见 HTD 流程图；预检 + 兑换 + 插入在同一 `AsyncSessionLocal` 事务内，任何一步失败整体回滚（邀请不被烧掉）
- 兑换：条件 UPDATE（`used_at IS NULL AND revoked_at IS NULL AND expires_at > :now`，now 为 Python 绑定参数）检查 rowcount==1
- 首用户判定：users 表 count==0 且非邀请路径 → role=admin
- 失败语义：用户名重复 400（优先于兑换）；邀请失效统一 400"邀请链接无效或已过期"；开关关闭且无 token 403

**Execution note:** 先写失败的集成测试（关闭 403、邀请兑换 201、重名 400 优先且邀请不消耗），再实现。

**Test scenarios:**
- Covers R7. 开关关闭、无 token → 403，detail 为"注册已关闭…"
- Happy: 开放状态下注册普通用户（非首用户）→ 201，role=user
- Covers R2. users 表为空时注册 → role=admin
- Covers R8. 开关关闭 + 有效邀请 → 201，邀请状态变已使用，新用户 role=user
- Covers R10. 重名 + 有效邀请 → 400"用户名已存在"，且邀请仍待使用
- Edge: 过期 / 已用 / 已撤销 / 不存在的邀请 → 统一 400"邀请链接无效或已过期"
- Edge: 请求体携带 `role: "admin"` → 被忽略，落库 user（防提权）
- Edge: system_settings 无记录（键缺失）→ 视为开放

**Verification:** `uv run pytest tests/test_auth_router.py -v` 全部通过

---

### U3. require_admin 与用户管理端点（含登录禁用拒绝）

**Goal:** 权限基础（403 语义）+ 用户列表 / 改角色 / 启停 + /me 返回 role + 登录拒绝禁用用户

**Requirements:** R3, R4, R5, R12, R13

**Dependencies:** U1（与 U2 可并行）

**Files:**
- `backend/app/core/dependencies.py` — `require_admin`（Annotated 链式 `Depends(get_current_user)`）
- `backend/app/routers/admin.py` — 新建：router 级 `dependencies=[Depends(require_admin)]`，先实现 users 两个端点
- `backend/app/routers/auth.py` — `/me` 返回 `role`；`/login` 对 `is_active=False` 返回 403"账号已被禁用"
- `backend/app/main.py` — 注册 admin router（`prefix="/api"`）
- `backend/tests/test_admin_router.py` — 新建
- `backend/tests/test_protected_routes.py` — 扩展 admin 路由保护矩阵

**Approach:**
- PATCH 组合守卫（KTD9）：目标当前是 active admin 且修补后不再是 → 查排除目标后的其他 active admin 数，为 0 则 400；未知 id 404；空 body 200
- 列表响应不暴露 `hashed_password`
- 测试约定（重要，受现有 conftest 影响）：autouse 清理 fixture 扩展到 `delete(Invitation)` 与 `delete(SystemSetting)`（共享内存 SQLite 全 session 复用，不清理会跨测试泄漏开关状态）；需要普通用户的测试**先显式 seed 一个普通用户**——清理后 users 表为空，"首次注册"会意外造出 admin，导致 403 断言次序脆弱；造 admin 用"注册 + 登录 + 直改会话 role"约定

**Patterns to follow:**
- router 级守卫写法沿用 `backend/app/routers/data.py` 的 `dependencies=[Depends(...)]`
- 测试风格沿用 `test_auth_router.py`（autouse `_clean_*` + `_seed_*` + cookie jar）

**Test scenarios:**
- Covers R3. 每个管理端点的 401（未认证）/ 403（普通用户）/ 200（admin）三角
- Covers R13. admin 改他人角色成功；停用成功
- Covers R5. 被停用用户下一个请求 401"用户无效"；禁用用户尝试登录 → 403"账号已被禁用"（区别于 400 凭证错误）
- Covers R13. 仅一名 active admin 时自我降级 → 400；自我停用 → 400；存在另一名 admin 时自我降级成功
- Edge: PATCH 未知用户 id → 404；空 body → 200 且无变化
- Covers R4. `/auth/me` 返回 `role`

**Verification:** `uv run pytest tests/test_admin_router.py tests/test_protected_routes.py -v` 全部通过

---

### U4. 邀请管理与注册开关端点

**Goal:** /admin 下邀请创建/列表/撤销 + 设置读写

**Requirements:** R8, R9, R14, R15

**Dependencies:** U1, U3

**Files:**
- `backend/app/routers/admin.py` — 扩展 invitations 三个端点 + settings 两个端点
- `backend/app/services/auth/invitations.py` — 扩展创建（token 生成 + 哈希落库 + 过期计算）/ 列表（状态推导）/ 撤销
- `backend/app/config.py` — `invitation_expire_days: int = 7`
- `backend/tests/test_admin_router.py` — 扩展

**Approach:**
- 创建返回 `{id, token, expires_at}`，token 明文仅此一次；列表响应不含 token 列
- 状态推导优先级：已使用 > 已撤销 > 已过期 > 待使用（比较用 Python naive UTC now，KTD11）
- 撤销幂等：对已用/已撤销的邀请返回 200 不变（历史保持真实）
- settings：GET 返回 `{registration_open: bool}`（键缺失=开放）；PATCH 仅接受 `registration_open`，其他键忽略

**Test scenarios:**
- Covers R14. 创建 → 响应含明文 token 与 expires_at；随后列表中无 token 字段
- Covers R14. 四种状态各造一例，验证推导优先级（如已使用又已撤销的显示"已使用"）
- Covers R14. 撤销后兑换该邀请 → 400；重复撤销 → 200
- Covers R15. GET 默认返回开放；PATCH 关闭后 GET 返回关闭
- Edge: PATCH settings 携带未知键 → 被忽略，仅 registration_open 生效

**Verification:** `uv run pytest tests/test_admin_router.py -v` 全部通过

---

### U5. 前端接入层：类型 / API / 路由 / 菜单 / 注册页

**Goal:** 前端基础设施接入——类型、管理 API、邀请参数注册、按角色的菜单与守卫骨架

**Requirements:** R4（前端侧）, R16, R20

**Dependencies:** U2、U3、U4 的 API 契约（本计划已定死，可与之并行开发）

**Files:**
- `frontend/src/types/auth.ts` — `UserInfo` 增 `role: 'admin' | 'user'`；新增 Invitation / AdminSettings 类型
- `frontend/src/api/admin.ts` — 新建：getUsers / updateUser / getInvitations / createInvitation / revokeInvitation / getSettings / updateSettings
- `frontend/src/api/auth.ts` — register 增加可选 inviteToken 参数
- `frontend/src/views/Register.vue` — 读取 `route.query.invite`，提交时携带；后端 detail 如实展示
- `frontend/src/components/PrivateRoute.vue` — admin 角色才渲染"管理"菜单项；`selectedKeys` 与 `handleMenuClick` 各加对应分支（易漏）
- `frontend/src/router/index.ts` — 新增 admin 子路由
- `frontend/src/views/AdminView.vue` — 骨架：三标签页框架 + 组件级守卫（非 admin 渲染 `a-result status="403"`）

**Patterns to follow:**
- API 函数形状沿用 `frontend/src/api/auth.ts`（每个函数返回 `data`）
- 表单/提示模式沿用 `Login.vue` / `Register.vue`（`message.error(e?.response?.data?.detail || 兜底)`）
- 守卫模式沿用 `PrivateRoute.vue` 既有 `initialized` / `isLoggedIn` 三态渲染

**Test scenarios:**
- Happy: `npm run build` 通过（TS 类型无错）
- Covers R16. admin 登录后侧边菜单出现"管理"，点击进入 `#/admin`
- Covers R16. 非 admin 直达 `#/admin` → 403 结果页，不渲染管理内容
- Covers R20. 带 `?invite=TOKEN` 打开注册页 → 注册请求携带该 token；使用无效邀请注册 → 展示后端 detail

**Verification:** `npm run build` 通过 + agent-browser 走查菜单显隐与注册参数

---

### U6. 管理页三标签页完整实现

**Goal:** 用户管理 / 邀请管理 / 注册设置三个标签页的完整交互

**Requirements:** R16（收尾）, R17, R18, R19

**Dependencies:** U5

**Files:**
- `frontend/src/views/AdminView.vue` — 完整实现（若单文件过大，可拆 `frontend/src/components/admin/` 下的子组件，实现者定）

**Approach:**
- 用户表：`a-table` + `#bodyCell` 插槽内联 `a-select`（角色）与 `a-switch`（启停，`checked-children` 启用/停用）；乐观更新，失败回滚 + `message.error`
- 自我操作（KTD9 前端侧）：对自己一行改动先 `Modal.confirm`；成功后调 `getMe()` + `setUser(...)` 刷新本地角色（自我降级后菜单立即消失，避免"菜单还在但全 403"的假死）
- 邀请：创建弹窗（备注输入、展示按 `invitation_expire_days` 的有效期说明）→ 成功后一次性链接弹窗（`${window.location.origin}/#/register?invite=${token}` + 复制按钮）；`navigator.clipboard` 不可用（http 部署）时回退 `document.execCommand('copy')`；开发代理下创建会生成 localhost 链接，弹窗附提示"请从部署站点创建邀请"
- 状态列用 `a-tag` 着色（已使用/已撤销/已过期/待使用）；撤销与停用均需确认
- 注册设置：`a-switch` 直读直写 settings

**Patterns to follow:**
- `#bodyCell` 是 Ant Design Vue 4 的单元格插槽惯用法（v3 的 per-column 具名插槽已移除）
- `message` / `Modal` 已全局可用（`main.ts` 全量注册 + `PrivateRoute.vue` 已有导入先例）

**Test scenarios:**
- Covers R17. 行内改角色 → 列表即时更新；模拟接口失败 → 回滚并提示
- Covers R17. 停用一个用户 → 开关状态翻转；该用户下一请求 401（与 U3 后端测试呼应）
- Covers R17. 对自己降级 → 确认弹窗 → 成功后本地角色刷新、"管理"菜单消失
- Covers R18. 创建邀请 → 弹窗展示完整链接 → 点击复制成功提示；关闭弹窗后列表无链接可复制（哈希落库的既定代价）
- Covers R18. 撤销邀请 → 确认 → 状态变"已撤销"；重复撤销无异常
- Covers R19. 切换注册开关 → 刷新页面后状态一致

**Verification:** agent-browser 端到端走查三个标签页全部场景

---

### U7. 文档同步与全量回归

**Goal:** 设计五件套 + AGENTS.md + 环境模板与本功能一致，全量回归通过

**Requirements:** R21

**Dependencies:** U1–U6

**Files:**
- `docs/requirements.md` — §2.3 用户角色重写（"无管理员等更高角色" → 两级角色）、§3.1 FR-AUTH 续号新增、§6 验收标准加行、§8 变更日志
- `docs/database-design.md` — §3.1 users 表 role 列、新增 invitations / system_settings 两节、§2 ER 与表分组（14→16）、变更日志
- `docs/api-design.md` — §1 端点计数、§2.4 鉴权矩阵（register 不再无条件公开、/admin 全 403 语义）、§3.2 错误码表加 403、§4 新增 admin 端点规格、§6.4 前端消费清单、变更日志
- `docs/detailed-design.md` — §3 路由/服务清单、§4 组件树与路由表、§5.1 鉴权链路（require_admin）、§5.2 Settings 新字段（NFR-MAINT-003：带默认值）、§5.5 测试计数、§9 TD-01 处置注记（本计划以脚本过渡）、变更日志
- `docs/deployment.md` — §4 可选配置（invitation_expire_days）、§5.2 升级步骤：**先停服 → 执行 `uv run scripts/migrate_user_management.py` → 再换镜像重启**（顺序颠倒会导致全站不可用）
- `AGENTS.md` — 表数 14→16、测试计数更新
- `backend/.env.example` — `# --- 注册与邀请 ---` 分节加 `INVITATION_EXPIRE_DAYS` 注释项
- 根 `.env.example` / `docker-compose.yml` — 默认**不**新增映射（开关在 DB，有效期默认值够用）；仅文档说明需要部署可调时如何映射（deployment.md §4.3 规则）

**Test expectation:** none — 本单元纯文档与配置说明；但需执行全量回归（`uv run pytest` 全量 + `npm run build`）并把最终用例数写回 `AGENTS.md` 与 detailed-design §5.5

**Verification:** 全量 pytest 通过；文档间表数/端点数/测试数交叉一致

---

## Dependencies and Sequencing

```
U1 (模型+迁移脚本)
 ├─→ U2 (注册门控与兑换) ─┐
 └─→ U3 (权限基础+用户管理) ─┼→ U4 (邀请/设置端点) → U5 (前端接入) → U6 (管理页) → U7 (文档+回归)
                            ┘
```

- U2 与 U3 均只依赖 U1，可并行
- U5 依赖的 API 契约在本计划中已完全定义，可与 U2–U4 并行开发，联调排在 U4 之后
- U7 收尾并做全量回归

---

## Risks & Dependencies

- **生产迁移顺序（最高风险）**：新代码的任何 `User` 查询都含 role 列，缺列 = 登录/注册/管理全挂。缓解：脚本幂等且先 `create_all` 后 ALTER（老代码运行时执行无害）；deployment.md §5.2 写明"先脚本后镜像"。回滚路径：ALTER 加列对老代码向后兼容（老代码忽略新列），出问题时回滚镜像即可，数据库无需回退
- **测试隔离**：共享内存 SQLite 全 session 复用 + 清理后空表首注册变 admin，两类次序耦合会让 403 断言间歇性失败。缓解：清理 fixture 扩展到两张新表 + "需要普通用户先 seed"约定写入 U3
- **时钟错位**：三套钟（容器上海 / Python UTC / RDS 未知时区）并存使过期比较漂移数小时。缓解：KTD11 统一 naive UTC，Python 写入 Python 比较
- **一次性链接不可找回**：管理员丢了链接只能撤销重建。这是哈希落库的既定产品语义，管理页与 deployment 文档写明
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
- 仓库内先例：`docs/detailed-design.md`（TD-01/TD-02）、`docs/deployment.md` §5.2（create_all 局限）、`docs/plans/2026-07-03-002-feat-auth-and-vue3-frontend-plan.md`（认证体系与计划格式先例）
