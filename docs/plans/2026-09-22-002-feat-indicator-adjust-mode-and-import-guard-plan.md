---
title: "fix: 设计缺陷修复四项 — 指标复权分桶 + 导入错误重试语义 + 双时钟债 + 后台任务防重入"
type: fix
status: completed
date: 2026-09-22
project: binwh.QuantPilot
module: data / indicators / market_regime
depth: standard
---

## Summary

设计审查（database-design / api-design 与实现逐条比对）发现四处缺陷，当日全部修复：

1. **indicator_values 缺复权口径**：调度器按 ETF=forward / 指数=none 硬编码写入，但表结构与缓存读取均无 `adjust_mode`，同一请求中 K 线（按请求参数现场复权）与指标（固定口径缓存）可能不一致 → 表按 `adjust_mode` 分桶（新列 + 唯一键扩为四列 + 读写全链路带口径）
2. **import_errors 重试语义含糊**：失败重试也回写 `retried_at`，且每次失败插新行 → 仅**成功**回写 `retried_at`；同 `(asset_type, code)` 已有待重试行时只更新 `error_msg` 不插新行
3. **双时钟漂移未记录**：容器 TZ（Asia/Shanghai）、Python（naive UTC）、RDS 时区三者并存 → 记为技术债（database-design §4.6），修复方向 `.env` 补 `charset=utf8mb4` 与时钟约定（未实施，见 Deferred）
4. **后台任务可重入**：导入 / 状态训练在后台任务运行期间可被重复触发 → 触发前检查，重复触发返回 409

183 用例全量通过（含此前 180 + 新增回归）。

---

## Problem Frame

四个问题均为"文档与实现各说各话"或"隐含约定未落到结构"：

- 缺陷①在多账户/多口径查询场景下会产生**错配数据**（用户请求后复权 K 线却拿到前复权 MACD），属正确性缺陷
- 缺陷②导致 `import_errors` 表随失败重试**无限膨胀**，且 `retried_at` 语义失真（失败也算"已重试"）
- 缺陷③在邀请过期判定上曾以 KTD11（naive UTC Python 侧比较）缓解，但指标/行情表的 `created_at` 等列仍混用 `func.now()`（DB 时钟）——问题真实存在但短期无用户可见后果，降级为技术债
- 缺陷④在 409 语义上与 api-design §3.2 原错误码表冲突（表里没有 409），属文档/实现双向缺失

---

## Requirements

- R1. `indicator_values` 新增 `adjust_mode VARCHAR(8) NOT NULL`；唯一键 `uq_indicator_asset_date` 扩为 `(asset_type, code, adjust_mode, trade_date)`
- R2. 调度器 `_recalc_indicators` 与批量回填脚本的 delete/insert 均携带 `adjust_mode`，只替换同口径桶
- R3. 指标 API（macd/rsi/boll/all）缓存读取按请求 `adjust_mode` 过滤；无对应桶回退实时计算（api-design §4.4 既有约定的落地）
- R4. `import_errors`：重试**成功**才回写 `retried_at`；失败重试不插新行，仅更新既有待重试行的 `error_msg`
- R5. `POST /data/import/batch`、`/data/import/retry`、`/market_regime/train/{market}`、`/train/all` 在同类后台任务未结束时返回 409（detail 如 `"import already running"` / `"train already running for market A"`）
- R6. 提供 RDS 存量库幂等迁移脚本（补列 → 回填口径 → 重建唯一键），部署顺序"先停服跑脚本、再换镜像"
- R7. 文档同步：database-design（§3.11/§3.14/§4.3/§4.6/§5.2/§7）与 api-design（v2.5：§3.2 错误码 409、§4.3.6/4.3.7、§4.4、§4.5、§5.3/5.4、§8）

---

## Key Technical Decisions

