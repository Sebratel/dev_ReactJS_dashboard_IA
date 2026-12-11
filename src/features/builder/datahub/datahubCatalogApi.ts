// Conjuntos do Data Hub que a pessoa logada lê lá (GET /api/datahub/catalog)
// e "trazer para a pasta" (POST /api/datahub/sources). O servidor pede ao
// Data Hub em nome de quem está logado (server/datahubDelegation.mjs): não há
// link nem token para colar, e a permissão é a do Data Hub.
import { apiFetch, ApiError } from '@/lib/apiClient'

export interface DatahubDataset {
  slug: string
  name: string
  description: string
  kind: string
  official: boolean
  tags: string[]
  fieldCount: number | null
  rowCount: number | null
  lastSyncAt: string | null
  // Já é fonte aqui. `inFolder`: já está nesta pasta.
  source: { id: string; key: string; enabled: boolean; inFolder: boolean } | null
}

export type DatahubCatalog =
  | { configured: true; datasets: DatahubDataset[] }
  | { configured: false; message: string; datasets: [] }

async function parse<T>(res: Response): Promise<T> {
  let body: any = null
  try { body = await res.json() } catch { /* sem corpo */ }
  if (!res.ok) throw new ApiError(res.status, body?.error || `Erro ${res.status} no servidor.`)
  return body as T
}

// `folderId` null (Configurações, administrador): sem pasta — `inFolder` vem
// verdadeiro para todo conjunto que já é fonte aqui.
export async function fetchDatahubCatalog(folderId: string | null): Promise<DatahubCatalog> {
  const query = folderId ? `?folderId=${encodeURIComponent(folderId)}` : ''
  const res = await apiFetch(`/api/datahub/catalog${query}`)
  return parse<DatahubCatalog>(res)
}

// Devolve a chave da fonte (a mesma de GET /api/sources), para já marcá-la.
// `folderId` null: só administrador — a fonte nova vale em todas as pastas.
export async function attachDatahubDataset(slug: string, folderId: string | null): Promise<{ key: string; created: boolean }> {
  const res = await apiFetch('/api/datahub/sources', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug, folderId }),
  })
  const body = await parse<{ key: string; created: boolean }>(res)
  return { key: body.key, created: body.created }
}
