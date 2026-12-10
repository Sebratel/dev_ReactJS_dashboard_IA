// "Mover para outra pasta": um clique na pasta de destino move. Só aparecem as
// pastas que a pessoa gerencia (a rota pede gerência nas duas). Se a dashboard
// usa fonte com token que não vale lá, o servidor recusa (409): o
// administrador confirma aqui e as fontes passam a valer na pasta nova; quem
// não é administrador vê o motivo. Ver POST .../move em server/index.mjs.
import { useState } from 'react'
import { AlertTriangle, Folder, FolderHeart, FolderInput, Loader2, X } from 'lucide-react'
import { ModalPortal } from '@/components/ui/ModalPortal'
import { cn } from '@/utils/cn'
import { ApiError, MoveSourcesError, moveDashboard, type MovedDashboard } from './workspaceApi'
import type { WorkspaceTreeFolder } from './types'

export function MoveDashboardDialog({ folderId, dashboard, folders, onMoved, onClose }: {
  folderId: string
  dashboard: { id: string; name: string }
  folders: WorkspaceTreeFolder[]
  onMoved: (result: MovedDashboard) => void
  onClose: () => void
}) {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Destino que pediu confirmação do administrador (fontes com token).
  const [grant, setGrant] = useState<{ folderId: string; message: string } | null>(null)

  const targets = folders.filter((f) => f.canManage && f.id !== folderId && f.personal !== 'shared')

  const move = async (toFolderId: string, grantSources = false) => {
    setBusyId(toFolderId)
    setError(null)
    try {
      onMoved(await moveDashboard(folderId, dashboard.id, toFolderId, { grantSources }))
    } catch (e) {
      if (e instanceof MoveSourcesError && e.canGrant) setGrant({ folderId: toFolderId, message: e.message })
      else setError(e instanceof ApiError ? e.message : 'Não foi possível mover a dashboard.')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <ModalPortal>
      <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
        <div role="dialog" aria-modal="true" aria-label="Mover dashboard" className="flex max-h-[80vh] w-full max-w-sm flex-col rounded-lg border border-app-border bg-app-card shadow-card-lg">
          <div className="flex items-start gap-2.5 border-b border-app-border px-4 py-3">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-brand-blue/15 text-brand-blue">
              <FolderInput size={14} />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="text-[13px] font-bold text-gray-100">Mover para outra pasta</h2>
              <p className="line-clamp-2 text-[11px] leading-snug text-gray-400" title={dashboard.name}>“{dashboard.name}” vai inteira: guias, widgets e medidas.</p>
            </div>
            <button onClick={onClose} className="rounded-md p-1 text-gray-500 hover:text-gray-200" aria-label="Fechar"><X size={14} /></button>
          </div>

          {grant ? (
            <div className="space-y-3 px-4 py-3">
              <p className="flex items-start gap-1.5 text-[12px] leading-snug text-amber-300">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" /> {grant.message}
              </p>
              <div className="flex justify-end gap-2">
                <button onClick={() => setGrant(null)} disabled={busyId !== null} className="h-8 rounded-md border border-app-border px-3 text-[12px] text-gray-300 hover:border-app-borderLight">Voltar</button>
                <button
                  onClick={() => void move(grant.folderId, true)}
                  disabled={busyId !== null}
                  className="flex h-8 items-center gap-1.5 rounded-md bg-brand-blue px-3 text-[12px] font-semibold text-white hover:bg-brand-blueLight disabled:opacity-50"
                >
                  {busyId && <Loader2 size={12} className="animate-spin" />} Mover e liberar as fontes
                </button>
              </div>
            </div>
          ) : (
            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-4 py-3">
              {targets.length === 0 && (
                <p className="py-2 text-[12px] text-gray-400">Não há outra pasta que você gerencie. Um administrador cria pastas de setor pelo botão de nova pasta no menu.</p>
              )}
              {targets.map((f) => {
                const Icon = f.personal === 'mine' ? FolderHeart : Folder
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => void move(f.id)}
                    disabled={busyId !== null}
                    className={cn(
                      'flex h-9 w-full items-center gap-2 rounded-md border border-app-border px-2.5 text-left text-[12px] text-gray-200',
                      'hover:border-brand-blue/50 hover:bg-brand-blue/5 disabled:opacity-60',
                    )}
                  >
                    <Icon size={13} className="shrink-0 text-primary" />
                    <span className="min-w-0 flex-1 truncate">{f.name}</span>
                    {busyId === f.id
                      ? <Loader2 size={12} className="shrink-0 animate-spin text-gray-400" />
                      : <span className="shrink-0 text-[10px] text-gray-500">{f.dashboards.length} dashboard(s)</span>}
                  </button>
                )
              })}
              {error && <p className="pt-1 text-[11px] text-risk-critical">{error}</p>}
            </div>
          )}
        </div>
      </div>
    </ModalPortal>
  )
}
