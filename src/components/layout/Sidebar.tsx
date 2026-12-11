import { useEffect, useState } from 'react'
import { NavLink, useLocation, useNavigate, useParams } from 'react-router-dom'
import { Settings, ShieldCheck, Settings2, Folder, FolderHeart, FolderPlus, Users, LayoutDashboard, ChevronLeft, ChevronRight, ChevronDown, Plus, Zap, BookOpen, Pencil, Trash2 } from 'lucide-react'
import { useAppStore } from '@/store/appStore'
import { useAuthStore } from '@/store/authStore'
import { useWorkspaceStore } from '@/store/workspaceStore'
import { useAccessRequestsStore } from '@/store/accessRequestsStore'
import { FolderSettingsModal } from '@/features/workspace/FolderSettingsModal'
import { SidebarDashboardItem } from '@/features/workspace/SidebarDashboardItem'
import { NewDashboardInline } from '@/features/workspace/NewDashboardInline'
import { MoveDashboardDialog } from '@/features/workspace/MoveDashboardDialog'
import { FolderNameInline } from '@/features/workspace/FolderNameInline'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ActionMenu, type ActionMenuItem } from '@/components/ui/ActionMenu'
import { ApiError, deleteDashboard, deleteFolder, duplicateDashboard, type MovedDashboard } from '@/features/workspace/workspaceApi'
import type { WorkspaceTreeDashboard, WorkspaceTreeFolder } from '@/features/workspace/types'
import { cn } from '@/utils/cn'

// O manual é de todo mundo. Configurações e Acessos são de administrador: quem
// é Padrão não vê nenhuma das duas, e a rota também barra quem digitar o
// endereço (ver src/router/index.tsx).
const MANUAL_NAV_ITEM = { path: '/manual', icon: BookOpen, label: 'Manual de uso', sublabel: 'Acesso às pastas e guia' }
const ADMIN_NAV_ITEMS = [
  { path: '/configuracoes', icon: Settings, label: 'Configurações', sublabel: 'Fontes de dados' },
  { path: '/acessos', icon: ShieldCheck, label: 'Acessos', sublabel: 'Usuários e log de ações' },
]
// De quanto em quanto tempo o admin vê o número de pedidos de acesso
// pendentes ao lado de "Acessos" se atualizar sozinho.
const PENDING_POLL_MS = 60_000
// Quanto tempo o aviso curto do menu ("… agora está em …") fica à vista.
const NOTICE_MS = 5_000

type DashboardRef = { folderId: string; dashboard: WorkspaceTreeDashboard }

