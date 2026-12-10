// Campo de "nova dashboard" dentro da pasta, no menu lateral: digita o nome,
// Enter cria e abre. Esc (ou sair do campo vazio) desiste; sair do campo com
// nome cria, como o nome da guia nova (ver DashboardBuilder).
import { useRef, useState } from 'react'
import { Loader2, Plus } from 'lucide-react'
import { ApiError, createDashboard } from './workspaceApi'

export function NewDashboardInline({ folderId, onDone }: {
  folderId: string
  // `created` null = desistiu.
  onDone: (created: { id: string; name: string } | null) => void
}) {
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cancelled = useRef(false)
  const input = useRef<HTMLInputElement>(null)

  const submit = async () => {
    if (saving) return
    const name = value.trim().replace(/\s+/g, ' ')
    if (cancelled.current || !name) { onDone(null); return }
    setSaving(true)
    setError(null)
    try {
      onDone(await createDashboard(folderId, name))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não foi possível criar a dashboard.')
      setSaving(false)
      // Volta ao campo: dá para corrigir o nome ou desistir com Esc.
      requestAnimationFrame(() => input.current?.focus())
    }
  }

  return (
    <div className="px-1 py-0.5">
      <div className="flex items-center gap-1.5 rounded-xl border border-brand-blue/50 bg-app-card px-2 py-1">
        {saving ? <Loader2 size={12} className="shrink-0 animate-spin text-gray-400" /> : <Plus size={12} className="shrink-0 text-brand-blue" />}
        <input
          ref={input}
          autoFocus
          value={value}
          maxLength={80}
          disabled={saving}
          aria-label="Nome da nova dashboard"
          placeholder="Nome da dashboard"
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') { cancelled.current = true; e.currentTarget.blur() }
          }}
          onBlur={() => void submit()}
          className="min-w-0 flex-1 bg-transparent text-[11px] font-medium text-gray-100 outline-none placeholder:text-gray-500"
        />
      </div>
      {error && <p className="px-2 pt-0.5 text-[10px] text-risk-critical">{error}</p>}
    </div>
  )
}
