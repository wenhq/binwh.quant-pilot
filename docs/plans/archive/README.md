# 归档计划（已交付 / 已合并）

本目录存放**不再迭代**的历史功能方案，保留作追溯依据。分两类：

## 主区 — 已完成的历史基座

这些计划交付的功能已并入产品，正文设计文档（`docs/requirements.md`、`database-design.md`、`api-design.md`、
`detailed-design.md`、`deployment.md`）与代码注释按编号引用它们（如"plan 2026-09-21-001 KTD6"）。
**移动或重命名本目录文件前，先 grep 全仓引用并同步更新。**

| 日期 | 文档 | 主题 | 交付状态 |
|---|---|---|---|
| 2026-07-03 | [002-feat-auth-and-vue3-frontend-plan.md](2026-07-03-002-feat-auth-and-vue3-frontend-plan.md) | JWT httpOnly 双 token 认证 + Vue 3 前端迁移 + Lightweight Charts | completed — 现行认证体系与前端技术栈来源；无 status 字段，归档时补注 |
| 2026-07-03 | [001-feat-multi-index-regime-plan.md](2026-07-03-001-feat-multi-index-regime-plan.md) | A 股多指数融合状态识别（等权特征拼接 + 单 HMM 统一输出） | completed — `A_INDICES` 8 指数已在 `market_regime/config.py` 落地；frontmatter `status` 原为 `in_progress`，归档时据代码核实更正 |
| 2026-06-22 | [001-feat-market-regime-ml-pipeline-plan.md](2026-06-22-001-feat-market-regime-ml-pipeline-plan.md) | market_regime ML 闭环（特征工程/PCA/HMM/逻辑回归/评估/落库） | completed（frontmatter 原值） |
| 2026-06-21 | [002-feat-market-regime-data-layer-plan.md](2026-06-21-002-feat-market-regime-data-layer-plan.md) | market_regime 数据层（四类资产分表 + 可插拔多源 + 限速分批导入） | completed（frontmatter 原值） |
| 2026-06-21 | [001-feat-market-regime-req.md](2026-06-21-001-feat-market-regime-req.md) | market_regime 需求文档（混合 ML 框架迁移 brainstorm） | 需求基线，`status: 待规划` → 已由 06-21-002 / 06-22-001 两篇 plan 承接并交付 |
| 2026-06-09 | [001-feat-quantpilot-platform-plan.md](2026-06-09-001-feat-quantpilot-platform-plan.md) | QuantPilot 平台总体架构与实施计划 | `status: active` 原文保留；数据层/指标/前端部分已交付，估值建模/多因子/研报/CLI/MCP 等远期目标仍有效（见正文 Requirements） |
| 2026-06-05 | [001-feat-quant-mvp-skeleton-plan.md](2026-06-05-001-feat-quant-mvp-skeleton-plan.md) | 量化 MVP 基础框架（FastAPI + MySQL + Vite/React + 登录） | completed（frontmatter 原值）；前端技术栈后由 2026-07-03-002 迁移至 Vue 3 |

## 被取代 — 已合并为单一计划

两篇同主线的用户管理迭代（第一轮 + 第二轮）已合并为
`docs/plans/user-lifecycle-plan.md`（无日期单一持续文档；保留全部需求/决策/图，微信部分压缩为撤下注记）。
原文移入本目录，继续作实现单元（Files / Approach / Test scenarios）与微信重新实施基线的依据——
**编号仍被代码注释引用，不要删除。**

| 原编号 | 文档 | 主题 | 状态 |
|---|---|---|---|
| 2026-09-21-001 | [2026-09-21-001-feat-user-management-plan.md](2026-09-21-001-feat-user-management-plan.md) | 用户管理第一轮：角色权限 + 注册开关 + 邀请链接 + 管理页 | 已上线；U1–U7 实现单元是合并版正文的指向目标 |
| 2026-09-22-001 | [2026-09-22-001-feat-user-profile-wechat-login-plan.md](2026-09-22-001-feat-user-profile-wechat-login-plan.md) | 用户功能第二轮：删除/改密/重置/资料已上线；微信扫码登录已撤下 | 资料与删除/重置部分上线；微信部分（R8–R14、KTD3–KTD7、时序/ER/首登决策图、U1–U2）完整保留作撤下注记与重启基线 |

## 归档操作记录

- 2026-09-22：plans 目录治理。7 篇历史基座由 `docs/plans/` 移入本目录主区；两个用户管理 plan 合并为
  `docs/plans/user-lifecycle-plan.md`（原文移入本目录"被取代"段）；
  新增 `docs/plans/2026-09-22-002-feat-indicator-adjust-mode-and-import-guard-plan.md`（当日设计缺陷修复）。
  引用了 plan 编号的 design 文档与代码注释均已同步更新。
