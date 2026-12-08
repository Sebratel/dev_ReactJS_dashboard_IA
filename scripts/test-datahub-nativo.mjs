// ─────────────────────────────────────────────────────────────────────────
// Conjuntos do Data Hub com ACESSO DE QUEM VÊ. Roda com: npm run test:datahub
//
// Parte 1, sem rede: o token de delegação (server/datahubDelegation.mjs).
// Sem segredo, recusa. Com segredo, sai HS256 com a chave DERIVADA (o segredo
// cru não confere), iss dashia / aud data-hub, 3 min, reaproveitado para a
// mesma pessoa e diferente para outra.
//
// Parte 2: a API REAL (scripts/lib/harness.mjs) apontando para um Data Hub
// FALSO em 127.0.0.1, que confere o token como o de verdade e tem permissão
// por pessoa. Prova que:
//   - o catálogo mostra a cada um só o que ele lê no Data Hub;
//   - trazer um conjunto para a pasta pede quem monta na pasta E acesso lá,
//     e o mesmo conjunto em outra pasta não vira outra fonte;
//   - a lista de fontes, o gráfico e os valores de filtro chegam ao Data Hub
//     EM NOME de quem está logado (a identidade atravessa o Express e o motor
//     de widgets até a consulta);
//   - quem não lê o conjunto no Data Hub não vê a fonte nem o gráfico, mesmo
//     com o resultado de outra pessoa no cache;
//   - acesso revogado lá deixa de valer aqui em até DHUB_CATALOG_CACHE_SECONDS;
//   - a fonte não tem token, e editar só renomeia.
//
// Segredos, e-mails e dados são fictícios. Não toca em data/ nem na rede de fora.
// ─────────────────────────────────────────────────────────────────────────
import { createHmac } from 'node:crypto'
import http from 'node:http'

let total = 0
let falhas = 0
function check(nome, ok, detalhe = '') {
  total++
  if (!ok) falhas++
  console.log(`${ok ? '  ok  ' : ' FALHA'} ${nome}${!ok && detalhe ? ` — ${detalhe}` : ''}`)
}

const SEGREDO = 'segredo-da-ligacao-paineis-data-hub-so-para-teste-0123456789'
const chaveDerivada = (s = SEGREDO) => createHmac('sha256', s).update('dashia-delegacao-v1').digest()

function abrir(token, chave = chaveDerivada()) {
  const [h, p, s] = String(token).split('.')
  if (!h || !p || !s) return null
  const esperado = createHmac('sha256', chave).update(`${h}.${p}`).digest('base64url')
  if (s !== esperado) return null
  const header = JSON.parse(Buffer.from(h, 'base64url').toString())
  if (header.alg !== 'HS256') return null
  return JSON.parse(Buffer.from(p, 'base64url').toString())
}

// ─── Parte 1: o token ───────────────────────────────────────────────────────
console.log('\nToken de delegação')
process.env.DATAHUB_SSO_SECRET = ''
const del = await import('../server/datahubDelegation.mjs')
let erroSemSegredo = ''
try { del.delegationToken({ email: 'ana@sebratel.com.br' }) } catch (e) { erroSemSegredo = e.message }
check('sem DATAHUB_SSO_SECRET: recusa e diz qual variável', /DATAHUB_SSO_SECRET/.test(erroSemSegredo), erroSemSegredo)

