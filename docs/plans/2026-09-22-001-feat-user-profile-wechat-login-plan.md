---
title: "feat: 用户功能第二轮——删除/改密/重置/资料/微信扫码登录"
type: feat
date: 2026-09-22
---

## Summary

在第一轮用户管理（角色/邀请/注册开关/管理页）基础上完善用户生命周期：管理端删除用户与管理员重置密码、自助修改密码与资料维护（邮箱/昵称）、微信扫码登录（独立身份表 + OAuth 流程 + 功能开关）。微信登录受资质约束，按"功能开关默认关、测试号可开发联调、资质获取为上线前置"的阶梯推进。

---

## Problem Frame

第一轮交付后仍缺的用户能力：管理员无法删除账号或为忘记密码的用户重置；用户自己无法改密码、无法维护邮箱等资料；登录方式仅有用户名密码。用户要求增加微信扫码登录——但微信开放平台"网站应用扫码登录"需**企业/个体工商户主体 + 300 元认证**（个人不可申请，2026-09 官方政策核实），当前部署为 http 单机、无 ICP 备案域名，资质与回调域均未就绪。因此微信部分以完整实现 + 功能开关交付，上线与否取决于资质获取，开发联调用公众号测试号（回调接受 IP、无需备案）。

三项方向决策（用户未逐项确认，按以下默认推进，可在评审时推翻）：重置密码走**管理员生成临时密码**（零新依赖）；删除采用**物理删除**（沿用仓库无软删除约定）；微信部分按**完整 OAuth + 功能开关**实现。

---

## Requirements

### 管理端：删除与重置

- R1. `DELETE /api/admin/users/{id}` 物理删除：同时删除该用户创建的邀请（`invitations.created_by` 外键无级联，随删），将其兑换过的邀请 `used_by` 置 NULL（保留"已使用"历史）；未知 id 404
- R2. 删除沿用最后管理员保护：不能删除最后一个 active admin（加锁读模式与改角色一致）；删除自己亦受此保护
- R3. `POST /api/admin/users/{id}/reset-password`：生成随机临时密码，仅在该响应中返回一次（与邀请 token 同模式：服务端只存 bcrypt 哈希）；对任何存在的用户可执行（含自己）；未知 id 404

### 自助：改密码与资料

- R4. `POST /api/auth/change-password`：验证原密码（错误 400"原密码错误"）→ 更新新密码（长度沿用 6–128 校验）
- R5. `users` 表新增 `email`（VARCHAR(320) 可空、唯一——MySQL 允许多个 NULL）、`nickname`（VARCHAR(64) 可空）
- R6. `GET/PATCH /api/auth/profile`：查看/更新自己的 `email` 与 `nickname`；email 格式校验、重复 400"邮箱已被使用"
- R7. `/auth/me` 返回增加 `email`、`nickname`

### 微信扫码登录

- R8. 新表 `user_identities`（`user_id` FK 无级联、`provider` 默认 `'wechat'`、`openid` 唯一、`unionid` 可空索引、`nickname`、`bound_at`）；`(provider, openid)` 唯一
- R9. 凭据配置：`WECHAT_OPEN_APPID` / `WECHAT_OPEN_SECRET` / `WECHAT_CALLBACK_BASE_URL`（Settings + .env.example）；`system_settings` 新增 `wechat_login_enabled` 开关（键缺失=关闭）；凭据缺失或开关关闭时微信入口不可用（qr-url 返回 403/前端隐藏）
- R10. `GET /api/auth/wechat/login-url`：生成 qrconnect 授权 URL（`snsapi_login`，redirect_uri=urlEncode 指向后端回调），`state` 随机数写入 httpOnly SameSite=Lax Cookie（TTL 10 分钟）
- R11. `GET /api/auth/wechat/callback`：校验 state（Cookie 比对后即清）→ 用 code 换 access_token/openid → 拉 userinfo → 按 `(provider, openid)` 查绑定：已绑定 → 签发双 JWT Cookie 登录并 302 回前端结果页；未绑定 → 见 R12；code 无效/过期 → 302 带错误状态
- R12. 未绑定微信身份：注册开关开放 → 自动建号（`username = wx_<openid 前 12 位>`，随机不可登录的密码哈希，role=user）并绑定登录；开关关闭 → 拒绝创建，302 带"请联系管理员"状态
- R13. `POST /api/auth/wechat/bind`（需登录）：将微信身份绑定到当前账号；该微信已被其他账号绑定 → 400"该微信已绑定其他账号"；`DELETE /api/auth/wechat/unbind`：解绑自己的微信
- R14. 前端：登录页"微信扫码"入口（开关开启才显示，点击跳 qr-url）；`/#/wechat-result` 结果页（按状态提示并跳转）；ProfileView（`/#/profile`，改密码 + 资料表单 + 微信绑定/解绑）；Header 增"个人设置"入口；管理页用户表增"删除""重置密码"操作（确认弹窗）

