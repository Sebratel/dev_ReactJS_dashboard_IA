// ─────────────────────────────────────────────────────────────────────────
// O Data Hub visto por QUEM ESTÁ LOGADO aqui: catálogo, detalhe de um conjunto
// e consulta agregada, cada chamada com o token de delegação da pessoa (ver
// datahubDelegation.mjs). Lá vale a permissão dela; um conjunto que ela não lê
// no Data Hub não aparece nem consulta aqui.
//
// Rotas do Data Hub usadas (as únicas que a delegação alcança lá):
//   GET  /api/v1/datasets              → conjuntos que a pessoa pode ler
//   GET  /api/v1/datasets/:slug        → campos, descrições (sem oculto)
//   POST /api/v1/datasets/:slug/query  → QueryDef → { columns, rows, total }
// A consulta lá roda mascarada para todos (como a API pública), então o
// resultado de um mesmo QueryDef é igual para qualquer pessoa com acesso: o
// cache de datahubQuery.mjs continua compartilhado, e quem pede é conferido
// aqui antes (viewerCanRead).
//
// Cache por pessoa, curto: a permissão revogada lá deixa de valer aqui em até
// CATALOG_TTL_MS.
// ─────────────────────────────────────────────────────────────────────────
import { logger } from './logger.mjs'
import { delegationToken } from './datahubDelegation.mjs'
import { DEFAULT_BASE_URL } from './lakehouseSources.mjs'

const CATALOG_TTL_MS = Math.max(5, Number(process.env.DHUB_CATALOG_CACHE_SECONDS) || 60) * 1000
const CACHE_MAX = 2000
const TIMEOUT_MS = Math.max(5_000, Number(process.env.DHUB_TIMEOUT_MS) || 30_000)
// A consulta de painel lá é cortada em 30 s; a folga cobre rede e fila.
const QUERY_TIMEOUT_MS = Math.max(5_000, Number(process.env.DHUB_QUERY_TIMEOUT_MS) || 45_000)

/** A pessoa não lê este conjunto no Data Hub (403 de lá, ou fora do catálogo dela). */
export class DatahubAccessError extends Error {}

export function datahubBaseUrl() {
  return DEFAULT_BASE_URL
}

const cache = new Map() // chave → { at, value }
function cached(key) {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CATALOG_TTL_MS) return hit.value
  return undefined
}
function remember(key, value) {
  cache.set(key, { at: Date.now(), value })
  if (cache.size > CACHE_MAX) {
    const now = Date.now()
    for (const [k, v] of cache) if (now - v.at >= CATALOG_TTL_MS) cache.delete(k)
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
  }
  return value
}

/** Esquece o que está em cache (de uma pessoa, ou de todas). */
export function forgetDatahubCatalog(email) {
  if (!email) { cache.clear(); return }
  const prefix = `${String(email).toLowerCase()}|`
  for (const k of [...cache.keys()]) if (k.startsWith(prefix)) cache.delete(k)
}

// Resposta de erro do Data Hub → Error com a mensagem que ajuda. Corpo que não
// é JSON quase sempre é proxy ou firewall no caminho, não o Data Hub.
async function failure(res, url) {
  const corpo = await res.text().catch(() => '')
  let detail = ''
  try { detail = JSON.parse(corpo)?.error || '' } catch { /* corpo não-JSON */ }
  if (!detail) {
    const trecho = corpo.replace(/\s+/g, ' ').trim().slice(0, 160)
    logger.error(`[data-hub] ${res.status} em ${url.origin}${url.pathname} sem JSON de erro — corpo: ${trecho || '(vazio)'}`)
    return new Error(
      `O Data Hub respondeu ${res.status}, mas o corpo não é JSON: quem respondeu foi algo no caminho (proxy ou firewall), não ele.` +
      (trecho ? ` Começo da resposta: "${trecho}".` : ''),
    )
  }
  if (res.status === 401) {
    return new Error(
      'O Data Hub não aceitou a ligação com os Painéis. Confira se DATAHUB_SSO_SECRET daqui é o mesmo ' +
      `DASHIA_SSO_SECRET de lá e se o Data Hub já tem a delegação dos Painéis. (${detail})`,
    )
  }
  if (res.status === 403) return new DatahubAccessError(detail)
  return new Error(`${detail} (HTTP ${res.status} no Data Hub)`)
}

async function call(viewer, method, path, { body, timeoutMs = TIMEOUT_MS } = {}) {
  const url = new URL(path, datahubBaseUrl())
  let res
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${delegationToken(viewer)}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (e) {
    const reason = e?.name === 'TimeoutError' || e?.name === 'AbortError'
      ? `sem resposta em ${Math.round(timeoutMs / 1000)}s` : (e?.message || 'falha de rede')
    throw new Error(`Não foi possível falar com o Data Hub em ${url.origin} (${reason}).`)
  }
  if (!res.ok) throw await failure(res, url)
  return res.json()
}

const emailOf = (viewer) => String(viewer?.email ?? '').toLowerCase()

/**
 * Conjuntos que `viewer` pode ler no Data Hub, como a lista de lá devolve
 * (slug, name, description, kind, official, tags, fieldCount, rowCount,
 * lastSyncAt, updatedAt).
 */
export async function listDatahubCatalog(viewer) {
  const key = `${emailOf(viewer)}|catalogo`
  const hit = cached(key)
  if (hit) return hit
  const body = await call(viewer, 'GET', '/api/v1/datasets')
  return remember(key, Array.isArray(body?.datasets) ? body.datasets : [])
}

/** Detalhe de um conjunto (com os campos), ou DatahubAccessError. */
export async function describeDatahubDataset(viewer, slug) {
  const key = `${emailOf(viewer)}|detalhe|${slug}`
  const hit = cached(key)
  if (hit) return hit
  const body = await call(viewer, 'GET', `/api/v1/datasets/${encodeURIComponent(slug)}`)
  if (!body?.dataset) throw new Error(`Resposta inesperada do Data Hub para "${slug}" (sem o conjunto).`)
  const dataset = { ...body.dataset, fields: (body.dataset.fields ?? []).filter((f) => !f.hidden) }
  return remember(key, dataset)
}

/**
 * `viewer` lê `slug` no Data Hub? Primeiro pelo catálogo dele (uma chamada
 * serve a tela inteira); um slug antigo (conjunto renomeado lá) não aparece na
 * lista, então quem decide nesse caso é o detalhe, que lá resolve o apelido.
 */
export async function viewerCanRead(viewer, slug) {
  const catalogo = await listDatahubCatalog(viewer)
  if (catalogo.some((d) => d.slug === slug)) return true
  const key = `${emailOf(viewer)}|pode|${slug}`
  const hit = cached(key)
  if (hit !== undefined) return hit
  try {
    await describeDatahubDataset(viewer, slug)
    return remember(key, true)
  } catch (e) {
    if (e instanceof DatahubAccessError || /não encontrado/i.test(e.message)) return remember(key, false)
    throw e
  }
}

/** Consulta agregada em nome de `viewer` → { columns, rows, total }. */
export async function queryDatahubAsViewer(viewer, slug, def) {
  const body = await call(viewer, 'POST', `/api/v1/datasets/${encodeURIComponent(slug)}/query`, {
    body: def, timeoutMs: QUERY_TIMEOUT_MS,
  })
  if (!Array.isArray(body?.rows)) throw new Error(`Resposta inesperada do Data Hub para "${slug}" (sem a lista "rows").`)
  return body
}