process.env.DATAHUB_SSO_SECRET = SEGREDO
del.__resetDelegationCache()
const tAna = del.delegationToken({ email: 'Ana@Sebratel.com.br', name: 'Ana' })
const pAna = abrir(tAna)
check('assinado com a chave derivada', !!pAna)
check('… e NÃO com o segredo cru', abrir(tAna, SEGREDO) === null)
check('iss dashia, aud data-hub, e-mail em minúsculas', pAna?.iss === 'dashia' && pAna?.aud === 'data-hub' && pAna?.email === 'ana@sebratel.com.br' && pAna?.sub === 'ana@sebratel.com.br')
check('validade de 3 min', pAna && pAna.exp - pAna.iat === 180)
check('mesma pessoa: o mesmo token enquanto falta mais de 1 min', del.delegationToken({ email: 'ana@sebratel.com.br' }) === tAna)
check('outra pessoa: outro token', abrir(del.delegationToken({ email: 'bruno@sebratel.com.br' }))?.email === 'bruno@sebratel.com.br')
let erroSemPessoa = ''
try { del.delegationToken({}) } catch (e) { erroSemPessoa = e.message }
check('sem ninguém logado: recusa', /ninguém logado/.test(erroSemPessoa), erroSemPessoa)

// ─── Parte 2: Data Hub falso + API real ─────────────────────────────────────
const { iniciarHarness, gerarProtocolos } = await import('./lib/harness.mjs')

const ADMIN = 'admin.carga@sebratel.com.br' // o ADMIN_EMAIL do harness
const ANA = 'ana.leitora@sebratel.com.br'
const BRUNO = 'bruno.semacesso@sebratel.com.br'

const LINHAS = gerarProtocolos(300)
const CAMPOS = [
  { key: 'Protocolo', label: 'Protocolo', type: 'text', description: 'Número do protocolo no ERP' },
  { key: 'Data abertura', label: 'Data abertura', type: 'date', description: null },
  { key: 'Status', label: 'Status', type: 'text', description: 'Situação do protocolo hoje' },
  { key: 'Cidade', label: 'Cidade', type: 'text', description: null },
  { key: 'Base', label: 'Base', type: 'text', description: null },
  { key: 'Valor', label: 'Valor', type: 'number', description: 'Valor cobrado, em reais' },
  { key: 'Cliente', label: 'Cliente', type: 'text', description: null },
  { key: 'Prioridade', label: 'Prioridade', type: 'number', description: null },
]
const leitores = {
  'protocolos-dh': new Set([ANA, ADMIN]),
  'segredo-dh': new Set([ADMIN]),
}
const NOMES = { 'protocolos-dh': 'Protocolos (Data Hub)', 'segredo-dh': 'Conjunto restrito' }
const pedidos = [] // { method, path, email }

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

// O QueryDef do jeito que a leitura direta manda: sem select, linhas cruas;
// com select/groupBy, contagem e soma por grupo.
function consultar(def) {
  let rows = LINHAS
  for (const f of def.filters ?? []) {
    const lista = Array.isArray(f.value) ? f.value.map(String) : [String(f.value)]
    if (f.op === 'in') rows = rows.filter((r) => lista.includes(String(r[f.field] ?? '')))
    else if (f.op === 'not_in') rows = rows.filter((r) => !lista.includes(String(r[f.field] ?? '')))
    else if (f.op === '=') rows = rows.filter((r) => String(r[f.field]) === lista[0])
    else if (f.op === 'not_null') rows = rows.filter((r) => r[f.field] != null && r[f.field] !== '')
  }
  const tipo = new Map(CAMPOS.map((c) => [c.key, c.type]))
  if (!def.select) {
    const out = rows.slice(0, def.limit ?? 100)
    return { columns: CAMPOS.map((c) => ({ name: c.key, type: c.type })), rows: out, total: rows.length }
  }
  const dims = def.select.filter((s) => typeof s === 'string')
  const aggs = def.select.filter((s) => typeof s === 'object')
  const grupos = new Map()
  for (const r of rows) {
    const k = JSON.stringify(dims.map((d) => r[d]))
    if (!grupos.has(k)) grupos.set(k, { base: Object.fromEntries(dims.map((d) => [d, r[d]])), linhas: [] })
    grupos.get(k).linhas.push(r)
  }
  let out = [...grupos.values()].map(({ base, linhas }) => {
    const o = { ...base }
    for (const a of aggs) {
      if (a.agg === 'count') o[a.as] = String(a.field ? linhas.filter((l) => l[a.field] != null).length : linhas.length)
      else if (a.agg === 'count_distinct') o[a.as] = String(new Set(linhas.map((l) => l[a.field])).size)
      else if (a.agg === 'sum') o[a.as] = linhas.reduce((s, l) => s + Number(l[a.field] ?? 0), 0)
      else o[a.as] = null
    }
    return o
  })
  for (const ob of [...(def.orderBy ?? [])].reverse()) {
    out = [...out].sort((x, y) => {
      const a = x[ob.field]; const b = y[ob.field]
      const na = Number(a); const nb = Number(b)
      const c = Number.isFinite(na) && Number.isFinite(nb) ? na - nb : String(a).localeCompare(String(b))
      return ob.dir === 'desc' ? -c : c
    })
  }
  if (def.limit) out = out.slice(0, def.limit)
  const columns = [...dims.map((d) => ({ name: d, type: tipo.get(d) ?? 'text' })), ...aggs.map((a) => ({ name: a.as, type: 'number' }))]
  return { columns, rows: out }
}

