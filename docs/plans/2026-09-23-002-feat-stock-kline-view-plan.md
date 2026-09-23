---
title: "feat: 股票 K 线查询页面（代码输入 + 日/周/月 + 复权切换）"
type: feat
date: 2026-09-23
---

# feat: 股票 K 线查询页面

## Summary

新增一个"输入股票代码查看 K 线"的页面：代码前缀搜索 + 蜡烛图 + 日/周/月周期切换 + 前复权/后复权/不复权切换 + 默认近一年可切全部历史。后端扩展现有日线查询接口（日期区间、周期、复权）并新增代码搜索接口，首次让已灌入的 369 万行周/月线数据被读取。

---

## Problem Frame

全市场行情数据（14.5M 日线 + 369 万周/月线 + 112 分区）已于 2026-09-23 初始化入库并通过 10 项校验，但前端只能看 ETF 列表展开图（固定 120 根、无复权、无周期切换）。库里最重的两块资产——周/月线表与分区——目前没有任何读取方，全市场股票也无法按代码查询。本功能把数据资产变成可用视图，并验证查询层在 14.5M 行分区表上的实际性能。

需求来源：FR-DATA-011（按标的与日期区间查询日线，覆盖股票/指数/ETF 三类）、FR-DATA-012 模式的延伸。本期只做股票，后端查询层按资产类型参数化（见 KTD-4）。

---

## Requirements

按标的代码查询：

- R1. 输入框支持按 6 位代码前缀模糊搜索（如 `600` → 候选列表），无名称时正常显示（5,717 只股票 name 为 NULL，不依赖名称）。
- R2. 选定代码后展示该股票的蜡烛图 + 成交量，含代码、市场、最新收盘与涨跌幅。

周期与复权：

- R3. 支持日/周/月三档周期切换，周/月线从 `stock_weekly_klines` / `stock_monthly_klines` 读取（首次启用这两张表）。
- R4. 支持前复权/后复权/不复权切换，默认前复权；复权在后端按 `indicators/adjust.py` 现算，不物化。

窗口与性能：

- R5. 默认返回最近约 250 根（近一年）；可切换到"全部历史"或指定起止日期。
- R6. NFR-PERF-001（P95 < 1s）在本功能的最坏路径上成立：单只股票全部历史（约 4,000 根）+ 复权计算后返回。

边界与错误：

- R7. 不存在的代码、库中无数据的代码（如未上市的 6 位码）均返回明确错误而非 500 或空图静默失败。
- R8. 所属股票已退市（最大日期早于最新交易日）时正常出图，不因"无最新数据"报错。

---

## Key Technical Decisions

- KTD-1（口径默认前复权）：默认 `adjust_mode=forward`。理由：图表用途是看趋势，不复权会在每个除权日出现虚假跳空；项目既有指标口径"股票缺省 none"是服务指标计算的语义，不适用于看图，页面显式展示当前口径以便用户自知。
- KTD-2（扩展而非新开接口）：在现有 `GET /api/data/stock/{stock_code}/daily` 上增加可选查询参数（`start`/`end`/`period`/`adjust_mode`），而非新开 `/klines` 路径。理由：同一资源、现有调用方（`limit` 默认值）零破坏，API 表面积最小。
- KTD-3（周期读专用表）：周/月线读 `stock_*_klines` 表而非对日线现场聚合。理由：369 万行已物化（`aggregation.py` 的期末因子归一保证周期线复权与日线重采样一致），读表比每次全表聚合便宜一个量级。
- KTD-4（查询层按资产类型参数化）：服务函数签名带 `asset_type`，页面本期只传 `stock`。理由：etf/index 三类表结构同构，留缝后 ETF/指数页面可零改造复用（对应 R3 之外的资产属 Scope Boundaries 的非目标）。
- KTD-5（周/月线复权的合法性）：周期表存的是"期末因子归一 raw"（见 `database-design.md` §3.17）。对其直接套用 `adjust()` 是合法的——周期最后交易日的归一比恰为 1，收盘价即真实价，乘期末因子后复权、除以最新因子前复权，与日线重采样严格一致（该性质已由导入校验的"跨源样本"步骤证明）。
- KTD-6（代码搜索走 LIKE 前缀 + 限量）：`WHERE code LIKE 'xxx%' ORDER BY code LIMIT n`，`code` 列有唯一索引可用前缀扫描。理由：名称大面积 NULL（R1），按代码匹配是唯一可靠维度；限量避免一次拉全表。
- KTD-7（前端复用 `KlineChart.vue` 并最小增强）：现有组件已封装 lightweight-charts 蜡烛图。本期只增加可选的成交量副图 prop，不重写图表层。理由：与 EtfView/Dashboard 保持同一图表实现，避免第二套图表代码漂移。

