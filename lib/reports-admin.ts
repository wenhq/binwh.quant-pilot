import 'server-only'
import { prisma } from '@/lib/prisma'
import { normalizeRating } from '@/lib/rating'

/**
 * 研报入库监控数据层 — 只读聚合 (reports / reports_forecast / tasks)。
 *
 * 时区口径 (2026-12-06 实测 生产库):
 * - @@global.time_zone = 'Asia/Shanghai', DB 的 CURRENT_TIMESTAMP/NOW() 是上海墙钟;
 * - reports.created_at / tasks.* 由 DB 默认值 CURRENT_TIMESTAMP 落库 → 存的是上海墙钟
 *   (naive 值), 不是 UTC。设计稿里 `DATE(CONVERT_TZ(created_at,'+00:00','+08:00'))`
 *   的公式对这种存法会多偏 8 小时, 禁用;
 * - 自然日边界一律在 SQL 侧用 CURDATE()/DATE(created_at) (DB 会话=上海) 计算,
 *   不传 JS Date 参数 (mariadb 驱动按本地时区序列化, 见 docs/deployment.md §9 Q7);
 * - Prisma 读出的 Date 对象: 驱动把 naive 墙钟标成 `...Z` (伪 UTC), .getTime()
 *   比真实时刻早 8 小时 — 距今/耗时计算前必须先 parseShanghaiWall() 重解。
 *
 * 性能 (实测 2026-12-06, 全表 369,560 行): created_at 无索引, 相关聚合为全表扫,
 * 但单条均在 ~250ms 内 (RDS 缓冲池热), 聚合层总耗 <1.5s, 无需 id 游标近似。
 */

/** 上海时区固定 +08:00 (无夏令时); 驱动吐的墙钟伪 UTC 与真实时刻恒差 8 小时 */
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000

/**
 * 把驱动吐出的"伪 UTC"Date (实为上海墙钟被标 Z) 重解为真实时刻。
 * 输入 '2026-12-06T10:01:55.000Z' (墙钟 10:01:55) → 输出等于 '2026-12-06T10:01:55+08:00' 的时刻
 * (真实 UTC 时刻为 02:01:55Z, 即减 8 小时)。与 Date.now() 同为真实 epoch, 可直接作差。
 */
function parseShanghaiWall(d: Date): Date {
  return new Date(d.getTime() - SHANGHAI_OFFSET_MS)
}

/** Date → ISO 字符串 (真实 UTC 时刻) */
const isoShanghai = (d: Date): string => parseShanghaiWall(d).toISOString()

export interface ReportOverview {
  totalAll: number
  totalAnalyzed: number
  analyzedShare: number
  todayCount: number
  yesterdayCount: number
  latestIngestAt: string | null
  latestIngestAgeMinutes: number | null
  sevenDayCount: number
  sevenDayStocks: number
  dailyCounts: { date: string; count: number }[]
}

export interface LatestPublishedRow {
  id: number
  stockCode: string | null
  /** 股票简称 (stocks 表 code→name 映射, 监控页展示「代码 + 简称」用; 库中缺名/无代码时 null) */
  stockName: string | null
  title: string | null
  broker: string | null
  rating: string | null
  ratingTier: string
  targetPrice: string | null
  publishDate: string | null
  /** 入库时间 (DDL 默认 CURRENT_TIMESTAMP 落库, 上海墙钟; 仅作展示列, 不作主排序) */
  createdAt: string
  analyzed: number
  forecastCount: number
}

export interface PipelineTask {
  id: number
  taskType: string
  status: string
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  durationSeconds: number | null
  error: string | null
}

export interface PipelineSummaryRow {
  status: string
  count: number
  hasError: number
}

export interface PipelineView {
  windowHours: number
  summary: PipelineSummaryRow[]
  recent: PipelineTask[]
}

const num = (v: unknown): number => Number(v)

/**
 * 健康概览。今日/昨日/7 天/14 天均按上海自然日 (SQL 侧 CURDATE());
 * latestIngestAt 为真实 UTC 时刻的 ISO 串; ageMinutes 已钳非负。
 */