- **KTD1. 指标按口径分桶而非查询时换算。** 指标值与复权口径强耦合（MACD 的 EMA 链无法从已算好的前复权值"读取期还原"成后复权），换算只能重算——那等于没有缓存。分桶是唯一保留缓存价值的结构。
- **KTD2. 唯一键保留原名 `uq_indicator_asset_date`。** 扩列不换名，迁移脚本与回滚路径更简单；索引名是 API 不是语义。
- **KTD3. 重试语义对齐"一次性展示"类操作的保守惯例。** `retried_at` 表达"这条错误已被成功消化"；失败留 `NULL` 继续作待重试标记，去重更新避免同标的错误风暴刷表。
- **KTD4. 防重入用进程内 `_bg_tasks` 字典 + `get_progress().running` 双检。** 单进程部署（uvicorn 单 worker）下足够；不上分布式锁（单机自部署场景，见 Scope）。
- **KTD5. 409 而非 429/503。** 语义是"冲突：同一资源已有进行中的同类操作"，与 §3.2 既有 4xx 家族一致；前端可据此提示"任务进行中"而不触发 refresh。

---

## Implementation Units（已全部落地）

### U1. adjust_mode 全链路分桶

**Files:**
- `backend/app/models/indicator.py` — `adjust_mode` 列 + 四列 UniqueConstraint
- `backend/app/services/scheduler.py` — delete/insert 带 `adjust_mode`
- `backend/app/routers/indicators.py` — `_load_indicators` 与 4 端点传口径
- `backend/scripts/backfill_indicators.py` — `_build_row` 四参 + delete 带口径
- `backend/scripts/migrate_indicator_adjust_mode.py` — **新建**幂等迁移（create_all → 补列 → 按 asset_type 回填 `etf=forward / index=none / stock=none` → 重建唯一键）

### U2. import_errors 去重与重试语义

**Files:**
- `backend/app/services/data/importer.py` — `_import_task` 返回 bool；except 分支按"重试路径 / 已有待重试行"归类更新而非插入；`retry_errors` 仅成功置 `retried_at`

### U3. 后台任务防重入

**Files:**
- `backend/app/routers/data.py` — `_import_busy()` + 两端点 409
- `backend/app/routers/market_regime.py` — `train_market` / `train_all` 409

### U4. 文档同步与回归

**Files:**
- `docs/database-design.md`、`docs/api-design.md`（v2.5）— 见 R7 清单
- 全量 pytest 183 通过

**Test scenarios（已验证）:**
- 183 用例全量通过；无测试直接构造 `IndicatorValue` 三列旧唯一键；`test_protected_routes` 对 `train/A` 仅断言 401（鉴权先于 handler，不受 409 影响）
- 迁移脚本 `py_compile` 通过（生产执行见 Risks）

---

## Scope Boundaries

### 本计划包含

- R1–R7 全部（当日已完成）

### Deferred to Follow-Up Work

- `.env` 连接串补 `?charset=utf8mb4` + 存量表 `ALTER CONVERT`（§4.5 修复方向，涉及全表转换需停机窗口）
- 存量 `created_at` 类列从 `func.now()`（DB 时钟）统一到 Python naive UTC（双时钟债的根治，database-design §4.6）
- 分布式场景的任务锁（当前单机部署不需要）

---

## Risks & Dependencies

- **RDS 迁移脚本尚未在生产执行（最高优先待办）**：部署顺序必须"停服 → `uv run scripts/migrate_indicator_adjust_mode.py` → 换新镜像"。顺序颠倒会因缺列导致指标写入失败（Unknown column 'adjust_mode'）。回滚：加列向后兼容，唯一键含新列后老镜像不可再写指标（脚本 docstring 已写明）
- 防重入依赖单 worker 假设，若未来多 worker/多容器需换分布式锁

---

## Sources & Research

- 仓库内先例：`docs/plans/archive/2026-09-21-001-feat-user-management-plan.md`（KTD11 naive UTC、幂等迁移脚本模式）
- api-design §4.4 指标缓存约定（本次缺陷①正是该约定未落地的回归）