## High-Level Technical Design

```mermaid
flowchart LR
  subgraph 前端 frontend
    IN[a-select 代码前缀搜索<br/>debounce 300ms] --> API[api/stock.ts]
    CTL[周期/复权/窗口切换] --> API
    API --> CH[KlineChart.vue<br/>蜡烛+成交量]
  end
  subgraph 后端 backend
    S1["GET /data/stocks/search"] --> Q[kline_query.search_stocks]
    S2["GET /data/stock/{code}/daily<br/>+start/end/period/adjust_mode"] --> K[kline_query.get_klines]
    K --> T{period}
    T -->|daily| D[(stock_daily_klines)]
    T -->|weekly| W[(stock_weekly_klines)]
    T -->|monthly| M[(stock_monthly_klines)]
    D & W & M --> AD[adjust.py 现场复权]
    AD --> JSON
  end
  API --> S1
  API --> S2
```

数据流的三个决策点：周期决定读哪张表（KTD-3）；复权在读数之后由 `adjust()` 现算（KTD-1）；日期区间与股票主键共同命中分区表 PK 范围扫描。

---

## Implementation Units

### U1. 后端 K 线查询服务

- **Goal:** 提供代码前缀搜索与按资产/周期/复权/区间的 K 线查询服务函数。
- **Requirements:** R1、R2、R3、R4、R5、R6、R8
- **Dependencies:** 无（数据与复权引擎均已就位）。
- **Files:** 新建 `backend/app/services/data/kline_query.py`；测试 `backend/tests/test_kline_query.py`。
- **Approach:** 两个纯服务函数（接收 `AsyncSession`，返回 dict/DataFrame）：
  - `search_stocks(session, prefix, limit)`：`Stock.code LIKE prefix%`，限量 20，返回 `[{code, name, market}]`；`prefix` 非 6 位数字子集时返回空列表（防注入语义噪音）。
  - `get_klines(session, asset_type, code, start, end, period, adjust_mode, limit)`：先按 code 解析资产行得到 `asset_id`（无则抛 `KlineQueryError`，由路由转 404）；`period` 映射到对应表模型与 `trade_date BETWEEN` 过滤（区间缺失时取最新 `limit` 根）；转 DataFrame 后按 `adjust_mode` 调 `app/services/indicators/adjust.py` 的 `adjust(df, mode)`（mode ∈ forward/backward/none，`none` 直通，无因子列时按不复权）。
  - `asset_type` 参数按 KTD-4 预留 `stock|etf|index` 分支，本期只实现 stock，其余抛出明确的未实现错误。
  - 错误用轻量异常类（如 `CodeNotFound`），路由层转 HTTPException，不用裸 ValueError。
