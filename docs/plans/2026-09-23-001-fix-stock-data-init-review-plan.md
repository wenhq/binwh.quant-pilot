---
title: "fix: 行情初始化实现审查修复（单位换算、校验加固、内存、旧路径口径）"
type: fix
date: 2026-09-23
---

# fix: 行情初始化实现审查修复

## Summary

对刚落地的全市场行情初始化实现（迁移 `28ee5b91dc68` + `import_stocks_from_parquet.py` + `aggregation.py`）做独立审查后，修复发现的 2 高危、3 中危问题：周/月线单位换算缺失（全量错 100×/1000×）、validate 阶段 Decimal 混算必崩、SUM 校验口径失真、内存峰值 4.9GB、旧个股写路径破坏统一口径。修复完成后导入 runbook 才可执行。

---

## Problem Frame

初始化实现在本会话早些时候完成但**尚未执行导入**。独立代码审查（含对真实 parquet 的实测）发现：日线导入路径的单位转换正确，但周/月线路径漏做换算且现有校验逻辑发现不了它（同源复算）；validate 阶段在 MySQL 下必崩（Numeric 列返回 `Decimal`）； periods/validate 阶段实测峰值内存 4.9GB；此外初始化之后既有个股写路径（`/data/sync/{code}`、`run_import`）仍以"手"为单位写入且会覆盖 `adj_factor` 为 NULL，会静默破坏前复权。当前是修复的最佳时机——生产库尚无脏数据。

## Requirements

数据正确性：

- R1. 周/月线入库的 volume/amount 与日线口径一致（股/元），与 `docs/database-design.md` §3.17/3.18 的文档声明一致。
- R2. 周/月线数值有跨源校验守护（与 DB 日线复算对比），不再依赖同源复算。

校验可靠性：

- R3. `--phase validate` 在 MySQL 下全流程可执行到底，任何单步异常不阻断其余步骤的报告。
- R4. 行数与 SUM 校验限定在本次 parquet 覆盖范围内（股票集合 + `trade_date ≤ parquet 最大日期`），不因存量数据误报/漏报。

资源与运维：

- R5. daily 阶段峰值内存从 ~1.6GB 降至 ~500MB 内；periods/validate 阶段从 ~4.9GB 降至 ~1GB 内。
- R6. 初始化后任何写 `stock_daily_klines` 的既有路径（`/data/sync/{code}`、`run_import`）写入 股/元 口径，不覆盖已导入行的 `adj_factor`，新列 `pre_close`/`status` 可被正常写入。
- R7. 脚本 docstring 的 runbook 准确说明停服理由、导入前基线留档、以及"修复前已跑过 periods 则须重跑"的前置条件。

---

## Key Technical Decisions

- KTD-1（换算位置）：单位换算放在 `phase_periods` 入口——喂给 `aggregate_periods` 前完成 ×100/×1000。理由：`aggregation.py` 的输入契约已写明"股/元、与库内一致"，调用方违约而非函数缺陷；在校验复算时同源同口径。
- KTD-2（Decimal 对比）：validate 所有数值对比统一 `float()` 化（照 `app/services/indicators/recalc.py` 既有写法），不引入 `Decimal` 运算。
- KTD-3（校验口径）：不要求"先清库"——count/SUM 用 `stock_id IN (parquet 股票集)` + `trade_date ≤ parquet 最大日期` 限定，存量行自然排除。
- KTD-4（内存）：daily 按 commit 粒度（5 万行）分块构造 records 立即发语句；periods 按 ticker 分块调用 `aggregate_periods`（groupby 语义下分块等价，每块峰值几十 MB）。
- KTD-5（旧路径修法）：改造而非禁用——`valid_cols` 增加 `pre_close`/`status` 透传、sync router 补单位换算与 `adj_factor` 空值保护，保持功能可用。
- KTD-6（分步容错）：validate 每个 report 步骤独立 try/except，失败记 FAIL 继续，末尾统一汇总退出码。

---

## High-Level Technical Design

H-1 根因：日线与周期线两条写入路径只有一条做了换算。修复后的数据流：

