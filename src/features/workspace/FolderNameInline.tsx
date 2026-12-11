// Renomear a pasta ali mesmo, no menu lateral (pelo "⋯" da pasta). Enter ou
// sair do campo salva; Esc desiste. O erro do servidor fica logo abaixo.
import { useRef, useState } from 'react'
import { Folder, Loader2 } from 'lucide-react'
import { ApiError, updateFolder } from './workspaceApi'

export function FolderNameInline({ folderId, name, onDone }: {
  folderId: string
  name: string
  onDone: (renamed: boolean) => Promise<void> | void
}) {
  const [value, setValue] = useState(name)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Esc desiste: o blur que vem logo depois (o campo sai da tela) não salva.
  const cancelled = useRef(false)

  const save = async () => {
    if (saving || cancelled.current) return
    const next = value.trim().replace(/\s+/g, ' ')
    if (!next || next === name) { await onDone(false); return }
    setSaving(true)
    setError(null)
    try {
      await updateFolder(folderId, { name: next })
      await onDone(true)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não foi possível renomear a pasta.')
      setSaving(false)
    }
  }

  return (
    <div className="px-1 py-0.5">
      <div className="flex items-center gap-2 rounded-2xl border border-brand-blue/50 bg-app-card px-2.5 py-1.5">
        {saving ? <Loader2 size={14} className="shrink-0 animate-spin text-gray-400" /> : <Folder size={14} className="shrink-0 text-primary" />}
        <input
          autoFocus
          value={value}
          maxLength={80}
          aria-label="Nome da pasta"
          onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') { cancelled.current = true; void onDone(false) }
          }}
          onBlur={() => void save()}
          className="min-w-0 flex-1 bg-transparent text-xs font-semibold text-gray-100 outline-none"
        />
      </div>
      {error && <p className="px-2 pt-0.5 text-[10px] text-risk-critical">{error}</p>}
    </div>
  )
}
