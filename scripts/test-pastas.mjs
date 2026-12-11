// ─────────────────────────────────────────────────────────────────────────
// Organizar as próprias pastas: só "Meus Painéis" nasce por padrão; a pessoa
// cria outras, renomeia e exclui.
// Roda com: npm run test:pastas
//
// Sobe a API REAL (scripts/lib/harness.mjs) e prova:
// - o arquivo novo não traz mais a pasta "Geral"; cada um começa com a dele;
// - qualquer pessoa cria pasta (pessoal, fechada, ela gerente); pasta de setor
//   continua só do administrador;
// - renomear e excluir: o dono, na pessoal (nem o admin mexe na de outro); o
//   admin, na de setor; a última pasta pessoal não sai; guia em edição barra;
// - quem recebeu uma pasta compartilhada vê "Nome (de Fulano)";
// - excluir não apaga: a pasta vai para `removedFolders` e para a auditoria;
// - o nome antigo "Meus painéis" gravado no arquivo vira "Meus Painéis".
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
const ANA = `ana.pastas@${D}`
const BRUNO = `bruno.pastas@${D}`

const json = (r) => r.json().catch(() => null)
const comCk = (ck, init = {}) => ({ ...init, headers: { ...(init.headers ?? {}), cookie: ck, 'content-type': 'application/json' } })
const get = async (ck, caminho) => { const r = await fetch(h.base + caminho, comCk(ck)); return { status: r.status, body: await json(r) } }
const enviar = async (ck, metodo, caminho, corpo) => {
  const r = await fetch(h.base + caminho, comCk(ck, { method: metodo, body: corpo === undefined ? undefined : JSON.stringify(corpo) }))
  return { status: r.status, body: await json(r) }
}
const lerJson = (nome) => JSON.parse(readFileSync(join(h.dir, nome), 'utf8'))
const arvore = async (ck) => (await get(ck, '/api/workspace/tree')).body?.folders ?? []
const minhas = async (ck) => (await arvore(ck)).filter((f) => f.personal === 'mine')