```mermaid
flowchart TB
  P[parquet 手/千元] --> T1[_transform_daily ×100/×1000]
  T1 --> D[(stock_daily_klines 股/元)]
  P --> T2[phase_periods 入口 ×100/×1000 — 本次修复点]
  T2 --> A[aggregate_periods 股/元 契约]
  A --> W[(stock_weekly/monthly_klines 股/元)]
  D --> V[validate: 周月线 vs DB 日线复算 — 跨源校验]
  W --> V
```

---

## Implementation Units

### U1. 修复周/月线单位换算 + 聚合入口校验

- **Goal:** 周期线 volume/amount 以股/元入库（R1）。
- **Dependencies:** 无。
- **Files:** `backend/scripts/import_stocks_from_parquet.py`（`phase_periods`）、`backend/app/services/data/aggregation.py`（入口断言）、`backend/tests/test_aggregation.py`。
- **Approach:** `phase_periods` 读入后即 `df["volume"] *= 100; df["amount"] *= 1000`（与 KTD-1 位置一致，加注释说明与 `_transform_daily` 对应）；`aggregate_periods` 入口显式校验必需列缺失时 raise（含 `adj_factor` 全空 raise，覆盖审查 L-3）。
- **Patterns to follow:** `_transform_daily` 的换算注释风格。
- **Test scenarios:**
  - 换算回归：构造含已知 volume/amount 的日线 df，聚合输出 volume == 输入和 ×100、amount == 输入和 ×1000。
  - 缺列报错：去掉 `adj_factor` 列调用 `aggregate_periods` → raise `ValueError`。
  - 既有 6 个聚合测试保持全绿。
- **Verification:** 用真实 parquet 重跑 `aggregate_periods`，抽 `000001.SZ` 首根周线 volume ≈ 同期日线之和（股口径）。

### U2. validate 阶段加固

- **Goal:** 校验在 MySQL 下可执行、口径精确、分步容错（R2、R3、R4）。
- **Dependencies:** U1（跨源校验依赖换算修复）。
- **Files:** `backend/scripts/import_stocks_from_parquet.py`（`phase_validate`）。
- **Approach:** ① 全部数值对比 `float()` 化（KTD-2）；② count/SUM/抽样限定 parquet 股票集 + `trade_date ≤ parquet max date`（KTD-3，`--phase all` 与单独跑 validate 两条入口同口径）；③ 每个 report 步骤 try/except（KTD-6）；④ 步骤 6/7 周/月线样本改为**从 DB 日线表复算对比**（R2 跨源）；⑤ `sample(n=min(99, 行数))`、硬编码 ticker 用 `ticker_map.get` 缺失走 FAIL 而非 KeyError；⑥ 步骤 1 加 `market` 后缀断言；⑦ 抽样对比逻辑抽成纯函数以便单测。
- **Patterns to follow:** `recalc.py` 的 `float(row.open)` 写法。
- **Test scenarios:**
  - Decimal 对比：mock 返回 `Decimal` 行对象执行对比函数 → 不抛 `TypeError`。
  - 口径限定：构造含范围外日期的行集 → count 不计入范围外行。
  - 容错：单步抛异常 → 其余步骤仍产出报告，退出码非零。
- **Verification:** 本地 SQLite 不可行（ODKU 为 MySQL 方言），以代码走查 + 修复后真实 runbook 的 `--phase validate` 为最终验证。

### U3. 内存优化

- **Goal:** daily 峰值 <500MB、periods/validate 峰值 <1GB（R5）。
- **Dependencies:** 无（与 U1 同文件不同函数，顺序执行）。
- **Files:** `backend/scripts/import_stocks_from_parquet.py`（`phase_daily`、`phase_periods`、`phase_validate`）。
- **Approach:** daily 把 `iter_batches` batch 按 `DAILY_COMMIT_ROWS` 切片后逐块 `_transform_daily` + 发语句（KTD-4）；periods 取 distinct ticker 列表按块（如 500 只）切片调用 `aggregate_periods` 后立即写库；validate 的复算读法同样分块；`ticker` 列转 `category`。
- **Test scenarios:** 分块等价性——整表聚合 vs 分块聚合输出逐行一致（小样本单测）。
- **Verification:** 实测单批 RSS 增量与 periods 峰值（审查实测基线：当前 880MB/批、4.9GB 峰值）。

