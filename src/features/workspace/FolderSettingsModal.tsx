// Configurações de UMA pasta — aberto pelo "⋯" da pasta no menu lateral (não
// é mais uma tela própria). Admin vê tudo numa pasta de setor (acesso,
// gerentes, nome, excluir); o dono de uma pasta pessoal, o nome, com quem
// compartilha e excluir; quem só é gerente vê a lista de dashboards.
// Também cria pasta (folderId null): a pessoal de qualquer um, ou — só admin —
// uma de setor.
import { useEffect, useState } from 'react'
import { X, Trash2, Loader2, AlertTriangle, LayoutGrid, Plus, Pencil, Check } from 'lucide-react'
import { ModalPortal } from '@/components/ui/ModalPortal'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { cn } from '@/utils/cn'
import { useAuthStore } from '@/store/authStore'
import { useWorkspaceStore } from '@/store/workspaceStore'
import { fetchUsers } from '@/features/access/accessApi'
import { fetchFolder, fetchPeople, createFolder, updateFolder, createDashboard, updateDashboard, duplicateDashboard, deleteDashboard, setFolderAccess, setFolderManagers, ApiError } from './workspaceApi'
import type { Folder, WorkspaceTreeDashboard, WorkspaceTreeFolder } from './types'
import { FolderPeople, type KnownUsers } from './FolderPeopleControls'
import { DashboardRow } from './DashboardRow'
import { inputCls } from './folderStyles'

