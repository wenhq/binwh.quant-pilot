# 研报入库监控管理页 — 设计稿（讨论用，未动手）

> 目标：一眼看到「新浪研报还在不在正常入库、最近进了什么、哪里有问题」。
> 位置：`/admin` 侧栏新增「研报数据」入口，复用现有中文侧栏框架；仅 admin 可见。
> 数据源：直接读库（reports / reports_forecast / tasks），只读，不改任何表。

## 实现备注（2026-12-06 已落地，以下正文为设计原稿）

已按本稿实现并回归通过：`scripts/verify-report-monitor.mts` 13 断言 + 2 条件项全过（只读；HTTP 门禁 2 项无 dev server 时自动 SKIP）。回归对照中抓出并修复 forecastCount 恒 0 的 bug（mariadb adapter 下 `$queryRaw` 数组 IN 参数静默匹配 0 行，改 `groupBy` 修复；教训：**数组 IN 一律走模型 API，不走原样 SQL**）。

文件清单：

- `lib/reports-admin.ts` — server-only 只读聚合：getReportOverview / getLatestPublished(50，按发布日倒序、含 stockName 简称映射) / getPipelineTasks（近 24h 按 status 聚合 + 最近 20 条）；实测三函数合计 <1.5s（369,560 行 reports）
- `app/admin/reports/page.tsx`（服务端首屏，直查 lib 层不走 HTTP）+ `reports-dashboard.tsx`（'use client'：A/B/C 三区、三过滤、60s 自动刷新、相对时间）
- `app/api/admin/reports/stats/route.ts` — GET 刷新端点（guard 审计 + 未登录 401 / 非 admin 403）
- `app/admin/_components/admin-sidebar.tsx` — 中文侧栏自 admin catch-all 页纯提取，两页共享；「系统」组固定入口「研报数据」
- `scripts/verify-report-monitor.mts` + `scripts/tsx-server-only-hook.mts` / `server-only-shim.cjs`（tsx 加载 'server-only' 模块的 Module._resolveFilename 补丁，跑法见脚本头注）

拍板结果：阈值 >6h 黄（`STALE_WARN_MINUTES = 360`）/>24h 红（`STALE_ALARM_MINUTES = 1440`）具名常量；60s 自动刷新默认开可关；C 区 details 默认收起；股票代码跳 `/stock?code=`。

2026-12-06 后续调整（用户反馈）：

1. **A 区横向**：四张 stat 卡由纵向/2×2 堆叠改为桌面端横向一行（网格断点 `xl`→`lg`，`lg:grid-cols-4`），小屏仍 1/2 列退化。
2. **B 区最新发布排序**：「最新入库流水」改名「最新发布」，B 区主排序从入库时间 `created_at DESC` 改为发布日期 `publish_date DESC`（用户要看最新发布的研报）；空 `publish_date` 沉到末尾（`ORDER BY (publish_date IS NULL) ASC, publish_date DESC, id DESC`，因 MySQL DESC 默认 NULL 在前，需显式次键）。入库时间 `createdAt` 降为普通展示列保留展示。数据层函数 `getRecentIngests` 相应改名 `getLatestPublished`，接口类型 `RecentIngest`→`LatestPublishedRow`。

偏离设计稿之处：

1. **时区公式废弃**：库内 created_at / tasks.* 实为上海墙钟 naive（DDL 默认 CURRENT_TIMESTAMP 落库），本稿「CONVERT_TZ(+00:00→+08:00)」类公式对这种存法多偏 8h——自然日聚合改在 SQL 侧 `CURDATE()/DATE()`，读出的「伪 UTC」（墙钟被标 Z，早 8h）先减 8h 归一。验证证据：最新行墙钟值与归一值 epoch 差恰 28,800,000ms。
2. **后端补 stockName**：流水列「股票代码+简称」的简称由数据层按 stocks 表 code→name 映射补出（原稿未提此字段）。
3. **评级色点为新建映射**：前端并无既有档位色可沿用，新建 `RATING_DOT`（buy/outperform 涨红强弱、underperform/sell 跌绿、neutral 灰、unrated 边框色，title 悬浮评级原文），语义仍是「红涨绿跌」主题。

