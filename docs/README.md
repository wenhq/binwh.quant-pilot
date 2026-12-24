# Docs 索引

binwh.quant-pilot-next 的设计与交接文档。新会话接手顺序：**session.md（当前进度与待办）→ requirements.md → database-design.md → api-design.md → summary-design.md → deployment.md（部署时）**。

## 设计文档（2026-11-06 自旧项目 docs 迁移并按新架构改写）

| 文档 | 内容 |
|---|---|
| [session.md](session.md) | 会话交接：已完成工作、当前状态、关键文件地图、待办。**新会话先读这个** |
| [requirements.md](requirements.md) | 需求基线：FR/NFR/AC 编号体系逐条延续，标注 已实现/待迁移/待实现/已作废；新增 FR-SYS 系列（审计日志/系统配置/管理台） |
| [database-design.md](database-design.md) | 持久层：领域 15 表（结构与设计决策保留原文）+ better-auth 四表 + qp_log/qp_setting；迁移体系（opensaas generate + db push）与「旧行情表禁改」铁律 |
| [api-design.md](api-design.md) | 接口设计：已实现的 7 条 `/api/market/*` 完整规格（以代码为准）+ better-auth cookie session 鉴权 + 旧 36 端点去向映射（已实现 14 / admin 承接 5 / 待迁移 11 / 废弃 6） |
| [summary-design.md](summary-design.md) | 概要设计：系统架构与认证链路、模块概要表（含待迁移项）、前端概要、横切概要、KDD/技术债精简清单 |
| [deployment.md](deployment.md) | 部署：当前态（开发机，已验证）+ 生产规划（单一 node 进程直连 RDS，未验证） |

## 历史方案（自旧项目原样保留，供功能移植参考）

- [plans/](plans/) — 10 份功能方案：市场状态识别（regime 数据层/ML 管线/多指数）、K 线视图、指标复权与导入防重入、用户生命周期等。旧项目已废弃，方案中指向旧实现的路径不可用，移植时以本文档集与现有代码为准。
- [brainstorms/](brainstorms/) — 1 份头脑风暴：A 股多指数融合状态识别需求。

## 约定

- 旧项目 `binwh.quant-pilot` 将删除：所有文档**不依赖旧项目路径**；表结构真源 = `prisma/legacy/schema.sql`（DDL 快照）+ `prisma/legacy-models.ts`（Prisma 映射）。
- 每次会话结束前更新 [session.md](session.md)；设计发生变更时同步更新对应设计文档。
