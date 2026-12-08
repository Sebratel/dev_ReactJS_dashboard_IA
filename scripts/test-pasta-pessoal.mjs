// ─────────────────────────────────────────────────────────────────────────
// Todo mundo monta: pasta pessoal ("Meus painéis") e papel vindo do Data Hub.
// Roda com: npm run test:pessoal
//
// Sobe a API REAL (scripts/lib/harness.mjs) e prova:
// - papel: o token do Data Hub com admin ou master dá admin aqui; quem deixa
//   de ser admin lá volta a Padrão; promoção feita na aba Acessos não é
//   desfeita pelo Data Hub; token de um Data Hub antigo (sem papel) não mexe;
// - pasta pessoal: nasce uma vez por pessoa, primeira no menu, com a pessoa
//   como gerente; ninguém mais a vê (nem admin) até o dono compartilhar; o dono
//   libera pessoas, nunca "aberta a todos"; quem recebeu vê "Painéis de …"
//   sem poder gerenciar; a entrada continua nos indicadores da área.
//
// Segredos e e-mails fictícios. Não toca em data/ nem na rede de fora.
// ─────────────────────────────────────────────────────────────────────────
import { createHmac, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { iniciarHarness } from './lib/harness.mjs'

let total = 0
let falhas = 0
function check(nome, ok, detalhe = '') {
  total++
  if (!ok) falhas++
  console.log(`${ok ? '  ok  ' : ' FALHA'} ${nome}${!ok && detalhe ? ` — ${detalhe}` : ''}`)
}

const SEGREDO_DH = 'segredo-do-data-hub-so-para-teste-pessoal-0123456789'
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const agora = () => Math.floor(Date.now() / 1000)
// Token do quadro "Painéis", como o Data Hub emite (dashiaRouter.ts).
function tokDh(email, extra = {}) {
  const corpo = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    iss: 'data-hub', aud: 'dashia', sub: email, email, name: email.split('@')[0], via: 'hub',
    iat: agora(), exp: agora() + 300, jti: randomUUID(), ...extra,
  })}`
  return `${corpo}.${createHmac('sha256', SEGREDO_DH).update(corpo).digest('base64url')}`
}

const h = await iniciarHarness({ rows: 50, env: { DATAHUB_SSO_SECRET: SEGREDO_DH } })
const D = h.dominio
const ANA = `ana.pessoal@${D}`
const BRUNO = `bruno.pessoal@${D}`
const CARLA = `carla.pessoal@${D}`
const CHEFE = `chefe.datahub@${D}`

const json = (r) => r.json().catch(() => null)
const comCk = (ck, init = {}) => ({ ...init, headers: { ...(init.headers ?? {}), cookie: ck, 'content-type': 'application/json' } })
const get = async (ck, caminho) => { const r = await fetch(h.base + caminho, comCk(ck)); return { status: r.status, body: await json(r) } }
const enviar = async (ck, metodo, caminho, corpo) => {
  const r = await fetch(h.base + caminho, comCk(ck, { method: metodo, body: JSON.stringify(corpo) }))
  return { status: r.status, body: await json(r) }
}
async function pelaDataHub(email, extra) {
  const r = await fetch(`${h.base}/api/auth/hub`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: tokDh(email, extra) }),
  })
  return { status: r.status, body: await json(r) }
}
const usuarios = () => JSON.parse(readFileSync(join(h.dir, 'users.json'), 'utf8'))
const workspace = () => JSON.parse(readFileSync(join(h.dir, 'workspace.json'), 'utf8'))

try {
  // O admin da instalação entra primeiro pelo Google (é o bootstrap de ADMIN_EMAILS).
  const ADMIN = await h.entrar(h.adminEmail)
  await get(ADMIN, '/api/auth/me')

  console.log('Papel vindo do Data Hub')
  let r = await pelaDataHub(CHEFE, { roles: ['admin'], master: false })
  check('admin no Data Hub → entra como admin aqui', r.status === 200 && r.body?.isAdmin === true, JSON.stringify(r.body))
  check('… marcado como papel do Data Hub', usuarios()[CHEFE]?.role === 'admin' && usuarios()[CHEFE]?.roleSource === 'datahub', JSON.stringify(usuarios()[CHEFE]))
  const audit = JSON.parse(readFileSync(join(h.dir, 'audit-log.json'), 'utf8'))
  check('… e a troca vai para a auditoria', audit.some((e) => e.action === 'user.role.datahub' && e.target === CHEFE))

  r = await pelaDataHub(CHEFE, { roles: ['editor'], master: false })
  check('deixou de ser admin lá → volta a Padrão aqui', r.status === 200 && r.body?.isAdmin === false, JSON.stringify(r.body))

  r = await pelaDataHub(CHEFE, { roles: ['viewer'], master: true })
  check('master no Data Hub (mesmo sem o papel admin) → admin', r.body?.isAdmin === true, JSON.stringify(r.body))

  r = await pelaDataHub(CHEFE, {})
  check('token de um Data Hub antigo (sem papel) não mexe', r.status === 200 && r.body?.isAdmin === true, JSON.stringify(r.body))

  r = await pelaDataHub(h.adminEmail, { roles: ['viewer'], master: false })
  check('admin dado pela aba Acessos/bootstrap não é tirado pelo Data Hub', r.body?.isAdmin === true, JSON.stringify(r.body))

  // O chefe vira admin pela aba Acessos: a partir daí o Data Hub não tira mais.
  const promo = await enviar(ADMIN, 'PATCH', `/api/access/users/${encodeURIComponent(CHEFE)}/role`, { role: 'admin' })
  check('(preparo) promovido à mão na aba Acessos', promo.status === 200, JSON.stringify(promo))
  check('… a marca do Data Hub sai', usuarios()[CHEFE]?.roleSource === undefined, JSON.stringify(usuarios()[CHEFE]))
  r = await pelaDataHub(CHEFE, { roles: ['viewer'], master: false })
  check('… e o Data Hub não rebaixa mais', r.body?.isAdmin === true, JSON.stringify(r.body))

  const viewerDh = await pelaDataHub(`leitor.dh@${D}`, { roles: ['viewer'], master: false })
  check('quem é só leitor lá entra como Padrão', viewerDh.status === 200 && viewerDh.body?.isAdmin === false, JSON.stringify(viewerDh.body))

  console.log('\nPasta pessoal ("Meus painéis")')
  const A = await h.entrar(ANA, { name: 'Ana Pessoal' })
  const B = await h.entrar(BRUNO, { name: 'Bruno Pessoal' })
  const C = await h.entrar(CARLA, { name: 'Carla Pessoal' })

  let arvA = (await get(A, '/api/workspace/tree')).body?.folders ?? []
  const minha = arvA[0]
  check('a primeira pasta do menu é a pessoal', minha?.personal === 'mine' && minha?.name === 'Meus painéis', JSON.stringify(minha))
  check('… com a pessoa como gerente e um painel pronto', minha?.canManage === true && minha?.dashboards?.length === 1, JSON.stringify(minha))
  arvA = (await get(A, '/api/workspace/tree')).body?.folders ?? []
  const pessoaisAna = workspace().folders.filter((f) => f.personalOf === ANA)
  check('abrir o menu de novo não cria outra', pessoaisAna.length === 1 && arvA.filter((f) => f.personal === 'mine').length === 1, String(pessoaisAna.length))
  check('… e ela nasce fechada (só a dona)', JSON.stringify(pessoaisAna[0]?.accessEmails) === JSON.stringify([ANA]))

  const arvB = (await get(B, '/api/workspace/tree')).body?.folders ?? []
  check('outra pessoa não vê a pasta pessoal da Ana', !arvB.some((f) => f.id === minha.id))
  const arvAdmin = (await get(ADMIN, '/api/workspace/tree')).body?.folders ?? []
  check('nem o administrador (no menu)', !arvAdmin.some((f) => f.id === minha.id) && arvAdmin[0]?.personal === 'mine')
  const listaAdmin = (await get(ADMIN, '/api/workspace/folders')).body?.folders ?? []
  check('… nem na lista de pastas do admin (só a dele mesmo)', !listaAdmin.some((f) => f.id === minha.id) && listaAdmin.some((f) => f.personalOf === undefined && f.name === 'Meus painéis'), JSON.stringify(listaAdmin.map((f) => f.name)))

  const novo = await enviar(A, 'POST', `/api/workspace/folders/${minha.id}/dashboards`, { name: 'Meu estudo' })
  check('a dona cria dashboard na pasta dela', novo.status === 200, JSON.stringify(novo))
  const naAberta = await enviar(A, 'POST', `/api/workspace/folders/${h.abertaId}/dashboards`, { name: 'Intrusa' })
  check('… mas não na pasta do setor (continua com o gerente)', naAberta.status === 403, String(naAberta.status))
  const brunoCria = await enviar(B, 'POST', `/api/workspace/folders/${minha.id}/dashboards`, { name: 'Intruso' })
  check('outra pessoa não cria na pasta da Ana', brunoCria.status === 403, String(brunoCria.status))
  const brunoLe = await get(B, `/api/workspace/folders/${minha.id}/dashboards/${minha.dashboards[0].id}`)
  check('… nem abre o painel dela pelo endereço', brunoLe.status === 403, String(brunoLe.status))

  const pessoas = await get(A, '/api/workspace/people')
  check('a lista de pessoas para compartilhar traz nome e e-mail, nada mais',
    pessoas.status === 200 && pessoas.body?.people?.some((p) => p.email === BRUNO)
      && pessoas.body.people.every((p) => Object.keys(p).sort().join() === 'email,name'), JSON.stringify(pessoas.body?.people?.[0]))
  const pastaDela = await get(A, `/api/workspace/folders/${minha.id}`)
  check('a dona abre as configurações da pasta dela', pastaDela.status === 200 && pastaDela.body?.folder?.personalOf === ANA, String(pastaDela.status))
  const pastaSetor = await get(A, `/api/workspace/folders/${h.abertaId}`)
  check('… mas não as de uma pasta de setor', pastaSetor.status === 403, String(pastaSetor.status))

  const aberta = await enviar(A, 'PUT', `/api/workspace/folders/${minha.id}/access`, { accessEmails: null })
  check('pasta pessoal não abre para todos', aberta.status === 400, String(aberta.status))
  const comp = await enviar(A, 'PUT', `/api/workspace/folders/${minha.id}/access`, { accessEmails: [BRUNO] })
  const lista = comp.body?.folder?.accessEmails ?? []
  check('a dona compartilha com o Bruno (e continua na lista)', comp.status === 200 && lista.includes(BRUNO) && lista.includes(ANA), JSON.stringify(comp.body))

  const arvB2 = (await get(B, '/api/workspace/tree')).body?.folders ?? []
  const vista = arvB2.find((f) => f.id === minha.id)
  check('o Bruno passa a ver "Painéis de Ana Pessoal"', vista?.personal === 'shared' && vista?.name === 'Painéis de Ana Pessoal', JSON.stringify(vista))
  check('… depois das pastas de setor, sem gerenciar', arvB2.indexOf(vista) === arvB2.length - 1 && vista?.canManage === false)
  const brunoLe2 = await get(B, `/api/workspace/folders/${minha.id}/dashboards/${minha.dashboards[0].id}`)
  check('… e abre o painel dela', brunoLe2.status === 200, String(brunoLe2.status))
  const brunoMuda = await enviar(B, 'PUT', `/api/workspace/folders/${minha.id}/access`, { accessEmails: [BRUNO, CARLA] })
  check('quem recebeu não muda o compartilhamento', brunoMuda.status === 403, String(brunoMuda.status))
  const brunoCria2 = await enviar(B, 'POST', `/api/workspace/folders/${minha.id}/dashboards`, { name: 'Intruso' })
  check('… nem cria dashboard nela', brunoCria2.status === 403, String(brunoCria2.status))

  const catalogoC = (await get(C, '/api/access/folders')).body?.folders ?? []
  check('a pasta pessoal não aparece para pedir acesso', !catalogoC.some((f) => f.id === minha.id), JSON.stringify(catalogoC.map((f) => f.name)))

  const desfaz = await enviar(A, 'PUT', `/api/workspace/folders/${minha.id}/access`, { accessEmails: [] })
  const arvB3 = (await get(B, '/api/workspace/tree')).body?.folders ?? []
  check('a dona tira o Bruno e a pasta some do menu dele', desfaz.status === 200 && !arvB3.some((f) => f.id === minha.id))
  check('… sem tirar a dona', JSON.stringify(desfaz.body?.folder?.accessEmails) === JSON.stringify([ANA]))
} finally {
  await h.parar()
}

console.log(`\n${total - falhas}/${total} verificações passaram.`)
process.exit(falhas ? 1 : 0)