- **Patterns to follow:** `backend/app/services/indicators/recalc.py` 的"查资产行 → ORM 查询 → DataFrame"流程与 `float()` 转换；`backend/app/services/indicators/adjust.py` 的复权入口；`backend/app/routers/indicators.py` 的 `_resolve_adjust_mode` 模式（但本期 K 线页默认 forward，不按资产类型解析）。
- **Test scenarios:**
  - 前缀搜索：库内有 `600000`/`600519`/`000001` 时，`prefix='600'` 返回全部 6xx 且不含其他前缀，`limit=20` 生效；`prefix='00'` 返回深市代码；`prefix='abc'` 返回空列表。
  - 代码不存在：`get_klines('stock', '999999', ...)` 抛 `CodeNotFound`。
  - 日线区间：seed 2024-01 连续 20 行后请求 `start=2024-01-08, end=2024-01-15`，只返回区间内且按日期升序。
  - 仅给 limit（无区间）：返回最后 N 根（N=5 → 最新 5 根，升序）。
  - 周期映射：seed 日线与周线（各 3 根不同值）后 `period='weekly'` 返回的是周线表数据而非日线。
  - 复权：seed 已知因子（如末日因子 2.0、首日 1.0）后 `adjust_mode='backward'` 的首日 close == raw close × 1.0、末日 close == raw × 2.0；`'none'` 时返回原始值不变；`'forward'` 末日值不变、首日值为 raw × (1.0/2.0)。
  - 无因子数据的行：`adj_factor` 全 NULL 时三种模式均不抛错且返回原始价（FR-IND-006 语义）。
  - 退市股票：seed 的数据最大日期早于"今天"时查询成功（R8）。
- **Verification:** `pytest tests/test_kline_query.py` 全绿；对真实库抽一只 4,000+ 根历史的股票计时，`period=daily&adjust=forward` 全量返回 < 1s（R6）。

### U2. 后端路由与接口文档

- **Goal:** 把查询能力通过 HTTP 暴露，并同步 API 设计文档。
- **Requirements:** R2、R3、R4、R5、R6、R7
- **Dependencies:** U1
- **Files:** 修改 `backend/app/routers/data.py`；测试 `backend/tests/test_data_router.py`（新建，若已有则追加）；修改 `docs/api-design.md`（§4.3.2 及接口清单第 21 行）。
- **Approach:**
  - 扩展现有 `GET /stock/{stock_code}/daily`：新增查询参数 `start: date | None`、`end: date | None`、`period: Literal['daily','weekly','monthly'] = 'daily'`、`adjust_mode: Literal['forward','backward','none'] | None = 'forward'`（None 兼容旧调用方语义：旧调用不传参时为前复权，与 KTD-1 一致）。响应体增加 `period`/`adjust_mode`/`market` 字段，`data[]` 每根补 `amount`（前端图标与 tooltip 用）。
  - 新增 `GET /stocks/search?q=&limit=20`：返回 `{stocks: [{code, name, market}]}`；`q` 长度 < 1 或非数字子集时返回空列表而非 400（输入框边打边搜，空结果让联想自然消失）。
  - 404 语义：`CodeNotFound` → `HTTPException(404, '股票代码不存在')`；库中无该代码的 K 线 → 404 而非空 `data`（R7 的明确错误要求）。
  - 两个路由都走 `Depends(get_current_user)`（router 级已统一鉴权，无需额外处理）。
- **Patterns to follow:** `backend/app/routers/data.py` 现有路由的 `async with AsyncSessionLocal()` + 响应 dict 组装风格；`etfs` 接口的分页 `limit` 参数写法；错误用 `HTTPException`（同文件 `get_daily_klines` 的 404 写法）。
- **Test scenarios:**
  - 带鉴权调用 `GET /api/data/stocks/search?q=600` → 200 且 `stocks` 均以 600 开头；`q=`（空）→ 200 且空列表。
  - `GET /api/data/stock/{code}/daily?limit=5` → 200，`len(data) == 5`，字段含 `amount`/`trade_date`，按日期升序。
  - `period=weekly` → 200 且 `data` 与周线表种子一致（证明路由正确传参，U1 已测服务层）。
  - `adjust_mode=none` 与 `forward` 两次请求，首根 open 不同（证明复权真正生效，而非恒等）。
  - 不存在的 code → 404，detail 为中文明确信息。
  - 未登录调用 → 401/403（复用 `test_protected_routes.py` 既有矩阵模式）。
  - `start > end`（区间颠倒）→ 400 或空数据（实现时定一种，测试断言该行为）。
- **Verification:** `pytest tests/test_data_router.py tests/test_kline_query.py` 全绿；手动 `curl`（带 cookie）/ FastAPI 文档页验证响应形状与文档一致。

### U3. 前端 API 层与类型

