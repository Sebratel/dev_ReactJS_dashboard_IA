// Uma dashboard no menu lateral. Quem gerencia a pasta tem o "⋯" (aparece ao
// passar o mouse ou com o foco): renomear aqui mesmo, mover para outra pasta,
// duplicar e remover. As três últimas sobem para o Sidebar, que tem os
// diálogos e sabe para onde navegar depois.
import { useState } from 'react'
import { NavLink } from 'react-router-dom'
import { Copy, FolderInput, LayoutGrid, Loader2, Pencil, Trash2 } from 'lucide-react'
import { ActionMenu } from '@/components/ui/ActionMenu'
import { cn } from '@/utils/cn'
import { ApiError, updateDashboard } from './workspaceApi'
import type { WorkspaceTreeDashboard } from './types'

export function SidebarDashboardItem({ folderId, dashboard, path, active, canManage, onRenamed, onMove, onDuplicate, onDelete }: {
  folderId: string
  dashboard: WorkspaceTreeDashboard
  path: string
  active: boolean
  canManage: boolean
  onRenamed: () => Promise<void> | void
  onMove: () => void
  onDuplicate: () => void
  onDelete: () => void
}) {
  const [renaming, setRenaming] = useState(false)
  const [value, setValue] = useState(dashboard.name)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    const name = value.trim().replace(/\s+/g, ' ')
    if (!name || name === dashboard.name) { setRenaming(false); setError(null); return }
    setSaving(true)
    try {
      await updateDashboard(folderId, dashboard.id, { name })
      await onRenamed()
      setRenaming(false)
      setError(null)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não foi possível renomear.')
    } finally {
      setSaving(false)
    }
  }

  if (renaming) {
    return (
      <div className="px-1 py-0.5">
        <div className="flex items-center gap-1.5 rounded-xl border border-brand-blue/50 bg-app-card px-2 py-1">
          {saving ? <Loader2 size={12} className="shrink-0 animate-spin text-gray-400" /> : <LayoutGrid size={12} className="shrink-0 text-gray-400" />}
          <input
            autoFocus
            value={value}
            maxLength={80}
            aria-label="Nome da dashboard"
            onChange={(e) => setValue(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') { setValue(dashboard.name); setError(null); setRenaming(false) }
            }}
            onBlur={() => { if (!saving) void save() }}
            className="min-w-0 flex-1 bg-transparent text-[11px] font-medium text-gray-100 outline-none"
          />
        </div>
        {error && <p className="px-2 pt-0.5 text-[10px] text-risk-critical">{error}</p>}
      </div>
    )
  }

  return (
    <div className="group relative">
      <NavLink
        to={path}
        title={dashboard.name}
        className={cn(
          'flex items-center gap-2 rounded-xl px-3 py-1.5 text-[11px] font-medium transition-colors',
          canManage && 'pr-7',
          active ? 'bg-primary text-white font-bold' : 'text-white hover:bg-app-surface',
        )}
      >
        <LayoutGrid size={12} className="shrink-0" />
        <span className="truncate">{dashboard.name}</span>
      </NavLink>
      {canManage && (
        <ActionMenu
          label={`Ações de ${dashboard.name}`}
          className={cn(
            'absolute right-1 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-md',
            'opacity-0 focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100',
            active ? 'text-white hover:bg-white/20' : 'text-gray-500 hover:bg-brand-blue/10 hover:text-brand-blue',
          )}
          items={[
            { label: 'Renomear', icon: <Pencil size={12} />, onSelect: () => { setValue(dashboard.name); setRenaming(true) } },
            { label: 'Mover para outra pasta', icon: <FolderInput size={12} />, onSelect: onMove },
            { label: 'Duplicar', icon: <Copy size={12} />, onSelect: onDuplicate },
            { label: 'Remover', icon: <Trash2 size={12} />, onSelect: onDelete, danger: true },
          ]}
        />
      )}
    </div>
  )
}
