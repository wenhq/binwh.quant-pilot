---
title: "需求说明文档"
type: docs
date: 2026-11-06
---

# 需求说明文档

> **迁移注记（2026-11-06）**：binwh.quant-pilot 已由 Python FastAPI + Vue3/AntD 架构迁移至本仓库（binwh.quant-pilot-next），本文档按新架构整体改版，产品需求本身（行情数据、指标、市场状态、前端展示）保持不变。本次更新要点：
>
> 1. §5.1 技术栈约束整体重写为 Next.js 16（App Router/Turbopack）+ React 19 + OpenSaaS Stack 0.41 + better-auth 1.7.16 + Prisma 7（mariadb adapter）+ MySQL（阿里云 RDS stockdb，与旧系统同一库）+ TailwindCSS 4 + pnpm + TypeScript strict；新增"旧行情表一列不动"的数据库铁律。
> 2. FR-AUTH 系列按 better-auth 邮箱+密码凭证与会话（session 落库）机制改写；注册门控改为 qp_setting 的 registration.open（当前 false=关闭），无邀请码机制；登录失败审计聚合（同 email+ip 10 分钟窗口 count 累加）纳入 FR-SYS；FR-AUTH-004/010（JWT 双 token 刷新/单飞）、FR-AUTH-014（邀请注册）随架构作废，FR-AUTH-023（微信扫码）维持作废，编号均保留不删。
> 3. 新增 §3.7 系统管理（FR-SYS-001~008）：审计日志（api/login/login_failed/logout 四类、防刷聚合、保留天数可配）、系统配置（qp_setting 键值、管理台维护）、管理台（/admin、中文侧栏、admin 专属、ACL 规则）。
> 4. FR-DEPLOY 改为单一 Next.js node 应用目标态；旧 docker compose（nginx+uvicorn）编排作废（FR-DEPLOY-004 作废）。
> 5. §2.1 功能全景、§3.6 部署、验收标准 AC 表更新措辞，AC 表新增「迁移状态」列（已实现/待迁移/待实现/待定）。
> 6. §7 术语表补充 OpenSaaS Stack、better-auth、Prisma、server action、qp_log、qp_setting。
> 7. §8 变更日志追加 2026-11-06 条目；§2.3 角色表、§4 非功能需求中旧技术栈措辞同步更新。
> 8. 旧 users/invitations/system_settings 表已删除：旧用户已迁入新 user 表（备份 prisma/legacy/legacy-auth-backup.json），system_settings 数据已迁入 qp_setting（备份 prisma/legacy/system-settings-backup.json）。

> 本文档是 binwh.quant-pilot-next 量化投研平台的需求基线。数据库设计、接口设计、详细设计与部署文档均须可追溯至本文档的需求条目（FR-xxx / NFR-xxx）。
> 条目状态约定：未特别标注者为"已实现"（以新系统代码现状为准）；标注"（待迁移）"者为旧系统已实现、新系统尚未移植的需求（移植时按现有接口与数据库设计重新实现）；标注"（待实现）"者为已明确的需求缺口；标注"（已作废）"者为随架构迁移废止的条目，编号保留不删；不确定处标【待定】。

## 1. 概述

### 1.1 项目定位

binwh.quant-pilot（现仓库 binwh.quant-pilot-next）是一个面向个人投资者的轻量级量化投研平台（pilot 形态）：以 A 股/港股核心指数与 ETF 日线行情为数据基础，提供行情数据自动同步、技术指标计算、基于机器学习的市场状态（regime）识别，以及可视化研究看板，形成"数据 → 指标 → 状态识别 → 可视化"的一站式研究闭环。

2026-11 起系统由 Python FastAPI + Vue3/AntD 双应用架构迁移为 Next.js 全栈单应用（OpenSaaS Stack + better-auth + Prisma），数据库沿用同一阿里云 RDS stockdb 实例，旧行情数据零迁移、零变更。

### 1.2 目标用户

- 个人投资者：关注核心宽基/行业 ETF 配置，需要直观查看行情、指标与当前市场状态。
- 量化研究者：需要可复现的状态识别管线（固定随机种子）、可追溯的训练运行记录与逐日状态序列。

系统为个人自部署场景，支持少量账号，无多租户（见 5.2 非目标）。

### 1.3 核心价值

1. 数据自动化：每日定时增量同步标的池行情，免人工维护数据。
2. 多源容错：akshare 为主、baostock / 国信接口为备的多级数据源回退与熔断，降低免费数据源不稳定的影响。
3. 研究可复现：市场状态识别管线参数化且固定随机种子，训练运行与逐日状态全部落库可追溯。
4. 轻量部署：目标态为单一 Next.js node 应用 + 远程托管 MySQL，单机即可运行（原 docker compose 双容器编排随迁移作废）。

## 2. 系统总体描述

### 2.1 功能全景

| 模块 | 说明 | 现状 |
| --- | --- | --- |
| 用户认证 | better-auth 邮箱+密码凭证注册/登录/登出、会话管理、角色权限、注册开关门控、个人资料与改密/找回密码 | 已实现 |
| 行情数据 | K 线/ETF 列表/标的搜索只读查询；多源日线获取、批量导入、每日同步调度 | 查询已实现；获取/导入/调度待迁移 |
| 技术指标 | MACD / RSI / Bollinger / Keltner / ATR 查询（缓存分桶 + 实时回退）、复权、存储 | 查询与计算口径已实现；批量重算持久化待迁移 |
| 市场状态识别 | 状态序列与训练运行查询；特征工程 → PCA → HMM → LogisticRegression 训练管线 | 查询已实现；ML 管线待迁移 |
| 前端展示 | 登录/注册/找回密码、仪表盘（指数 K 线 + 状态色带）、个股 K 线、ETF 列表、指标图表、个人资料 | 已实现 |
| 系统管理 | 审计日志（qp_log）、系统配置（qp_setting）、/admin 管理台 | 已实现 |
| 部署 | 单一 Next.js node 应用、机密经 .env 注入 | 待搭建（开发态运行） |