- **Goal:** 页面所需的后端调用与类型定义。
- **Requirements:** R1、R2、R3、R4、R5
- **Dependencies:** U2（接口契约确定）
- **Files:** 新建 `frontend/src/api/stock.ts`；修改 `frontend/src/types/market.ts`。
- **Approach:**
  - `searchStocks(q, limit)` → `GET /data/stocks/search`；`getStockKlines(code, params)` → `GET /data/stock/{code}/daily`，`params` 为 `{start?, end?, limit?, period?, adjust_mode?}`。
  - 类型补 `StockHit {code, name?, market?}`、`StockKlineResponse {stock_code, name, market?, period, adjust_mode, data: Kline[]}`，并给 `Kline` 增加可选 `pre_close?`/`adj_factor?`（响应虽不一定返回，占位避免后续再加）。
- **Patterns to follow:** `frontend/src/api/etf.ts` 的"api 实例 + 具名导出 async 函数"风格；`frontend/src/types/market.ts` 的 `Kline`/`KlineResponse` 现有命名。
- **Test scenarios:** `Test expectation: none -- 前端无测试框架（package.json devDeps 仅 vite/vue-tsc/typescript，无 vitest/jest）；本单元为薄封装，由 U5 的构建与浏览器验证覆盖。
- **Verification:** `npm run build`（含 `vue-tsc` 类型检查）零错误。

### U4. 行情页面、路由与菜单

- **Goal:** 交付"输入代码看 K 线"的完整页面并接入导航。
- **Requirements:** R1-R8
- **Dependencies:** U3
- **Files:** 新建 `frontend/src/views/StockKlineView.vue`；修改 `frontend/src/router/index.ts`；修改 `frontend/src/components/PrivateRoute.vue`（菜单注册）。
- **Approach:**
  - 页面结构：顶部一行（代码搜索框 `a-auto-complete` + 周期 `a-segmented`/`a-select` + 复权口径下拉 + 窗口下拉"近一年/近五年/全部历史"），中部 `KlineChart`，底部或标题行展示代码/市场/最新收盘/涨跌幅。
  - 代码搜索：`a-auto-complete`，输入 debounce 300ms 调 `searchStocks`，选项 label 为 `code`（有 name 时 `code name`）；失焦/回车时若输入是完整 6 位代码则直接加载（不等联想）。
  - 参数变化即重新请求（`watch` 四个控件）；窗口"全部历史"时不传 `limit`、只传 `start` 为库内最早交易日或干脆不传区间由后端取全量。
  - K 线默认前复权；URL 不带参数刷新时按默认值出图（默认股票代码可空 → 显示空态引导"输入代码"）。
  - 路由 `path: 'stock'`（name `StockKline`）；菜单项加在 `indicators` 之后（`a-menu-item key="stock"`，图标用现成 `@ant-design/icons-vue` 的 LineChartOutlined）。
- **Patterns to follow:** `frontend/src/views/EtfView.vue` 的数据加载 + `message.error` 错误提示 + Spin 加载态；`Dashboard.vue` 的 `computed` 派生指标（涨跌幅、区间）与 `Select` 控件用法。
- **Test scenarios:** `Test expectation: none -- 前端无测试框架；行为由 U5 的 agent-browser 验证覆盖（见 AGENTS.md 的前端调试约定）。实现时自查覆盖：空码不请求、非法码提示、周期切换后图表重绘、复权切换后价格轴变化、窗口切换后根数变化、未知代码 404 → message.error。
- **Verification:** `npm run build` 通过；按 U5 走浏览器验证。

### U5. KlineChart 成交量副图与端到端验证

- **Goal:** 图表展示成交量（K 线图的标准组成），并对整条链路做真实浏览器验证。
- **Requirements:** R2、R6
- **Dependencies:** U4
- **Files:** 修改 `frontend/src/components/KlineChart.vue`；可能修改 `frontend/src/types/market.ts`（若 U3 未覆盖）。
- **Approach:**
  - `KlineChart.vue` 新增可选 prop `showVolume`（默认 true 的新调用方传入；`EtfView`/`Dashboard` 旧调用不传则保持原状，避免破坏既有页面）。成交量用 `HistogramSeries` 独立 priceScale（`priceScaleId: 'volume'` 叠在下方 25% 高度），按涨跌着色。
  - 保留现有 `bands`（市场状态色带）逻辑与 markers 逻辑不动。
