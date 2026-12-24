/**
 * 券商评级归一化 — 纯函数, 无 DB/无状态 (消费层计划 S1)。
 *
 * 库内现状: reports.rating 有 303 种原始字符串 (券商体系差异/信心后缀/短长期拆分/
 * A-H 双评级/繁体/空白噪声/自由文本多股评级)。本模块把它们映射到 5 档标准档位,
 * 并抽出三类派生维度; 原值永不覆盖 (归一化结果只在内存/出口对象上)。
 *
 * 设计决策: 规则引擎而非映射表 —— 303 个字符串内存归一化 O(1), 免与 report-crawler
 * 新增字符串做字典同步; 不可解析/多股自由文本一律 'unrated', 不强行猜测。
 */

export type RatingTier = 'buy' | 'outperform' | 'neutral' | 'underperform' | 'sell' | 'unrated'

export interface NormalizedRating {
  /** 主档位; 短长期拆分时取更乐观侧 (研报主基调), A/H 双评级取 A 股档 */
  tier: RatingTier
  /** 信心分级后缀 (-A/-B/-1/-2 等) 的字母数字, 无则 null */
  confidence: string | null
  shortTier: RatingTier | null
  longTier: RatingTier | null
  tierA: RatingTier | null
  tierH: RatingTier | null
}

const UNRATED: NormalizedRating = {
  tier: 'unrated',
  confidence: null,
  shortTier: null,
  longTier: null,
  tierA: null,
  tierH: null,
}

/** 关键词→档位; 匹配顺序即优先级 (强烈推荐须先于推荐, 买入须先于增持类) */
const TIER_KEYWORDS: ReadonlyArray<readonly [RatingTier, readonly string[]]> = [
  ['buy', ['强烈推荐', '推荐买入', '买入', '买进', '强买', '强推', '最优', 'buy']],
  [
    'outperform',
    ['谨慎推荐', '审慎推荐', '优于大市', '跑赢行业', '跑赢大盘', '跑赢', '增持', '推荐', '优势', 'outperform', 'overweight', 'accumulate'],
  ],
  ['neutral', ['同步大市', '与大盘同步', '中性', '持有', '观望', '关注', '跟踪', '区间操作', 'neutral', 'hold']],
  ['underperform', ['落后大市', '减持', '回避', '规避', 'underweight']],
  ['sell', ['强烈卖出', '卖出', '售出', '賣出', 'sell']],
]

/** 繁体常用字归一 (小而够用: 庫内繁体样本为買進/增持等) */
const TRAD_MAP: ReadonlyArray<readonly [string, string]> = [
  ['買', '买'],
  ['賣', '卖'],
  ['進', '进'],
  ['長', '长'],
  ['級', '级'],
]

/** 信心后缀: 优势-1 / 买入-A / 增持·B / 买入--2 等 */
const CONFIDENCE_RE = /[-－—–·.]\s*([AB12])\s*$/
const COLON_RE = /[:：]/g

function clean(raw: string): string {
  let s = raw.trim()
  for (const [t, simp] of TRAD_MAP) s = s.split(t).join(simp)
  return s.replace(/\s+/g, '')
}

/** 单段文本 (已清洗、无分隔结构) → 档位; 不含信心提取 */
function matchTier(segment: string): RatingTier | null {
  if (segment.length === 0 || segment.length > 20) return null
  for (const [tier, keywords] of TIER_KEYWORDS) {
    for (const kw of keywords) {
      if (segment.toLowerCase().includes(kw.toLowerCase())) return tier
    }
  }
  return null
}

/** 拆出信心后缀后匹配档位 */
function tierWithConfidence(segment: string): { tier: RatingTier | null; confidence: string | null } {
  const m = segment.match(CONFIDENCE_RE)
  if (m) {
    const stripped = segment.slice(0, segment.length - m[0].length)
    return { tier: matchTier(stripped), confidence: m[1] }
  }
  return { tier: matchTier(segment), confidence: null }
}

const TIER_ORDER: Record<RatingTier, number> = {
  buy: 4,
  outperform: 3,
  neutral: 2,
  underperform: 1,
  sell: 0,
  unrated: -1,
}