export function Sidebar() {
  const { sidebarCollapsed, toggleSidebar } = useAppStore()
  const isAdmin = useAuthStore((s) => s.isAdmin)
  const pendingCount = useAccessRequestsStore((s) => s.pendingCount)
  const refreshPendingCount = useAccessRequestsStore((s) => s.refreshPendingCount)
  const folders = useWorkspaceStore((s) => s.folders)
  const refreshWorkspace = useWorkspaceStore((s) => s.refresh)
  const location = useLocation()
  const navigate = useNavigate()
  const params = useParams<{ folderId?: string }>()
  const [dashboardsOpen, setDashboardsOpen] = useState(true)
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>({})
  const [folderModal, setFolderModal] = useState<{ open: boolean; folderId: string | null }>({ open: false, folderId: null })
  // Pasta com o campo "nova dashboard" aberto (um por vez).
  const [creatingIn, setCreatingIn] = useState<string | null>(null)
  const [moving, setMoving] = useState<DashboardRef | null>(null)
  const [removing, setRemoving] = useState<DashboardRef | null>(null)
  const [busyDashboardId, setBusyDashboardId] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null)
  // Pasta com o nome em edição no próprio menu, e a que espera confirmar a exclusão.
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null)
  const [removingFolder, setRemovingFolder] = useState<WorkspaceTreeFolder | null>(null)
  const [busyFolderId, setBusyFolderId] = useState<string | null>(null)

  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(id)
  }, [notice])

  // Sempre abre a pasta da dashboard atual — assim navegar por link direto
  // (ou recarregar a página) já mostra o item ativo expandido.
  useEffect(() => {
    if (params.folderId) setOpenFolders((prev) => (prev[params.folderId!] ? prev : { ...prev, [params.folderId!]: true }))
  }, [params.folderId])

  useEffect(() => {
    if (!isAdmin) return
    void refreshPendingCount()
    const id = setInterval(() => void refreshPendingCount(), PENDING_POLL_MS)
    return () => clearInterval(id)
  }, [isAdmin, refreshPendingCount])

  const toggleFolder = (id: string) => setOpenFolders((prev) => ({ ...prev, [id]: !prev[id] }))
  const openFolder = (id: string) => setOpenFolders((prev) => (prev[id] ? prev : { ...prev, [id]: true }))
  const bottomNavItems = isAdmin ? [MANUAL_NAV_ITEM, ...ADMIN_NAV_ITEMS] : [MANUAL_NAV_ITEM]
  const dashboardPath = (folderId: string, dashboardId: string) => `/dashboard/${folderId}/${dashboardId}`
  const isOpenNow = (ref: DashboardRef) => location.pathname === dashboardPath(ref.folderId, ref.dashboard.id)

  const startCreating = (folderId: string) => {
    openFolder(folderId)
    setCreatingIn(folderId)
  }

  // Criou: entra nela, que já nasce com o convite da IA.
  const finishCreating = async (folderId: string, created: { id: string; name: string } | null) => {
    setCreatingIn(null)
    if (!created) return
    await refreshWorkspace()
    navigate(dashboardPath(folderId, created.id))
  }

  // A cópia nasce logo abaixo e já abre.
  const duplicate = async (ref: DashboardRef) => {
    setBusyDashboardId(ref.dashboard.id)
    try {
      const copy = await duplicateDashboard(ref.folderId, ref.dashboard.id)
      await refreshWorkspace()
      navigate(dashboardPath(ref.folderId, copy.id))
    } catch (e) {
      setNotice({ text: e instanceof ApiError ? e.message : 'Não foi possível duplicar.', error: true })
    } finally {
      setBusyDashboardId(null)
    }
  }

  const remove = async (ref: DashboardRef) => {
    setRemoving(null)
    setBusyDashboardId(ref.dashboard.id)
    try {
      await deleteDashboard(ref.folderId, ref.dashboard.id)
      await refreshWorkspace()
      // Estava aberta: fica na mesma pasta (a primeira que sobrou nela); pasta
      // vazia, vai para o início (que escolhe a dashboard da área).
      if (isOpenNow(ref)) {
        const sibling = useWorkspaceStore.getState().folders?.find((f) => f.id === ref.folderId)?.dashboards[0]
        navigate(sibling ? dashboardPath(ref.folderId, sibling.id) : '/', { replace: true })
      }
    } catch (e) {
      setNotice({ text: e instanceof ApiError ? e.message : 'Não foi possível remover.', error: true })
    } finally {
      setBusyDashboardId(null)
    }
  }

  const moved = async (ref: DashboardRef, result: MovedDashboard) => {
    setMoving(null)
    await refreshWorkspace()
    openFolder(result.folderId)
    if (isOpenNow(ref)) navigate(dashboardPath(result.folderId, result.dashboard.id), { replace: true })
    setNotice({ text: `“${result.dashboard.name}” agora está em “${result.folderName}”.` })
  }

  // A pasta vai inteira; se a dashboard aberta estava nela, volta ao início.
  const removeFolder = async (folder: WorkspaceTreeFolder) => {
    setRemovingFolder(null)
    setBusyFolderId(folder.id)
    try {
      await deleteFolder(folder.id)
      await refreshWorkspace()
      if (location.pathname.startsWith(`/dashboard/${folder.id}/`)) navigate('/', { replace: true })
      setNotice({ text: `Pasta “${folder.name}” excluída.` })
    } catch (e) {
      setNotice({ text: e instanceof ApiError ? e.message : 'Não foi possível excluir a pasta.', error: true })
    } finally {
      setBusyFolderId(null)
    }
  }

  // O "⋯" da pasta: só o que esta pessoa pode fazer nela.
  const folderActions = (folder: WorkspaceTreeFolder): ActionMenuItem[] => [
    ...(folder.canManage ? [{ label: 'Nova dashboard', icon: <Plus size={12} />, onSelect: () => startCreating(folder.id) }] : []),
    ...(folder.canEdit ? [{ label: 'Renomear', icon: <Pencil size={12} />, onSelect: () => setRenamingFolderId(folder.id) }] : []),
    ...(folder.canManage ? [{
      label: folder.personal === 'mine' ? 'Compartilhar e organizar' : 'Configurações da pasta',
      icon: <Settings2 size={12} />,
      onSelect: () => setFolderModal({ open: true, folderId: folder.id }),
    }] : []),
    ...(folder.canEdit ? [{
      label: folder.canDelete ? 'Excluir pasta' : 'Excluir (é a sua única pasta)',
      icon: <Trash2 size={12} />,
      onSelect: () => setRemovingFolder(folder),
      danger: true,
      disabled: !folder.canDelete,
    }] : []),
  ]

  return (
    // transition-[width] (não transition-all): "all" tenta transicionar
    // também o background-color, e quando a mudança de cor vem de uma
    // custom property (--app-surface, ao trocar o tema) o Chromium as vezes
    // não recalcula esse valor depois — a barra lateral fica travada na cor
    // antiga do tema anterior até um reload. Só a largura precisa animar.
    <aside className={cn('fixed left-0 top-0 h-full flex flex-col bg-app-surface border-r border-app-border transition-[width] duration-300 z-40', sidebarCollapsed ? 'w-16' : 'w-56')}>
      <div className={cn('flex items-center border-b border-app-border h-14 shrink-0', sidebarCollapsed ? 'justify-center px-0' : 'px-4 gap-3')}>
        <img src="/logo-circular-sebratel.png" alt="Sebratel" className="w-8 h-8 rounded-full shrink-0 ring-1 ring-app-border" />
        {!sidebarCollapsed && (
          <span className="text-sm font-bold text-white uppercase tracking-widest">Sebratel</span>
        )}
      </div>

      <nav className="flex-1 py-3 space-y-0.5 overflow-y-auto scrollbar-thin px-2">
        {/* "Nova pasta" fica ao lado do botão de abrir/fechar, não dentro dele:
            controle dentro de controle confunde teclado e leitor de tela. */}
        <div
          className={cn(
            'flex items-center gap-1.5 rounded-2xl transition-colors min-h-[44px] text-white hover:bg-app-surface',
            sidebarCollapsed ? 'justify-center h-11 w-11 mx-auto' : 'pr-3',
          )}
        >
          <button
            type="button"
            onClick={() => setDashboardsOpen((v) => !v)}
            title={sidebarCollapsed ? 'Dashboards' : undefined}
            aria-expanded={dashboardsOpen}
            className={cn('flex min-w-0 flex-1 items-center gap-3', sidebarCollapsed ? 'justify-center h-11' : 'pl-3 py-2.5')}
          >
            <LayoutDashboard size={16} strokeWidth={2} className="shrink-0 text-primary" />
            {!sidebarCollapsed && (
              <div className="flex-1 flex flex-col leading-tight min-w-0 text-left">
                <span className="text-xs font-semibold truncate">Dashboards</span>
                <span className="text-[10px] truncate text-gray-500">Pastas e dashboards</span>
              </div>
            )}
          </button>
          {!sidebarCollapsed && (
            <>
              {/* Todo mundo cria as próprias pastas; o admin também as de setor. */}
              <button
                type="button"
                aria-label="Nova pasta"
                onClick={() => setFolderModal({ open: true, folderId: null })}
                title="Nova pasta"
                className="h-5 w-5 flex items-center justify-center rounded-md text-gray-500 hover:text-brand-blue hover:bg-brand-blue/10 shrink-0"
              >
                <FolderPlus size={12} />
              </button>
              <button type="button" onClick={() => setDashboardsOpen((v) => !v)} tabIndex={-1} aria-hidden="true" className="shrink-0 text-gray-500">
                <ChevronDown size={13} className={cn('transition-transform', dashboardsOpen && 'rotate-180')} />
              </button>
            </>
          )}
        </div>

        {dashboardsOpen && (
          <>
            {notice && !sidebarCollapsed && (
              <p role="status" className={cn('mx-1 rounded-md px-2.5 py-1.5 text-[10px] leading-snug', notice.error ? 'bg-risk-critical/10 text-risk-critical' : 'bg-emerald-500/10 text-emerald-500')}>
                {notice.text}
              </p>
            )}
            {(folders ?? []).length === 0 && !sidebarCollapsed && (
              <p className="px-3 py-2 text-[10px] text-gray-500">Nenhuma pasta liberada ainda.</p>
            )}
            {(folders ?? []).map((folder) => {
              const isOpen = !!openFolders[folder.id]
              // Pasta pessoal (ver server/workspace.mjs): a própria e as compartilhadas comigo.
              const FolderIcon = folder.personal === 'mine' ? FolderHeart : folder.personal === 'shared' ? Users : Folder
              const actions = folderActions(folder)
              return (
                <div key={folder.id} className={cn(busyFolderId === folder.id && 'pointer-events-none opacity-50')}>
                  {renamingFolderId === folder.id && !sidebarCollapsed ? (
                    <FolderNameInline
                      folderId={folder.id}
                      name={folder.name}
                      onDone={async (renamed) => {
                        if (renamed) await refreshWorkspace()
                        setRenamingFolderId(null)
                      }}
                    />
                  ) : (
                  <div
                    className={cn(
                      'group/folder w-full flex items-center gap-1.5 rounded-2xl transition-colors min-h-[40px] text-white hover:bg-app-surface',
                      sidebarCollapsed ? 'justify-center h-11 w-11 mx-auto' : 'px-3 py-2',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => toggleFolder(folder.id)}
                      title={sidebarCollapsed ? folder.name : folder.name.length > 18 ? folder.name : undefined}
                      aria-expanded={isOpen}
                      className="flex-1 flex items-center gap-2.5 min-w-0"
                    >
                      <FolderIcon size={15} strokeWidth={2} className="shrink-0 text-primary" />
                      {!sidebarCollapsed && <span className="flex-1 text-left text-xs font-semibold truncate">{folder.name}</span>}
                    </button>
                    {/* Ações da pasta só com o mouse em cima (ou o foco): o nome
                        fica inteiro o resto do tempo. A linha "Nova dashboard"
                        dentro da pasta aberta é o caminho sempre à vista. */}
                    {!sidebarCollapsed && actions.length > 0 && (
                      <span className="hidden shrink-0 items-center gap-1 group-hover/folder:flex group-focus-within/folder:flex [&:has([aria-expanded=true])]:flex">
                        {folder.canManage && (
                          <button
                            type="button"
                            onClick={() => startCreating(folder.id)}
                            title="Nova dashboard nesta pasta"
                            aria-label={`Nova dashboard em ${folder.name}`}
                            className="h-5 w-5 flex items-center justify-center rounded-md text-gray-500 hover:text-brand-blue hover:bg-brand-blue/10 shrink-0"
                          >
                            <Plus size={12} />
                          </button>
                        )}
                        <ActionMenu
                          label={`Ações da pasta ${folder.name}`}
                          items={actions}
                          className="h-5 w-5 flex items-center justify-center rounded-md text-gray-500 hover:text-brand-blue hover:bg-brand-blue/10 shrink-0"
                        />
                      </span>
                    )}
                    {!sidebarCollapsed && (
                      <button type="button" onClick={() => toggleFolder(folder.id)} className="shrink-0 text-gray-500">
                        <ChevronDown size={13} className={cn('transition-transform', isOpen && 'rotate-180')} />
                      </button>
                    )}
                  </div>
                  )}
                  {!sidebarCollapsed && isOpen && (
                    <div className="ml-4 pl-2.5 border-l border-app-border space-y-0.5 py-0.5 mb-0.5">
                      {folder.dashboards.length === 0 && !folder.canManage && (
                        <p className="px-3 py-1.5 text-[10px] text-gray-600">Sem dashboards ainda.</p>
                      )}
                      {folder.dashboards.map((d) => {
                        const path = dashboardPath(folder.id, d.id)
                        const ref = { folderId: folder.id, dashboard: d }
                        return (
                          <div key={d.id} className={cn(busyDashboardId === d.id && 'pointer-events-none opacity-50')}>
                            <SidebarDashboardItem
                              folderId={folder.id}
                              dashboard={d}
                              path={path}
                              active={location.pathname === path}
                              canManage={folder.canManage}
                              onRenamed={() => refreshWorkspace()}
                              onMove={() => setMoving(ref)}
                              onDuplicate={() => void duplicate(ref)}
                              onDelete={() => setRemoving(ref)}
                            />
                          </div>
                        )
                      })}
                      {creatingIn === folder.id ? (
                        <NewDashboardInline folderId={folder.id} onDone={(created) => void finishCreating(folder.id, created)} />
                      ) : folder.canManage && (
                        <button
                          type="button"
                          onClick={() => startCreating(folder.id)}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-1.5 text-[11px] font-medium text-gray-500 hover:bg-app-surface hover:text-brand-blue"
                        >
                          <Plus size={12} className="shrink-0" /> Nova dashboard
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </>
        )}

        <div className="h-px bg-app-border my-2 mx-1" />

        {bottomNavItems.map(({ path, icon: Icon, label, sublabel }) => {
          const isActive = location.pathname.startsWith(path)
          // Pedidos de acesso esperando o admin — ver accessRequestsStore.
          const badge = path === '/acessos' ? pendingCount : 0
          const badgeHint = badge > 0 ? `${badge} pedido(s) de acesso aguardando` : null
          return (
            <NavLink
              key={path}
              to={path}
              title={sidebarCollapsed ? [`${label} — ${sublabel}`, badgeHint].filter(Boolean).join(' · ') : badgeHint ?? undefined}
              className={cn(
                'flex items-center gap-3 rounded-2xl transition-all duration-300 ease-nexa group relative min-h-[44px]',
                sidebarCollapsed ? 'justify-center h-11 w-11 mx-auto' : 'px-3 py-2.5',
                isActive
                  ? 'bg-primary text-white font-bold shadow-lg shadow-primary/20'
                  : 'text-white hover:bg-app-surface'
              )}
            >
              <span className="relative shrink-0">
                <Icon size={16} strokeWidth={2} className={isActive ? 'text-white' : 'text-primary'} />
                {badge > 0 && sidebarCollapsed && <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-risk-critical" />}
              </span>
              {!sidebarCollapsed && (
                <div className="flex flex-col leading-tight min-w-0">
                  <span className="text-xs font-semibold truncate">{label}</span>
                  <span className={cn('text-[10px] truncate', isActive ? 'text-white/70' : 'text-gray-500')}>{sublabel}</span>
                </div>
              )}
              {badge > 0 && !sidebarCollapsed && (
                <span className="ml-auto shrink-0 min-w-[18px] h-[18px] px-1 flex items-center justify-center rounded-full bg-risk-critical text-[10px] font-bold text-white">
                  {badge}
                </span>
              )}
            </NavLink>
          )
        })}
      </nav>

      {!sidebarCollapsed && (
        <div className="mx-3 mb-3 p-2.5 rounded-lg bg-app-card border border-app-border">
          <div className="flex items-center gap-2">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
            </span>
            <span className="text-[10px] text-gray-400">Monitoramento ativo</span>
          </div>
          <div className="mt-1 flex items-center gap-1">
            <Zap size={9} className="text-brand-cyan" />
            <span className="text-[10px] text-brand-cyan font-mono">ETL quase em tempo real</span>
          </div>
        </div>
      )}

      <button
        onClick={toggleSidebar}
        className="m-2 flex items-center justify-center h-7 rounded-lg bg-app-card border border-app-border text-gray-500 hover:text-gray-200 hover:border-app-borderLight transition-all"
      >
        {sidebarCollapsed ? <ChevronRight size={13} /> : <ChevronLeft size={13} />}
      </button>

      {folderModal.open && (
        <FolderSettingsModal
          folderId={folderModal.folderId}
          onCreated={openFolder}
          onRequestDelete={(folder) => { setFolderModal({ open: false, folderId: null }); setRemovingFolder(folder) }}
          onClose={() => setFolderModal({ open: false, folderId: null })}
        />
      )}
      {moving && (
        <MoveDashboardDialog
          folderId={moving.folderId}
          dashboard={moving.dashboard}
          folders={folders ?? []}
          onMoved={(result) => void moved(moving, result)}
          onClose={() => setMoving(null)}
        />
      )}
      {removingFolder && (
        <ConfirmDialog
          title="Excluir pasta"
          message={removingFolder.dashboards.length > 0
            ? `Excluir a pasta "${removingFolder.name}"? As ${removingFolder.dashboards.length} dashboard(s) dentro dela saem do menu junto, para todo mundo que tem acesso.`
            : `Excluir a pasta "${removingFolder.name}"?`}
          confirmLabel="Excluir"
          danger
          onConfirm={() => void removeFolder(removingFolder)}
          onCancel={() => setRemovingFolder(null)}
        />
      )}
      {removing && (
        <ConfirmDialog
          title="Remover dashboard"
          message={`Remover a dashboard "${removing.dashboard.name}"? Todas as guias e widgets dentro dela serão perdidos.`}
          confirmLabel="Remover"
          danger
          onConfirm={() => void remove(removing)}
          onCancel={() => setRemoving(null)}
        />
      )}
    </aside>
  )
}
