import '@opensaas/stack-ui/styles'
import './theme.css'
import type { Metadata } from 'next'
import React from 'react'

export const metadata: Metadata = {
  title: 'Quant Pilot 量化系统',
  description: '行情查询 / 技术指标 / 市场状态',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  )
}
