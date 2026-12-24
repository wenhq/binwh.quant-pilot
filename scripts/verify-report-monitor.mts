// 研报入库监控回归 (任务 #10): lib/reports-admin.ts 三个聚合函数 vs 直查库独立复算。
// 运行方式 (必须在项目根, .env 提供 DATABASE_URL):
//   pnpm exec tsx --import ./scripts/tsx-server-only-hook.mts scripts/verify-report-monitor.mts
// 只读铁律: 全程仅 findMany / findFirst / count / $queryRaw(SELECT) + $disconnect,
// 不产生任何写流量 (增/改/删均无); 爬虫是活表 → 聚合数字对照采用「函数两次夹逼」容忍插入竞态。
// 断言分区:
//   A. 时区口径: latestIngestAt 归一 = 最新行 created_at 墙钟伪 UTC − 8h (epoch 差 28,800,000ms);
//      dailyCounts 连续 14 天 / 升序 / 无重复 / 末位 = DB 今天 (CURDATE())
//   B. 聚合数字: totalAll / totalAnalyzed / todayCount / sevenDayCount — 直查 (函数同口径 SQL) 落在函数两次调用之间
//   C. 最新发布一致性: 50 条 / publishDate 非增且空日期沉底 / stockName 对 stocks 直查抽查前 5 / forecastCount 非负整数 + 正样本对照
//      publishDate 排序: 空值(NULL)必须在末尾 (MySQL DESC 默认 NULL 在前, 函数用 `(publish_date IS NULL) ASC` 次键沉底)
//   D. 任务聚合: summary 各 status 计数与近 24h 直查一致 (竞态重试) / recent 条数与降序 + error 截断 ≤200
//   E. HTTP 门禁: /api/admin/reports/stats 未登录 401, /admin/reports 未登录跳 sign-in (无 dev server → SKIP)
//   F. 只读自检: 源码无写关键字 + prisma 调用面白名单
import 'dotenv/config'
import { readFileSync } from 'node:fs'
import { prisma } from '../lib/prisma.ts'
import { getLatestPublished, getPipelineTasks, getReportOverview } from '../lib/reports-admin.ts'