export function FolderSettingsModal({ folderId, onClose, onCreated, onRequestDelete }: {
  folderId: string | null
  onClose: () => void
  // Pasta recém-criada: o menu lateral já a mostra aberta.
  onCreated?: (folderId: string) => void
  // Excluir é do menu lateral (que confirma e sabe para onde navegar).
  onRequestDelete?: (folder: WorkspaceTreeFolder) => void
}) {
  const isAdmin = useAuthStore((s) => s.isAdmin)
  const treeFolders = useWorkspaceStore((s) => s.folders)
  const refreshWorkspace = useWorkspaceStore((s) => s.refresh)

  const [currentId, setCurrentId] = useState<string | null>(folderId)
  const [fullFolder, setFullFolder] = useState<Folder | null>(null) // só carregado pra admin
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [creating, setCreating] = useState(false)
  // Pasta nova: a própria (padrão, de qualquer um) ou de setor (admin).
  const [kind, setKind] = useState<'personal' | 'sector'>('personal')
  const [newDashboard, setNewDashboard] = useState('')
  const [creatingDashboard, setCreatingDashboard] = useState(false)
  const [deletingDashboardId, setDeletingDashboardId] = useState<string | null>(null)
  const [duplicatingDashboardId, setDuplicatingDashboardId] = useState<string | null>(null)
  const [dashboardToDelete, setDashboardToDelete] = useState<WorkspaceTreeDashboard | null>(null)
  // Quem já acessou o sistema — de onde saem as pessoas da pasta (acesso e
  // gerentes). A lista é admin-only, como a seção.
  const [known, setKnown] = useState<KnownUsers>({ users: null, error: null })

  const treeFolder = currentId ? treeFolders?.find((f) => f.id === currentId) ?? null : null
  // A própria pasta pessoal: o dono (admin ou não) compartilha, sem gerente
  // nem "aberta a todos".
  const ownPersonal = treeFolder?.personal === 'mine'
  const canSeePeople = isAdmin || ownPersonal

  useEffect(() => {
    if (!currentId || !canSeePeople) { setFullFolder(null); return }
    let alive = true
    setLoading(true)
    fetchFolder(currentId)
      .then((f) => { if (alive) { setFullFolder(f); setError(null) } })
      .catch((e) => { if (alive) setError(e instanceof ApiError ? e.message : 'Erro inesperado.') })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [currentId, canSeePeople])

  useEffect(() => {
    if (!currentId || !canSeePeople) return
    let alive = true
    // Pasta pessoal: a lista de pessoas que qualquer um pode ver (nome e
    // e-mail); a do admin traz o papel.
    const load = ownPersonal
      ? fetchPeople().then((people) => people.map((p) => ({ ...p, role: undefined })))
      : fetchUsers().then(({ users }) => users.map((u) => ({ email: u.email, name: u.name, role: u.role })))
    load
      .then((users) => {
        if (!alive) return
        const list = users
          .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
        setKnown({ users: list, error: null })
      })
      .catch((e) => { if (alive) setKnown({ users: null, error: e instanceof ApiError ? e.message : 'Não foi possível carregar os usuários.' }) })
    return () => { alive = false }
  }, [currentId, canSeePeople, ownPersonal])

  const name = fullFolder?.name ?? treeFolder?.name ?? ''
  const dashboards: WorkspaceTreeDashboard[] = fullFolder?.dashboards ?? treeFolder?.dashboards ?? []

  const handleCreateFolder = async () => {
    const trimmed = newName.trim()
    if (!trimmed) return
    setCreating(true)
    try {
      const created = await createFolder({ name: trimmed, kind: isAdmin ? kind : 'personal' })
      await refreshWorkspace()
      onCreated?.(created.id)
      // A pessoal já está pronta: fecha e deixa a pasta aberta no menu. A de
      // setor nasce aberta a todos, então segue para escolher quem entra.
      if (!isAdmin || kind === 'personal') { onClose(); return }
      setCurrentId(created.id)
    } catch (e) {
      alert(e instanceof ApiError ? e.message : 'Falha ao criar pasta.')
    } finally {
      setCreating(false)
    }
  }

  // Acesso e gerentes num "Salvar" só — cada lista vai pela própria rota, e
  // só a que mudou. Se a 2ª falhar, a 1ª já fica valendo (e a tela mostra).
  const savePeople = async ({ accessEmails, managers }: { accessEmails: string[] | null; managers: string[] }) => {
    if (!fullFolder) return
    const sameList = (a: string[] | null, b: string[] | null) =>
      a === b || (!!a && !!b && a.length === b.length && a.every((x) => b.includes(x)))
    let next = fullFolder
    try {
      if (!sameList(accessEmails, fullFolder.accessEmails)) {
        const saved = await setFolderAccess(fullFolder.id, accessEmails)
        next = { ...next, accessEmails: saved.accessEmails }
      }
      if (!sameList(managers, fullFolder.managers)) {
        const saved = await setFolderManagers(fullFolder.id, managers)
        next = { ...next, managers: saved.managers }
      }
    } finally {
      setFullFolder(next)
      refreshWorkspace()
    }
  }

  const addDashboard = async () => {
    if (!currentId) return
    const trimmed = newDashboard.trim()
    if (!trimmed) return
    setCreatingDashboard(true)
    try {
      const dashboard = await createDashboard(currentId, trimmed)
      if (fullFolder) setFullFolder({ ...fullFolder, dashboards: [...fullFolder.dashboards, dashboard] })
      setNewDashboard('')
      refreshWorkspace()
    } catch (e) {
      alert(e instanceof ApiError ? e.message : 'Falha ao criar dashboard.')
    } finally {
      setCreatingDashboard(false)
    }
  }

  // Erros sobem para a linha da dashboard, que os mostra junto do campo.
  const renameDashboard = async (dashboard: WorkspaceTreeDashboard, name: string) => {
    if (!currentId) return
    const saved = await updateDashboard(currentId, dashboard.id, { name })
    if (fullFolder) {
      setFullFolder({ ...fullFolder, dashboards: fullFolder.dashboards.map((d) => (d.id === dashboard.id ? { ...d, name: saved.name } : d)) })
    }
    // Menu lateral e título do topo leem a árvore — e, para o gerente, é dela
    // que esta lista vem.
    await refreshWorkspace()
  }

  // A cópia entra logo abaixo, na lista e no menu lateral.
  const duplicateDash = async (dashboard: WorkspaceTreeDashboard) => {
    if (!currentId) return
    setDuplicatingDashboardId(dashboard.id)
    try {
      const copy = await duplicateDashboard(currentId, dashboard.id)
      if (fullFolder) setFullFolder({ ...fullFolder, dashboards: [...fullFolder.dashboards, copy] })
      await refreshWorkspace()
    } catch (e) {
      alert(e instanceof ApiError ? e.message : 'Falha ao duplicar a dashboard.')
    } finally {
      setDuplicatingDashboardId(null)
    }
  }

  const confirmDeleteDashboard = async () => {
    if (!currentId || !dashboardToDelete) return
    setDeletingDashboardId(dashboardToDelete.id)
    try {
      await deleteDashboard(currentId, dashboardToDelete.id)
      if (fullFolder) setFullFolder({ ...fullFolder, dashboards: fullFolder.dashboards.filter((d) => d.id !== dashboardToDelete.id) })
      refreshWorkspace()
    } catch (e) {
      alert(e instanceof ApiError ? e.message : 'Falha ao remover dashboard.')
    } finally {
      setDeletingDashboardId(null)
      setDashboardToDelete(null)
    }
  }

  return (
    <ModalPortal>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
        <div className="w-full max-w-lg max-h-[85vh] overflow-auto rounded-2xl border border-app-border bg-app-card shadow-card-lg">
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-app-border sticky top-0 bg-app-card">
            <h2 className="text-sm font-bold text-gray-100">{currentId ? 'Configurações da pasta' : 'Nova pasta'}</h2>
            <button onClick={onClose} className="h-7 w-7 flex items-center justify-center rounded-lg text-gray-500 hover:text-gray-200"><X size={14} /></button>
          </div>

          <div className="p-5 space-y-4">
            {!currentId && isAdmin && (
              <div className="flex gap-1" role="radiogroup" aria-label="Tipo da pasta">
                {([
                  { k: 'personal' as const, label: 'Minha pasta' },
                  { k: 'sector' as const, label: 'De setor' },
                ]).map(({ k, label }) => (
                  <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)}
                    className={cn('flex-1 rounded-lg border px-3 py-1.5 text-[11px] font-semibold', kind === k
                      ? 'border-brand-blue/60 bg-brand-blue/10 text-brand-blue'
                      : 'border-app-border text-gray-400 hover:text-gray-200')}>
                    {label}
                  </button>
                ))}
              </div>
            )}
            {!currentId && (
              <div className="flex items-center gap-2">
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleCreateFolder()}
                  placeholder={isAdmin && kind === 'sector' ? 'Nome da pasta (setor)…' : 'Nome da pasta…'}
                  maxLength={80}
                  className={cn(inputCls, 'flex-1')}
                  autoFocus
                />
                <button onClick={handleCreateFolder} disabled={!newName.trim() || creating} className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-brand-blue text-white text-xs font-semibold hover:bg-brand-blueLight disabled:opacity-50">
                  {creating ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />} Criar
                </button>
              </div>
            )}
            {!currentId && (
              <p className="text-[11px] leading-snug text-gray-500">
                {isAdmin && kind === 'sector'
                  ? <>Pasta de setor define quem entra. Depois de criar, escolha as pessoas aqui e crie as dashboards pelo <strong className="font-semibold text-gray-400">+</strong> ao lado da pasta, no menu.</>
                  : <>Só você vê, como a Meus Painéis — compartilhe depois, se quiser, pelo <strong className="font-semibold text-gray-400">⋯</strong> da pasta. As dashboards você cria pelo <strong className="font-semibold text-gray-400">+</strong>.</>}
              </p>
            )}

            {currentId && loading && !fullFolder && (
              <div className="flex items-center gap-2 text-xs text-gray-400"><Loader2 size={13} className="animate-spin" /> Carregando…</div>
            )}
            {error && (
              <p className="flex items-center gap-1.5 text-[11px] text-risk-critical"><AlertTriangle size={12} /> {error}</p>
            )}

            {currentId && name && (
              <>
                {treeFolder?.canEdit && fullFolder ? (
                  <FolderNameField
                    name={name}
                    onSave={async (next) => {
                      const saved = await updateFolder(fullFolder.id, { name: next })
                      setFullFolder({ ...fullFolder, name: saved.name })
                      await refreshWorkspace()
                    }}
                  />
                ) : (
                  <p className="text-xs font-semibold text-gray-100">{name}</p>
                )}

                {canSeePeople && fullFolder && (
                  <FolderPeople key={fullFolder.id} folder={fullFolder} known={known} onSave={savePeople} mode={ownPersonal ? 'share' : 'admin'} />
                )}

                <div className="space-y-1.5">
                  <span className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider flex items-center gap-1"><LayoutGrid size={11} /> Dashboards</span>
                  {dashboards.length > 0 && (
                    <ul className="space-y-1">
                      {dashboards.map((d) => (
                        <DashboardRow
                          key={d.id}
                          dashboard={d}
                          deleting={deletingDashboardId === d.id}
                          duplicating={duplicatingDashboardId === d.id}
                          onRename={(name) => renameDashboard(d, name)}
                          onDuplicate={() => void duplicateDash(d)}
                          onDelete={() => setDashboardToDelete(d)}
                        />
                      ))}
                    </ul>
                  )}
                  <div className="flex items-center gap-2">
                    <input value={newDashboard} onChange={(e) => setNewDashboard(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addDashboard()} placeholder="Nome da nova dashboard…" className={cn(inputCls, 'flex-1')} />
                    <button onClick={addDashboard} disabled={!newDashboard.trim() || creatingDashboard} className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-app-border text-[11px] font-semibold text-gray-300 hover:border-brand-blue/50 hover:text-brand-blue disabled:opacity-50">
                      {creatingDashboard ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />} Criar
                    </button>
                  </div>
                </div>

                {treeFolder?.canEdit && onRequestDelete && (
                  treeFolder.canDelete ? (
                    <button onClick={() => onRequestDelete(treeFolder)} className="flex items-center gap-1.5 text-[11px] font-semibold text-risk-critical hover:underline">
                      <Trash2 size={11} /> Excluir esta pasta
                    </button>
                  ) : (
                    <p className="text-[10px] text-gray-500">É a sua única pasta — para excluí-la, crie outra antes.</p>
                  )
                )}
              </>
            )}
          </div>
        </div>
      </div>
      {dashboardToDelete && (
        <ConfirmDialog
          title="Remover dashboard"
          message={`Remover a dashboard "${dashboardToDelete.name}"? Todas as guias e widgets dentro dela serão perdidos.`}
          confirmLabel="Remover"
          danger
          onConfirm={confirmDeleteDashboard}
          onCancel={() => setDashboardToDelete(null)}
        />
      )}
    </ModalPortal>
  )
}

