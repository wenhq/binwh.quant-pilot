'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { updateNicknameAction, updateUsernameAction } from '@/lib/actions/profile'
import { changePasswordAction } from '@/lib/actions/auth'

const inputClass =
  'w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary'

export function NicknameForm({ nickname }: { nickname: string | null }) {
  const [value, setValue] = useState(nickname ?? '')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [pending, startTransition] = useTransition()
  const router = useRouter()

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        startTransition(async () => {
          const r = await updateNicknameAction(value)
          setMsg(r.success ? { ok: true, text: '已保存' } : { ok: false, text: r.error ?? '保存失败' })
          if (r.success) router.refresh()
        })
      }}
    >
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="昵称"
        className={inputClass}
        maxLength={64}
      />
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {pending ? '保存中…' : '保存昵称'}
        </button>
        {msg && (
          <span className={`text-sm ${msg.ok ? 'text-green-600' : 'text-red-600'}`}>{msg.text}</span>
        )}
      </div>
    </form>
  )
}

export function UsernameForm({ username }: { username: string }) {
  const [value, setValue] = useState(username)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [pending, startTransition] = useTransition()
  const router = useRouter()

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        startTransition(async () => {
          const r = await updateUsernameAction(value)
          setMsg(
            r.success ? { ok: true, text: '已保存' } : { ok: false, text: r.error ?? '保存失败' },
          )
          if (r.success) router.refresh()
        })
      }}
    >
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="用户名"
        className={inputClass}
        maxLength={64}
      />
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={pending || !value.trim() || value.trim() === username}
          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {pending ? '保存中…' : '保存用户名'}
        </button>
        {msg && (
          <span className={`text-sm ${msg.ok ? 'text-green-600' : 'text-red-600'}`}>{msg.text}</span>
        )}
      </div>
    </form>
  )
}

export function PasswordForm() {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [pending, startTransition] = useTransition()

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (next !== confirm) {
          setMsg({ ok: false, text: '两次输入的新密码不一致' })
          return
        }
        startTransition(async () => {
          const r = await changePasswordAction(current, next)
          if (r.success) {
            setMsg({ ok: true, text: '密码已更新' })
            setCurrent('')
            setNext('')
            setConfirm('')
          } else {
            setMsg({ ok: false, text: r.error ?? '密码修改失败' })
          }
        })
      }}
    >
      <input
        type="password"
        value={current}
        onChange={(e) => setCurrent(e.target.value)}
        placeholder="当前密码"
        autoComplete="current-password"
        className={inputClass}
      />
      <input
        type="password"
        value={next}
        onChange={(e) => setNext(e.target.value)}
        placeholder="新密码 (至少 8 位)"
        autoComplete="new-password"
        minLength={8}
        className={inputClass}
      />
      <input
        type="password"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        placeholder="确认新密码"
        autoComplete="new-password"
        minLength={8}
        className={inputClass}
      />
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {pending ? '提交中…' : '修改密码'}
        </button>
        {msg && (
          <span className={`text-sm ${msg.ok ? 'text-green-600' : 'text-red-600'}`}>{msg.text}</span>
        )}
      </div>
    </form>
  )
}