try {
  const ADMIN = await h.entrar(h.adminEmail)
  const A = await h.entrar(ANA, { name: 'Ana Pastas' })
  const B = await h.entrar(BRUNO, { name: 'Bruno Pastas' })

  console.log('Só "Meus Painéis" nasce por padrão')
  const ws0 = lerJson('workspace.json')
  check('o arquivo novo não traz a pasta "Geral"', !ws0.folders.some((f) => f.id === 'geral' || f.name === 'Geral'), JSON.stringify(ws0.folders.map((f) => f.name)))
  let mA = await minhas(A)
  check('a Ana começa com uma pasta só, "Meus Painéis"', mA.length === 1 && mA[0].name === 'Meus Painéis', JSON.stringify(mA))
  check('… que ela renomeia, mas não exclui (é a única)', mA[0].canEdit === true && mA[0].canDelete === false, JSON.stringify(mA[0]))
  const MEUS = mA[0].id

  console.log('\nCriar')
  let r = await enviar(A, 'POST', '/api/workspace/folders', { name: '  Projetos   2027 ' })
  check('quem é Padrão cria pasta', r.status === 200 && r.body?.folder?.name === 'Projetos 2027', JSON.stringify(r.body))
  const PROJ = r.body?.folder?.id
  const noDisco = lerJson('workspace.json').folders.find((f) => f.id === PROJ)
  check('… pessoal, fechada e com ela de gerente', noDisco?.personalOf === ANA && JSON.stringify(noDisco.accessEmails) === JSON.stringify([ANA]) && noDisco.managers.includes(ANA), JSON.stringify(noDisco))
  check('… e vazia (a dashboard ela cria pelo +)', noDisco?.dashboards?.length === 0)
  mA = await minhas(A)
  check('aparece depois de "Meus Painéis" e as duas podem sair', mA.map((f) => f.id).join() === `${MEUS},${PROJ}` && mA.every((f) => f.canDelete), JSON.stringify(mA.map((f) => [f.name, f.canDelete])))
  check('ninguém mais vê (nem o admin)', !(await arvore(B)).some((f) => f.id === PROJ) && !(await arvore(ADMIN)).some((f) => f.id === PROJ))
  r = await enviar(A, 'POST', '/api/workspace/folders', { name: 'Setor da Ana', kind: 'sector' })
  check('pasta de setor continua só do admin', r.status === 403, String(r.status))
  r = await enviar(A, 'POST', '/api/workspace/folders', { name: '   ' })
  check('nome vazio é recusado', r.status === 400, String(r.status))
  r = await enviar(A, 'POST', '/api/workspace/folders', { name: 'x'.repeat(81) })
  check('nome com mais de 80 caracteres é recusado', r.status === 400, String(r.status))
  r = await enviar(ADMIN, 'POST', '/api/workspace/folders', { name: 'Diretoria', kind: 'sector' })
  const SETOR = r.body?.folder?.id
  check('o admin cria pasta de setor', r.status === 200 && !r.body?.folder?.personalOf, JSON.stringify(r.body))
  r = await enviar(ADMIN, 'POST', '/api/workspace/folders', { name: 'Rascunhos do admin', kind: 'personal' })
  check('… e a própria, pedindo "personal" (como a tela faz)', r.status === 200 && r.body?.folder?.personalOf === h.adminEmail, JSON.stringify(r.body?.folder))
  r = await enviar(ADMIN, 'POST', '/api/workspace/folders', { name: 'Sem tipo' })
  check('sem tipo, admin cria de setor, como antes da 1.7', r.status === 200 && !r.body?.folder?.personalOf, JSON.stringify(r.body?.folder))
  r = await enviar(A, 'POST', '/api/workspace/folders', { name: 'Sem tipo da Ana' })
  check('… e quem é Padrão, a própria', r.status === 200 && r.body?.folder?.personalOf === ANA, JSON.stringify(r.body?.folder))
  await enviar(A, 'DELETE', `/api/workspace/folders/${r.body?.folder?.id}`)

  console.log('\nRenomear')
  r = await enviar(A, 'PUT', `/api/workspace/folders/${MEUS}`, { name: 'Meu canto' })
  check('a dona renomeia "Meus Painéis"', r.status === 200 && r.body?.folder?.name === 'Meu canto', JSON.stringify(r.body))
  check('… e o menu mostra o nome novo', (await minhas(A)).some((f) => f.id === MEUS && f.name === 'Meu canto'))
  r = await enviar(ADMIN, 'PUT', `/api/workspace/folders/${MEUS}`, { name: 'Invadida' })
  check('o admin não renomeia a pasta pessoal de outra pessoa', r.status === 403, String(r.status))
  r = await enviar(B, 'PUT', `/api/workspace/folders/${MEUS}`, { name: 'Invadida' })
  check('… nem outra pessoa', r.status === 403, String(r.status))
  r = await enviar(A, 'PUT', `/api/workspace/folders/${MEUS}`, { name: 'Meu canto', icon: 'Star', order: 99 })
  const meu = lerJson('workspace.json').folders.find((f) => f.id === MEUS)
  check('a dona muda só o nome (ícone e ordem ficam)', r.status === 200 && meu.icon === 'User' && meu.order === -1, JSON.stringify({ icon: meu.icon, order: meu.order }))
  r = await enviar(A, 'PUT', `/api/workspace/folders/${SETOR}`, { name: 'Tomada' })
  check('quem é Padrão não renomeia pasta de setor', r.status === 403, String(r.status))
  r = await enviar(ADMIN, 'PUT', `/api/workspace/folders/${SETOR}`, { name: 'Diretoria 2027' })
  check('o admin renomeia a de setor', r.status === 200 && r.body?.folder?.name === 'Diretoria 2027', JSON.stringify(r.body))
  check('… e no menu de quem não é admin ela vem sem renomear/excluir', (await arvore(B)).some((f) => f.id === SETOR && f.canEdit === false && f.canDelete === false))

  console.log('\nCompartilhada')
  r = await enviar(A, 'PUT', `/api/workspace/folders/${PROJ}/access`, { accessEmails: [BRUNO] })
  check('a dona compartilha "Projetos 2027" com o Bruno', r.status === 200, JSON.stringify(r.body))
  const doBruno = (await arvore(B)).find((f) => f.id === PROJ)
  check('o Bruno vê "Projetos 2027 (de Ana Pastas)", sem renomear nem excluir',
    doBruno?.name === 'Projetos 2027 (de Ana Pastas)' && doBruno.personal === 'shared' && !doBruno.canEdit && !doBruno.canDelete, JSON.stringify(doBruno))
  r = await enviar(A, 'PUT', `/api/workspace/folders/${MEUS}`, { name: 'Meus Painéis' })
  await enviar(A, 'PUT', `/api/workspace/folders/${MEUS}/access`, { accessEmails: [BRUNO] })
  check('a padrão compartilhada continua "Painéis de Ana Pastas"', (await arvore(B)).some((f) => f.id === MEUS && f.name === 'Painéis de Ana Pastas'))

  console.log('\nExcluir')
  r = await enviar(A, 'POST', `/api/workspace/folders/${PROJ}/dashboards`, { name: 'Estudo' })
  const EST = r.body?.dashboard?.id
  const tabEst = lerJson('workspace.json').folders.find((f) => f.id === PROJ)?.dashboards?.find((d) => d.id === EST)?.tabs?.[0]?.id
  r = await enviar(A, 'POST', `/api/workspace/folders/${PROJ}/dashboards/${EST}/tabs/${tabEst}/lock`, { clientId: 'janela-ana-00001' })
  check('preparo: a Ana edita uma guia da pasta', r.status === 200, JSON.stringify(r.body))
  r = await enviar(A, 'DELETE', `/api/workspace/folders/${PROJ}`)
  check('guia em edição barra a exclusão', r.status === 409 && r.body?.code === 'locked', JSON.stringify(r.body))
  await enviar(A, 'DELETE', `/api/workspace/folders/${PROJ}/dashboards/${EST}/tabs/${tabEst}/lock?clientId=janela-ana-00001`)
  r = await enviar(B, 'DELETE', `/api/workspace/folders/${PROJ}`)
  check('quem recebeu a pasta não exclui', r.status === 403, String(r.status))
  r = await enviar(ADMIN, 'DELETE', `/api/workspace/folders/${PROJ}`)
  check('… nem o admin', r.status === 403, String(r.status))
  r = await enviar(A, 'DELETE', `/api/workspace/folders/${PROJ}`)
  check('a dona exclui', r.status === 200, JSON.stringify(r.body))
  check('… sai do menu dela e do de quem recebeu', !(await arvore(A)).some((f) => f.id === PROJ) && !(await arvore(B)).some((f) => f.id === PROJ))
  const wsDepois = lerJson('workspace.json')
  const guardada = (wsDepois.removedFolders ?? []).find((f) => f.id === PROJ)
  check('… mas não é apagada: vai inteira para removedFolders', guardada?.removedBy === ANA && !!guardada.removedAt && guardada.dashboards?.[0]?.id === EST, JSON.stringify(guardada && { removedBy: guardada.removedBy, n: guardada.dashboards?.length }))
  const audit = lerJson('audit-log.json')
  check('… e fica na auditoria com o nome', audit.some((e) => e.action === 'folder.delete' && e.target === PROJ && e.meta?.name === 'Projetos 2027'))
  mA = await minhas(A)
  check('voltou a ter uma pasta só, que agora não sai', mA.length === 1 && mA[0].id === MEUS && mA[0].canDelete === false, JSON.stringify(mA))
  r = await enviar(A, 'DELETE', `/api/workspace/folders/${MEUS}`)
  check('excluir a última é recusado', r.status === 400 && /única pasta/.test(r.body?.error ?? ''), JSON.stringify(r.body))

  r = await enviar(A, 'POST', '/api/workspace/folders', { name: 'Nova casa' })
  const CASA = r.body?.folder?.id
  r = await enviar(A, 'POST', `/api/workspace/folders/${MEUS}/dashboards/${(await minhas(A))[0].dashboards[0].id}/move`, { toFolderId: CASA })
  check('a dona move uma dashboard entre as próprias pastas', r.status === 200 && r.body?.folderName === 'Nova casa', JSON.stringify(r.body))
  r = await enviar(A, 'DELETE', `/api/workspace/folders/${MEUS}`)
  check('com outra pasta, "Meus Painéis" pode sair', r.status === 200, JSON.stringify(r.body))
  mA = await minhas(A)
  check('… e abrir o menu de novo não a recria', mA.length === 1 && mA[0].id === CASA, JSON.stringify(mA.map((f) => f.name)))

  r = await enviar(ADMIN, 'DELETE', `/api/workspace/folders/${SETOR}`)
  check('o admin exclui a pasta de setor', r.status === 200, JSON.stringify(r.body))

  console.log('\nNome antigo no arquivo')
  const ws = lerJson('workspace.json')
  const doBrunoNoDisco = ws.folders.find((f) => f.personalOf === BRUNO)
  doBrunoNoDisco.name = 'Meus painéis'
  writeFileSync(join(h.dir, 'workspace.json'), JSON.stringify(ws, null, 2))
  const mB = await minhas(B)
  check('"Meus painéis" gravado antes da 1.7 aparece "Meus Painéis"', mB[0]?.name === 'Meus Painéis', JSON.stringify(mB.map((f) => f.name)))
  check('… e o arquivo fica corrigido', lerJson('workspace.json').folders.find((f) => f.personalOf === BRUNO)?.name === 'Meus Painéis')
} finally {
  await h.parar()
}

console.log(`\n${total - falhas}/${total} verificações passaram.`)
process.exit(falhas ? 1 : 0)