/** 短长期双档取主基调: 更乐观的一侧 */
function optimistic(a: RatingTier | null, b: RatingTier | null): RatingTier | null {
  if (a === null) return b
  if (b === null) return a
  return TIER_ORDER[a] >= TIER_ORDER[b] ? a : b
}

/** "短期-推荐，长期-A" → [短期段, 长期段] */
function splitShortLong(s: string): [string, string] | null {
  const shortIdx = s.indexOf('短期')
  const longIdx = s.search(/长期|中长期/)
  if (shortIdx === -1 || longIdx === -1) return null
  const [first, second] = shortIdx < longIdx ? [s.slice(shortIdx, longIdx), s.slice(longIdx)] : [s.slice(longIdx, shortIdx), s.slice(shortIdx)]
  const stripHead = (seg: string): string => seg.replace(/^(短期|中长期|长期)[-－—–:：、\s]*/, '').replace(/[-－—–,，;；、\s]+$/, '')
  return [stripHead(first), stripHead(second)]
}

/** "A股买入，H股持有" → [A股段, H股段] (顺序不限) */
function splitAH(s: string): [string, string] | null {
  const aIdx = s.search(/A[股]?[:：]/)
  const hIdx = s.search(/H[股]?[:：]/)
  // 常见无冒号变体: "A股买入，H股持有"
  const aIdx2 = aIdx === -1 ? s.indexOf('A股') : aIdx
  const hIdx2 = hIdx === -1 ? s.indexOf('H股') : hIdx
  if (aIdx2 === -1 || hIdx2 === -1) return null
  const [aSeg, hSeg] =
    aIdx2 < hIdx2 ? [s.slice(aIdx2, hIdx2), s.slice(hIdx2)] : [s.slice(aIdx2), s.slice(hIdx2, aIdx2)]
  const stripHead = (seg: string): string => seg.replace(/^A[股]?[:：]?/, '').replace(/^H[股]?[:：]?/, '').replace(/^[-－—–,，;；、\s]+/, '').replace(/[-－—–,，;；、\s]+$/, '')
  return [stripHead(aSeg), stripHead(hSeg)]
}

/**
 * 归一化入口。处理顺序: 清洗(繁体/空白) → 多股自由文本判定(≥2个冒号→unrated)
 * → 短长期拆分 → A/H 拆分 → 信心后缀 → 关键词匹配。
 */
export function normalizeRating(raw: string | null | undefined): NormalizedRating {
  if (raw === null || raw === undefined) return UNRATED
  const s = clean(raw)
  if (s.length === 0) return UNRATED

  // 自由文本多股评级 ("浦发银行：强烈推荐；工商银行：审慎推荐") — 不猜
  const colonCount = (s.match(COLON_RE) ?? []).length
  if (colonCount >= 2) return UNRATED

  // "评级：买入" 之类单冒号前缀 → 去前缀
  const body = s.replace(/^评级[:：]/, '')

  const result: NormalizedRating = { ...UNRATED }

  // 短期/长期拆分
  const sl = splitShortLong(body)
  if (sl) {
    const short = tierWithConfidence(sl[0])
    const long = tierWithConfidence(sl[1])
    result.shortTier = short.tier ?? 'unrated'
    result.longTier = long.tier ?? 'unrated'
    result.confidence = short.confidence ?? long.confidence
    result.tier = optimistic(short.tier, long.tier) ?? 'unrated'
    if (result.tier !== 'unrated') return result
  }

  // A/H 双评级拆分 (主档取 A 股)
  const ah = splitAH(body)
  if (ah) {
    const a = tierWithConfidence(ah[0])
    const h = tierWithConfidence(ah[1])
    result.tierA = a.tier ?? 'unrated'
    result.tierH = h.tier ?? 'unrated'
    result.confidence = a.confidence ?? h.confidence
    result.tier = a.tier ?? h.tier ?? 'unrated'
    if (result.tier !== 'unrated') return result
  }

  // 普通单段 (含信心后缀)
  const single = tierWithConfidence(body)
  result.tier = single.tier ?? 'unrated'
  result.confidence = single.confidence
  return result
}

export const RATING_TIER_LABELS: Record<RatingTier, string> = {
  buy: '强烈看多',
  outperform: '看多',
  neutral: '中性',
  underperform: '看空',
  sell: '卖出',
  unrated: '未评级',
}