### 文档与配置

- R15. 设计文档五件套 + AGENTS.md 同步（表数 16→17、端点数、新配置项、微信资质路径与开关说明、升级步骤沿用"先脚本后镜像"）
- R16. 全量回归（pytest + 前端构建）通过

---

## Key Technical Decisions

- KTD1. **重置密码 = 管理员生成临时密码。** 无邮件基础设施下唯一零依赖方案；临时密码 `secrets.token_urlsafe(12)` 级别、仅在响应出现一次，服务端只存 bcrypt 哈希——与邀请 token 同一"一次性展示"信任模式。找回密码在引入邮件前以"联系管理员"为准。
- KTD2. **删除 = 物理删除 + 引用清理。** 仓库无软删除约定（database-design §4.4）；`created_by` 邀请随删、`used_by` 置 NULL 保历史。被删用户已签发的 JWT 因无状态至过期前仍"可携带"，但 `get_current_user` 查库即 401——无需吊销机制。最后管理员保护复用第一轮的加锁读（当前读）模式，防并发互删清零。
- KTD3. **微信身份用独立 `user_identities` 表而非 users 加列。** `(provider, openid)` 唯一索引是真值源；未来可无结构变更接入其他提供商；users 表保持"凭证/角色/状态"纯粹。冲突判定一律查唯一索引而非先查后插。
- KTD4. **state 存 httpOnly SameSite=Lax Cookie（TTL 10 分钟）。** 官方推荐的 CSRF 防线；必须是 Lax——微信顶层跳回属跨站顶层 GET，Strict 会丢 cookie。回调校验后立即清除。code（10 分钟一次性）只换一次，换取全程在服务端，微信 token 绝不回传前端。
- KTD5. **回调由后端 GET 承接并 302 回前端 hash 路由。** Hash 部分（`/#/...`）不出现在服务端请求，回调 URL 指向后端 `/api/auth/wechat/callback`，处理完 302 到 `/<前端>/#/wechat-result?status=...`（后端用 `WECHAT_CALLBACK_BASE_URL` 拼接）。
- KTD6. **微信首登遵循注册开关；绑定为主路径。** 未绑定身份仅在开关开放时自动建号（`wx_` 前缀用户名、随机不可登录密码哈希——登录走扫码不依赖密码，后续可自助改密码设定密码）；已登录用户主动绑定（R13）不受开关约束。邀请链接仅作用于用户名密码注册，不与微信路径交叉。
- KTD7. **功能开关默认关 + 凭据可热配。** `wechat_login_enabled`（system_settings，管理端 settings 接口扩展读写）与凭据三项解耦：开关开但凭据缺 → qr-url 返回 403 并提示配置缺失。资质未获批期间以测试号联调（openid 与生产不互通，正式切换需重新绑定——文档写明）。
- KTD8. **临时密码/微信建号的密码哈希口径统一。** 微信建号写入随机哈希（不可被字典登录），与"密码必填非空"约束兼容；改密码接口对微信建号用户同样可用（原密码未知则走管理员重置）。

---

## High-Level Technical Design

### 微信扫码登录时序

```mermaid
sequenceDiagram
    participant U as 浏览器
    participant FE as 前端 SPA
    participant BE as 后端 FastAPI
    participant WX as 微信开放平台

    U->>FE: 登录页点"微信扫码"
    FE->>BE: GET /api/auth/wechat/login-url
    BE->>BE: 生成 state → 写 state Cookie (Lax, 10min)
    BE-->>FE: { url: qrconnect?appid&redirect_uri&state }
    FE->>WX: 跳转授权页扫码
    WX-->>BE: GET /api/auth/wechat/callback?code&state (顶层跳转)
    BE->>BE: 校验 state Cookie (后即清)
    BE->>WX: GET sns/oauth2/access_token (code 换 token)
    BE->>WX: GET sns/userinfo (openid, nickname, unionid?)
    BE->>BE: 按 (provider,openid) 查 user_identities
    alt 已绑定
        BE->>BE: 签发双 JWT Cookie（同 _set_cookie）
        BE-->>U: 302 /#/wechat-result?status=ok → 自动进入
    else 未绑定 & 开关开放
        BE->>BE: 建号(wx_ 前缀) + 写 user_identities + 签发 Cookie
        BE-->>U: 302 /#/wechat-result?status=created
    else 未绑定 & 开关关闭
        BE-->>U: 302 /#/wechat-result?status=closed
    end
```