技术形态概览：单一 Next.js 16（App Router、Turbopack）应用承载页面、API 路由（/api/market/*、/api/auth/*）与管理台（/admin）；React 19 + TailwindCSS 4，图表用 Lightweight Charts v5；认证与数据访问经 OpenSaaS Stack 0.41（@opensaas/stack-core/-ui/-auth）+ better-auth 1.7.16（邮箱+密码凭证，session 落库）；数据层 Prisma 7（@prisma/adapter-mariadb）直连阿里云 RDS MySQL stockdb；包管理 pnpm，TypeScript strict（无 any、无类型断言）。前端整体采用「行情纸面」主题（红涨绿跌、藏蓝基调、宋体、朱印）。详细架构见详细设计文档。

### 2.2 系统边界（非目标）

以下为明确的非目标，不属于本期需求：

- 多租户 / SaaS 化、细粒度权限矩阵（仅 admin / user 两级角色，无权限点体系）。
- 实盘交易、下单、组合管理。
- 分钟级 / tick 级数据、Level-2 行情（仅日线 K 线）。
- 通用策略回测框架（市场状态识别仅做状态判定，不做策略绩效归因）。
- 移动端原生应用。

### 2.3 用户角色

| 角色 | 描述 | 权限 |
| --- | --- | --- |
| 管理员（admin） | 平台所有者；存量旧用户已一次性迁入新 user 表，全新部署的首个管理员账号在部署时创建（自动提权机制【待定】） | 注册用户全部权限 + /admin 管理台（用户/会话/账号数据维护、改角色/启停/删除、系统配置维护、审计日志查看/删除/清理、注册开关） |
| 注册用户（user，个人投资者/研究者） | 注册开关开放时自行注册的普通用户（无邀请链接机制） | 查看全部行情/指标/状态数据、触发数据导入与模型训练（待迁移）、管理自身会话、维护个人资料（用户名/昵称）、修改密码、找回密码 |

仅两级角色，无更细权限分级；系统不提供用户间数据隔离需求（个人平台场景）。

## 3. 功能需求

优先级定义：高——基线功能，缺失则系统不可用或核心价值不成立；中——重要增强，缺失显著降低可用性；低——改进项。

### 3.1 用户认证（FR-AUTH）

- FR-AUTH-001. 系统支持用户注册：以邮箱+密码（better-auth 凭证，密码最短 8 位）创建账户；注册受注册开关（FR-AUTH-013）门控，开关关闭时注册被拒；邮箱重复注册被拒。（优先级：高）（已实现）
- FR-AUTH-002. 系统支持用户登录：邮箱+密码验证通过后创建会话（session 落库）并经 httpOnly Cookie 下发会话凭据；登录成功写一条 login 审计日志（FR-SYS-001）。（优先级：高）（已实现）
- FR-AUTH-003. 密码存储由 better-auth 托管：仅以加盐哈希形式落库，应用不自研密码哈希与存储，数据库泄露时不可还原明文。（优先级：高）（已实现）
- FR-AUTH-004. （已作废，2026-11-06）原"refresh_token 换取新 access_token"刷新端点随 JWT 双 token 架构废止：新架构会话由 better-auth 管理（session 落库、Cookie 会话、登出即销毁），无需应用层刷新端点。
- FR-AUTH-005. 系统提供登出：销毁当前 session（删除落库会话行并清除 Cookie），并写一条 logout 审计日志。（优先级：中）（已实现）
- FR-AUTH-006. 系统提供当前用户信息查询：经 better-auth 会话接口返回用户资料，customSession 钩子从库中补入 role/nickname/isActive 扩展字段；仅对已认证请求返回。（优先级：中）（已实现）
- FR-AUTH-007. 行情数据、技术指标、市场状态三类业务路由（/api/market/* 全部 7 条）必须要求登录访问：未认证请求统一返回 401，并写一条 type=api、status=401 的审计日志（见 FR-SYS-001）。（优先级：高）（已实现）
- FR-AUTH-008. 会话 Cookie 属性（secure 等）由 better-auth 配置决定，须支持 http 单机部署起步与后续 https 升级。（优先级：中）（http 场景已实现；https 生产配置【待定】）
- FR-AUTH-009. 前端对受保护路由做布局级守卫：(app) 路由组布局校验会话，未登录用户访问受保护页面时重定向至 /sign-in，不渲染业务内容。（优先级：中）（已实现）
- FR-AUTH-010. （已作废，2026-11-06）原"前端 401 时以 refresh_token 自动刷新并单飞重放"机制随双 token 架构废止：新架构下会话失效（401）直接引导至登录页。
- FR-AUTH-011. 用户角色分 admin / user 两级，存于 user 表扩展列 role，经 customSession 注入会话；非 admin 访问管理台与管理操作被拒绝。OpenSaaS 访问控制遵循"静默拒绝"语义（拒绝的操作返回 null/[]，不抛错）。（优先级：高）（已实现）
- FR-AUTH-012. 存量旧用户已一次性迁入新 user 表（备份 prisma/legacy/legacy-auth-backup.json，旧 users/invitations 表已删除）；全新部署的首个管理员账号在部署时创建，其余注册用户默认 user 角色（首个注册用户自动提权机制【待定】）。（优先级：高）（存量迁移已执行）
- FR-AUTH-013. 系统提供注册开关：存 qp_setting 表键 registration.open（当前 false=关闭），管理员经管理台随时切换；关闭后所有公开注册被拒，无邀请豁免（新架构不引入邀请注册）。（优先级：高）（已实现）
- FR-AUTH-014. （已作废，2026-11-06）邀请注册机制不再迁移：新架构无邀请码/邀请链接体系，旧 invitations 表已随迁移删除，注册门控仅由 registration.open 承担。
- FR-AUTH-015. 管理员用户管理经 /admin 管理台完成：用户列表、修改角色、启用/停用（isActive）、删除；停用用户不得登录/访问；系统应始终保留至少一名启用状态的 admin（含自我降级/停用/删除场景，保护逻辑【待定】）。（优先级：高）（管理台已实现；唯一 admin 保护【待定】）
- FR-AUTH-016. 会话用户信息中的 role 字段为前端角色状态的唯一权威来源（customSession 注入）。（优先级：中）（已实现）
- FR-AUTH-017. 管理台 /admin：OpenSaaS AdminUI 脚手架原样挂载，侧栏中文化（分组「账号数据/系统」），仅 admin 角色可访问；管理操作走 server actions，不提供独立 REST 管理接口。（优先级：高）（已实现）
- FR-AUTH-018. 注册不接受 role / isActive 等敏感字段（防提权）；role 字段的创建/更新权限仅限 admin 访问规则，注册用户一律为 user 角色。（优先级：高）（已实现）
- FR-AUTH-019. 管理员可物理删除用户：其 session/account 关联数据随删除清理，被删用户既有会话即时失效；不得删除最后一个启用状态的 admin（【待定】，同 FR-AUTH-015）。（优先级：高）（删除能力已实现；唯一 admin 保护【待定】）
- FR-AUTH-020. 密码重置：用户自助找回/重置密码流程（/forgot-password、/reset-password 页面 + better-auth passwordReset）已实现；管理员代重置任意用户密码【待定】。（优先级：高）（自助流程已实现）
- FR-AUTH-021. 用户可自助修改密码：验证原密码后更新，密码规则沿用 better-auth 校验（最短 8 位）。（优先级：高）（已实现）
- FR-AUTH-022. 用户可自助维护资料：用户名（name）与昵称（nickname）经 server action 更新，用户信息接口返回邮箱与昵称；邮箱自助变更【待定】。（优先级：中）（已实现用户名/昵称部分）
- FR-AUTH-023. 系统支持微信扫码登录。（**已于 2026-09-22 移除并维持作废**：开放平台认证主体与备案域名前置未就绪，旧系统曾以独立身份表实现后撤下；迁移后不再计划）

### 3.2 行情数据（FR-DATA）

> 本节获取/导入/调度类条目（FR-DATA-001~010、013~015）**已于 2026-12-04 决策取消**：外部数据源不接入（akshare/baostock/国信/新浪等一并不做），K 线数据以库内存量静态维护。条目编号保留备查。查询类条目（FR-DATA-011/012/016）已在新系统实现。

- FR-DATA-001. 系统支持从 akshare 获取 A 股 ETF/指数/股票三类标的的日线 K 线（OHLCV）数据。（优先级：高）（**已取消 2026-12-04**，编号保留）
- FR-DATA-002. akshare 数据源内部支持多级回退：腾讯源失败后自动切换新浪源。（优先级：高）（**已取消 2026-12-04**）
- FR-DATA-003. 系统支持 baostock 作为 A 股日线稳定备用数据源。（优先级：中）（**已取消 2026-12-04**）
- FR-DATA-004. 系统支持国信（guosen）接口作为指数/ETF 备用数据源，并带熔断保护：连续失败达阈值（默认 5 次）后冷却（默认 300 秒）。（优先级：中）（**已取消 2026-12-04**）
- FR-DATA-005. 系统维护预定义标的池：核心宽基 ETF、行业/主题 ETF，以及核心指数（含上证综指、沪深300、中证500、上证50、恒生指数、国债收益率与汇率代理等）。（优先级：高）（标的池数据已在库；抓取/同步能力**已取消 2026-12-04**）
- FR-DATA-006. 系统支持按沪深300成分股构建个股标的池，并按总市值降序排列。（优先级：中）（**已取消 2026-12-04**）
- FR-DATA-007. 系统支持批量导入标的日线数据：单标的失败记录至 import_errors 表，并支持按失败记录重试。（优先级：高）（**已取消 2026-12-04**）
- FR-DATA-008. 批量导入必须限速与限并发（默认相邻请求间隔 2 秒、并发 2），避免触发数据源封禁。（优先级：高）（**已取消 2026-12-04**）
- FR-DATA-009. K 线入库采用 upsert（ON DUPLICATE KEY UPDATE）语义：同一标的同一交易日重复导入不产生重复行，已有行被最新值覆盖。（优先级：高）（**已取消 2026-12-04**）
- FR-DATA-010. 系统内置每日同步调度器：上海时间每个交易日 15:05 自动增量同步标的池行情，跳过周末，单次失败后 30 分钟重试。（优先级：高）（**已取消 2026-12-04**）
- FR-DATA-011. 系统提供按标的与日期区间（窗口）查询日线 K 线的 API，覆盖股票/指数/ETF 三类（/api/market/stock|index|etf/[code]，支持 limit 窗口；股票另支持 period=日/周/月聚合与 adjust_mode 复权参数）。（优先级：高）（已实现）
- FR-DATA-012. 系统提供 ETF 列表查询 API（/api/market/etfs），返回代码、名称、跟踪指数、最新价与涨跌幅。（优先级：中）（已实现）
- FR-DATA-013. 系统提供手动触发单标的同步的 API。（优先级：中）（**已取消 2026-12-04**）
- FR-DATA-014. 系统提供导入进度查询 API，展示批量导入的完成与失败情况。（优先级：中）（**已取消 2026-12-04**）
- FR-DATA-015. 同一资源的后台任务（导入/重试/训练）运行期间重复触发返回 409；同步模式（background=false）同样受防重入闸约束；任务结束后恢复可触发。（优先级：中）（**已取消 2026-12-04**，导入/训练任务均已取消）
- FR-DATA-016. 系统提供标的搜索 API（/api/market/stocks/search）：按代码/名称模糊匹配返回候选列表，供前端个股页搜索选择标的。（优先级：中）（已实现，迁移新增）

### 3.3 技术指标（FR-IND）

- FR-IND-001. 系统支持计算 MACD 指标（DIF/DEA/HIST）。（优先级：高）（已实现；TS 口径经 verify-indicators 与库内旧值逐位回归）
- FR-IND-002. 系统支持计算 RSI 指标（Wilder 平滑）。（优先级：高）（已实现；2026-12-04 修正口径为 ewm alpha=1/period，修正后与库内旧值 100% 一致）
- FR-IND-003. 系统支持计算 Bollinger 通道（上/中/下轨）。（优先级：高）（已实现，回归一致）
- FR-IND-004. 系统支持计算 Keltner 通道（上/中/下轨）。（优先级：中）（已实现，回归一致）
- FR-IND-005. 系统支持计算 ATR 指标。（优先级：中）（已实现，回归一致）
- FR-IND-006. 指标计算支持前复权/后复权（adjust_mode）选择，无复权因子时按不复权处理。指标缓存按 `adjust_mode` 分桶存储，读取按请求口径命中，桶缺失回退实时计算；缺省口径按资产类型解析（etf=forward，index/stock=none，lib/recalc.ts DEFAULT_MODE_BY_TYPE 为唯一规则来源）。（优先级：中）（已实现）
- FR-IND-007. 行情导入完成后系统自动对该标的已有全量 K 线重算指标，并整体更新 indicator_values 存储。（优先级：高）（重算逻辑已移植 lib/recalc.ts，verify-indicators 与库内旧值逐位回归通过；导入管线取消后无自动触发场景，手动触发入口不建）
- FR-IND-008. 系统提供按标的查询指标的 API：全指标粒度已实现（/api/market/indicators/[assetType]/[code]，支持 limit 与 adjust_mode）；单指标粒度是否保留【待定】。（优先级：高）（全指标粒度已实现）

### 3.4 市场状态识别（FR-REGIME）

> 本节训练/触发/依赖加载类条目（FR-REGIME-001~004、006~007）**已于 2026-12-04 决策取消**：hmmlearn 无 TypeScript 等价实现，ML 训练管线不做，依赖管线的手动训练路由与可选加载方案一并取消。存量 regime_runs/regime_states 数据的查询能力保留（FR-REGIME-005 已实现）。编号保留备查。

- FR-REGIME-001. 系统支持基于日级行情特征（多周期收益率、实现波动率等）训练市场状态识别模型，按市场（A 股/港股）独立建模。（优先级：高）（**已取消 2026-12-04**，编号保留）
- FR-REGIME-002. 识别管线按"特征工程 → PCA 降维（保留累计方差 0.95）→ HMM（hmmlearn，默认 3 状态）→ LogisticRegression 状态预测"顺序执行；迁移后的技术选型（Node 端方案或保留 Python 服务）【待定】。（优先级：高）（**已取消 2026-12-04**）
- FR-REGIME-003. 管线超参数可配置：HMM 状态数（默认 3）、PCA 方差比例（默认 0.95）、波动率 span（默认 21）、收益率窗口（默认 5/21/63）、随机种子（默认 42，保证可复现）。（优先级：中）（**已取消 2026-12-04**）
- FR-REGIME-004. 每次训练生成一条运行记录（regime_runs），逐日状态结果持久化至 regime_states，二者关联可追溯。（优先级：高）（**已取消 2026-12-04**；存量数据只读）
- FR-REGIME-005. 系统提供按市场查询逐日状态序列与训练运行历史的 API（/api/market/regime/[market]）。（优先级：高）（已实现）
- FR-REGIME-006. 系统提供手动触发训练的 API（单市场与全市场两种粒度）。（优先级：中）（**已取消 2026-12-04**）
- FR-REGIME-007. ML 依赖必须可可选加载：依赖不可用时训练接口不可用，但状态查询接口仍正常服务，应用进程不因该依赖缺失而启动失败。（优先级：中）（**已取消 2026-12-04**；新栈无 ML 依赖，查询接口天然不受影响）

### 3.5 前端展示（FR-FE）

- FR-FE-001. 系统提供登录与注册页面，注册/登录失败时展示后端返回的错误信息；另提供忘记密码/重置密码页面。（优先级：高）（已实现）
- FR-FE-002. Dashboard 支持选择指数查看日 K 线图（基于 Lightweight Charts v5），并按市场状态对图表背景着色（状态色带）与状态切换点标记（常态/风险两态命名，替代旧"平静=绿、动荡=红"着色）。（优先级：高）（已实现）
- FR-FE-003. Dashboard 展示市场状态摘要卡片：指数最新收盘与涨跌幅、最新市场状态（含概率）、模型信息（算法/训练时间）、评估指标。（优先级：中）（已实现）
- FR-FE-004. ETF 页提供 ETF 列表（代码/名称/跟踪指数/最新价/涨跌幅），并支持展开单只 ETF 查看其 K 线图。（优先级：高）（已实现）
- FR-FE-005. 指标页支持按标的查看技术指标图表（MACD/RSI/Bollinger/Keltner/ATR 五类开关切换，资产类型/窗口/复权口径可选）。（优先级：中）（已实现）
- FR-FE-006. （已作废，2026-11-06）前端 Hash 路由随 Vue/Vite 前端废止：新架构为 Next.js App Router 文件路由，无需 history 回退配置。
- FR-FE-007. 个股 K 线页：按代码/名称搜索选择标的，支持复权（前/后/不复权）、周期（日/周/月）与区间窗口切换，展示最新收盘、涨跌幅与区间高低（红涨绿跌配色）。（优先级：中）（已实现，迁移新增）
- FR-FE-008. 个人资料页：维护用户名与昵称。（优先级：低）（已实现，迁移新增）

### 3.6 部署（FR-DEPLOY，目标态）

- FR-DEPLOY-001. 目标部署形态为单一 Next.js node 应用：页面、API 路由（/api/market/*、/api/auth/*）与管理台（/admin）同进程承载；原 docker compose（backend 容器 + frontend/nginx 容器）编排随迁移作废。（优先级：高）（待实现——生产部署未搭建，当前为开发态运行）
- FR-DEPLOY-002. 数据库使用远程托管 MySQL（阿里云 RDS，库名 stockdb，与旧系统同一库），应用经 DATABASE_URL 连接串接入，数据库不入应用主机容器/进程管理范围。（优先级：高）（已实现连接）
- FR-DEPLOY-003. 所有机密（数据库连接串 DATABASE_URL、BETTER_AUTH_SECRET）必须经 .env 环境变量注入，代码与部署产物中不得硬编码，部署文档仅以占位符示例。（优先级：高）
- FR-DEPLOY-004. （已作废，2026-11-06）nginx 将 /api/ 同源反向代理至后端容器的部署方式随前后端合并为单一 Next.js 应用废止：API 路由与应用天然同源，无跨域请求。
- FR-DEPLOY-005. 目标部署形态为单机 http 部署，架构与配置预留升级 https 的能力（结合 FR-AUTH-008）。（优先级：中）
- FR-DEPLOY-006. BETTER_AUTH_SECRET 必须在部署时注入生产随机值，禁止以默认值上生产（原 JWT_SECRET_KEY 强制校验语义随 JWT 废止迁移至此）。（优先级：高）（待实现——生产部署未搭建）

### 3.7 系统管理（FR-SYS，迁移新增）

- FR-SYS-001. 系统记录审计日志至 qp_log 表，分四类：api（/api/market/* 每次调用，含未登录 401，记录 method/path/status/ip/user-agent，fire-and-forget 不影响业务）、login（登录成功，session 创建钩子）、login_failed（登录失败，仅 /sign-in/email 返回错误时）、logout（登出，session 删除钩子）；认证三类日志由 better-auth hooks 记录，api 类由行情路由守卫统一记录；日志写入失败仅打印错误，不影响业务流程。（优先级：高）（已实现）
- FR-SYS-002. 登录失败日志防刷聚合：同 email+ip 在 10 分钟窗口内聚合为一条记录，重复失败累加 count 字段并刷新时间，保证每 email+ip 每 10 分钟至多 1 行，攻击者高频试错不会刷爆日志表。（优先级：高）（已实现）
- FR-SYS-003. 审计日志保留天数可配：qp_setting 键 log.retention.days（默认 5，未配置或非法值回退 5）；管理台日志页提供「清理过期日志」批量动作，按保留天数删除超期日志。（优先级：中）（已实现）
- FR-SYS-004. 审计日志 ACL：qp_log 行仅由系统写入（better-auth hooks 与路由守卫，不经管理台创建/编辑），管理台仅 admin 可查看与删除，不可手工修改或伪造。（优先级：高）（已实现）
- FR-SYS-005. 系统配置以键值形式存 qp_setting 表（key 唯一，附 label/description 便于管理台展示），业务代码统一经配置读取层读写；既有键：registration.open（注册开关，当前 false）、log.retention.days（日志保留天数，当前 5）。（优先级：中）（已实现）
- FR-SYS-006. 系统配置 ACL：管理台对 qp_setting 仅可新增与修改（admin 专属），不可删除，避免误删业务依赖键。（优先级：高）（已实现）
- FR-SYS-007. 管理台 /admin：OpenSaaS AdminUI 脚手架原样挂载，侧栏中文化并以「账号数据 / 系统」两层分组导航，仅 admin 角色可访问；管理操作经 server actions 执行，不提供独立 REST 管理接口（与 FR-AUTH-017 呼应）。（优先级：高）（已实现）
- FR-SYS-008. 管理员经管理台维护注册开关（registration.open）与日志保留天数（log.retention.days）等系统配置，变更即时生效（业务代码按请求读取）。（优先级：高）（已实现）

## 4. 非功能需求

### 4.1 安全（NFR-SEC）

- NFR-SEC-001. 认证凭据（会话 Cookie）只能通过 httpOnly 方式传输，禁止写入 localStorage 等可被 XSS 读取的存储。（优先级：高）（better-auth 会话 Cookie 承接）
- NFR-SEC-002. 密码仅以加盐哈希形式存储（better-auth 内置哈希，不存明文），数据库泄露时不可还原明文。（优先级：高）（已实现）
- NFR-SEC-003. 所有数据库访问必须经 Prisma 参数化查询，禁止字符串拼接 SQL，防止 SQL 注入。（优先级：高）（已实现）
- NFR-SEC-004. 机密信息（口令、API key、secret）不得进入代码仓库与运行日志；配置统一经 .env 注入，业务开关类配置经 qp_setting。（优先级：高）
- NFR-SEC-005. 会话生命周期由 better-auth 管理（有效期可配置），登出即时销毁落库会话行；会话数据落库可审计、可踢出。（优先级：高）（已实现）

### 4.2 性能（NFR-PERF）

- NFR-PERF-001. 单标的 K 线查询 API（约 1 年日线，≤250 根）响应时间 P95 < 1 秒。（优先级：高）（接口已实现，数字待验收）
- NFR-PERF-002. 前端 K 线图可流畅渲染不少于 2000 根日 K，缩放/平移交互无可感知卡顿。（优先级：中）（图表已实现，数字待验收）
- NFR-PERF-003. 标的池全量批量导入（约 40 个标的）在单次运行内完成，失败标的可经重试续传，无需全量重来。（优先级：中）（**已取消 2026-12-04**，随数据源）
- NFR-PERF-004. 单标的指标全量重算（约 10 年日线，≈2500 根）在 10 秒内完成。（优先级：中）（已移植 lib/recalc.ts，verify-indicators 回归通过）

### 4.3 可靠性（NFR-REL）

- NFR-REL-001. 任一数据源故障时系统自动回退至备用源，单源故障不中断整体导入流程。（优先级：高）（**已取消 2026-12-04**，随数据源）
- NFR-REL-002. 备用源连续失败达阈值后熔断并冷却（默认 300 秒），冷却期结束后自动恢复尝试。（优先级：中）（**已取消 2026-12-04**，随数据源）
- NFR-REL-003. 数据写入必须幂等：任意重复导入或调度重试不产生重复数据、不损坏既有数据（与 FR-DATA-009 对应）。（优先级：高）（**已取消 2026-12-04**，无导入写入路径）
- NFR-REL-004. 应用进程重启后调度器自动恢复运行，可选 ML 依赖缺失时核心行情与查询功能不受影响、服务不崩溃。（优先级：高）（**已取消 2026-12-04**：调度器与 ML 均取消；查询功能无重启依赖）

### 4.4 可维护性（NFR-MAINT）

- NFR-MAINT-001. 四件套文档（需求/数据库设计/接口设计/详细设计）与部署文档齐备，库表与接口设计条目可追溯至本文档需求 ID。（优先级：高）（迁移后文档待同步）
- NFR-MAINT-002. 关键路径（登录/注册、导入幂等、指标计算）须有可自动化回归的测试用例；前端关键交互须有最低限度的手工验收清单（现有 scripts/ 下 e2e 校验脚本可作起点）。（优先级：高，待补全）
- NFR-MAINT-003. 配置集中管理：环境级机密经 .env 注入，业务级开关经 qp_setting；新增配置项必须带默认值且不破坏既有部署。（优先级：中）
- NFR-MAINT-004. 全栈强类型约束（TypeScript strict，禁 any 与类型断言），接口契约以生成类型（OpenSaaS 生成的 context 与 Prisma 生成类型）为准。（优先级：中）

## 5. 约束与假设

### 5.1 技术栈约束

- **数据库铁律**：行情类旧表（stocks、stock_daily_klines、indices、etfs、funds、instruments、indicator_values、regime_*、import_errors、alembic_version）一列不动，由 prisma/legacy-models.ts 与线上 DDL 1:1 精确映射（参考快照 prisma/legacy/schema.sql）；`pnpm db:push` 不得产生任何 drop/数据丢失。
- 应用框架：Next.js 16（App Router、Turbopack）+ React 19，单一 node 应用；开发 `pnpm dev`，构建 `pnpm build`（含 `pnpm generate` 代码生成）。
- 认证与访问控制：OpenSaaS Stack 0.41（@opensaas/stack-core/-ui/-auth，opensaas.config.ts 定义 auth 列表与业务列表）+ better-auth 1.7.16（邮箱+密码凭证，session 落库；auth 列表 user/session/account/verification）。auth 数据必须经生成的 context（context.db.*）访问；行情旧表经生成 PrismaClient（lib/prisma.ts）于服务端会话校验后访问。
- 数据层：Prisma 7 + @prisma/adapter-mariadb + MySQL（阿里云 RDS stockdb，与旧系统同一库）；价格/数量为 Decimal、成交量为 BigInt，视图层格式化，不得随意转 number。
- 前端：TailwindCSS 4 + Lightweight Charts v5，「行情纸面」主题（红涨绿跌/藏蓝/宋体/朱印）；包管理 pnpm；TypeScript strict（无 any、无类型断言）。
- 机器学习：原 scikit-learn + hmmlearn 管线**已于 2026-12-04 决策取消**（hmmlearn 无 TS 等价实现，不做；存量 regime 数据只读查询）。
- 旧栈（Python FastAPI + SQLAlchemy、Vue 3 + Ant Design Vue、docker compose/nginx）全部废止。

### 5.2 外部依赖与数据源限制

> **2026-12-04 决策**：外部数据源接入整体取消（akshare/baostock/国信/新浪等均不接），本节约束仅存档备查。

- akshare：主力免费数据源，接口易变动、有访问频率限制，须限速并做多级回退（FR-DATA-002/008）。（已取消）
- baostock：免费稳定 A 股源，作为备用。（已取消）
- 国信接口：限免服务，随时可能失效，需 API key（经 .env 注入），必须带熔断保护（FR-DATA-004）。（已取消）
- 免费源不提供服务等级承诺：数据缺失或延迟属预期行为，系统只需保证"尽力同步 + 失败可重试"，不承诺数据完整性达标。（已取消——K 线以库内存量静态维护）

### 5.3 部署约束

- 目标态为单一 Next.js node 应用（单机部署），数据库为远程阿里云 RDS（不入应用进程管理范围），网络可达性由部署环境保证。
- 当前为 http 部署起步，https 为后续升级项；生产部署方案未搭建【待定】。

### 5.4 假设

- 个人/小范围使用：无高并发多人场景，无租户隔离与权限分级需求（仅 admin/user 两级角色）。
- 交易日历以 A 股为准：调度器仅跳过周末，法定节假日由"数据源无数据则自然跳过"兜底，不单独维护节假日表。
- 用户具备基本的量化研究背景，能自行解读指标与市场状态含义，系统不提供投资建议。

## 6. 验收标准

| 编号 | 对应需求 | 验收判定 | 迁移状态 |
| --- | --- | --- | --- |
| AC-01 | FR-AUTH-001/002/003 | 重复邮箱注册被拒；登录成功后 session 表新增会话行，响应 Set-Cookie 含 httpOnly 会话 Cookie；account 表凭据字段为哈希形态，无明文。 | 已实现 |
| AC-02 | FR-AUTH-007 | 未登录请求 /api/market/* 任一路由（stock/index/etf/etfs/indicators/regime/stocks/search）均返回 401，且 qp_log 记一条 type=api、status=401 日志；登录后返回 200。 | 已实现 |
| AC-03 | FR-DATA-009 | 对同一标的同一交易日连续导入两次，K 线表行数不变，字段值等于最后一次导入值。 | 已取消（随数据源） |
| AC-04 | FR-DATA-004 / NFR-REL-002 | 模拟备用源连续失败 5 次后，冷却期（300 秒）内的请求不再发起对该源的网络调用；冷却结束后恢复调用。 | 已取消（随数据源） |
| AC-05 | FR-DATA-010 | 在交易日 15:05（上海时间）后检查，各标的仅新增晚于库内最新交易日的 K 线；周末不触发同步；人为制造失败后 30 分钟内观察到重试。 | 已取消（随调度器） |
| AC-06 | FR-IND-007 | 导入新 K 线后，该标的 indicator_values 旧行被整体替换，行数与 K 线有效天数一致，指标值随最新数据变化。 | 已取消（导入取消后无自动触发场景；重算逻辑已移植并经 verify-indicators 回归：与库内旧值逐位一致） |
| AC-07 | FR-REGIME-004/005 | 触发一次训练后 regime_runs 新增 1 条记录；regime_states 新增该市场逐日状态；按市场查询状态接口返回与训练窗口一致的日期序列。 | 已取消（训练管线取消；查询接口已实现） |
| AC-08 | FR-REGIME-007 / NFR-REL-004 | 在无 ML 依赖的环境中启动应用：健康可用，状态查询接口正常，训练接口返回明确的不可用错误，进程不崩溃。 | 已取消（新栈无 ML 依赖，天然满足查询不受影响部分） |
| AC-09 | FR-FE-002/004 | Dashboard 选择指数渲染 K 线且背景色带随市场状态变化、状态切换点有标记；ETF 页展开行内出现该 ETF 的 K 线图。 | 已实现 |
| AC-10 | FR-DEPLOY-001/003/006 | 在干净环境仅凭应用配置与 .env（含占位符说明）启动单一 Next.js 服务，登录页与行情页可访问；全仓库检索不到任何真实口令、API key 或生产 secret。 | 待实现（生产部署未搭建） |
| AC-11 | NFR-PERF-001/002 | 单标的 1 年日线接口 P95 < 1 秒；2000 根 K 线下缩放/平移操作无可感知卡顿（人工验收或性能脚本判定）。 | 已实现（性能数字待验收） |
| AC-12 | FR-DATA-007/008 | 批量导入中被数据源拒绝或超时的标的出现在 import_errors 且原因可读；执行重试仅处理失败记录；相邻请求间隔不小于配置限速值。 | 已取消（随数据源） |
| AC-13 | FR-AUTH-011/013/015/016 | 非 admin 访问 /admin 及管理操作被拒（静默拒绝语义）；关闭注册后注册请求被拒（无邀请豁免）；会话用户信息含 role。邀请相关断言随 FR-AUTH-014 作废。 | 已实现（唯一 admin 保护【待定】） |
| AC-14 | FR-AUTH-019/020/021/022 | 删除用户后其账号与会话/账号绑定数据消失且无法再登录；自助改密需原密码正确；用户名/昵称可维护。原"管理员重置临时密码"断言调整为用户自助找回流程（FR-AUTH-020），管理员代重置【待定】。 | 部分已实现 |
| AC-15 | FR-SYS-001/002/004 | 登录/登出/登录失败/行情调用分别落 qp_log 对应类型记录；同 email+ip 10 分钟内连续失败仅一条记录且 count 递增；管理台日志页仅 admin 可见、仅可查/删。 | 已实现 |
| AC-16 | FR-SYS-003/005/006 | 修改 log.retention.days 后清理动作按新保留天数删除超期日志；qp_setting 键唯一；管理台配置仅可增/改、不可删除。 | 已实现 |
| AC-17 | FR-SYS-007 | /admin 呈中文侧栏（「账号数据/系统」分组）；非 admin 访问被拒。 | 已实现 |

## 7. 术语表

| 术语 | 说明 |
| --- | --- |
| OHLCV | 开盘价/最高价/最低价/收盘价/成交量，日线 K 线的基本字段。 |
| K 线（Kline） | 按交易日聚合的价格序列，本系统统一为日级。 |
| ETF | 交易型开放式指数基金，本系统标的池的主要品种。 |
| 标的池（Universe） | 系统预定义的导入与同步范围：核心宽基 ETF、行业 ETF、核心指数、沪深300成分股。 |
| 复权（Adjust） | 对历史价格做前复权/后复权调整以消除分红除权跳变；adjust_mode 指定方式。 |
| MACD / RSI / Bollinger / Keltner / ATR | 本系统内置的五类技术指标（趋势/动量/通道/波动率）。 |
| 市场状态（Regime） | 由 ML 管线对市场所处环境的离散判定（如常态/风险），按市场独立训练。 |
| PCA | 主成分分析，用于识别管线中的特征降维。 |
| HMM | 隐马尔可夫模型（旧系统 hmmlearn 实现），用于状态序列建模。 |
| upsert | 存在则更新、不存在则插入的写入语义（MySQL ON DUPLICATE KEY UPDATE）。 |
| 熔断（Circuit Breaker） | 数据源连续失败达阈值后暂停调用一段时间（冷却）的保护机制。 |
| 单飞（Single-flight） | 并发 401 时仅放行一次 token 刷新的机制（随 JWT 双 token 架构废止，仅历史语境保留）。 |
| JWT / httpOnly Cookie | 令牌与禁止 JS 读取的 Cookie 属性；新系统以 better-auth 服务端会话（session 落库 + httpOnly Cookie）替代 JWT。 |
| bcrypt | 加盐慢哈希算法（旧系统密码存储）；新系统由 better-auth 内置加盐哈希承接。 |
| akshare / baostock | 两个免费 A 股数据源库；国信（guosen）为券商限免数据接口。 |
| 反向代理 | nginx 将 /api/ 请求转发至后端服务的部署方式（随单一 Next.js 应用架构废止，仅历史语境保留）。 |
| OpenSaaS Stack | 本项目的全栈框架（@opensaas/stack-core/-ui/-auth）：以 opensaas.config.ts 声明数据列表与访问控制，生成 Prisma schema、类型与 context；内置 AdminUI 管理台脚手架。 |
| better-auth | 认证库（1.7.16）：提供邮箱+密码凭证、会话（session 落库）、密码重置等能力，经 OpenSaaS authPlugin 集成。 |
| server action | Next.js 的服务端函数调用机制（表单/事件直调服务端代码）；本系统管理台与资料维护操作走 server actions，不设独立 REST 管理接口。 |
| qp_log | 审计日志表（新架构）：api/login/login_failed/logout 四类记录，含防刷聚合与保留期清理。 |
| qp_setting | 系统配置表（新架构）：key 唯一的键值配置（registration.open、log.retention.days 等），经管理台维护。 |
| Prisma | 类型安全 ORM（Prisma 7 + @prisma/adapter-mariadb）：生成的 client 承接全部数据库访问。 |

## 8. 变更日志

| 日期 | 版本 | 变更说明 |
| --- | --- | --- |
| 2026-08-31 | v1.0 | 初版：基于代码现状逆向整理，建立需求基线（FR 共 51 条、NFR 共 17 条）；部署模块与鉴权覆盖等待实现项已显式标注。 |
| 2026-09-21 | v1.1 | 用户管理功能：新增 FR-AUTH-011~018（两级角色/注册开关/邀请注册/管理员用户管理与前端管理页）与 AC-13；§2.3 角色表重写、§2.2 非目标相应收窄。见 docs/plans/2026-09-21-001。 |
| 2026-09-22 | v1.2 | 用户功能第二轮：新增 FR-AUTH-019~023（删除用户/重置密码/自助改密/个人资料/微信扫码登录）与 AC-14；§2.3 角色能力补充。微信上线受开放平台资质与备案域名前置约束（详见 deployment.md）。见 docs/plans/2026-09-22-001。 |
| 2026-09-22 | v1.3 | 移除微信扫码登录（FR-AUTH-023 作废，user_identities 表随迁移脚本清除）；FR-AUTH-019~022（删除/重置/改密/资料）保留。AC-14 相应收窄。见 docs/plans/2026-09-22-001 与变更记录。 |
| 2026-09-22 | v1.4 | 文档-代码一致性审计同步：清除 5 处已实现项的"待实现"标签（FR-AUTH-007/008、FR-DEPLOY-001/003/005）；FR-DEPLOY-006 按 compose 强制校验软化表述；FR-DATA-001 收缩为三类已实现（基金抓取未实现，表为预留）；FR-IND-006 补分桶与缺省口径语义；新增 FR-DATA-015（导入/训练 409 防重入）；AC-02/AC-10/AC-14 标签与断言修正；FR-IND-007/AC-06 经实现修复后成立。 |
| 2026-11-06 | v2.0 | 架构迁移改版（Python FastAPI + Vue3 → Next.js 16 + React 19 + OpenSaaS Stack 0.41 + better-auth 1.7.16 + Prisma 7 + MySQL 同库）：§5.1 技术栈约束重写并新增旧行情表零变更铁律；FR-AUTH 按 better-auth 会话与 qp_setting 注册门控改写，FR-AUTH-004/010/014 作废、FR-AUTH-023 维持作废（编号保留）；新增 §3.7 系统管理 FR-SYS-001~008 与 AC-15~17；FR-DEPLOY 改为单一 Next.js 应用目标态（FR-DEPLOY-004 作废）；新增 FR-DATA-016（标的搜索）、FR-FE-007/008（个股页/资料页）、FR-FE-006 作废；§2.1 功能全景、§2.3 角色表、§4 非功能与 §6 验收标准措辞同步，AC 表新增「迁移状态」列；§7 术语表补充新架构词条；文档头部增加迁移注记。 |
| 2026-12-04 | v2.1 | **范围决策**：① 外部数据源接入整体取消（FR-DATA-001~010、013~015 及 AC-03~05/12、NFR-REL-001~003 标记已取消；K 线以库内存量静态维护，FR-DEPLOY-003 移除 GS_API_KEY）；② regime ML 训练管线取消（FR-REGIME-001~004/006/007 及 AC-07/08 已取消，hmmlearn 无 TS 等价实现；存量 regime 数据查询保留）。**移植完成**：指标重算 lib/recalc.ts + 周/月线聚合 lib/aggregation.ts + 复权 lib/adjust.ts，FR-IND-001~007、AC-06 置为已移植，回归 scripts/verify-indicators.mts 13/13 通过（与库内旧值逐位一致）；修正 RSI 口径（ewm alpha=1/period，原实现误用 span）。 |