## 库内事实（2026-12-06 探测）

- 存量 **369,560** 篇，analyzed 全为 1（旧管道已全部分析）；近 7 天新入 **19,298** 篇、覆盖 231 只股票
- 爬虫还在跑：tasks 表近 7 天 30,648 条 sina_report 任务全部 done，最新一批今天 11:02
- 质量信号：7 天内 rating 缺失 1,165、summary 缺失 13,426、目标价缺失 15,083（缺失是常态，不是故障）
- url_hash 无重复（去重键工作正常）；历史上有少量 failed 任务，error 形如 `(0, '')`

## 页面结构（单页三区，自上而下）

### A. 健康概览（顶部一排 stat + 一条 sparkline）

| 卡片 | 内容 | 回答的问题 |
|---|---|---|
| 库存总量 | 369,560（副行：analyzed 100%） | 大盘还在不在 |
| 今日入库 | 按 created_at 当日计数 + 与昨日对比箭头 | 今天爬虫干活了吗 |
| 最近入库 | 最新一篇的 created_at（如「2 小时前」）+ 距今阈值着色 | 管道是否卡死 |
| 7 天量 | 近 7 天篇数 + 覆盖股票数 | 周度节奏 |

下方一条「近 14 天每日入库量」柱状图（周末低谷肉眼可见，异常空窗一眼定位）。

「最近入库」卡是核心告警位：距今 >6h 标黄、>24h 标红——按现有节奏每小时都有几百篇，2 小时没动静就不正常。

### B. 最新入库流水（主表，占页面主体）

实时滚动窗：按 `createdAt DESC` 取最新 50 篇，列：

```
入库时间 | 股票代码+简称 | 标题(截断) | 券商 | 评级(色点) | 目标价 | 发布日期 | 分析状态 | 预测行数
```

- 入库时间相对化（「35 分钟前」），hover 出绝对时间
- 评级用现成 normalizeRating 引擎着色（buy/outperform/neutral/underperform/sell 五档色点 + 原文悬浮）
- 预测行数：join reports_forecast 计数（能看到「有正文没预测」的残缺入库）
- 手动刷新按钮 + 每 60s 自动刷新（可关）；带 created_at/publish_date/代码三个过滤

### C. 管道任务视图（折叠区，默认收起）

tasks 表近 24h 按 10 分钟聚合的状态条（done/failed/running 计数）+ 最近 20 条任务列表（状态/耗时/错误摘要）。爬虫正常时这块一片绿，异常时才展开看。

## 技术方案

- **页面**：`app/admin/reports/page.tsx`（不走 AdminUI 脚手架，自建轻量页——脚手架列表不适合这种聚合视图），挂进现有中文侧栏「系统」分组
- **数据**：`lib/reports-admin.ts` server-only 聚合查询（复用 `lib/prisma.ts`）；页面走 server component 首屏 + 一个 `/api/admin/reports/stats` 刷新端点（guard + 审计，与现有 7 条路由同款）
- **权限**：复用 admin 会话校验 + api-guard 记日志
- **风格**：沿用「行情纸面」主题（红涨绿跌、宋体标题）；评级色点沿用前端现有档位色
- **只读铁律**：不写 reports/tasks 任何行，无操作按钮，杜绝误触生产数据的可能

## 边界与不做

- 不做搜索/翻页全库浏览（36 万行列表是搜索页的事，不属于监控页）——后续可加「跳转到个股研报页」链接
- 不做导出、不做写操作、不做多页
- summary 缺失率高是数据源常态，展示占比但不当告警

## 需要你拍板的

1. **告警阈值**：最近入库 >6h 黄 / >24h 红的默认值合适吗？（现节奏每小时几百篇）
2. **自动刷新**：60s 自动刷新默认开还是关？（admin 页，服务端查询不重，开无压力）
3. **任务区**：tasks 视图默认收起够不够？还是想常驻显示？
4. **标题里的跳转**：点股票代码跳个股页（/stock?code=xxx）要不要带上？