export async function getReportOverview(): Promise<ReportOverview> {
  const [totalRows, analyzedRows, todayRows, yesterdayRows, latest, sevenRows, dailyRows, dbTodayRows] =
    await Promise.all([
      prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM reports`,
      prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM reports WHERE analyzed = 1`,
      prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM reports WHERE DATE(created_at) = CURDATE()`,
      prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM reports WHERE DATE(created_at) = CURDATE() - INTERVAL 1 DAY`,
      prisma.report.findFirst({
        orderBy: { id: 'desc' },
        select: { createdAt: true },
      }),
      prisma.$queryRaw<Array<{ n: bigint; s: bigint }>>`SELECT COUNT(*) AS n, COUNT(DISTINCT stock_code) AS s FROM reports WHERE DATE(created_at) >= CURDATE() - INTERVAL 6 DAY`,
      prisma.$queryRaw<Array<{ d: Date; n: bigint }>>`SELECT DATE(created_at) AS d, COUNT(*) AS n FROM reports WHERE created_at >= CURDATE() - INTERVAL 13 DAY GROUP BY d ORDER BY d`,
      prisma.$queryRaw<Array<{ d: string }>>`SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS d`,
    ])

  const totalAll = num(totalRows[0]?.n)
  const totalAnalyzed = num(analyzedRows[0]?.n)

  // dailyCounts: 空日补 0, 升序。DATE() 从驱动回来是伪 UTC Date (墙钟日期标 Z),
  // 取 ISO 前缀即 'yyyy-MM-dd', 与墙钟一致。
  const countByDay = new Map<string, number>()
  for (const row of dailyRows) {
    countByDay.set(row.d.toISOString().slice(0, 10), num(row.n))
  }
  const dailyCounts: { date: string; count: number }[] = []
  {
    // 以 DB 的"今天" (上海墙钟) 为终点往回补 14 天, 避免依赖应用机时区
    const today = String(dbTodayRows[0]?.d ?? '').slice(0, 10)
    const todayMs = Date.parse(`${today}T00:00:00Z`)
    for (let i = 13; i >= 0; i--) {
      const date = new Date(todayMs - i * 86_400_000).toISOString().slice(0, 10)
      dailyCounts.push({ date, count: countByDay.get(date) ?? 0 })
    }
  }

  const latestIngestAt = latest?.createdAt ? isoShanghai(latest.createdAt) : null
  let latestIngestAgeMinutes: number | null = null
  if (latest?.createdAt) {
    // 伪 UTC 与 Date.now() 同为真实 epoch 后可直接作差; 负数 (时钟漂移) 钳 0
    const ageMin = Math.floor((Date.now() - parseShanghaiWall(latest.createdAt).getTime()) / 60_000)
    latestIngestAgeMinutes = Math.max(0, Math.min(ageMin, 1_000_000_000))
  }

  return {
    totalAll,
    totalAnalyzed,
    analyzedShare: totalAll > 0 ? Math.round((totalAnalyzed / totalAll) * 10_000) / 100 : 0,
    todayCount: num(todayRows[0]?.n),
    yesterdayCount: num(yesterdayRows[0]?.n),
    latestIngestAt,
    latestIngestAgeMinutes,
    sevenDayCount: num(sevenRows[0]?.n),
    sevenDayStocks: num(sevenRows[0]?.s),
    dailyCounts,
  }
}

/**
 * 最新 limit 篇「已发布」研报 (按发布日期 publishDate DESC 主排序)。
 *
 * 排序语义 (2026-12-06 调整): 用户要看的是「最新发布」的研报, 不是最新入库的 —
 * 入库时间 createdAt 降为普通展示列, 不再作主排序。入库时间仍返回, 页面照常展示。
 *
 * 排序实现: MySQL 的 `publish_date DESC` 默认把 NULL 排最前, 与「空日期放末尾」相悖,
 * 且 Prisma 模型 orderBy 无法表达 NULL 置尾开关 → 改用 $queryRaw 显式加
 * `(publish_date IS NULL) ASC` 次键把空日期沉底, 再以 id DESC 兜底稳定排序。
 * 只插值标量 limit (mariadb adapter 的数组 IN 会静默匹配 0 行, 见下 forecast 注释)。
 * 逐条评级归一化 + 预测行数 groupBy / 股票简称 IN 映射。
 */
