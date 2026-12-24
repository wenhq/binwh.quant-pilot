import { redirect } from 'next/navigation'

/** 「技术指标」已并入 /stock (K线+技术指标合一), 旧链接直接跳转。 */
export default function IndicatorsPage() {
  redirect('/stock')
}