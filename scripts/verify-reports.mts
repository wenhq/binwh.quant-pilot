// 研报消费层回归 (S1 评级归一化 + S2 一致预期聚合 + S3 观点时间线):
// A. 归一化引擎精选用例 (来自计划 Problem Frame 的真实形态)
// B. DB 真实全量: SELECT DISTINCT rating 过一遍引擎, 断言可映射占比
// C. 聚合引擎纯函数: 窗口过滤/目标价统计/评级分布/分年预测
// D. 真实数据: 600546 一致预期合理性 + 时间线 (title/source_url/offset 翻页)
// E. HTTP: 两条新路由 401 (dev server 未运行则 skip)
// 运行方式 (lib/reports 带 server-only, 须挂 hook; 必须在项目根):
//   pnpm exec tsx --import ./scripts/tsx-server-only-hook.mts scripts/verify-reports.mts
import 'dotenv/config'
import { prisma } from '../lib/prisma.ts'
import { normalizeRating } from '../lib/rating.ts'
import { aggregateConsensus, type ConsensusReportMeta, type ConsensusForecastRow } from '../lib/consensus.ts'
import { getReportTimeline } from '../lib/reports.ts'

const results: { label: string; ok: boolean }[] = []
function check(label: string, ok: boolean, detail = ''): void {
  results.push({ label, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
}

// ===== A. 归一化引擎精选用例 =====
{
  const cases: { raw: string | null; expect: { tier?: string; confidence?: string | null; short?: string | null; long?: string | null; a?: string | null; h?: string | null } }[] = [
    { raw: '买入', expect: { tier: 'buy' } },
    { raw: '买入-A', expect: { tier: 'buy', confidence: 'A' } },
    { raw: '优势-1', expect: { tier: 'outperform', confidence: '1' } },
    { raw: '强烈推荐', expect: { tier: 'buy' } },
    { raw: '谨慎推荐', expect: { tier: 'outperform' } },
    { raw: '跑赢行业', expect: { tier: 'outperform' } },
    { raw: '优于大市', expect: { tier: 'outperform' } },
    { raw: '增持', expect: { tier: 'outperform' } },
    { raw: '中性', expect: { tier: 'neutral' } },
    { raw: '持有', expect: { tier: 'neutral' } },
    { raw: '回避', expect: { tier: 'underperform' } },
    { raw: '减持', expect: { tier: 'underperform' } },
    { raw: '卖出', expect: { tier: 'sell' } },
    { raw: '買進', expect: { tier: 'buy' } },
    { raw: '    推荐\n  ', expect: { tier: 'outperform' } },
    { raw: '评级：买入', expect: { tier: 'buy' } },
    { raw: '短期-推荐，长期-A', expect: { tier: 'outperform', short: 'outperform' } },
    { raw: 'A股买入，H股持有', expect: { tier: 'buy', a: 'buy', h: 'neutral' } },
    { raw: 'H股优于大市，A股同步大市', expect: { tier: 'neutral', a: 'neutral', h: 'outperform' } },
    { raw: '浦发银行：强烈推荐；工商银行：审慎推荐', expect: { tier: 'unrated' } },
    { raw: '', expect: { tier: 'unrated' } },
    { raw: 'A', expect: { tier: 'unrated' } },
    { raw: null, expect: { tier: 'unrated' } },
  ]
  let pass = 0
  const fails: string[] = []
  for (const c of cases) {
    const n = normalizeRating(c.raw)
    const ok =
      (c.expect.tier === undefined || n.tier === c.expect.tier) &&
      (c.expect.confidence === undefined || n.confidence === c.expect.confidence) &&
      (c.expect.short === undefined || n.shortTier === c.expect.short) &&
      (c.expect.long === undefined || n.longTier === c.expect.long) &&
      (c.expect.a === undefined || n.tierA === c.expect.a) &&
      (c.expect.h === undefined || n.tierH === c.expect.h)
    if (ok) pass++
    else fails.push(`${JSON.stringify(c.raw)} → tier=${n.tier} conf=${n.confidence} s=${n.shortTier} l=${n.longTier} a=${n.tierA} h=${n.tierH}`)
  }
  check(`A1 归一化 ${pass}/${cases.length} 用例`, pass === cases.length, fails.join(' ; ').slice(0, 200))
}

// ===== B. DB 真实全量过引擎 =====
{
  const distinct = await prisma.report.findMany({
    where: { rating: { not: null } },
    distinct: ['rating'],
    select: { rating: true },
  })
  let mapped = 0
  const unratedSamples: string[] = []
  const tierCounts = new Map<string, number>()
  for (const r of distinct) {
    const n = normalizeRating(r.rating)
    tierCounts.set(n.tier, (tierCounts.get(n.tier) ?? 0) + 1)
    if (n.tier !== 'unrated') mapped++
    else if (unratedSamples.length < 8) unratedSamples.push(JSON.stringify(r.rating).slice(0, 40))
  }
  const share = mapped / distinct.length
  console.log(`  [诊断] ${distinct.length} 种评级 → 分布:`, [...tierCounts.entries()].map(([t, c]) => `${t}:${c}`).join(' '))
  console.log('  [诊断] 未评级样本:', unratedSamples.join(' | '))
  check(`B1 全库 ${distinct.length} 种评级可映射占比≥50%`, share >= 0.5, `mapped=${mapped} share=${(share * 100).toFixed(1)}%`)
}

// ===== C. 聚合引擎纯函数 =====
{
  const now = new Date('2026-01-10T00:00:00Z')
  const metas: ConsensusReportMeta[] = [
    { reportId: 1, publishDate: '2025-11-01', broker: '甲证券', targetPrice: 10, tier: 'buy' },
    { reportId: 2, publishDate: '2025-12-01', broker: '乙证券', targetPrice: 12, tier: 'buy' },
    { reportId: 3, publishDate: '2025-12-15', broker: '甲证券', targetPrice: 14, tier: 'neutral' },
    { reportId: 4, publishDate: '2024-06-01', broker: '丙证券', targetPrice: 99, tier: 'sell' }, // 窗口外
  ]
  const forecasts: ConsensusForecastRow[] = [
    { reportId: 1, year: 2025, eps: 1.0, netProfit: 10, revenue: 100 },
    { reportId: 2, year: 2025, eps: 2.0, netProfit: 20, revenue: null },
    { reportId: 2, year: 2026, eps: 3.0, netProfit: null, revenue: null },
    { reportId: 4, year: 2025, eps: 9.9, netProfit: 99, revenue: 999 }, // 应被排除
  ]
  const r = aggregateConsensus(metas, forecasts, 180, now)
  check('C1 窗口过滤: 3/4 报告进入', r.reportCount === 3 && r.brokerCount === 2)
  check(
    'C2 目标价统计: count=3 median=12 mean=12 min=10 max=14',
    r.targetPrice !== null && r.targetPrice.count === 3 && r.targetPrice.median === 12 && r.targetPrice.mean === 12 && r.targetPrice.min === 10 && r.targetPrice.max === 14,
    r.targetPrice ? `median=${r.targetPrice.median}` : 'null',
  )
  check(
    'C3 评级分布: buy 2 (share 0.67) + neutral 1',
    r.ratingDistribution.length === 2 && r.ratingDistribution[0].tier === 'buy' && r.ratingDistribution[0].count === 2 && r.ratingDistribution[1].tier === 'neutral',
    r.ratingDistribution.map((d) => `${d.tier}:${d.count}/${d.share}`).join(' '),
  )
  const y25 = r.forecasts.find((f) => f.year === 2025)
  const y26 = r.forecasts.find((f) => f.year === 2026)
  check(
    'C4 分年预测: 2025 eps median=1.5 (排除窗口外 9.9)',
    y25 !== undefined && y25.eps !== null && y25.eps.count === 2 && y25.eps.median === 1.5 && y25.reportCount === 2,
  )
  check('C5 分年预测: 2026 eps=3.0 单条', y26 !== undefined && y26.eps !== null && y26.eps.median === 3 && y26.netProfit === null)
  const all = aggregateConsensus(metas, forecasts, 0, now)
  check('C6 window=0 全量: 4 报告 target median=13', all.reportCount === 4 && all.targetPrice !== null && all.targetPrice.median === 13)
}

// ===== D. 真实数据: 600546 =====
{
  const { aggregateConsensus: agg } = await import('../lib/consensus.ts')
  const { normalizeRating: norm } = await import('../lib/rating.ts')
  const ptpMod = await import('../lib/valuation.ts')
  const rows = await prisma.report.findMany({
    where: { stockCode: '600546', analyzed: 1, publishDate: { not: null } },
    orderBy: { publishDate: 'asc' },
    select: { id: true, publishDate: true, broker: true, rating: true, targetPrice: true },
  })
  const metas: ConsensusReportMeta[] = rows.flatMap((r) =>
    r.publishDate === null
      ? []
      : [{
          reportId: Number(r.id),
          publishDate: r.publishDate.toISOString().slice(0, 10),
          broker: r.broker,
          targetPrice: ptpMod.parseTargetPrice(r.targetPrice),
          tier: norm(r.rating).tier,
        }],
  )
  const fcRaw = await prisma.reportForecast.findMany({
    where: { reportId: { in: metas.map((m) => m.reportId) } },
    select: { reportId: true, year: true, eps: true, netProfit: true, revenue: true },
  })
  const forecasts: ConsensusForecastRow[] = fcRaw.map((f) => ({
    reportId: Number(f.reportId),
    year: f.year,
    eps: f.eps === null ? null : Number(f.eps),
    netProfit: f.netProfit === null ? null : Number(f.netProfit),
    revenue: f.revenue === null ? null : Number(f.revenue),
  }))
  const r = agg(metas, forecasts, 180)
  console.log(`  [诊断] 600546 近180天: reports=${r.reportCount} brokers=${r.brokerCount} rated=${r.ratedCount} target=${r.targetPrice?.median ?? '-'} 分布=${r.ratingDistribution.map((d) => `${d.tier}:${d.count}`).join(' ')}`)
  check('D1 600546 近180天有报告且全部有限', r.reportCount > 0 && Number.isFinite(r.reportCount))
  const full = agg(metas, forecasts, 0)
  check('D2 全窗口覆盖: 年份≥3 且总数≥50', full.forecasts.length >= 3 && full.reportCount >= 50, `years=${full.forecasts.length} reports=${full.reportCount}`)

  // S3 时间线: 分页 + 新字段 (title/source_url 供个股页跳原文)
  const tl = await getReportTimeline('600546', { limit: 5 })
  check('D3 timeline: total≥5 且每页 5 条', tl.total >= 5 && tl.entries.length === 5, `total=${tl.total}`)
  const dates = tl.entries.map((e) => e.publish_date)
  check('D4 timeline 发布日期降序', dates.every((d, i) => i === 0 || dates[i - 1] >= d))
  check(
    'D5 title/source_url 已带出 (source_url 至少一条非空)',
    tl.entries.some((e) => (e.source_url ?? '') !== ''),
    `first=${tl.entries[0]?.source_url?.slice(0, 60) ?? '-'}`,
  )
  const tl2 = await getReportTimeline('600546', { limit: 5, offset: 5 })
  check(
    'D6 offset 翻页: 第 2 页与第 1 页无重叠',
    tl2.entries.length === 5 && tl2.entries.every((e) => !tl.entries.some((p) => p.report_id === e.report_id)),
    `first2=${tl2.entries[0]?.publish_date ?? '-'}`,
  )
}

// ===== E. HTTP (可选) =====
{
  try {
    const base = 'http://localhost:3000/api/market/reports/600546'
    const [c, t] = await Promise.all([
      fetch(`${base}/consensus?window=90`, { signal: AbortSignal.timeout(4000) }),
      fetch(`${base}/timeline?limit=5`, { signal: AbortSignal.timeout(4000) }),
    ])
    check('E1 consensus/timeline 路由未登录 401', c.status === 401 && t.status === 401, `status=${c.status}/${t.status}`)
  } catch {
    console.log('SKIP  E1 (dev 服务器未运行)')
  }
}

console.log('\n==== 汇总 ====')
const failed = results.filter((r) => !r.ok)
console.log(`${results.length - failed.length}/${results.length} 项通过`)
if (failed.length > 0) {
  console.log('未通过:', failed.map((f) => f.label).join(' | '))
  process.exitCode = 1
}
await prisma.$disconnect()