### 身份与账号关系

```mermaid
erDiagram
    users ||--o{ user_identities : "user_id (无级联)"
    users ||--o{ invitations : "created_by / used_by"
```

`user_identities`：`id` PK、`user_id` FK→users.id、`provider VARCHAR(16)`、`openid VARCHAR(64)`、`unionid VARCHAR(64) NULL 索引`、`nickname VARCHAR(64) NULL`、`bound_at`；唯一 `(provider, openid)`。删除用户时其身份行随删（与邀请清理同事务）。

### 首登/绑定决策

```mermaid
flowchart TB
  A[callback: code 换 openid] --> B{该 openid 已绑定?}
  B -->|是| C[登录: 签发 Cookie → 302 ok]
  B -->|否| D{来自 bind 接口?<br>（已登录绑定场景）}
  D -->|是| E{openid 已属他人?}
  E -->|是| F[400 该微信已绑定其他账号]
  E -->|否| G[绑定到当前账号]
  D -->|否，首登| H{注册开关开放?}
  H -->|是| I[自动建号 + 绑定 + 登录]
  H -->|否| J[302 status=closed]
```

---

## Scope Boundaries

### 本计划包含

- 后端：users 资料列 + user_identities 表与迁移、删除/重置端点、改密码/资料端点、微信 OAuth 全流程（login-url/callback/bind/unbind）、开关与凭据配置
- 前端：微信登录入口与结果页、ProfileView（改密/资料/绑定）、管理页删除与重置操作
- 文档与回归

### Deferred to Follow-Up Work

- 小程序码中继 / 第三方 IdP（若开放平台资质长期无法获取的替代登录路径）
- 管理员强制解绑、unionid 跨应用账号归一（当前单应用仅 openid 足够）
- 邮件基础设施与自助找回密码（第一轮遗留决策，本轮维持"管理员重置"）
- 密码强度策略升级（当前沿用 6–128 长度）

### Outside this product's identity

- 其他 OAuth 提供商（GitHub/Google 等，user_identities 表已为其预留结构但不实现）
- 多因素认证、JWT 服务端会话吊销

---

## Open Questions

无阻塞。三项方向决策按默认推进（管理员临时密码 / 物理删除 / 微信完整实现+开关），**微信上线前置**（开放平台认证主体 + ICP 备案回调域名 + HTTPS）作为部署侧依赖写入 Risks，不阻塞开发与测试号联调。

---

## System-Wide Impact

- `users` 表结构再次变更（email/nickname）+ 新表 user_identities——沿用"先脚本后镜像"（`scripts/migrate_user_management.py` 扩展为通用幂等迁移或新增脚本，实现时定）
- 端点数 29 → 35（profile 2、change-password 1、delete 1、reset 1、wechat 4）；鉴权矩阵新增"微信回调公开（凭 state+code）"一类
- `system_settings` 新键 `wechat_login_enabled`（键缺失=关，与注册开关同约定）；admin settings GET/PATCH 需扩展读写该键
- 前端 Header 增"个人设置"入口（所有登录用户可见，非 admin 也有）
- docker-compose 可选映射 `WECHAT_OPEN_APPID/SECRET/CALLBACK_BASE_URL`（deployment.md §4.3 规则）
- AGENTS.md 表数 17、测试数更新

---

## Implementation Units

### U1. 数据模型与迁移：资料列 + 用户身份表

**Goal:** users 增 email/nickname；新表 user_identities；幂等迁移扩展

**Requirements:** R5, R8

**Dependencies:** 无（起点）

**Files:**
- `backend/app/models/user.py` — 增 `email`/`nickname` 列
- `backend/app/models/user_identity.py` — 新建 UserIdentity 模型
- `backend/app/models/__init__.py` — 注册
- `backend/scripts/migrate_user_management.py` — 扩展：幂等补 users 两列 + 建 user_identities（或拆新脚本，实现时按脚本现状定）
- `backend/tests/test_models.py` — 扩展