- **Patterns to follow:** 现有 `KlineChart.vue` 的 `addSeries` + `setData` + `ResizeObserver` 结构与配色常量。
- **Test scenarios:** `Test expectation: none -- 可视化渲染无法单测；由下方浏览器验证断言。`
- **Verification:** 按 AGENTS.md 的 agent-browser 流程：启动调试 Chrome → 打开页面 → 输入 `600519` → 断言（a）蜡烛图渲染出非空数据点；（b）成交量副图出现；（c）切到"周"后 X 轴时间跨度明显变长（约 5 倍）；（d）切"后复权"后价格轴数值高于前复权（茅台高分红股差异显著）；（e)切"全部历史"后根数 ≫ 250；（f）输错代码出现错误提示而非白屏。

---

## Scope Boundaries

- 非目标：按名称/拼音搜索（5,717 只 name 为 NULL，名称补全另行立项）；ETF/指数/基金的 K 线页（后端查询层已参数化，页面属后续复用）；分钟线/分时图；指标叠加到 K 线（IndicatorView 已有独立指标页）；自选股/收藏；行情排行榜；名称补全脚本。
- 已列入后续：把 `stock` 资产类型扩展到 ETF/指数页面（复用 KTD-4 留的服务层）；`limit` 语义从"根数"演进为"分页游标"（当前量级不需要）。

## System-Wide Impact

- **数据读取面首次打开**：周/月线表（369 万行）此前零读取方；本功能上线后这两张表进入查询路径，其"期末因子归一"存储语义首次被真实消费（KTD-5 的正确性由 U1 的复权测试守护）。
- **接口契约变化**：`GET /data/stock/{code}/daily` 新增可选参数与响应字段（向后兼容）；`api-design.md` 同步。前端 `EtfView`/`Dashboard` 不经由本页改动。
- **性能**：单股全量查询走分区表 PK 范围扫描（112 分区按年裁剪）；前端全量渲染 4,000 根蜡烛图，lightweight-charts 可承载（现有 EtfView 已渲染同量级）。
- **复权语义显式化**：页面默认前复权（KTD-1）与指标表"股票缺省 none"并存，属有意分歧而非缺陷；已在 KTD-1 记录理由，接口响应回显 `adjust_mode` 让调用方自知。

## Risks & Dependencies

- **名称 NULL 的体验风险**：5,717 只股票选完后标题/图例只显示代码（R1 已接受）。若后续补名称，页面无需改动即可显示。
- **前端无测试框架**：行为验证依赖 `vue-tsc` 构建 + agent-browser 真机断言（AGENTS.md 约定的前端 QA 路径），弱于自动化测试；引入 vitest 属独立立项。
- **"全部历史"渲染量**：极端股票 4,000+ 根 + 复权，PC 端可承载；若实测卡顿再引入降采样（当前不做）。
- **无外部依赖**：全部数据已在库，不依赖 akshare/baostock 可用性，不受免费源抖动影响。

## Sources / Research

- 数据层现状与容量：`docs/database-design.md` §3.3（分区/主键）、§3.17/3.18（周月线期末因子归一存储）、§5.3a（股/元单位规范）。
- 复权引擎与指标口径：`backend/app/services/indicators/adjust.py`、`backend/app/routers/indicators.py`（`_resolve_adjust_mode`）。
- 前端既有模式：`frontend/src/components/KlineChart.vue`、`frontend/src/views/EtfView.vue`、`frontend/src/api/etf.ts`、`frontend/src/components/PrivateRoute.vue`（菜单注册点）、`frontend/package.json`（lightweight-charts 5.0 已在依赖）。
- 需求追溯：`docs/requirements.md` FR-DATA-011（日期区间 K 线查询）、FR-DATA-012、FR-IND-006、NFR-PERF-001。
- 周月线数据规模：导入校验实测 2,979,208 / 709,052 行。
