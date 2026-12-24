// 现有 stockdb 表的精确 Prisma 映射（与 prisma/legacy/schema.sql 的 DDL 一一对应）。
// 这些模型由 opensaas config 的 db.extendPrismaSchema 追加进生成的 schema。
// 规则：任何改动都必须与线上 DDL 完全一致，否则 prisma db push 会尝试 ALTER 线上表。
// 行情表不走 opensaas list/访问控制，由应用代码在服务端校验 session 后查询。
export const legacyPrismaModels = /* prisma */ `
// ===== legacy tables: 现有 stockdb 表的精确映射，禁止改动列/索引定义 =====
// (旧 users/invitations 已删除：用户体系由 better-auth 的 user/session/account/verification 全权负责)

model AlembicVersion {
  versionNum String @id @map("version_num") @db.VarChar(32)

  @@map("alembic_version")
}

model Stock {
  id          Int     @id @default(autoincrement())
  code        String  @unique(map: "ix_stocks_code") @db.VarChar(16)
  name        String? @db.VarChar(64)
  market      String? @db.VarChar(16)
  listStatus  String?  @map("list_status") @db.Char(1)
  delistDate  DateTime? @map("delist_date") @db.Date

  weeklyKlines  StockWeeklyKline[]
  monthlyKlines StockMonthlyKline[]

  @@map("stocks")
}

// 与 stocks 表之间没有 FK（分区表），仅 stock_id 列关联
model StockDailyKline {
  stockId      Int      @map("stock_id")
  tradeDate    DateTime @map("trade_date") @db.Date
  open         Decimal  @db.Decimal(12, 3)
  close        Decimal  @db.Decimal(12, 3)
  high         Decimal  @db.Decimal(12, 3)
  low          Decimal  @db.Decimal(12, 3)
  volume       BigInt
  amount       Decimal? @db.Decimal(20, 3)
  adjFactor    Decimal? @map("adj_factor") @db.Decimal(12, 6)
  preClose     Decimal? @map("pre_close") @db.Decimal(12, 3)
  status       String?  @db.VarChar(16)
  totalShare   BigInt?  @map("total_share")
  floatShare   BigInt?  @map("float_share")
  totalMv      Decimal? @map("total_mv") @db.Decimal(20, 2)
  floatMv      Decimal? @map("float_mv") @db.Decimal(20, 2)
  peTtm        Decimal? @map("pe_ttm") @db.Decimal(12, 4)
  pb           Decimal? @db.Decimal(12, 4)
  turnover     Decimal? @db.Decimal(8, 3)
  volRatio     Decimal? @map("vol_ratio") @db.Decimal(8, 3)
  isSt         Boolean? @map("is_st")

  @@id([stockId, tradeDate])
  @@index([tradeDate], map: "ix_trade_date")
  @@map("stock_daily_klines")
}

model StockWeeklyKline {
  stockId   Int      @map("stock_id")
  tradeDate DateTime @map("trade_date") @db.Date
  open      Decimal  @db.Decimal(12, 3)
  close     Decimal  @db.Decimal(12, 3)
  high      Decimal  @db.Decimal(12, 3)
  low       Decimal  @db.Decimal(12, 3)
  volume    BigInt
  amount    Decimal? @db.Decimal(20, 3)
  adjFactor Decimal? @map("adj_factor") @db.Decimal(12, 6)

  stock Stock @relation(fields: [stockId], references: [id], onDelete: Cascade, onUpdate: Restrict)

  @@id([stockId, tradeDate])
  @@index([tradeDate], map: "ix_stock_weekly_klines_trade_date")
  @@map("stock_weekly_klines")
}

model StockMonthlyKline {
  stockId   Int      @map("stock_id")
  tradeDate DateTime @map("trade_date") @db.Date
  open      Decimal  @db.Decimal(12, 3)
  close     Decimal  @db.Decimal(12, 3)
  high      Decimal  @db.Decimal(12, 3)
  low       Decimal  @db.Decimal(12, 3)
  volume    BigInt
  amount    Decimal? @db.Decimal(20, 3)
  adjFactor Decimal? @map("adj_factor") @db.Decimal(12, 6)

  stock Stock @relation(fields: [stockId], references: [id], onDelete: Cascade, onUpdate: Restrict)

  @@id([stockId, tradeDate])
  @@index([tradeDate], map: "ix_stock_monthly_klines_trade_date")
  @@map("stock_monthly_klines")
}

model Index {
  id     Int     @id @default(autoincrement())
  code   String  @unique(map: "ix_indices_code") @db.VarChar(32)
  name   String? @db.VarChar(64)
  market String? @db.VarChar(16)

  klines IndexDailyKline[]

  @@map("indices")
}

model IndexDailyKline {
  id        Int      @id @default(autoincrement())
  indexId   Int      @map("index_id")
  tradeDate DateTime @map("trade_date") @db.Date
  open      Decimal  @db.Decimal(12, 3)
  close     Decimal  @db.Decimal(12, 3)
  high      Decimal  @db.Decimal(12, 3)
  low       Decimal  @db.Decimal(12, 3)
  volume    BigInt
  amount    Decimal? @db.Decimal(20, 3)

  index Index @relation(fields: [indexId], references: [id], onDelete: Cascade, onUpdate: Restrict)

  @@unique([indexId, tradeDate], map: "uq_index_date")
  @@index([indexId], map: "ix_index_daily_klines_index_id")
  @@map("index_daily_klines")
}

model Etf {
  id     Int     @id @default(autoincrement())
  code   String   @unique(map: "ix_etfs_code") @db.VarChar(16)
  name   String?  @db.VarChar(64)
  tracks String?  @db.VarChar(128)

  klines EtfDailyKline[]

  @@map("etfs")
}

model EtfDailyKline {
  id        Int      @id @default(autoincrement())
  etfId     Int      @map("etf_id")
  tradeDate DateTime @map("trade_date") @db.Date
  open      Decimal  @db.Decimal(14, 6)
  close     Decimal  @db.Decimal(14, 6)
  high      Decimal  @db.Decimal(14, 6)
  low       Decimal  @db.Decimal(14, 6)
  volume    BigInt
  amount    Decimal? @db.Decimal(22, 6)
  adjFactor Decimal? @map("adj_factor") @db.Decimal(14, 6)

  etf Etf @relation(fields: [etfId], references: [id], onDelete: Cascade, onUpdate: Restrict)

  @@unique([etfId, tradeDate], map: "uq_etf_date")
  @@index([etfId], map: "ix_etf_daily_klines_etf_id")
  @@map("etf_daily_klines")
}

model Fund {
  id       Int     @id @default(autoincrement())
  code     String   @unique(map: "ix_funds_code") @db.VarChar(16)
  name     String?  @db.VarChar(64)
  fundType String?  @map("fund_type") @db.VarChar(32)

  klines FundDailyKline[]

  @@map("funds")
}

model FundDailyKline {
  id        Int      @id @default(autoincrement())
  fundId    Int      @map("fund_id")
  tradeDate DateTime @map("trade_date") @db.Date
  unitNav   Decimal? @map("unit_nav") @db.Decimal(12, 4)
  accNav    Decimal? @map("acc_nav") @db.Decimal(12, 4)

  fund Fund @relation(fields: [fundId], references: [id], onDelete: Cascade, onUpdate: Restrict)

  @@unique([fundId, tradeDate], map: "uq_fund_date")
  @@index([fundId], map: "ix_fund_daily_klines_fund_id")
  @@map("fund_daily_klines")
}

model Instrument {
  code        String  @id @db.VarChar(32)
  name        String? @db.VarChar(64)
  assetType   String  @map("asset_type") @db.VarChar(16)
  market      String? @db.VarChar(16)
  category    String? @db.VarChar(32)
  dataSource  String? @map("data_source") @db.VarChar(64)
  tracksIndex String? @map("tracks_index") @db.VarChar(32)
  note        String? @db.VarChar(128)

  @@index([assetType], map: "ix_instruments_asset_type")
  @@map("instruments")
}

model IndicatorValue {
  id            Int      @id @default(autoincrement())
  assetType     String   @map("asset_type") @db.VarChar(8)
  code          String   @db.VarChar(32)
  tradeDate     DateTime @map("trade_date") @db.Date
  macdDif       Decimal? @map("macd_dif") @db.Decimal(14, 6)
  macdDea       Decimal? @map("macd_dea") @db.Decimal(14, 6)
  macdHist      Decimal? @map("macd_hist") @db.Decimal(14, 6)
  rsi           Decimal? @db.Decimal(8, 4)
  bollUpper     Decimal? @map("boll_upper") @db.Decimal(14, 6)
  bollMid       Decimal? @map("boll_mid") @db.Decimal(14, 6)
  bollLower     Decimal? @map("boll_lower") @db.Decimal(14, 6)
  keltnerUpper  Decimal? @map("keltner_upper") @db.Decimal(14, 6)
  keltnerMid    Decimal? @map("keltner_mid") @db.Decimal(14, 6)
  keltnerLower  Decimal? @map("keltner_lower") @db.Decimal(14, 6)
  atr           Decimal? @db.Decimal(14, 6)
  adjustMode    String   @default("forward") @map("adjust_mode") @db.VarChar(8)

  @@unique([assetType, code, adjustMode, tradeDate], map: "uq_indicator_asset_date")
  @@index([tradeDate], map: "ix_indicator_values_trade_date")
  @@index([assetType], map: "ix_indicator_values_asset_type")
  @@index([code], map: "ix_indicator_values_code")
  @@map("indicator_values")
}

model ImportError {
  id        Int      @id @default(autoincrement())
  assetType String   @map("asset_type") @db.VarChar(16)
  code      String   @db.VarChar(32)
  source    String?  @db.VarChar(16)
  errorMsg  String?  @map("error_msg") @db.VarChar(512)
  createdAt DateTime @default(now()) @map("created_at") @db.DateTime(0)
  retriedAt DateTime? @map("retried_at") @db.DateTime(0)

  @@index([code], map: "ix_import_errors_code")
  @@index([assetType], map: "ix_import_errors_asset_type")
  @@map("import_errors")
}

// system_settings 已于 2026-11-06 迁移: 数据备份在 prisma/legacy/system-settings-backup.json,
// 注册开关迁移进新系统配置表 qp_setting (opensaas SystemSetting list), 旧表已 DROP。

// ===== 跨项目共享表 (binwh.report-crawler 产出, 归其文档管; 本项目只读消费) =====
// 定义与演进规则见 docs/database-design.md §3.19 / §4.11。列/索引与线上 DDL 逐一对齐, 禁改。
// reports↔reports_forecast 无数据库外键 (仅 report_id 列), 故不加 @relation —— 加了会被 db push 视为漂移补建 FK。

model Report {
  id             BigInt    @id @default(autoincrement()) @db.BigInt
  stockCode      String?   @map("stock_code") @db.VarChar(20)
  title          String?   @db.VarChar(500)
  publishDate    DateTime? @map("publish_date") @db.Date
  broker         String?   @db.VarChar(100)
  analyst        String?   @db.VarChar(100)
  rating         String?   @db.VarChar(50)
  targetPrice    String?   @map("target_price") @db.VarChar(50)
  summary        String?   @db.Text
  keyEvents      String?   @map("key_events") @db.VarChar(1000)
  analyzed       Int       @default(0) @db.TinyInt
  analyzedAt     DateTime? @map("analyzed_at") @db.DateTime(0)
  extractMethod  String?   @map("extract_method") @db.VarChar(10)
  enrichStatus   Int?      @map("enrich_status") @db.TinyInt
  sourceUrl      String?   @map("source_url") @db.VarChar(1000)
  sourceId       String?   @map("source_id") @db.VarChar(32)
  urlHash        String    @map("url_hash") @db.Char(32)
  htmlKey        String?   @map("html_key") @db.VarChar(500)
  pdfKey         String?   @map("pdf_key") @db.VarChar(500)
  createdAt      DateTime? @default(dbgenerated("CURRENT_TIMESTAMP")) @map("created_at") @db.DateTime(0)
  updatedAt      DateTime? @default(dbgenerated("CURRENT_TIMESTAMP")) @updatedAt @map("updated_at") @db.DateTime(0)

  @@unique([urlHash], map: "uk_hash")
  @@index([stockCode, publishDate], map: "idx_code_date")
  @@index([analyzed], map: "idx_analyzed")
  @@map("reports")
}

model ReportForecast {
  id        BigInt    @id @default(autoincrement()) @db.BigInt
  reportId  BigInt    @map("report_id") @db.BigInt
  year      Int       @db.SmallInt
  revenue   Decimal?  @db.Decimal(18, 4)
  netProfit Decimal?  @map("net_profit") @db.Decimal(18, 4)
  eps       Decimal?  @db.Decimal(10, 4)
  pe        Decimal?  @db.Decimal(10, 2)
  createdAt DateTime? @default(dbgenerated("CURRENT_TIMESTAMP")) @map("created_at") @db.DateTime(0)
  updatedAt DateTime? @default(dbgenerated("CURRENT_TIMESTAMP")) @updatedAt @map("updated_at") @db.DateTime(0)

  @@unique([reportId, year], map: "uk_report_year")
  @@index([year], map: "idx_year")
  @@map("reports_forecast")
}

model Task {
  id         BigInt    @id @default(autoincrement()) @db.BigInt
  taskType   String    @default("sina_report") @map("task_type") @db.VarChar(50)
  status     String    @default("pending") @db.VarChar(20)
  payload    Json?
  error      String?   @db.Text
  createdAt  DateTime? @default(dbgenerated("CURRENT_TIMESTAMP")) @map("created_at") @db.DateTime(0)
  startedAt  DateTime? @map("started_at") @db.DateTime(0)
  finishedAt DateTime? @map("finished_at") @db.DateTime(0)

  @@index([taskType, status], map: "idx_type_status")
  @@map("tasks")
}

model RegimeRun {
  id         Int      @id @default(autoincrement())
  market     String   @db.VarChar(16)
  algorithm  String?  @db.VarChar(32)
  classifier String?  @db.VarChar(32)
  params     Json?
  metrics    Json?
  trainedAt  DateTime @default(now()) @map("trained_at") @db.DateTime(0)

  states RegimeState[]

  @@map("regime_runs")
}

model RegimeState {
  id               Int      @id @default(autoincrement())
  runId            Int      @map("run_id")
  tradeDate        DateTime @map("trade_date") @db.Date
  stateLabel       Int      @map("state_label")
  stateProb        Float?   @map("state_prob") @db.Float
  featuresSnapshot Json?    @map("features_snapshot")

  run RegimeRun @relation(fields: [runId], references: [id], onDelete: Cascade, onUpdate: Restrict)

  @@unique([runId, tradeDate], map: "uq_run_date")
  @@index([runId], map: "ix_regime_states_run_id")
  @@map("regime_states")
}

// ===== 财报三表 (stmt_*, 只读消费爬虫回填; 分节明细存 JSON, 单位=元) =====

model StmtIncome {
  symbol             String @db.VarChar(16)
  statDate           String @map("stat_date") @db.VarChar(10)
  reportDate         String? @map("report_date") @db.VarChar(10)
  meta               Json?
  revenue            Json?
  financialSpecial   Json?  @map("financial_special")
  investmentIncome   Json?  @map("investment_income")
  profit             Json?
  epsAndComprehensive Json? @map("eps_and_comprehensive")
  fetchedAt          DateTime @default(dbgenerated("CURRENT_TIMESTAMP")) @map("fetched_at") @db.Timestamp(0)

  @@id([symbol, statDate])
  @@index([reportDate], map: "idx_report_date")
  @@map("stmt_income")
}

model StmtBalance {
  symbol               String @db.VarChar(16)
  statDate             String @map("stat_date") @db.VarChar(10)
  reportDate           String? @map("report_date") @db.VarChar(10)
  meta                 Json?
  currentAssets        Json?  @map("current_assets")
  noncurrentAssets     Json?  @map("noncurrent_assets")
  financialAssets      Json?  @map("financial_assets")
  currentLiabilities   Json?  @map("current_liabilities")
  noncurrentLiabilities Json? @map("noncurrent_liabilities")
  financialLiabilities Json?  @map("financial_liabilities")
  equity               Json?
  totals               Json?
  fetchedAt            DateTime @default(dbgenerated("CURRENT_TIMESTAMP")) @map("fetched_at") @db.Timestamp(0)

  @@id([symbol, statDate])
  @@index([reportDate], map: "idx_report_date")
  @@map("stmt_balance")
}

model StmtCashflow {
  symbol         String @db.VarChar(16)
  statDate       String @map("stat_date") @db.VarChar(10)
  reportDate     String? @map("report_date") @db.VarChar(10)
  meta           Json?
  operating      Json?
  indirectAdjust Json?  @map("indirect_adjust")
  investing      Json?
  financing      Json?
  cashPosition   Json?  @map("cash_position")
  fetchedAt      DateTime @default(dbgenerated("CURRENT_TIMESTAMP")) @map("fetched_at") @db.Timestamp(0)

  @@id([symbol, statDate])
  @@index([reportDate], map: "idx_report_date")
  @@map("stmt_cashflow")
}

// ===== 板块映射表 (binwh.stockdb-bridge 产出, 仅同步任务维护, 应用不读) =====

model Board {
  boardCode  String  @id @map("board_code") @db.VarChar(32)
  name       String  @db.VarChar(64)
  source     String? @db.VarChar(16)
  type       String? @db.VarChar(16)
  category   String  @db.VarChar(16)
  groupName  String? @map("group_name") @db.VarChar(64)

  @@map("boards")
}

// 线上无 FK (与 reports↔reports_forecast 同例), 不加 @relation
model BoardStock {
  boardCode String    @map("board_code") @db.VarChar(32)
  stockCode String    @map("stock_code") @db.VarChar(16)
  enterDate DateTime  @map("enter_date") @db.Date
  exitDate  DateTime? @map("exit_date") @db.Date

  @@id([boardCode, stockCode, enterDate])
  @@index([stockCode], map: "idx_board_stocks_stock")
  @@map("board_stocks")
}

// ===== 财报抓取进度表 (Python 同步任务维护, 应用不读) =====

model StmtFetchState {
  tbl       String   @map("tbl") @db.VarChar(32)
  statDate  String   @map("stat_date") @db.VarChar(10)
  nRows     Int?     @map("n_rows")
  status    String   @default("done") @db.VarChar(16)
  updatedAt DateTime @default(dbgenerated("CURRENT_TIMESTAMP")) @map("updated_at") @db.Timestamp(0)

  @@id([tbl, statDate])
  @@map("stmt_fetch_state")
}

// 线上无 FK, 不加 @relation
model StmtFetchChunkState {
  tbl       String   @map("tbl") @db.VarChar(32)
  statDate  String   @map("stat_date") @db.VarChar(10)
  chunkNo   Int      @map("chunk_no")
  nRows     Int?     @map("n_rows")
  updatedAt DateTime @default(dbgenerated("CURRENT_TIMESTAMP")) @map("updated_at") @db.Timestamp(0)

  @@id([tbl, statDate, chunkNo])
  @@map("stmt_fetch_chunk_state")
}
// ===== 财务指标/估值表 (fin_*, stockdb-bridge 产出, 平铺 DOUBLE 列) =====
// 比率/市值单位为接口原值; market_cap 疑似亿元、capitalization 疑似万股(000001 样例推断),
// 消费前以 stockdb-bridge README 备忘与实测为准。
// 财务指标表: 按 (symbol, stat_date) 报告期一行
model FinIndicator {
  symbol     String  @db.VarChar(16)
  statDate   String  @map("stat_date") @db.VarChar(10)
  reportDate String? @map("report_date") @db.VarChar(10)
  fetchedAt  DateTime @default(dbgenerated("CURRENT_TIMESTAMP")) @map("fetched_at") @db.Timestamp(0)

  roe                                   Float?
  roa                                   Float?
  eps                                   Float?
  netProfitMargin                       Float? @map("net_profit_margin")
  grossProfitMargin                     Float? @map("gross_profit_margin")
  netProfitToTotalRevenue               Float? @map("net_profit_to_total_revenue")
  expenseToTotalRevenue                 Float? @map("expense_to_total_revenue")
  operatingExpenseToTotalRevenue        Float? @map("operating_expense_to_total_revenue")
  gaExpenseToTotalRevenue               Float? @map("ga_expense_to_total_revenue")
  financingExpenseToTotalRevenue        Float? @map("financing_expense_to_total_revenue")
  operatingProfit                       Float? @map("operating_profit")
  operatingProfitToProfit               Float? @map("operating_profit_to_profit")
  operationProfitToTotalRevenue         Float? @map("operation_profit_to_total_revenue")
  invesmentProfitToProfit               Float? @map("invesment_profit_to_profit")
  adjustedProfit                        Float? @map("adjusted_profit")
  adjustedProfitToProfit                Float? @map("adjusted_profit_to_profit")
  ocfToRevenue                          Float? @map("ocf_to_revenue")
  ocfToOperatingProfit                  Float? @map("ocf_to_operating_profit")
  goodsSaleAndServiceToRevenue          Float? @map("goods_sale_and_service_to_revenue")
  valueChangeProfit                     Float? @map("value_change_profit")
  incReturn                             Float? @map("inc_return")
  incRevenueYearOnYear                  Float? @map("inc_revenue_year_on_year")
  incRevenueAnnual                      Float? @map("inc_revenue_annual")
  incTotalRevenueYearOnYear             Float? @map("inc_total_revenue_year_on_year")
  incTotalRevenueAnnual                 Float? @map("inc_total_revenue_annual")
  incNetProfitYearOnYear                Float? @map("inc_net_profit_year_on_year")
  incNetProfitAnnual                    Float? @map("inc_net_profit_annual")
  incNetProfitToShareholdersYearOnYear  Float? @map("inc_net_profit_to_shareholders_year_on_year")
  incNetProfitToShareholdersAnnual      Float? @map("inc_net_profit_to_shareholders_annual")
  incOperationProfitYearOnYear          Float? @map("inc_operation_profit_year_on_year")
  incOperationProfitAnnual              Float? @map("inc_operation_profit_annual")

  @@id([symbol, statDate])
  @@index([reportDate], map: "idx_report_date")
  @@map("fin_indicator")
}

// 估值/市值表: 按 (symbol, day) 交易日一行
model FinValuation {
  symbol               String  @db.VarChar(16)
  day                  String  @db.VarChar(10)
  fetchedAt            DateTime @default(dbgenerated("CURRENT_TIMESTAMP")) @map("fetched_at") @db.Timestamp(0)

  peRatio              Float? @map("pe_ratio")
  peRatioLyr           Float? @map("pe_ratio_lyr")
  pbRatio              Float? @map("pb_ratio")
  psRatio              Float? @map("ps_ratio")
  pcfRatio             Float? @map("pcf_ratio")
  turnoverRatio        Float? @map("turnover_ratio")
  capitalization       Float?
  marketCap            Float? @map("market_cap")
  circulatingCap       Float? @map("circulating_cap")
  circulatingMarketCap Float? @map("circulating_market_cap")

  @@id([symbol, day])
  @@map("fin_valuation")
}

// ===== 市值回填进度表 (Python 同步任务维护, 应用不读) =====

model BackfillMvState {
  month        String   @id @db.VarChar(8)
  filledRows   Int      @default(0) @map("filled_rows")
  residualNull Int      @default(0) @map("residual_null")
  done         Int      @default(0) @db.TinyInt
  updatedAt    DateTime @default(dbgenerated("CURRENT_TIMESTAMP")) @map("updated_at") @db.Timestamp(0)

  @@map("backfill_mv_state")
}

// ===== 无风险利率时序 (risk_free_rate, 只读消费 sync_rf_rate.py 回填) =====
// 中国 10 年期国债到期收益率 (%), 中债估值日频, 2007 起
// 季度消费口径经 sync_rf_rate_q.py 聚合进估值配置表 valuation_setting (paramKey='rf')

model RiskFreeRate {
  tradeDate DateTime  @id @map("trade_date") @db.Date
  yield10y  Decimal   @map("yield10y") @db.Decimal(6, 4)
  source    String    @db.VarChar(32)
  fetchedAt DateTime  @map("fetched_at") @db.Timestamp(0)

  @@index([yield10y], map: "idx_yield10y")
  @@map("risk_free_rate")
}

// ===== 分红送配方案 / 主营构成 (stockdb-bridge scripts/fetch_dividend_mainop.py 按报告期整期覆盖写) =====
// 利润流向图用: 前者把「分红及付息」拆成分红与利息, 后者是左侧的收入来源。应用只读。

model StockDividend {
  symbol           String   @db.VarChar(16)
  reportDate       String   @map("report_date") @db.VarChar(10)
  planNoticeDate   String   @map("plan_notice_date") @db.VarChar(10)
  equityRecordDate String?  @map("equity_record_date") @db.VarChar(10)
  exDate           String?  @map("ex_date") @db.VarChar(10)
  progress         String?  @db.VarChar(32)
  cashPer10        Float?   @map("cash_per_10")
  bonusPer10       Float?   @map("bonus_per_10")
  transferPer10    Float?   @map("transfer_per_10")
  totalShares      BigInt?  @map("total_shares")
  cashTotal        Float?   @map("cash_total")
  planText         String?  @map("plan_text") @db.VarChar(255)
  fetchedAt        DateTime @default(dbgenerated("CURRENT_TIMESTAMP")) @map("fetched_at") @db.Timestamp(0)

  @@id([symbol, reportDate, planNoticeDate])
  @@index([reportDate], map: "idx_report_date")
  @@map("stock_dividend")
}

model StockMainBusiness {
  symbol      String   @db.VarChar(16)
  reportDate  String   @map("report_date") @db.VarChar(10)
  segType     String   @map("seg_type") @db.VarChar(8)
  itemName    String   @map("item_name") @db.VarChar(120)
  income      Float?   @db.Double
  incomeRatio Float?   @map("income_ratio") @db.Double
  cost        Float?   @db.Double
  costRatio   Float?   @map("cost_ratio") @db.Double
  profit      Float?   @db.Double
  profitRatio Float?   @map("profit_ratio") @db.Double
  grossMargin Float?   @map("gross_margin") @db.Double
  rankNo      Int?     @map("rank_no")
  fetchedAt   DateTime @default(dbgenerated("CURRENT_TIMESTAMP")) @map("fetched_at") @db.Timestamp(0)

  @@id([symbol, reportDate, segType, itemName])
  @@index([reportDate], map: "idx_report_date")
  @@map("stock_main_business")
}
`