const results: { label: string; ok: boolean }[] = []
function check(label: string, ok: boolean, detail = ''): void {
  results.push({ label, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
}

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000
const DAY_MS = 86_400_000
const num = (v: unknown): number => Number(v)
const iso = (ms: number): string => new Date(ms).toISOString()

// ===== A. 时区口径 =====
{
  const dbTodayRows = await prisma.$queryRaw<Array<{ d: string }>>`SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS d`
  const dbToday = String(dbTodayRows[0]?.d ?? '')

  // 直查最新行 → 调函数 → 再查最新行; 前后 id 未变才算配对成功 (最多 3 轮, 避开爬虫插入竞态)
  let wallMs = NaN
  let normalizedMs = NaN
  let pairedId = ''
  let daily: { date: string; count: number }[] = []
  for (let round = 0; round < 3 && Number.isNaN(wallMs); round++) {
    const before = await prisma.report.findFirst({ orderBy: { id: 'desc' }, select: { id: true, createdAt: true } })
    const ov = await getReportOverview()
    const after = await prisma.report.findFirst({ orderBy: { id: 'desc' }, select: { id: true, createdAt: true } })
    daily = ov.dailyCounts
    if (before && after && before.id === after.id && after.createdAt !== null) {
      // 驱动吐「伪 UTC」: 上海墙钟被标 Z; 函数归一后的真实 UTC = 伪 UTC − 8h
      wallMs = after.createdAt.getTime()
      normalizedMs = ov.latestIngestAt === null ? NaN : Date.parse(ov.latestIngestAt)
      pairedId = after.id.toString()
    }
  }
  const paired = !Number.isNaN(wallMs) && !Number.isNaN(normalizedMs)
  check(
    'A1 latestIngestAt 归一 = 最新行 created_at 墙钟伪UTC − 8h (epoch 差 28800000ms)',
    paired && wallMs - normalizedMs === SHANGHAI_OFFSET_MS,
    `id=${pairedId || '-'} wall=${paired ? iso(wallMs) : '-'} utc=${paired ? iso(normalizedMs) : '-'} diffMs=${paired ? String(wallMs - normalizedMs) : '-'}`,
  )

  const gapsOk =
    daily.length === 14 &&
    daily.every((d, i) => i === 0 || Date.parse(`${d.date}T00:00:00Z`) - Date.parse(`${daily[i - 1].date}T00:00:00Z`) === DAY_MS)
  const lastOk = daily.length > 0 && daily[daily.length - 1].date === dbToday
  check(
    'A2 dailyCounts 连续14天·升序·无重复·末位=DB今天',
    gapsOk && lastOk,
    `len=${daily.length} 首末=${(daily[0]?.date ?? '-') + '~' + (daily[daily.length - 1]?.date ?? '-')} dbToday=${dbToday}`,
  )
}

// ===== B. 聚合数字与直查库一致 (直查落在函数两次调用之间 = 夹逼) =====
{
  console.log('  [诊断] 直查复算中 (4 条同口径 SQL, 全表扫各 ~250ms)…')
  const a = await getReportOverview()
  const totalRows = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM reports`
  const analyzedRows = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM reports WHERE analyzed = 1`
  const todayRows = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM reports WHERE DATE(created_at) = CURDATE()`
  const sevenRows = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM reports WHERE DATE(created_at) >= CURDATE() - INTERVAL 6 DAY`
  const b = await getReportOverview()

  const mineTotal = num(totalRows[0]?.n)
  check(
    'B1 totalAll 直查落在函数两次调用区间 (活表夹逼, 空窗时相等)',
    mineTotal >= a.totalAll && mineTotal <= b.totalAll && b.totalAll >= a.totalAll,
    `func=${a.totalAll}→${b.totalAll} mine=${mineTotal}`,
  )
  const mineAnalyzed = num(analyzedRows[0]?.n)
  check(
    'B2 totalAnalyzed 直查落在函数两次调用区间',
    mineAnalyzed >= a.totalAnalyzed && mineAnalyzed <= b.totalAnalyzed && b.totalAnalyzed >= a.totalAnalyzed,
    `func=${a.totalAnalyzed}→${b.totalAnalyzed} mine=${mineAnalyzed}`,
  )
  const mineToday = num(todayRows[0]?.n)
  check(
    'B3 todayCount 直查=函数值 (同口径 DATE(created_at)=CURDATE(), 不传 JS Date)',
    mineToday >= a.todayCount && mineToday <= b.todayCount && b.todayCount >= a.todayCount,
    `func=${a.todayCount}→${b.todayCount} mine=${mineToday}`,
  )
  const mineSeven = num(sevenRows[0]?.n)
  check(
    'B4 sevenDayCount 直查=函数值 (同口径近 7 上海自然日)',
    mineSeven >= a.sevenDayCount && mineSeven <= b.sevenDayCount && b.sevenDayCount >= a.sevenDayCount,
    `func=${a.sevenDayCount}→${b.sevenDayCount} mine=${mineSeven}`,
  )
}

// ===== C. 流水一致性 =====
{
  const recent = await getLatestPublished(50)
  // 主排序 publishDate DESC, 空日期 (null) 必须在末尾。
  // 校验: 非空段内日期非增; 空值必须占据末尾一段 (一旦出现 null, 其后不得再有非空日期)。
  let dateDescOk = true
  let nullsLastOk = true
  for (let i = 1; i < recent.length; i++) {
    const prev = recent[i - 1].publishDate
    const cur = recent[i].publishDate
    if (prev !== null && cur !== null && cur > prev) {
      dateDescOk = false
    }
  }
  const firstNullIdx = recent.findIndex((r) => r.publishDate === null)
  // firstNullIdx<0 = 无空值; 否则从 firstNullIdx 到末尾必须全为 null
  if (firstNullIdx >= 0) {
    for (let i = firstNullIdx; i < recent.length; i++) {
      if (recent[i].publishDate !== null) nullsLastOk = false
    }
  }
  check(
    'C1 getLatestPublished(50): 50 条且 publishDate 非增·空日期沉底',
    recent.length === 50 && dateDescOk && nullsLastOk,
    `len=${recent.length} 首=${recent[0]?.publishDate ?? 'null'} 末=${recent[recent.length - 1]?.publishDate ?? 'null'} 空值段=${firstNullIdx === -1 ? '无' : `[${firstNullIdx}~${lastNullIdx}]`}`,
  )

  // 直查对照: 与函数同 ORDER BY 取前 5 行, publish_date 与函数返回逐行比对 (墙钟日期 'YYYY-MM-DD')
  const top5Func = recent.slice(0, 5).map((r) => r.id)
  const top5Raw = await prisma.$queryRaw<Array<{ id: bigint; pd: Date | null }>>`
    SELECT id, publish_date AS pd FROM reports
    ORDER BY (publish_date IS NULL) ASC, publish_date DESC, id DESC
    LIMIT 5
  `
  const rawById = new Map<number, Date | null>(top5Raw.map((r) => [Number(r.id), r.pd]))
  const fmtPd = (v: Date | null): string | null => (v ? v.toISOString().slice(0, 10) : null)
  let top5Ok = top5Func.length === top5Raw.length
  const top5Diff: string[] = []
  for (const id of top5Func) {
    const rawPd = rawById.get(id) ?? null
    const fnPd: string | null = recent.find((r) => r.id === id)?.publishDate ?? null
    if (fmtPd(rawPd) !== fnPd) {
      top5Ok = false
      top5Diff.push(`id=${id} func=${fnPd ?? 'null'} db=${fmtPd(rawPd) ?? 'null'}`)
    }
  }
  check(
    'C1b 前5条 publishDate 与库直查 (同 ORDER BY) 一致',
    top5Ok,
    `样本=${top5Func.length} 差异=${top5Diff.length === 0 ? '无' : top5Diff.join(' ; ').slice(0, 160)}`,
  )

  // stockName 抽查前 5 条: 对每个非空 code 直查 stocks 对照 (stocks 无此行 → 函数应给 null)
  const sample = recent.slice(0, 5)
  let nameOk = true
  const nameDiff: string[] = []
  for (const r of sample) {
    if (r.stockCode === null) {
      if (r.stockName !== null) {
        nameOk = false
        nameDiff.push(`id=${r.id} code=null 但 name=${r.stockName}`)
      }
      continue
    }
    const s = await prisma.stock.findFirst({ where: { code: r.stockCode }, select: { name: true } })
    const dbName = s === null ? null : s.name
    if (dbName !== r.stockName) {
      nameOk = false
      nameDiff.push(`${r.stockCode}: func=${r.stockName ?? 'null'} db=${dbName ?? 'null'}`)
    }
  }
  check(
    'C2 前5条 stockName 与 stocks 直查一致',
    nameOk,
    `样本=${sample.length} 差异=${nameDiff.length === 0 ? '无' : nameDiff.join(' ; ').slice(0, 160)}`,
  )

  const fcAllOk = recent.every((r) => Number.isInteger(r.forecastCount) && r.forecastCount >= 0)
  // 正样本: 先在最近 50 里找; 没有则扩到最近 2000 篇 (新入库批次常尚未产出预测行)
  const positive = recent.find((r) => r.forecastCount > 0) ?? (await getLatestPublished(2000)).find((r) => r.forecastCount > 0)
  let fcOk = fcAllOk
  let fcDetail = `全部 ${recent.length} 条均为非负整数; 最近50/2000篇均无 forecastCount>0 样本, 对照跳过`
  if (positive !== undefined) {
    const cntRows = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM reports_forecast WHERE report_id = ${positive.id}`
    const mineFc = num(cntRows[0]?.n)
    if (mineFc === positive.forecastCount) {
      fcDetail = `样本 report_id=${positive.id} func=${positive.forecastCount} db=${mineFc}`
    } else {
      // 分析管道补写预测行的竞态 → 再调一次函数复核同 id 计数
      const again = await getLatestPublished(50)
      const againRow = again.find((r) => r.id === positive.id)
      fcOk = fcAllOk && againRow !== undefined && againRow.forecastCount === mineFc
      fcDetail = `样本 report_id=${positive.id} func=${positive.forecastCount} db=${mineFc} 复核=${againRow?.forecastCount ?? '-'}`
    }
  }
  check('C3 forecastCount 非负整数, 正样本与 reports_forecast 直查一致', fcOk, fcDetail)
}

// ===== D. 任务聚合 =====
{
  const c1Rows = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM tasks`
  const p1 = await getPipelineTasks()
  const c2Rows = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM tasks`

  // summary 对照: 24h 窗口随 NOW() 滑动 + 任务状态会流转 → 不等时整轮重算, 3 轮内一致即 PASS
  let summaryOk = false
  let parts = ''
  for (let round = 1; round <= 3 && !summaryOk; round++) {
    const pv = await getPipelineTasks()
    const rows = await prisma.$queryRaw<Array<{ status: string; n: bigint }>>`
      SELECT status, COUNT(*) AS n FROM tasks WHERE created_at >= NOW() - INTERVAL 24 HOUR GROUP BY status
    `
    const mine = new Map<string, number>(rows.map((r) => [r.status, num(r.n)]))
    const statuses = new Set<string>([...pv.summary.map((s) => s.status), ...mine.keys()])
    const diffs: string[] = []
    const shown: string[] = []
    for (const st of statuses) {
      const fnCount = pv.summary.find((s) => s.status === st)?.count ?? 0
      const m = mine.get(st) ?? 0
      shown.push(`${st}:${fnCount}/${m}`)
      if (fnCount !== m) diffs.push(`${st}: func=${fnCount} mine=${m}`)
    }
    parts = `第${round}轮 ${shown.join(' ')}`
    summaryOk = diffs.length === 0
  }
  check('D1 summary 各 status 计数与近24h直查一致 (NOW() 窗口, 竞态整轮重算)', summaryOk, parts.slice(0, 200))

  const lo = Math.min(20, num(c1Rows[0]?.n))
  const hi = Math.min(20, num(c2Rows[0]?.n))
  const recent = p1.recent
  let descOk = true
  for (let i = 1; i < recent.length; i++) {
    if (recent[i].createdAt > recent[i - 1].createdAt) {
      descOk = false
      break
    }
  }
  const errLenOk = recent.every((r) => r.error === null || r.error.length <= 200)
  // error 截断正确性: 抽第 1 条有错误的行, 直查原始 error 对照前 200 字符
  const errRow = recent.find((r) => r.error !== null)
  let errPrefixOk = true
  let errDetail = '无含错误行, 截断对照跳过'
  if (errRow !== undefined) {
    const raw = await prisma.task.findFirst({ where: { id: errRow.id }, select: { error: true } })
    const rawErr = raw?.error ?? null
    errPrefixOk = rawErr !== null && errRow.error === rawErr.slice(0, 200)
    errDetail = `id=${errRow.id} 截后=${errRow.error?.length ?? 0} 原=${rawErr?.length ?? 0}`
  }
  check(
    'D2 recent=min(20,全表) 且 createdAt 非增 且 error 截断≤200字符 (含前缀对照)',
    recent.length >= lo && recent.length <= hi && descOk && errLenOk && errPrefixOk,
    `len=${recent.length} 全表夹逼=${lo}~${hi} 首=${recent[0]?.createdAt ?? '-'} 末=${recent[recent.length - 1]?.createdAt ?? '-'} ${errDetail}`,
  )
}

// ===== E. HTTP 门禁 (dev server 未运行 → SKIP, 不计入失败) =====
{
  const base = 'http://localhost:3000'
  let up = false
  try {
    await fetch(`${base}/api/admin/reports/stats`, { signal: AbortSignal.timeout(3000) })
    up = true
  } catch {
    up = false
  }
  if (!up) {
    console.log('SKIP  E1/E2 (localhost:3000 无 dev server)')
  } else {
    const apiRes = await fetch(`${base}/api/admin/reports/stats`, { signal: AbortSignal.timeout(30000) })
    check('E1 GET /api/admin/reports/stats 未登录 401', apiRes.status === 401, `status=${apiRes.status}`)

    // redirect: 'follow' (undici 对 manual 会给 status=0 的 opaque 响应, 拿不到 3xx 头);
    // redirected=true 即发生过 3xx, 落地路径必须 /sign-in
    const pageRes = await fetch(`${base}/admin/reports`, { signal: AbortSignal.timeout(30000) })
    const finalPath = new URL(pageRes.url).pathname
    check(
      'E2 GET /admin/reports 未登录 3xx 重定向落地 sign-in',
      pageRes.redirected && finalPath === '/sign-in',
      `status=${pageRes.status} redirected=${pageRes.redirected} url=${pageRes.url}`,
    )
  }
}

// ===== F. 只读自检 =====
{
  // F1: 本脚本全文无四类写关键字; 关键字在正则里分段拼接避免自匹配, created_at 等由 \b 词边界排除
  const src = readFileSync(new URL(import.meta.url), 'utf8')
  const writeKw = new RegExp(['\\b(INS', 'ERT|UPD', 'ATE|DEL', 'ETE|CRE', 'ATE)\\b'].join(''), 'i')
  check('F1 源码自检: 全文无四类写关键字', !writeKw.test(src))

  // F2: prisma 调用面白名单 — 白名单外 (含 $executeRaw 等) 一律 FAIL
  const used = new Set<string>()
  for (const m of src.matchAll(/prisma\.([\w$]+)(?:\.([\w$]+))?(?=[(<`])/g)) {
    used.add(m[2] === undefined ? (m[1] ?? '') : `${m[1]}.${m[2]}`)
  }
  const allowed = new Set([
    'report.findMany',
    'report.findFirst',
    'report.count',
    'stock.findMany',
    'stock.findFirst',
    'stock.count',
    'reportForecast.findMany',
    'reportForecast.findFirst',
    'reportForecast.count',
    'task.findMany',
    'task.findFirst',
    'task.count',
    '$queryRaw',
    '$disconnect',
  ])
  const offenders = [...used].filter((u) => !allowed.has(u))
  check('F2 prisma 调用面全部在只读白名单内', offenders.length === 0, `调用面=${[...used].sort().join(', ') || '空'} 越界=${offenders.join(', ') || '无'}`)
}

console.log('\n==== 汇总 ====')
const failed = results.filter((r) => !r.ok)
console.log(`${results.length - failed.length}/${results.length} 项通过`)
if (failed.length > 0) {
  console.log('未通过:', failed.map((f) => f.label).join(' | '))
  process.exitCode = 1
}
await prisma.$disconnect()
process.exit(process.exitCode ?? 0)
