'use client'

import { useEffect, useRef, useState } from 'react'
import { apiGet, errText } from '@/lib/api-client'

export interface StockOption {
  code: string
  name: string | null
  market: string | null
}

/** 股票代码搜索框 (数字前缀, 与旧后端 /stocks/search 一致), 点击选中回调。 */
export function StockSearch({
  onSelect,
  placeholder = '输入股票代码 (如 000001)',
}: {
  onSelect: (s: StockOption) => void
  placeholder?: string
}) {
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState<StockOption[]>([])
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const boxRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setOptions([])
      setOpen(false)
      return
    }
    const timer = setTimeout(() => {
      apiGet<StockOption[]>(`/api/market/stocks/search?q=${encodeURIComponent(q)}`)
        .then((rows) => {
          setOptions(rows)
          setOpen(true)
          setError(null)
        })
        .catch((e) => {
          setOptions([])
          setOpen(false)
          setError(errText(e))
        })
    }, 250)
    return () => clearTimeout(timer)
  }, [query])

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [])

  return (
    <div ref={boxRef} className="relative w-72">
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => options.length > 0 && setOpen(true)}
        placeholder={placeholder}
        className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
      />
      {open && options.length > 0 && (
        <ul className="absolute z-10 mt-1 max-h-72 w-full overflow-auto rounded-md border border-border bg-card shadow-md">
          {options.map((o) => (
            <li key={o.code}>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
                onClick={() => {
                  onSelect(o)
                  setOpen(false)
                }}
              >
                <span className="font-mono">{o.code}</span>
                <span className="text-foreground">{o.name ?? '-'}</span>
                <span className="ml-auto text-xs text-muted-foreground">{o.market ?? ''}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="mt-1 text-xs text-red-500">{error}</p>}
    </div>
  )
}
