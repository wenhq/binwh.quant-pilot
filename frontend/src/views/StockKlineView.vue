<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import { AutoComplete, Card, Select, Segmented, Space, Spin, Statistic, Tag, message } from 'ant-design-vue'
import { SearchOutlined } from '@ant-design/icons-vue'
import KlineChart from '../components/KlineChart.vue'
import { searchStocks, getStockKlines } from '../api/stock'
import type { StockHit, KlinePeriod, AdjustMode, StockKlineParams } from '../api/stock'
import type { Kline } from '../types/market'

const PERIOD_OPTIONS: { label: string; value: KlinePeriod }[] = [
  { label: '日线', value: 'daily' },
  { label: '周线', value: 'weekly' },
  { label: '月线', value: 'monthly' },
]

const ADJUST_OPTIONS: { label: string; value: AdjustMode }[] = [
  { label: '前复权', value: 'forward' },
  { label: '后复权', value: 'backward' },
  { label: '不复权', value: 'none' },
]

/** 窗口选项: 有名称的档位换算成根数(limit), "全部历史"由后端取全量 */
const WINDOW_OPTIONS = [
  { label: '近一年', value: 250 },
  { label: '近五年', value: 1250 },
  { label: '全部历史', value: 0 },
]

const code = ref('')
const options = ref<{ value: string; label: string }[]>([])
const searching = ref(false)
const loading = ref(false)
const klines = ref<Kline[]>([])
const meta = ref<{ code: string; name: string | null; market: string | null; period: KlinePeriod; adjust_mode: AdjustMode } | null>(null)
const period = ref<KlinePeriod>('daily')
const adjustMode = ref<AdjustMode>('forward')
const windowBars = ref(250)

let searchSeq = 0
let searchTimer: number | undefined

async function doSearch(q: string) {
  const seq = ++searchSeq
  const trimmed = q.trim()
  if (!trimmed) {
    options.value = []
    return
  }
  searching.value = true
  try {
    const resp = await searchStocks(trimmed, 20)
    if (seq !== searchSeq) return // 丢弃过期响应
    options.value = (resp?.stocks || []).map((s: StockHit) => ({
      value: s.code,
      label: s.name ? `${s.code}  ${s.name}` : s.code,
    }))
  } catch (e: any) {
    if (seq === searchSeq) message.error(e?.response?.data?.detail || '代码搜索失败')
  } finally {
    if (seq === searchSeq) searching.value = false
  }
}

function onSearchInput(q: string) {
  window.clearTimeout(searchTimer)
  searchTimer = window.setTimeout(() => doSearch(q), 300)
}

function currentParams(): StockKlineParams {
  // 全部历史档位传 0(后端约定 limit<=0 为不限制)。不能省略 limit: 路由层有
  // limit=100 默认值, 省略会把"全量"意图覆盖成 100 根。
  return { period: period.value, adjust_mode: adjustMode.value, limit: windowBars.value }
}

async function load() {
  const target = code.value.trim()
  if (!/^\d{6}$/.test(target)) {
    message.warning('请输入 6 位股票代码')
    return
  }
  loading.value = true
  try {
    const resp = await getStockKlines(target, currentParams())
    klines.value = resp?.data || []
    meta.value = resp && {
      code: resp.stock_code, name: resp.name ?? null, market: resp.market ?? null,
      period: resp.period, adjust_mode: resp.adjust_mode,
    }
  } catch (e: any) {
    klines.value = []
    meta.value = null
    message.error(e?.response?.data?.detail || `加载 ${target} 行情失败`)
  } finally {
    loading.value = false
  }
}

/** 涨跌幅(首末收盘), 以及数据区间——不依赖 pre_close, 与图表同源 */
const changePct = computed(() => {
  const d = klines.value
  if (d.length < 2) return null
  const first = d[0].close, last = d[d.length - 1].close
  return first ? ((last - first) / first) * 100 : null
})

const rangeText = computed(() => {
  const d = klines.value
  if (!d.length) return ''
  return `${d[0].trade_date} ~ ${d[d.length - 1].trade_date}`
})

const latest = computed(() => {
  const d = klines.value
  return d.length ? d[d.length - 1] : null
})

watch([period, adjustMode, windowBars], () => {
  if (code.value.trim()) load()
})

onMounted(() => {
  // 不预置默认股票: 空态引导输入(避免误加载)
})
</script>

<template>
  <div class="stock-kline-view">
    <Card :bordered="false" style="margin-bottom: 16px">
      <Space wrap :size="16">
        <AutoComplete
          v-model:value="code"
          :options="options"
          :filter-option="false"
          :not-found-content="searching ? '搜索中…' : null"
          placeholder="输入 6 位股票代码，如 600519"
          style="width: 280px"
          allow-clear
          @search="onSearchInput"
          @select="(v: string) => { code = v; load() }"
          @keyup.enter="load"
        >
          <template #suffix><SearchOutlined /></template>
        </AutoComplete>

        <Segmented v-model:value="period" :options="PERIOD_OPTIONS" />
        <Segmented v-model:value="adjustMode" :options="ADJUST_OPTIONS" />
        <Segmented
          v-model:value="windowBars"
          :options="WINDOW_OPTIONS.map(o => ({ label: o.label, value: o.value }))"
        />
      </Space>
    </Card>

    <Spin :spinning="loading">
      <template v-if="meta && klines.length">
        <Card :bordered="false" style="margin-bottom: 16px">
          <Space :size="32" wrap>
            <Statistic title="代码" :value="meta.code" />
            <Statistic title="名称" :value="meta.name || '—'" />
            <Statistic title="市场" :value="meta.market || '—'" />
            <Statistic title="最新收盘" :value="latest?.close ?? 0" :precision="2" />
            <Statistic
              title="窗口涨跌幅 (%)"
              :value="changePct ?? 0"
              :precision="2"
              :value-style="changePct !== null && changePct < 0 ? { color: '#cf1322' } : { color: '#3f8600' }"
            />
            <Statistic title="数据区间" :value="rangeText" />
            <Tag color="blue">{{ meta.period === 'daily' ? '日线' : meta.period === 'weekly' ? '周线' : '月线' }}</Tag>
            <Tag color="geekblue">{{ { forward: '前复权', backward: '后复权', none: '不复权' }[meta.adjust_mode] }}</Tag>
          </Space>
        </Card>
        <KlineChart :klines="klines" :show-volume="true" />
      </template>
      <Card v-else :bordered="false">
        <div class="empty-tip">输入 6 位股票代码查看 K 线（如 600519、000001）</div>
      </Card>
    </Spin>
  </div>
</template>

<style scoped>
.stock-kline-view {
  width: 100%;
}
.empty-tip {
  padding: 48px 0;
  text-align: center;
  color: #999;
}
</style>
