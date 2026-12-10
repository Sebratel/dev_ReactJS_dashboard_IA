// ─────────────────────────────────────────────────────────────────────────
// Mover dashboard entre pastas (POST .../dashboards/:did/move).
// Roda com: npm run test:mover
//
// Sobe a API REAL (scripts/lib/harness.mjs) e prova:
// - só quem gerencia as DUAS pastas move; o destino tem de existir e ser outro;
// - guia sendo editada (por outra pessoa ou por mim) barra a mudança;
// - fonte com token que não vale no destino: gerente é barrado; administrador
//   só move confirmando, e aí a fonte passa a valer lá;
// - fonte do Data Hub com acesso de quem vê entra na pasta sem perguntar;
// - a dashboard vai inteira (mesmo id, guias e medidas), sai da origem,
//   aparece no menu e a mudança fica na auditoria.
//
// E-mails e dados fictícios. Não toca em data/ nem na rede de fora.
// ─────────────────────────────────────────────────────────────────────────
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { iniciarHarness } from './lib/harness.mjs'

let total = 0
let falhas = 0
function check(nome, ok, detalhe = '') {
  total++
  if (!ok) falhas++
  console.log(`${ok ? '  ok  ' : ' FALHA'} ${nome}${!ok && detalhe ? ` — ${detalhe}` : ''}`)
}

const h = await iniciarHarness({ rows: 50 })
const D = h.dominio
const GERENTE = `gerente.mover@${D}`
const PADRAO = `padrao.mover@${D}`

const json = (r) => r.json().catch(() => null)
const comCk = (ck, init = {}) => ({ ...init, headers: { ...(init.headers ?? {}), cookie: ck, 'content-type': 'application/json' } })
const get = async (ck, caminho) => { const r = await fetch(h.base + caminho, comCk(ck)); return { status: r.status, body: await json(r) } }
const enviar = async (ck, metodo, caminho, corpo) => {
  const r = await fetch(h.base + caminho, comCk(ck, { method: metodo, body: corpo === undefined ? undefined : JSON.stringify(corpo) }))
  return { status: r.status, body: await json(r) }
}
const lerJson = (nome) => JSON.parse(readFileSync(join(h.dir, nome), 'utf8'))
const fontes = () => lerJson('lakehouseSources.json')
const pastaNoDisco = (id) => lerJson('workspace.json').folders.find((f) => f.id === id)

const mover = (ck, de, dash, corpo) => enviar(ck, 'POST', `/api/workspace/folders/${de}/dashboards/${dash}/move`, corpo)