const falso = http.createServer((req, res) => {
  let corpo = ''
  req.on('data', (c) => { corpo += c })
  req.on('end', () => {
    const url = new URL(req.url, 'http://x')
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')
    const p = m ? abrir(m[1]) : null
    const agora = Math.floor(Date.now() / 1000)
    const valido = p && p.iss === 'dashia' && p.aud === 'data-hub' && p.exp > agora && p.exp - p.iat <= 300
    pedidos.push({ method: req.method, path: url.pathname, email: valido ? p.email : null })
    if (!valido) return json(res, 401, { error: 'Sessão inválida ou expirada. Entre novamente.' })
    const email = p.email
    if (req.method === 'GET' && url.pathname === '/api/v1/datasets') {
      return json(res, 200, {
        datasets: Object.keys(leitores).filter((s) => leitores[s].has(email)).map((slug) => ({
          slug, name: NOMES[slug], description: `Descrição de ${slug}`, kind: 'source', official: slug === 'protocolos-dh',
          tags: [], fieldCount: CAMPOS.length, rowCount: LINHAS.length, lastSyncAt: '2026-12-08T10:00:00Z',
        })),
      })
    }
    const det = /^\/api\/v1\/datasets\/([^/]+)$/.exec(url.pathname)
    const qry = /^\/api\/v1\/datasets\/([^/]+)\/query$/.exec(url.pathname)
    const slug = decodeURIComponent((det ?? qry)?.[1] ?? '')
    if (!leitores[slug]) return json(res, 404, { error: 'Conjunto de dados não encontrado.' })
    if (!leitores[slug].has(email)) return json(res, 403, { error: 'Você não tem acesso a este conjunto de dados.' })
    if (req.method === 'GET' && det) {
      return json(res, 200, { dataset: { slug, name: NOMES[slug], description: '', fields: [...CAMPOS, { key: 'interno', label: 'interno', type: 'text', hidden: true }] } })
    }
    if (req.method === 'POST' && qry) return json(res, 200, consultar(JSON.parse(corpo || '{}')))
    return json(res, 404, { error: 'Rota não encontrada.' })
  })
})
await new Promise((ok) => falso.listen(0, '127.0.0.1', ok))
const DH = `http://127.0.0.1:${falso.address().port}`