// Nome da pasta, com lápis para renomear (o dono da pessoal; admin na de setor). Enter
// salva, Esc desiste; o erro do servidor aparece logo abaixo.
function FolderNameField({ name, onSave }: { name: string; onSave: (name: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(name)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    const next = value.trim().replace(/\s+/g, ' ')
    if (!next) { setError('Dê um nome à pasta.'); return }
    if (next === name) { setEditing(false); return }
    setSaving(true)
    setError(null)
    try {
      await onSave(next)
      setEditing(false)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não foi possível renomear a pasta.')
    } finally {
      setSaving(false)
    }
  }

  if (!editing) {
    return (
      <div className="flex items-center gap-1.5">
        <p className="text-xs font-semibold text-gray-100">{name}</p>
        <button type="button" onClick={() => { setValue(name); setError(null); setEditing(true) }} title="Renomear pasta" aria-label="Renomear pasta" className="text-gray-500 hover:text-brand-blue">
          <Pencil size={11} />
        </button>
      </div>
    )
  }
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <input
          autoFocus
          value={value}
          maxLength={80}
          aria-label="Nome da pasta"
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save()
            if (e.key === 'Escape') { e.stopPropagation(); setEditing(false) }
          }}
          className={cn(inputCls, 'flex-1 py-1')}
        />
        <button type="button" onClick={() => void save()} disabled={saving} title="Salvar nome" aria-label="Salvar nome da pasta" className="shrink-0 text-gray-400 hover:text-emerald-400 disabled:opacity-50">
          {saving ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
        </button>
        <button type="button" onClick={() => setEditing(false)} disabled={saving} title="Cancelar" aria-label="Cancelar" className="shrink-0 text-gray-500 hover:text-gray-200">
          <X size={12} />
        </button>
      </div>
      {error && <p className="text-[10px] text-risk-critical">{error}</p>}
    </div>
  )
}