try {
  const ADMIN = await h.entrar(h.adminEmail)
  const G = await h.entrar(GERENTE)
  const P = await h.entrar(PADRAO)
  await get(G, '/api/workspace/tree')
  await get(P, '/api/workspace/tree')
  const { abertaId: ABERTA, restritaId: RESTRITA, dashId: DASH, tabId: TAB, chave: CHAVE_TOKEN } = h

  // Fonte com token liberada só na pasta aberta; fonte do Data Hub "de quem vê"
  // também só nela (gravada direto no arquivo, como o POST /api/datahub/sources faria).
  const idToken = CHAVE_TOKEN.replace(/^dhub:/, '')
  let r = await enviar(ADMIN, 'PATCH', `/api/lakehouse-sources/${idToken}/folders`, { folderIds: [ABERTA] })
  check('preparo: fonte com token só na pasta aberta', r.status === 200, JSON.stringify(r.body))
  const delegada = {
    id: 'dh_delegada_teste', label: 'Delegada (teste)', baseUrl: 'http://127.0.0.1:9', datasetSlug: 'delegada',
    auth: 'user', tokenEnc: null, tokenHint: null, enabled: true, readMode: 'direct', folderIds: [ABERTA],
    createdBy: h.adminEmail, createdAt: new Date().toISOString(), updatedBy: null, updatedAt: null,
  }
  writeFileSync(join(h.dir, 'lakehouseSources.json'), JSON.stringify([...fontes(), delegada], null, 2))
  const CHAVE_DELEGADA = `dhub:${delegada.id}`

  // A dashboard usa as duas: filtro da guia na de token, medida na delegada.
  const ws = lerJson('workspace.json')
  const dash = ws.folders.find((f) => f.id === ABERTA).dashboards.find((d) => d.id === DASH)
  dash.tabs[0].filters = [{ id: 'f_status', source: CHAVE_TOKEN, field: 'Status', label: 'Status', type: 'select' }]
  dash.measures = [{ id: 'm_total', name: 'Total', source: CHAVE_DELEGADA, agg: 'count' }]
  // Segunda dashboard só com a fonte delegada.
  const aberta = ws.folders.find((f) => f.id === ABERTA)
  aberta.dashboards.push({
    ...JSON.parse(JSON.stringify(dash)), id: 'dash_so_delegada', name: 'Só delegada', order: 9,
    tabs: dash.tabs.map((t) => ({ ...JSON.parse(JSON.stringify(t)), id: 'tab_so_delegada', filters: [] })),
  })
  writeFileSync(join(h.dir, 'workspace.json'), JSON.stringify(ws, null, 2))

  console.log('Quem pode mover')
  r = await mover(P, ABERTA, DASH, { toFolderId: RESTRITA })
  check('padrão (não gerencia a origem) não move', r.status === 403, String(r.status))

  r = await enviar(ADMIN, 'PUT', `/api/workspace/folders/${ABERTA}/managers`, { managers: [GERENTE] })
  check('preparo: gerente da pasta aberta', r.status === 200, JSON.stringify(r.body))
  r = await mover(G, ABERTA, DASH, { toFolderId: RESTRITA })
  check('gerente da origem que não gerencia o destino não move', r.status === 403 && /gerencia/.test(r.body?.error ?? ''), JSON.stringify(r.body))

  r = await mover(ADMIN, ABERTA, DASH, { toFolderId: ABERTA })
  check('mesma pasta → 400', r.status === 400, String(r.status))
  r = await mover(ADMIN, ABERTA, DASH, { toFolderId: 'pasta_que_nao_existe' })
  check('destino inexistente → 404', r.status === 404, String(r.status))
  r = await mover(ADMIN, ABERTA, 'dash_que_nao_existe', { toFolderId: RESTRITA })
  check('dashboard inexistente → 404', r.status === 404, String(r.status))

  console.log('Fonte com token que não vale no destino')
  r = await enviar(ADMIN, 'PUT', `/api/workspace/folders/${RESTRITA}/managers`, { managers: [GERENTE] })
  check('preparo: gerente também da restrita', r.status === 200, JSON.stringify(r.body))
  r = await mover(G, ABERTA, DASH, { toFolderId: RESTRITA })
  check('gerente: 409 com a fonte e sem poder liberar',
    r.status === 409 && r.body?.code === 'sources' && r.body?.canGrant === false && r.body?.sources?.includes('Protocolos (carga)'),
    JSON.stringify(r.body))
  check('… a mensagem diz que é coisa de administrador', /administrador/.test(r.body?.error ?? ''), r.body?.error)
  r = await mover(G, ABERTA, DASH, { toFolderId: RESTRITA, grantSources: true })
  check('gerente pedindo para liberar continua barrado', r.status === 409 && r.body?.canGrant === false, JSON.stringify(r.body))
  check('… e nada mudou de lugar', pastaNoDisco(ABERTA).dashboards.some((d) => d.id === DASH) && !pastaNoDisco(RESTRITA).dashboards.some((d) => d.id === DASH))
  check('… nem a fonte', JSON.stringify(fontes().find((s) => s.id === idToken).folderIds) === JSON.stringify([ABERTA]))

  console.log('Guia sendo editada')
  r = await enviar(G, 'POST', `/api/workspace/folders/${ABERTA}/dashboards/${DASH}/tabs/${TAB}/lock`, { clientId: 'janela-gerente-0001' })
  check('preparo: gerente edita a guia', r.status === 200, JSON.stringify(r.body))
  r = await mover(ADMIN, ABERTA, DASH, { toFolderId: RESTRITA, grantSources: true })
  check('outra pessoa editando → 409 com o nome dela', r.status === 409 && r.body?.code === 'locked' && r.body?.error?.includes('gerente.mover'), JSON.stringify(r.body))
  r = await mover(G, ABERTA, DASH, { toFolderId: RESTRITA })
  check('a própria pessoa editando → pede para sair da edição', r.status === 409 && /Saia da edição/.test(r.body?.error ?? ''), JSON.stringify(r.body))
  await enviar(G, 'DELETE', `/api/workspace/folders/${ABERTA}/dashboards/${DASH}/tabs/${TAB}/lock?clientId=janela-gerente-0001`)

  console.log('Administrador confirma e move')
  r = await mover(ADMIN, ABERTA, DASH, { toFolderId: RESTRITA })
  check('admin sem confirmar: 409 que pode liberar', r.status === 409 && r.body?.canGrant === true && /passa a ler/.test(r.body?.error ?? ''), JSON.stringify(r.body))
  r = await mover(ADMIN, ABERTA, DASH, { toFolderId: RESTRITA, grantSources: true })
  check('admin confirmando: 200 na pasta nova', r.status === 200 && r.body?.folderId === RESTRITA && r.body?.dashboard?.id === DASH, JSON.stringify(r.body))
  check('… avisa as duas fontes que passaram a valer lá',
    ['Protocolos (carga)', 'Delegada (teste)'].every((l) => r.body?.sourcesAdded?.includes(l)), JSON.stringify(r.body?.sourcesAdded))
  check('… a fonte com token vale nas duas pastas', JSON.stringify(fontes().find((s) => s.id === idToken).folderIds) === JSON.stringify([ABERTA, RESTRITA]))
  check('… a delegada também', fontes().find((s) => s.id === delegada.id).folderIds.includes(RESTRITA))
  const naRestrita = pastaNoDisco(RESTRITA).dashboards.find((d) => d.id === DASH)
  check('… saiu da origem e chegou inteira', !pastaNoDisco(ABERTA).dashboards.some((d) => d.id === DASH)
    && naRestrita?.tabs?.[0]?.id === TAB && naRestrita?.tabs?.[0]?.filters?.[0]?.id === 'f_status' && naRestrita?.measures?.[0]?.id === 'm_total')
  check('… por último na pasta nova', naRestrita.order >= Math.max(...pastaNoDisco(RESTRITA).dashboards.map((d) => d.order)))
  const audit = lerJson('audit-log.json')
  check('… e vai para a auditoria', audit.some((e) => e.action === 'workspace.dashboard.move' && e.meta?.from === ABERTA && e.meta?.to === RESTRITA))
  r = await get(ADMIN, `/api/workspace/folders/${RESTRITA}/dashboards/${DASH}`)
  check('… abre pelo caminho novo', r.status === 200 && r.body?.dashboard?.id === DASH, String(r.status))
  r = await get(ADMIN, `/api/workspace/folders/${ABERTA}/dashboards/${DASH}`)
  check('… e não mais pelo antigo', r.status === 404 || r.status === 400, String(r.status))

  r = await mover(G, RESTRITA, DASH, { toFolderId: ABERTA })
  check('volta para a origem sem pedir nada (as fontes já valem lá)', r.status === 200 && r.body?.sourcesAdded?.length === 0, JSON.stringify(r.body))

  console.log('Só fonte de quem vê')
  const terceira = await enviar(ADMIN, 'POST', '/api/workspace/folders', { name: 'Terceira' })
  const TERCEIRA = terceira.body?.folder?.id
  await enviar(ADMIN, 'PUT', `/api/workspace/folders/${TERCEIRA}/managers`, { managers: [GERENTE] })
  r = await mover(G, ABERTA, 'dash_so_delegada', { toFolderId: TERCEIRA })
  check('gerente move sem confirmar: a delegada entra na pasta nova', r.status === 200 && JSON.stringify(r.body?.sourcesAdded) === JSON.stringify(['Delegada (teste)']), JSON.stringify(r.body))
  check('… gravada na fonte', fontes().find((s) => s.id === delegada.id).folderIds.includes(TERCEIRA))
  check('… e a fonte com token não foi tocada', !fontes().find((s) => s.id === idToken).folderIds.includes(TERCEIRA))

  const arvore = (await get(G, '/api/workspace/tree')).body?.folders ?? []
  const naArvore = arvore.find((f) => f.id === TERCEIRA)
  check('o menu do gerente mostra a dashboard na pasta nova', naArvore?.dashboards?.some((d) => d.id === 'dash_so_delegada'), JSON.stringify(naArvore))

  console.log('Pasta pessoal')
  const minha = arvore.find((f) => f.personal === 'mine')
  r = await mover(G, TERCEIRA, 'dash_so_delegada', { toFolderId: minha.id })
  check('gerente leva para "Meus painéis"', r.status === 200 && r.body?.folderName === 'Meus painéis', JSON.stringify(r.body))
  const outraPessoal = (await get(P, '/api/workspace/tree')).body?.folders?.find((f) => f.personal === 'mine')
  r = await mover(G, minha.id, 'dash_so_delegada', { toFolderId: outraPessoal.id })
  check('… mas não para a pasta pessoal de outra pessoa', r.status === 403 || r.status === 404, String(r.status))
} finally {
  await h.parar()
}

console.log(`\n${total - falhas}/${total} verificações passaram.`)
process.exit(falhas ? 1 : 0)
