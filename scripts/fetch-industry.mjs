// 从东方财富行情接口抓取全市场 A 股行业分类 (f100)，落盘 data/industry-map.json。
// 可重复执行: node scripts/fetch-industry.mjs
// 数据源为公开行情聚合接口，字段 f100 = 所属行业。本脚本只读，无副作用。
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const FIELD_CODE = 'f12'
const FIELD_NAME = 'f14'
const FIELD_INDUSTRY = 'f100'
// 沪深 A 股 (主板+创业板) + 北交所
const FS_LIST = ['m:1+t:2,m:0+t:6', 'm:0+t:81,m:1+t:81']
const UA = 'Mozilla/5.0 (quant-pilot-next industry-fetch)'
const PAGE_SIZE = 100 // 东财 clist 单页上限为 100

async function fetchPage(fs, pn) {
  const url = new URL('https://push2.eastmoney.com/api/qt/clist/get')
  url.searchParams.set('pn', String(pn))
  url.searchParams.set('pz', String(PAGE_SIZE))
  url.searchParams.set('po', '1')
  url.searchParams.set('np', '1')
  url.searchParams.set('fltt', '2')
  url.searchParams.set('invt', '2')
  url.searchParams.set('fid', FIELD_CODE)
  url.searchParams.set('fs', fs)
  url.searchParams.set('fields', `${FIELD_CODE},${FIELD_NAME},${FIELD_INDUSTRY}`)
  const res = await fetch(url, { headers: { 'User-Agent': UA } })
  if (!res.ok) throw new Error(`HTTP ${res.status} for fs=${fs}`)
  const json = await res.json()
  const data = json?.data ?? {}
  return { total: data.total ?? 0, diff: data.diff ?? [] }
}

async function fetchFs(fs) {
  const stocks = new Map()
  let total = 0
  let pn = 1
  for (;;) {
    const { total: t, diff } = await fetchPage(fs, pn)
    if (diff.length === 0) break
    total = t
    for (const row of diff) {
      const code = String(row[FIELD_CODE] ?? '').trim()
      if (!code) continue
      stocks.set(code, { name: row[FIELD_NAME] ?? null, industry: row[FIELD_INDUSTRY] ?? null })
    }
    if (stocks.size >= total || diff.length < PAGE_SIZE) break
    pn += 1
  }
  return { stocks, count: stocks.size }
}

async function main() {
  const stocks = new Map()
  const summary = []
  for (const fs of FS_LIST) {
    try {
      const r = await fetchFs(fs)
      summary.push(`${fs}: ${r.count}`)
      for (const [code, v] of r.stocks) stocks.set(code, v)
    } catch (e) {
      summary.push(`${fs}: FAIL ${e.message}`)
    }
  }
  const out = resolve(dirname(fileURLToPath(import.meta.url)), '../data/industry-map.json')
  mkdirSync(dirname(out), { recursive: true })
  const payload = {
    source: 'eastmoney push2.eastmoney.com clist f100',
    fetchedAt: new Date().toISOString(),
    count: stocks.size,
    stocks: [...stocks.entries()]
      .map(([code, v]) => ({ code, name: v.name, industry: v.industry }))
      .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)),
  }
  writeFileSync(out, JSON.stringify(payload, null, 2))
  console.log('summary:', summary.join(' | '))
  console.log('written:', out, payload.count)
}
main().catch((e) => { console.error(e); process.exit(1) })