console.log('\nAPI real com o Data Hub falso')
const h = await iniciarHarness({
  rows: 20,
  env: { DATAHUB_SSO_SECRET: SEGREDO, DHUB_BASE_URL: DH, DHUB_CATALOG_CACHE_SECONDS: '5' },
})
try {
  const ck = { admin: await h.entrar(ADMIN), ana: await h.entrar(ANA), bruno: await h.entrar(BRUNO) }
  const api = async (quem, method, caminho, corpo) => {
    const r = await fetch(h.base + caminho, {
      method,
      headers: { cookie: ck[quem], ...(corpo ? { 'content-type': 'application/json' } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    })
    return { status: r.status, body: await r.json().catch(() => null) }
  }
  const pasta = h.abertaId

  const catAna = await api('ana', 'GET', `/api/datahub/catalog?folderId=${pasta}`)
  check('catálogo: configurado e só o que a Ana lê', catAna.status === 200 && catAna.body.configured === true
    && catAna.body.datasets.map((d) => d.slug).join() === 'protocolos-dh', JSON.stringify(catAna.body))
  const catAdmin = await api('admin', 'GET', '/api/datahub/catalog')
  check('… o admin lê os dois', catAdmin.body?.datasets?.length === 2)
  const catBruno = await api('bruno', 'GET', '/api/datahub/catalog')
  check('… o Bruno não lê nenhum', catBruno.status === 200 && catBruno.body.datasets.length === 0)
  check('… cada catálogo foi pedido em nome de quem estava logado',
    [ANA, ADMIN, BRUNO].every((e) => pedidos.some((p) => p.path === '/api/v1/datasets' && p.email === e)))

  const brunoTraz = await api('bruno', 'POST', '/api/datahub/sources', { slug: 'protocolos-dh', folderId: pasta })
  check('trazer para a pasta sem montar nela → 403', brunoTraz.status === 403, JSON.stringify(brunoTraz.body))
  const semPasta = await api('ana', 'POST', '/api/datahub/sources', { slug: 'protocolos-dh' })
  check('sem pasta, só admin → 400 para a Ana', semPasta.status === 400)

  const mg = await api('admin', 'PUT', `/api/workspace/folders/${pasta}/managers`, { managers: [ANA] })
  check('(preparo) Ana gerencia a pasta aberta', mg.status === 200, JSON.stringify(mg.body))

  const anaSegredo = await api('ana', 'POST', '/api/datahub/sources', { slug: 'segredo-dh', folderId: pasta })
  check('conjunto que a Ana não lê no Data Hub → 403 com a mensagem de lá', anaSegredo.status === 403 && /não tem acesso/.test(anaSegredo.body?.error ?? ''), JSON.stringify(anaSegredo.body))

  const traz = await api('ana', 'POST', '/api/datahub/sources', { slug: 'protocolos-dh', folderId: pasta })
  check('Ana traz o conjunto: 201, sem token, acesso de quem vê', traz.status === 201 && traz.body.created === true
    && traz.body.source.auth === 'user' && traz.body.source.hasToken === false && traz.body.source.readMode === 'direct'
    && traz.body.source.label === 'Protocolos (Data Hub)', JSON.stringify(traz.body))
  const KEY = traz.body.key
  const de_novo = await api('ana', 'POST', '/api/datahub/sources', { slug: 'protocolos-dh', folderId: pasta })
  check('trazer de novo: a mesma fonte (200, created false)', de_novo.status === 200 && de_novo.body.created === false && de_novo.body.key === KEY)
  const outraPasta = await api('admin', 'POST', '/api/datahub/sources', { slug: 'protocolos-dh', folderId: h.restritaId })
  const lista = await api('admin', 'GET', '/api/lakehouse-sources')
  const fonte = lista.body.sources.find((s) => s.id === traz.body.source.id)
  check('em outra pasta: a mesma fonte, com as duas pastas', outraPasta.body?.key === KEY && lista.body.sources.filter((s) => s.auth === 'user').length === 1
    && fonte.folderIds.includes(pasta) && fonte.folderIds.includes(h.restritaId), JSON.stringify(fonte))
  const catDepois = await api('ana', 'GET', `/api/datahub/catalog?folderId=${pasta}`)
  check('o catálogo marca que o conjunto já está na pasta', catDepois.body.datasets[0]?.source?.inFolder === true && catDepois.body.datasets[0]?.source?.key === KEY)

  const fontesAna = await api('ana', 'GET', `/api/sources?folderId=${pasta}`)
  const defAna = fontesAna.body?.sources?.find((s) => s.key === KEY)
  check('lista de fontes da Ana: a fonte, com os campos de lá', !!defAna && defAna.fields.length === CAMPOS.length && defAna.delegated === true, JSON.stringify(defAna)?.slice(0, 300))
  check('… o campo oculto de lá não aparece', !defAna?.fields.some((f) => f.key === 'interno'))
  check('… e a descrição do campo vem do Data Hub', defAna?.fields.find((f) => f.key === 'Valor')?.description === 'Valor cobrado, em reais')
  const fontesBruno = await api('bruno', 'GET', `/api/sources?folderId=${pasta}`)
  check('lista de fontes do Bruno: a fonte não existe para ele', fontesBruno.status === 200 && !fontesBruno.body.sources.some((s) => s.key === KEY))

  const widget = { id: 'w1', type: 'bar', title: 'Por cidade', source: KEY, dimensions: ['Cidade'], measures: [{ agg: 'count' }] }
  const antes = pedidos.length
  const gAna = await api('ana', 'POST', '/api/widget-data', { widget })
  const pontos = gAna.body?.data?.points ?? []
  const esperado = {}
  for (const r of LINHAS) esperado[r.Cidade] = (esperado[r.Cidade] ?? 0) + 1
  check('gráfico da Ana: contagem por cidade igual à base', gAna.status === 200 && pontos.length === Object.keys(esperado).length
    && pontos.every((p) => esperado[p.label] === p.value), JSON.stringify(gAna.body)?.slice(0, 300))
  const consultasAna = pedidos.slice(antes).filter((p) => p.path.endsWith('/query'))
  check('… a consulta foi ao Data Hub em nome da Ana', consultasAna.length > 0 && consultasAna.every((p) => p.email === ANA), JSON.stringify(consultasAna))

  const antesBruno = pedidos.length
  const gBruno = await api('bruno', 'POST', '/api/widget-data', { widget })
  check('o mesmo gráfico pelo Bruno: recusado, mesmo com o resultado da Ana no cache', gBruno.status === 400 && /não tem acesso/.test(gBruno.body?.error ?? ''), JSON.stringify(gBruno.body))
  check('… e nenhuma consulta saiu em nome dele', !pedidos.slice(antesBruno).some((p) => p.path.endsWith('/query')))

  const vAna = await api('ana', 'POST', '/api/field-values', { source: KEY, field: 'Status' })
  check('valores de filtro também em nome da Ana', vAna.status === 200 && vAna.body.values.includes('Concluído'), JSON.stringify(vAna.body)?.slice(0, 200))

  const ren = await api('admin', 'PUT', `/api/lakehouse-sources/${traz.body.source.id}`, { label: 'Protocolos', token: 'dhub_nao_deveria_entrar', readMode: 'copy' })
  check('editar só renomeia (token e cópia ignorados)', ren.status === 200 && ren.body.source.label === 'Protocolos' && ren.body.source.hasToken === false && ren.body.source.readMode === 'direct', JSON.stringify(ren.body))

  leitores['protocolos-dh'].delete(ANA)
  await new Promise((ok) => setTimeout(ok, 5_600))
  const revogado = await api('ana', 'POST', '/api/widget-data', { widget })
  check('acesso revogado no Data Hub: deixa de valer aqui em até 5 s', revogado.status === 400 && /não tem acesso/.test(revogado.body?.error ?? ''), JSON.stringify(revogado.body))
  const fontesRevogada = await api('ana', 'GET', `/api/sources?folderId=${pasta}`)
  check('… e some da lista de fontes dela', !fontesRevogada.body.sources.some((s) => s.key === KEY))

  check('o Data Hub falso nunca recebeu pedido sem token válido', pedidos.every((p) => p.email))
} finally {
  await h.parar()
  falso.close()
}

console.log(`\n${total - falhas}/${total} verificações passaram.`)
if (falhas) process.exit(1)