**Approach:**
- `email`: `String(320)`、nullable、`unique=True`（MySQL 可空唯一允许多 NULL）；`nickname`: `String(64)` nullable
- UserIdentity：`(provider, openid)` 唯一约束（UniqueConstraint 命名 `uq_identity_provider_openid`），`unionid` 普通索引；`user_id` FK 无级联
- 迁移脚本沿用"create_all + 检查列不存在则 ALTER + 回填（本轮无回填需求，新列可空）"

**Test scenarios:**
- Happy: User 带 email/nickname 往返
- Edge: 相同 email 二次插入触发唯一约束；email 为 NULL 可多条共存
- Happy: UserIdentity 创建/字段往返
- Edge: 相同 (provider, openid) 触发唯一约束；同 openid 不同 provider 不冲突
- Edge: 迁移脚本重复执行幂等

**Verification:** `uv run pytest tests/test_models.py -v` 通过

---

### U2. 自助改密码与资料端点

**Goal:** change-password、profile GET/PATCH、/me 扩展

**Requirements:** R4, R6, R7

**Dependencies:** U1

**Files:**
- `backend/app/schemas/auth.py` — ChangePasswordRequest、ProfileUpdateRequest（email EmailStr 校验、nickname 长度）
- `backend/app/routers/auth.py` — 三个端点
- `backend/tests/test_auth_router.py` — 扩展

**Approach:**
- change-password：`verify_password(old)` 失败 400"原密码错误"→ 更新哈希 → 200；其余会话仍有效（无状态 JWT，文档已声明）
- profile PATCH：逐字段可选更新；email 冲突（唯一索引 IntegrityError → 400"邮箱已被使用"，含并发竞态归一，同第一轮模式）；nickname 清空允许（空串→NULL 或存空串，实现时定）
- `/me` 响应加 `email`/`nickname`

**Patterns to follow:** 第一轮 routers/auth.py 的错误处理与中文 detail 约定

**Test scenarios:**
- Happy: 正确原密码改密 → 200，新密码可登录旧密码不可
- Edge: 原密码错误 → 400"原密码错误"；新密码过短 → 422
- Happy: PATCH 资料 → GET 回读一致
- Edge: email 设为他人已用 → 400"邮箱已被使用"；email 置回 NULL 后他人可用同一邮箱
- Happy: /me 含 email/nickname

**Verification:** `uv run pytest tests/test_auth_router.py -v` 通过

---

### U3. 管理端删除用户与重置密码

**Goal:** DELETE /admin/users/{id}、POST /admin/users/{id}/reset-password

**Requirements:** R1, R2, R3

**Dependencies:** U1

**Files:**
- `backend/app/routers/admin.py` — 两个端点
- `backend/app/services/auth/security.py` — 临时密码生成（或直接在 handler 用 secrets，实现时定）
- `backend/tests/test_admin_router.py` — 扩展

**Approach:**
- 删除事务：目标 404 检查 → 最后管理员保护（加锁读 `SELECT id FROM users WHERE role='admin' AND is_active FOR UPDATE`，复用改角色的守卫写法）→ `DELETE invitations WHERE created_by=:id` → `UPDATE invitations SET used_by=NULL WHERE used_by=:id` → `DELETE user_identities WHERE user_id=:id` → `DELETE users`；同事务原子
- reset-password：生成 `secrets.token_urlsafe(12)` → 存哈希 → 响应 `{"temporary_password": "<明文仅此一次>"}`
- 两者均需登录（router 级守卫已兜底）

**Test scenarios:**
- Covers R1. admin 删除普通用户 → 200，users/invitations(创建的)/user_identities 行消失，其兑换过的邀请 used_by 为 NULL
- Covers R2. 唯一 active admin 自删 → 400；存在另一 admin 时自删成功
- Edge: 删除未知 id → 404
- Covers R3. reset-password 返回临时密码 → 用该密码可登录；响应重复查看无明文（列表接口不含）
- Edge: reset 未知 id → 404
- Covers R3. 被删用户既有 JWT 下一请求 → 401（查库无此用户）

**Verification:** `uv run pytest tests/test_admin_router.py -v` 通过

---

### U4. 微信 OAuth 后端

**Goal:** login-url / callback / bind / unbind + 开关与凭据配置

**Requirements:** R9, R10, R11, R12, R13

**Dependencies:** U1