### U4. 既有个股写路径统一口径

- **Goal:** 初始化后旧路径不再写入手单位行、不再覆盖 `adj_factor` 为 NULL、能写新列（R6）。
- **Dependencies:** 无（独立于脚本改造）。
- **Files:** `backend/app/routers/data.py`（`/data/sync/{code}` 的逐行 merge 路径）、`backend/app/services/data/importer.py`（`_bulk_upsert_klines` 的 `valid_cols`）、对应既有测试。
- **Approach:** sync router 补 volume ×100 换算；`merge` 不再对已存在行显式写 `adj_factor=None`（仅当源确有因子值时写入）；`valid_cols` 集合增加 `pre_close`/`status` 透传（表有列才写，模式与现有一致）。
- **Patterns to follow:** `importer.py` 的列过滤模式与 `recalc.py` 的 `float()` 转换。
- **Test scenarios:**
  - `test_importer.py` 既有用例全绿（`valid_cols` 扩列不破坏 indices 等无新列表）。
  - sync 路径：手单位输入 → 库内股单位；`adj_factor` 为 None 的输入不覆盖已有因子值。
- **Verification:** 全量 pytest 通过。

### U5. 转换关键路径单测

- **Goal:** 单位换算与类型转换有测试守护（R1 的回归防线）。
- **Dependencies:** U1、U3（函数签名稳定后）。
- **Files:** `backend/tests/test_aggregation.py`（或新 `backend/tests/test_import_transform.py`）。
- **Approach:** `_transform_daily` 纯函数直测：×100 round 精确、×1000、`datetime64 → date`、status 透传、未知 ticker raise、numpy 标量转 Python 原生。
- **Test scenarios:** 上述各一例，输入用真实 parquet 首批切片固定样本。
- **Verification:** pytest 全绿；换算断言用精确整数（241922.76 手 → 24192276 股）。

### U6. runbook 与文档同步

- **Goal:** runbook 反映真实风险与前置条件（R7）。
- **Dependencies:** U1–U5 完成后。
- **Files:** `backend/scripts/import_stocks_from_parquet.py`（docstring）。
- **Approach:** 停服理由改写为"挡住个股写路径竞争与半导入状态读不一致"（scheduler 同步的 etf/index 表与本次写入无交集，非停服主因）；新增"导入前 `SELECT COUNT(*) FROM stock_daily_klines` 留档"；新增前置条件"若在 U1 修复前已执行 periods，须重跑 `--phase periods`（ODKU 覆盖即修复）"。
- **Test expectation:** none — 纯文档变更。
- **Verification:** 人工 review。

---

## Scope Boundaries

- 修复完成前**不执行** `alembic upgrade head` 与任何导入 phase（生产库无脏数据是当前最大的修复红利）。
- 非目标：增量同步 job、指标回填、`index/etf/fund` 表、已批准架构决策（期末因子归一、ODKU 幂等、复权不物化）的重新设计。

## Risks & Dependencies

- 若 U1 修复前已手工执行过 `--phase periods`：周期表已有错单位数据，修复后必须重跑该 phase（ODKU 覆盖即修复，无需手工清理）。
- U4 触碰既有行为（`/data/sync`、`run_import`），靠全量 pytest 兜底；若既有测试断言了"手"单位语义，以本计划 R6 为准更新测试。
- validate 的最终验证依赖真实 MySQL runbook 执行（ODKU 方言无法在 SQLite 测试环境覆盖），属于执行期验证而非计划期可闭合项。

## Sources / Research

- 审查发现与实测数据（内存峰值、Decimal 行为、周线数值口径）来自独立代码审查代理对本仓库的实现审查（2026-09-23），关键实测：单批 transform 后 RSS +880MB、periods 峰值 4.9GB、`000001.SZ` 首根周线 volume 为手口径。
- 既有写法参照：`backend/app/services/indicators/recalc.py`（Decimal→float）、`backend/app/services/data/importer.py`（ODKU 列过滤）、`backend/app/services/indicators/adjust.py`（复权口径：volume 不缩放、amount 同比缩放）。
