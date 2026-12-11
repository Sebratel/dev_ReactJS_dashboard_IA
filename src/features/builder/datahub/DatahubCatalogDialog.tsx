// "Trazer do Data Hub": lista o que a pessoa lê no Data Hub e põe os conjuntos
// escolhidos nesta pasta. Marca um a um ou "Selecionar tudo" (o que a busca
// mostra) e traz de uma vez. É o único jeito de cadastrar fonte do Data Hub:
// na dashboard (pasta fixa) e em Configurações (o administrador escolhe a
// pasta, ou todas). Substituiu o link + token. Quem abre a dashboard depois vê
// com o próprio acesso de lá (ver server/datahubQuery.mjs::assertViewerReads).
import { useEffect, useMemo, useState } from 'react'
import { Check, Database, Loader2, Plus, Search, ShieldCheck, X } from 'lucide-react'
import { ModalPortal } from '@/components/ui/ModalPortal'
import { cn } from '@/utils/cn'
import { ApiError } from '@/lib/apiClient'
import { attachDatahubDataset, fetchDatahubCatalog, type DatahubDataset } from './datahubCatalogApi'

const fmt = new Intl.NumberFormat('pt-BR')
// Quantos conjuntos vão ao servidor ao mesmo tempo. Cada um é uma consulta ao
// Data Hub (o servidor confere que a pessoa lê o conjunto lá).
const PARALLEL = 3

const isHere = (d: DatahubDataset) => !!d.source?.inFolder && d.source.enabled
const isOff = (d: DatahubDataset) => !!d.source && !d.source.enabled
const canAdd = (d: DatahubDataset) => !isHere(d) && !isOff(d)

