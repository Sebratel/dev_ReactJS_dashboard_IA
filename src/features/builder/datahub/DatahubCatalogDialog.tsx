// "Trazer do Data Hub": lista o que a pessoa lê no Data Hub e põe o conjunto
// escolhido nesta pasta, com um clique. Substitui o link + token que alguém
// tinha de colar em Configurações. Quem abre a dashboard depois vê com o
// próprio acesso de lá (ver server/datahubQuery.mjs::assertViewerReads).
import { useEffect, useMemo, useState } from 'react'
import { Check, Database, Loader2, Plus, Search, ShieldCheck, X } from 'lucide-react'
import { ModalPortal } from '@/components/ui/ModalPortal'
import { cn } from '@/utils/cn'
import { ApiError } from '@/lib/apiClient'
import { attachDatahubDataset, fetchDatahubCatalog, type DatahubDataset } from './datahubCatalogApi'

const fmt = new Intl.NumberFormat('pt-BR')

export function DatahubCatalogDialog({ folderId, onAdded, onClose }: {
  folderId: string
  // Chamado com a chave da fonte já cadastrada: quem abriu recarrega as
  // fontes e marca esta.
  onAdded: (sourceKey: string) => Promise<void> | void
  onClose: () => void
}) {
  const [datasets, setDatasets] = useState<DatahubDataset[] | null>(null)
  const [offMessage, setOffMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busySlug, setBusySlug] = useState<string | null>(null)
  const [query, setQuery] = useState('')

  useEffect(() => {
    let alive = true
    fetchDatahubCatalog(folderId)
      .then((c) => {
        if (!alive) return
        if (c.configured) setDatasets(c.datasets)
        else { setOffMessage(c.message); setDatasets([]) }
      })
      .catch((e) => { if (alive) { setError(e instanceof ApiError ? e.message : 'Não foi possível ler o Data Hub.'); setDatasets([]) } })
    return () => { alive = false }
  }, [folderId])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = datasets ?? []
    const hit = q
      ? list.filter((d) => [d.name, d.slug, d.description, ...d.tags].some((t) => t?.toLowerCase().includes(q)))
      : list
    // Oficiais primeiro; dentro de cada grupo, por nome.
    return [...hit].sort((a, b) => Number(b.official) - Number(a.official) || a.name.localeCompare(b.name, 'pt-BR'))
  }, [datasets, query])

  const add = async (d: DatahubDataset) => {
    setBusySlug(d.slug)
    setError(null)
    try {
      const { key } = await attachDatahubDataset(d.slug, folderId)
      setDatasets((list) => list?.map((x) => (x.slug === d.slug
        ? { ...x, source: { id: x.source?.id ?? '', key, enabled: true, inFolder: true } }
        : x)) ?? null)
      await onAdded(key)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não foi possível trazer o conjunto.')
    } finally {
      setBusySlug(null)
    }
  }

  return (
    <ModalPortal>
      <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
        <div className="flex max-h-[80vh] w-full max-w-lg flex-col rounded-lg border border-app-border bg-app-card shadow-card-lg">
          <div className="flex items-start gap-2.5 border-b border-app-border px-4 py-3">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-brand-blue/15 text-brand-blue">
              <Database size={14} />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="text-[13px] font-bold text-gray-100">Trazer do Data Hub</h2>
              <p className="text-[11px] leading-snug text-gray-400">
                Só aparece o que você lê lá. Quem abrir a dashboard vê com o próprio acesso.
              </p>
            </div>
            <button onClick={onClose} className="rounded-md p-1 text-gray-500 hover:text-gray-200" aria-label="Fechar"><X size={14} /></button>
          </div>

          <div className="border-b border-app-border px-4 py-2.5">
            <label className="flex h-9 items-center gap-1.5 rounded-md border border-app-border bg-app-surface px-2.5">
              <Search size={12} className="shrink-0 text-gray-500" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar por nome, descrição ou etiqueta…"
                className="min-w-0 flex-1 bg-transparent text-[12px] text-gray-200 outline-none placeholder:text-gray-500"
              />
            </label>
          </div>

          <div className="min-h-[8rem] flex-1 space-y-1 overflow-y-auto px-4 py-2.5">
            {datasets === null && (
              <p className="flex items-center gap-1.5 py-6 text-[12px] text-gray-400"><Loader2 size={13} className="animate-spin" /> Lendo o Data Hub…</p>
            )}
            {offMessage && <p className="py-4 text-[12px] text-amber-300">{offMessage}</p>}
            {datasets !== null && !offMessage && !error && datasets.length === 0 && (
              <p className="py-4 text-[12px] text-gray-400">Você ainda não lê nenhum conjunto no Data Hub. Peça acesso ao dono do conjunto lá.</p>
            )}
            {datasets !== null && datasets.length > 0 && visible.length === 0 && (
              <p className="py-4 text-[12px] text-gray-400">Nenhum conjunto com esse nome.</p>
            )}
            {visible.map((d) => {
              const here = !!d.source?.inFolder && d.source.enabled
              const off = !!d.source && !d.source.enabled
              const busy = busySlug === d.slug
              const meta = [
                d.fieldCount != null ? `${d.fieldCount} campos` : null,
                d.rowCount != null ? `${fmt.format(d.rowCount)} linhas` : null,
              ].filter(Boolean).join(' · ')
              return (
                <div key={d.slug} className="flex items-center gap-2.5 rounded-md border border-app-border bg-app-surface/50 px-2.5 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 truncate text-[12px] font-medium text-gray-100">
                      <span className="truncate" title={d.name}>{d.name}</span>
                      {d.official && (
                        <span className="flex shrink-0 items-center gap-0.5 rounded bg-emerald-500/15 px-1 text-[9px] font-semibold text-emerald-400" title="Conjunto oficial no Data Hub">
                          <ShieldCheck size={9} /> Oficial
                        </span>
                      )}
                    </p>
                    {d.description && <p className="truncate text-[11px] text-gray-400" title={d.description}>{d.description}</p>}
                    {meta && <p className="text-[10px] text-gray-500">{meta}</p>}
                  </div>
                  {here ? (
                    <span className="flex h-7 shrink-0 items-center gap-1 px-2 text-[11px] font-medium text-emerald-400"><Check size={12} /> Na pasta</span>
                  ) : off ? (
                    <span className="h-7 shrink-0 px-2 text-[11px] leading-7 text-gray-500" title="Um administrador desativou esta fonte em Configurações">Desativada</span>
                  ) : (
                    <button
                      onClick={() => add(d)}
                      disabled={busySlug !== null}
                      className={cn(
                        'flex h-7 shrink-0 items-center gap-1 rounded-md bg-brand-blue px-2.5 text-[11px] font-semibold text-white hover:bg-brand-blueLight',
                        'disabled:pointer-events-none disabled:opacity-50',
                      )}
                    >
                      {busy ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />} Adicionar
                    </button>
                  )}
                </div>
              )
            })}
          </div>

          {error && <p className="border-t border-app-border px-4 py-2 text-[11px] text-rose-400">{error}</p>}
        </div>
      </div>
    </ModalPortal>
  )
}
