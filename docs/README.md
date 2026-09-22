# Docs 索引

本目录存放项目设计文档。接手时建议阅读顺序：**需求说明 → 数据库设计 → 接口设计 → 详细设计（含前端）→ 部署文档 → plans（按需）**。

## 设计五件套（2026-08-31 全套重写）

| 文档 | 内容 |
|---|---|
| [requirements.md](requirements.md) | 系统级需求说明：FR 51 条 / NFR 17 条 / 验收标准 AC-01~12 |
| [database-design.md](database-design.md) | 数据库 14 表结构、ER 关系、索引与幂等写库设计 |
| [api-design.md](api-design.md) | 后端 RESTful 接口 22 端点规格、鉴权矩阵、前端 axios 契约 |
| [detailed-design.md](detailed-design.md) | 模块内部实现 + 前端设计 + KDD 12 条 + 技术债 TD-01~12（取代已删除的 frontend-design.md） |
| [deployment.md](deployment.md) | Docker Compose 自部署手册：双容器 + 阿里云 RDS、验收清单、故障排查 |

## 功能方案（按日期倒序）

每个方案含需求分析 + 技术决策 + 实现单元 + 验证标准。已完成/已合并的历史计划见
历史基座与被取代计划原存放于 `plans/archive/`，**2026-09-22 已删除**，经 git 历史追溯。

| 日期 | 文档 | 主题 | 状态 |
|---|---|---|---|
| 2026-09-22 | [002-feat-indicator-adjust-mode-and-import-guard-plan.md](plans/2026-09-22-002-feat-indicator-adjust-mode-and-import-guard-plan.md) | 设计缺陷修复四项（指标复权分桶 / 导入重试语义 / 双时钟债 / 任务防重入） | completed |
| —（持续文档） | [user-lifecycle-plan.md](plans/user-lifecycle-plan.md) | 用户生命周期管理（角色/注册门控/邀请/账号维护，两轮合并；微信扫码登录部分已撤下，见正文撤下注记） | completed |
| 2026-06-05 | [001-feat-quant-mvp-skeleton-plan.md](plans/archive/2026-06-05-001-feat-quant-mvp-skeleton-plan.md)（已归档） | 量化 MVP 骨架 | archived |

## 头脑风暴

| 日期 | 文档 | 主题 |
|---|---|---|
| 2026-07-03 | [multi-index-regime-requirements.md](brainstorms/2026-07-03-multi-index-regime-requirements.md) | 多指数市场状态需求头脑 |