**Files:**
- `backend/app/config.py` — `wechat_open_app_id` / `wechat_open_secret` / `wechat_callback_base_url`（默认空串）
- `backend/app/services/auth/wechat.py` — 新建：state 生成/校验、qrconnect URL 构造、code 换 token、userinfo 拉取（httpx）、身份查找/绑定
- `backend/app/routers/auth.py`（或独立 `routers/wechat.py`，按路由文件规模定）— 四个端点
- `backend/app/routers/admin.py` — settings GET/PATCH 扩展 `wechat_login_enabled`
- `backend/tests/test_wechat.py` — 新建（微信 API 用 httpx MockTransport 打桩）

**Approach:**
- login-url：开关关或凭据缺 → 403；生成 `state`（token_urlsafe）写 Cookie（httponly, samesite=lax, max_age=600），返回 qrconnect URL（redirect_uri = `{callback_base}/api/auth/wechat/callback`，urlEncode）
- callback（公开端点）：state Cookie 比对（缺失/不等 → 302 status=error）并即删 Cookie → httpx 调 access_token 与 userinfo（MockTransport 测试；生产 httpx 直连）→ 按 KTD6 决策树走登录/建号/拒绝 → 302 `{callback_base}/#/wechat-result?status=...`
- bind：已登录（get_current_user）+ 复用 state 流程（前端先取 login-url 再携 code 调 bind）；冲突唯一索引/预检 → 400
- unbind：删除当前用户的 wechat 身份行；无绑定 → 404
- 建号：`username=f"wx_{openid[:12]}"`（撞名追加随机后缀）、随机密码哈希、role=user、写身份行，同事务
- 外部调用失败（微信网络/非 200/errcode）→ 302 status=error，日志含 errcode；绝不把微信 token 写日志

**Patterns to follow:** `_set_cookie` 复用；外部调用参考 services/data 的 httpx 客户端风格；MockTransport 测试模式

**Test scenarios:**
- Covers R10. 开关关 → 403；开关开+凭据全 → 200 返回 URL 含 appid/state 且 Set-Cookie state
- Covers R11. state Cookie 缺失/不匹配 → 302 status=error
- Covers R11. 已绑定身份 + 有效 code（MockTransport）→ 302 ok 且 Set-Cookie 双 JWT，/me 可访问
- Covers R12. 未绑定 + 开关开放 → 302 created，users 出现 wx_ 用户，身份行绑定
- Covers R12. 未绑定 + 开关关闭 → 302 closed，无新建号
- Edge: code 换 token 微信返回 errcode（MockTransport）→ 302 error，不落库
- Covers R13. bind 到已登录用户 → 200；openid 已属他人 → 400"该微信已绑定其他账号"；unbind 无绑定 → 404
- Edge: settings GET/PATCH 含 wechat_login_enabled 往返

**Verification:** `uv run pytest tests/test_wechat.py tests/test_admin_router.py -v` 通过

---

### U5. 前端：微信登录入口、结果页、个人设置、管理操作

**Goal:** 登录页微信入口、/#/wechat-result、ProfileView、Header 入口、管理页删除/重置

**Requirements:** R9（前端隐藏）、R14

**Dependencies:** U2, U3, U4 的 API 契约（可并行开发，联调在后）

**Files:**
- `frontend/src/api/auth.ts` — getWechatLoginUrl、wechatBind、wechatUnbind、changePassword、updateProfile
- `frontend/src/api/admin.ts` — deleteUser、resetUserPassword、settings 类型扩展
- `frontend/src/types/auth.ts` — WechatLoginUrl、ProfileUpdate 等类型
- `frontend/src/views/Login.vue` — 微信扫码入口（开关开启才显示：挂载时探询 login-url，403 则隐藏）
- `frontend/src/views/WechatResultView.vue` — 新建（无 PrivateRoute，公开；按 status 提示，ok/created 跳首页）
- `frontend/src/views/ProfileView.vue` — 新建（改密码表单 + 资料表单 + 微信绑定/解绑）
- `frontend/src/components/PrivateRoute.vue` — Header 增"个人设置"入口（所有登录用户）
- `frontend/src/router/index.ts` — /profile、/wechat-result 路由
- `frontend/src/views/AdminView.vue` — 用户表增"重置密码""删除"操作列（确认弹窗；临时密码一次性弹窗展示+复制，复用邀请链接弹窗模式）
- `frontend/src/stores/auth.ts` — user 类型扩展 email/nickname（随 UserInfo）

**Patterns to follow:** 第一轮表单/弹窗/message 约定；一次性展示弹窗复用邀请链接模式