export function DatahubCatalogDialog({ folderId: initialFolderId, destinations, onAdded, onClose }: {
  // Pasta onde os conjuntos entram. null = todas as pastas (só administrador).
  folderId: string | null
  // Configurações: o administrador escolhe o destino aqui (id null = "Todas
  // as pastas"). Sem a lista, o destino é fixo (a pasta da dashboard).
  destinations?: { id: string | null; name: string }[]
  // Chamado uma vez, com as chaves das fontes que entraram (na ordem da
  // lista): quem abriu recarrega as fontes e marca estas.
  onAdded: (sourceKeys: string[]) => Promise<void> | void
  onClose: () => void
}) {
  const [folderId, setFolderId] = useState<string | null>(initialFolderId)
  const [datasets, setDatasets] = useState<DatahubDataset[] | null>(null)
  const [offMessage, setOffMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const busy = progress !== null
  // Sem pasta, o que já é fonte aqui está "cadastrado", não "na pasta".
  const hereLabel = folderId ? 'Na pasta' : 'Cadastrada'

  // Trocar o destino relê o catálogo (o que já está naquela pasta muda) e
  // desmarca tudo.
  useEffect(() => {
    let alive = true
    setDatasets(null)
    setOffMessage(null)
    setError(null)
    setSelected(new Set())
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

  // "Selecionar tudo" vale para o que a busca mostra e ainda não está na pasta.
  const visibleAddable = useMemo(() => visible.filter(canAdd), [visible])
  const allVisibleSelected = visibleAddable.length > 0 && visibleAddable.every((d) => selected.has(d.slug))
  const someVisibleSelected = visibleAddable.some((d) => selected.has(d.slug))
  // Marcado e ainda disponível (some da conta o que entrou ou foi desativado).
  const chosen = useMemo(
    () => visible.filter((d) => canAdd(d) && selected.has(d.slug))
      .concat((datasets ?? []).filter((d) => canAdd(d) && selected.has(d.slug) && !visible.includes(d))),
    [datasets, visible, selected],
  )
  const hiddenChosen = chosen.filter((d) => !visible.includes(d)).length

  const toggle = (slug: string) => setSelected((prev) => {
    const next = new Set(prev)
    if (next.has(slug)) next.delete(slug)
    else next.add(slug)
    return next
  })

  const toggleAllVisible = () => setSelected((prev) => {
    const next = new Set(prev)
    if (allVisibleSelected) visibleAddable.forEach((d) => next.delete(d.slug))
    else visibleAddable.forEach((d) => next.add(d.slug))
    return next
  })

  // Traz os marcados, alguns por vez. Um que falha não para os outros: no fim,
  // a tela lista quem não entrou e por quê.
  const addChosen = async () => {
    const list = chosen
    if (!list.length) return
    setError(null)
    setProgress({ done: 0, total: list.length })
    const keys = new Map<string, string>()
    const failures: string[] = []
    let next = 0
    const worker = async () => {
      while (next < list.length) {
        const d = list[next++]
        try {
          const { key } = await attachDatahubDataset(d.slug, folderId)
          keys.set(d.slug, key)
          setDatasets((all) => all?.map((x) => (x.slug === d.slug
            ? { ...x, source: { id: x.source?.id ?? '', key, enabled: true, inFolder: true } }
            : x)) ?? null)
          setSelected((prev) => { const s = new Set(prev); s.delete(d.slug); return s })
        } catch (e) {
          failures.push(`“${d.name}”: ${e instanceof ApiError ? e.message : 'falhou.'}`)
        } finally {
          setProgress((p) => (p ? { ...p, done: p.done + 1 } : p))
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(PARALLEL, list.length) }, worker))
    if (failures.length) {
      setError(`${failures.length === 1 ? 'Um conjunto não entrou' : `${failures.length} conjuntos não entraram`} — ${failures.join(' · ')}`)
    }
    try {
      const ordered = list.map((d) => keys.get(d.slug)).filter((k): k is string => !!k)
      if (ordered.length) await onAdded(ordered)
    } finally {
      setProgress(null)
    }
  }

  return (
    <ModalPortal>
      <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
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
            <button onClick={onClose} disabled={busy} className="rounded-md p-1 text-gray-500 hover:text-gray-200 disabled:opacity-40" aria-label="Fechar"><X size={14} /></button>
          </div>

          <div className="space-y-2 border-b border-app-border px-4 py-2.5">
            {destinations && destinations.length > 0 && (
              <label className="flex items-center gap-2 text-[11px] text-gray-400">
                <span className="shrink-0 font-medium">Entram em</span>
                <select
                  value={folderId ?? ''}
                  onChange={(e) => setFolderId(e.target.value || null)}
                  disabled={busy}
                  aria-label="Pasta de destino"
                  className="h-8 min-w-0 flex-1 rounded-md border border-app-border bg-app-surface px-2 text-[12px] text-gray-200 outline-none focus:border-brand-blue/50"
                >
                  {destinations.map((d) => <option key={d.id ?? ''} value={d.id ?? ''}>{d.name}</option>)}
                </select>
              </label>
            )}
            <label className="flex h-9 items-center gap-1.5 rounded-md border border-app-border bg-app-surface px-2.5">
              <Search size={12} className="shrink-0 text-gray-500" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar por nome, descrição ou etiqueta…"
                aria-label="Buscar conjunto"
                className="min-w-0 flex-1 bg-transparent text-[12px] text-gray-200 outline-none placeholder:text-gray-500"
              />
            </label>
            {visibleAddable.length > 0 && (
              <label className="flex h-6 w-fit cursor-pointer items-center gap-2 text-[11px] font-medium text-gray-300 hover:text-gray-100">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  ref={(el) => { if (el) el.indeterminate = someVisibleSelected && !allVisibleSelected }}
                  onChange={toggleAllVisible}
                  disabled={busy}
                  className="h-3.5 w-3.5 accent-brand-blue"
                />
                {query.trim() ? `Selecionar os ${visibleAddable.length} encontrados` : `Selecionar tudo (${visibleAddable.length})`}
              </label>
            )}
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
              const here = isHere(d)
              const off = isOff(d)
              const checked = selected.has(d.slug)
              const meta = [
                d.fieldCount != null ? `${d.fieldCount} campos` : null,
                d.rowCount != null ? `${fmt.format(d.rowCount)} linhas` : null,
              ].filter(Boolean).join(' · ')
              const body = (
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
              )
              if (!canAdd(d)) {
                return (
                  <div key={d.slug} className="flex items-center gap-2.5 rounded-md border border-app-border bg-app-surface/50 px-2.5 py-2">
                    <span className="w-3.5 shrink-0" />
                    {body}
                    {here ? (
                      <span className="flex h-7 shrink-0 items-center gap-1 px-2 text-[11px] font-medium text-emerald-400"><Check size={12} /> {hereLabel}</span>
                    ) : off ? (
                      <span className="h-7 shrink-0 px-2 text-[11px] leading-7 text-gray-500" title="Um administrador desativou esta fonte em Configurações">Desativada</span>
                    ) : null}
                  </div>
                )
              }
              return (
                <label
                  key={d.slug}
                  className={cn(
                    'flex cursor-pointer items-center gap-2.5 rounded-md border px-2.5 py-2 transition-colors',
                    checked ? 'border-brand-blue/60 bg-brand-blue/5' : 'border-app-border bg-app-surface/50 hover:border-app-borderLight',
                    busy && 'pointer-events-none',
                  )}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(d.slug)}
                    disabled={busy}
                    aria-label={`Selecionar ${d.name}`}
                    className="h-3.5 w-3.5 shrink-0 accent-brand-blue"
                  />
                  {body}
                </label>
              )
            })}
          </div>

          {error && <p className="border-t border-app-border px-4 py-2 text-[11px] text-rose-400">{error}</p>}

          <div className="flex items-center gap-2 border-t border-app-border px-4 py-2.5">
            <p className="min-w-0 flex-1 truncate text-[11px] text-gray-400">
              {busy
                ? `Trazendo ${progress.done} de ${progress.total}…`
                : chosen.length
                  ? `${chosen.length} selecionado(s)${hiddenChosen ? ` · ${hiddenChosen} fora da busca` : ''}`
                  : folderId ? 'Marque os conjuntos que vão para a pasta.' : 'Marque os conjuntos que viram fonte em todas as pastas.'}
            </p>
            {chosen.length > 0 && !busy && (
              <button type="button" onClick={() => setSelected(new Set())} className="h-8 shrink-0 px-2 text-[11px] text-gray-400 hover:text-gray-200">
                Limpar
              </button>
            )}
            <button
              type="button"
              onClick={() => void addChosen()}
              disabled={busy || chosen.length === 0}
              className={cn(
                'flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-brand-blue px-3 text-[12px] font-semibold text-white hover:bg-brand-blueLight',
                'disabled:pointer-events-none disabled:opacity-50',
              )}
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
              {chosen.length > 1 ? `Adicionar ${chosen.length}` : 'Adicionar'}
            </button>
          </div>
        </div>
      </div>
    </ModalPortal>
  )
}