export async function getLatestPublished(limit = 50): Promise<LatestPublishedRow[]> {
  const rows = await prisma.$queryRaw<
    Array<{
      id: bigint
      stockCode: string | null
      title: string | null
      broker: string | null
      rating: string | null
      targetPrice: string | null
      publishDate: Date | null
      createdAt: Date | null
      analyzed: number
    }>
  >`
    SELECT id, stock_code AS stockCode, title, broker, rating,
           target_price AS targetPrice, publish_date AS publishDate,
           created_at AS createdAt, analyzed
    FROM reports
    ORDER BY (publish_date IS NULL) ASC, publish_date DESC, id DESC
    LIMIT ${limit}
  `
  if (rows.length === 0) return []

  // 简称映射 (只读): stocks.code 唯一, 按 code IN 一次取回 code→name
  const codes = [...new Set(rows.map((r) => r.stockCode).filter((c): c is string => c !== null))]
  const nameByCode = new Map<string, string | null>()
  if (codes.length > 0) {
    const stockRows = await prisma.stock.findMany({
      where: { code: { in: codes } },
      select: { code: true, name: true },
    })
    for (const s of stockRows) nameByCode.set(s.code, s.name)
  }

  const ids = rows.map((r) => r.id)
  // 逐报预测行数: groupBy 计数 (DB 侧聚合)。
  // 不用 $queryRaw 的 `IN (${ids})` 数组展开 — 实测 2026-12-06 mariadb adapter 下
  // 数组参数会静默匹配 0 行 (单标量参数与模型 API 的 in 均正常), forecastCount 会恒为 0。
  const fcRows = await prisma.reportForecast.groupBy({
    by: ['reportId'],
    where: { reportId: { in: ids } },
    _count: { _all: true },
  })
  const fcCount = new Map<number, number>()
  for (const r of fcRows) fcCount.set(num(r.reportId), r._count._all)

  return rows.map((r) => {
    // createdAt 列可空 (DDL 无 NOT NULL), 但自增管道插入必落 CURRENT_TIMESTAMP; null 时给 epoch
    const createdAtIso = r.createdAt ? isoShanghai(r.createdAt) : '1970-01-01T00:00:00.000Z'
    return {
      id: num(r.id),
      stockCode: r.stockCode,
      stockName: r.stockCode ? (nameByCode.get(r.stockCode) ?? null) : null,
      title: r.title,
      broker: r.broker,
      rating: r.rating,
      ratingTier: normalizeRating(r.rating).tier,
      targetPrice: r.targetPrice,
      publishDate: r.publishDate ? r.publishDate.toISOString().slice(0, 10) : null,
      createdAt: createdAtIso,
      analyzed: r.analyzed,
      forecastCount: fcCount.get(num(r.id)) ?? 0,
    }
  })
}

/** 管道任务视图: 近 24h 按 status 聚合 (含 error 非空计数) + 最近 20 条 */
export async function getPipelineTasks(): Promise<PipelineView> {
  const windowHours = 24
  const [summaryRows, recent] = await Promise.all([
    prisma.$queryRaw<Array<{ status: string; n: bigint; errs: bigint }>>`
      SELECT status, COUNT(*) AS n,
             SUM(CASE WHEN error IS NOT NULL AND error <> '' THEN 1 ELSE 0 END) AS errs
      FROM tasks WHERE created_at >= NOW() - INTERVAL ${windowHours} HOUR
      GROUP BY status ORDER BY n DESC
    `,
    prisma.task.findMany({
      orderBy: { id: 'desc' },
      take: 20,
      select: { id: true, taskType: true, status: true, createdAt: true, startedAt: true, finishedAt: true, error: true },
    }),
  ])

  const recentTasks: PipelineTask[] = recent.map((t) => {
    let durationSeconds: number | null = null
    if (t.startedAt && t.finishedAt) {
      // 两侧同为墙钟伪 UTC, 差值即真实耗时
      durationSeconds = Math.max(0, Math.round((t.finishedAt.getTime() - t.startedAt.getTime()) / 1000))
    }
    const epoch = '1970-01-01T00:00:00.000Z'
    return {
      id: num(t.id),
      taskType: t.taskType,
      status: t.status,
      createdAt: t.createdAt ? isoShanghai(t.createdAt) : epoch,
      startedAt: t.startedAt ? isoShanghai(t.startedAt) : null,
      finishedAt: t.finishedAt ? isoShanghai(t.finishedAt) : null,
      durationSeconds,
      error: t.error ? t.error.slice(0, 200) : null,
    }
  })

  return {
    windowHours,
    summary: summaryRows.map((r) => ({ status: r.status, count: num(r.n), hasError: num(r.errs) })),
    recent: recentTasks,
  }
}
