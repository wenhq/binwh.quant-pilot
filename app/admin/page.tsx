import { redirect } from 'next/navigation'

/** /admin 默认承载页 → 证券管理 (opensaas AdminUI 仍在 /admin/<list> 可达) */
export default function AdminIndexPage() {
  redirect('/admin/securities')
}