**Test scenarios:**
- Happy: `npm run build` 通过
- Covers R14. 开关关闭时登录页无微信入口；开启（qr-url 200）时显示且跳转外部授权页
- Covers R14. /#/wechat-result 按 status=ok/closed/error 渲染对应提示，ok 跳首页
- Covers R14. 个人设置：改密码成功提示；资料保存后 Header/状态同步
- Covers R14. 管理页删除（确认）后列表刷新；重置密码弹窗展示临时密码并可复制，关闭后不可再取
- Edge: 微信绑定冲突时个人设置页展示后端 detail

**Verification:** `npm run build` + agent-browser 走查（测试号凭据下全链路：扫码 → 回调 → 建号/登录 → 绑定/解绑）

---

### U6. 文档同步与全量回归

**Goal:** 设计五件套 + AGENTS.md 与新功能一致

**Requirements:** R15, R16

**Dependencies:** U1–U5

**Files:**
- `docs/requirements.md` — FR-AUTH 续号（删除/重置/改密/资料/微信）、§2.3 角色能力补充、AC 增行、变更日志
- `docs/database-design.md` — users 新列、§3.x user_identities、ER、表数 16→17、变更日志
- `docs/api-design.md` — 端点数、鉴权矩阵（新增端点与微信回调公开说明）、§4.2/§4.6 扩展、变更日志
- `docs/detailed-design.md` — 微信服务模块、前端视图、Settings 字段、测试计数、变更日志
- `docs/deployment.md` — §4 新配置项（微信凭据/回调域）、微信上线前置（开放平台认证 + ICP 备案 + HTTPS + 测试号联调说明）、§5.2 升级步骤（新列迁移）、变更日志
- `AGENTS.md` — 表数/测试数/服务描述
- `backend/.env.example` — 微信凭据注释项

**Test expectation:** none — 纯文档；附全量回归（pytest 全量 + npm run build）并把最终计数写回文档

**Verification:** 全量 pytest 通过；文档交叉引用一致

---

## Dependencies and Sequencing

```
U1 (模型+迁移)
 ├─→ U2 (自助改密/资料) ─┐
 ├─→ U3 (删除/重置) ─────┼─→ U5 (前端) → U6 (文档+回归)
 └─→ U4 (微信后端) ──────┘
```

U2/U3/U4 均只依赖 U1，可并行；U5 按 API 契约可并行开发。

---

## Risks & Dependencies

- **微信资质（最高风险，部署侧）**：个人主体无法认证开放平台网站应用。缓解：KTD7 功能开关默认关；开发联调用公众号测试号（无需备案/IP 回调）；上线前置 = 个体工商户/企业认证（300 元）+ ICP 备案回调域 + HTTPS，写入 deployment.md。测试号 openid 与生产不互通，正式切换需所有用户重新绑定。
- **http 部署与回调域**：当前单机 http、无备案域名——回调域配置不通过则流程无法走到生产；qrconnect 官方建议 HTTPS。缓解：开发/演示环境用测试号 + IP 回调；生产等资质与域名就绪。
- **迁移顺序**：沿用第一轮"先脚本后镜像"，新列可空无回填，风险低于首轮。
- **并发竞态面**：删除的最后管理员保护、email 唯一冲突、(provider, openid) 唯一冲突——三处均按第一轮沉淀的"预检 + IntegrityError 归一 400 + 加锁读"模式处理。
- **微信建号的用户名冲突**：`wx_<openid[:12]>` 截断可能撞名——追加随机后缀兜底（实现时处理）。
- **无状态 JWT 的删除窗口**：被删/被改密用户的既有 access_token 至过期前仍可携带，查库即 401/密码已换——与第一轮停用语义一致，不新增机制。

---

## Sources & Research

- 微信开放平台《网站应用微信登录开发指南》（官方，2026-09-22 核实）——qrconnect/令牌/userinfo 端点、code 10 分钟一次性、授权回调域精确主机匹配
- 微信官方《网页授权》文档与错误码表（10003/10005/10006/40029/40163）——公众号网页授权不可用于 PC 浏览器、仅认证服务号
- JustAuth 文档与 2025–2026 实操文章——个人不可认证开放平台、个体工商户路径
- 公众号测试号管理页——测试号能力与限制（开发联调、openid 与生产不互通）
- 社区共识（Logto 邀请制文档、user_auths 表设计文章）——社交登录遵循注册开关、独立身份表模式、登录后绑定为主路径
- 仓库内先例：`docs/plans/2026-09-21-001-feat-user-management-plan.md`（第一轮全部决策与模式：加锁读守卫、IntegrityError 归一、一次性展示、system_settings 开关、先脚本后镜像）
