// ─────────────────────────────────────────────────────────────────────────
// Backend Express — serve /api/* a partir do snapshot materializado em
// memória (server/dataset.mjs), alimentado pelos datasets do Data Hub
// cadastrados na tela (server/lakehouseSources.mjs). Toda a dashboard é
// construída manualmente no Builder a partir das colunas reais dessas fontes
// — não há abas/métricas fixas embutidas no código.
//
// Este servidor NÃO fala com banco de dados: o lakehouse é o barramento. Havia
// antes um catálogo de queries SQL que batia direto no Postgres do ERP e no
// MariaDB; manter os dois caminhos consumia duas plataformas grandes pela
// mesma informação, então o SQL saiu.
// Mesmo padrão de auth do dev_ReacJS_HealthyScore-staging (Google OAuth,
// domínio restrito), adaptado para este projeto.
// ─────────────────────────────────────────────────────────────────────────
import 'dotenv/config'
import { logger, requestLogger } from './logger.mjs'
import express from 'express'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { getStatus } from './dataset.mjs'
import { runWidgetQuery, runFieldValues, listSourceDefs } from './widgetQuery.mjs'
import {
  listSheetSources, createSheetSource, updateSheetSource, deleteSheetSource, getSheetSource, resolveSheetRows, sourceKey as sheetSourceKey,
} from './sheetSources.mjs'
import {
  listLakehouseSources, getLakehouseSource, createLakehouseSource, updateLakehouseSource, deleteLakehouseSource,
  setLakehouseEnabled, setLakehouseRefresh, setLakehouseFolders, previewDataset, testDirectQuery, resolveCredentials,
  readModeOf, sourceKey as lakehouseSourceKey, DEFAULT_BASE_URL as DHUB_DEFAULT_BASE_URL,
  isDelegatedSource, attachDatahubDataset,
} from './lakehouseSources.mjs'
import { forgetDirectSource } from './datahubQuery.mjs'
import { runAsViewer, currentViewer } from './viewerContext.mjs'
import { delegationConfigured, DELEGATION_OFF_MESSAGE } from './datahubDelegation.mjs'
import { listDatahubCatalog, describeDatahubDataset, DatahubAccessError } from './datahubCatalog.mjs'
import { listFieldDictionary, upsertFieldDictionaryEntry } from './fieldDictionary.mjs'
import { isAiConfigured, usageFor, startConversation, runTurn, conversationStatus, endConversation } from './aiAssistant.mjs'
import { aiConfigPublic, saveAiConfig, apiKeyFor } from './aiConfig.mjs'
import { testConnection, listProviderModels } from './aiProvider.mjs'
import { explainWidgetData } from './aiInsight.mjs'
import { listCommentsForWidget, addComment, deleteComment, commentCountsByWidget } from './widgetComments.mjs'
import {
  getFolder, getTab, hasFolderAccess, canManageFolder, canEditTabWidgets, canAddSourcesToFolder, canShareFolder, ensurePersonalFolder,
  getWorkspaceTreeForUser, getDashboardForUser, listFoldersFull, getFolderFull, listFolderCatalogForUser,
  createFolder, createPersonalFolder, canEditFolder, updateFolder, deleteFolder, setFolderAccess, grantFolderAccess, setFolderManagers, listFolderMembers,
  createDashboard, updateDashboard, deleteDashboard, saveDashboardFull, saveTabWidgets, setTabAccess,
  findFoldersUsingQuery, getTabForUser, TabConflictError,
  saveDashboardMeasures, WorkspaceAccessError, duplicateDashboard, OutdatedClientError, getDashboardPulse,
  moveDashboard, dashboardSourceKeys, folderNameFor,
} from './workspace.mjs'
import { acquireTabLock, releaseTabLock, blockingTabLock, listTabLocks, normalizeClientId } from './tabLocks.mjs'
import {
  isAdmin, touchUser, listUsers, setUserRole, syncDatahubRole, appendAuditLog, listAuditLog, ONLINE_THRESHOLD_MS,
  isManualPending, markManualSeen,
} from './accessLog.mjs'
import { listRequests, latestRequestsByFolder, getRequest, createRequest, decideRequest } from './accessRequests.mjs'
import {
  COOKIE_NAME, TTL_MS as SESSION_TTL_MS, createSession, getSession, destroySession, touchSession, validAccessToken,
  sessionVia,
} from './sessions.mjs'
import { verifyFirebaseIdToken, firebaseProjectId } from './firebaseToken.mjs'
import {
  EMBEDDED_VIAS, HUB_SESSION_TTL_MS, hubOnlyActive, hubSsoConfigured, datahubSsoConfigured, datahubSsoProblem,
  hubUrl, verifyLaunchToken,
} from './hubSso.mjs'

// Versão da aplicação: a do package.json (a mesma da tag da imagem e do label no Portainer).
// APP_VERSION do ambiente só vale se alguém sobrescrever de propósito (o Dockerfile.api a define a
// partir do compose, que é conferido contra o package.json pelo CI).
const APP_VERSION = process.env.APP_VERSION && process.env.APP_VERSION !== '0.0.0'
  ? process.env.APP_VERSION
  : JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../package.json'), 'utf8')).version

const PORT = Number(process.env.API_PORT) || 8788
const ALLOWED_DOMAIN = (process.env.ALLOWED_DOMAIN || 'sebratel.com.br').toLowerCase()
const __dirname = dirname(fileURLToPath(import.meta.url))
const ETL_SCRIPT = resolve(__dirname, '../scripts/fetch-install.mjs')

// ─── Bypass do login (SÓ desenvolvimento) ─────────────────────────────────
// Com AUTH_DISABLED=true, requireAuth() deixa de exigir o cookie de sessão e
// atende toda requisição como AUTH_DISABLED_EMAIL. Serve pra abrir telas
// internas no navegador sem ter uma sessão — num teste automatizado, por
// exemplo, onde não há como escolher uma conta no popup do Google.
//
// O resto do sistema não muda: permissão continua sendo resolvida pelo e-mail
// (isAdmin, hasFolderAccess...), então o bypass mostra exatamente o que aquela
// pessoa veria logada — nada de "modo deus" acidental escondendo erro de acesso.
//
// NUNCA ligar em produção: com a flag ligada, qualquer um que alcance a API é
// esse usuário. Por isso ela mora só no .env (que não é versionado) e o padrão
// é desligada — nada no código-fonte liga isso sozinho.
const AUTH_DISABLED = process.env.AUTH_DISABLED === 'true'
const AUTH_DISABLED_EMAIL = (process.env.AUTH_DISABLED_EMAIL || 'misael.cruz@sebratel.com.br').toLowerCase()
// Nome é só o que aparece na barra do topo e no log de acessos; derivado do
// e-mail quando não informado ("misael.cruz" -> "Misael Cruz").
const AUTH_DISABLED_NAME = process.env.AUTH_DISABLED_NAME || AUTH_DISABLED_EMAIL
  .split('@')[0].split(/[._-]/).filter(Boolean)
  .map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ')

// requireAuth() garante, em toda rota, que req.user.email é do domínio
// permitido. O bypass não pode ser a exceção que fura essa garantia: um e-mail
// de fora aqui deixaria o resto do servidor decidindo permissão sobre uma
// premissa falsa. Então para na subida, dizendo o que corrigir, em vez de
// atender pela metade.
// HUB_ONLY vence o bypass: com o "só pelo Hub" valendo, AUTH_DISABLED é
// ignorado — não existe porta dos fundos, nem de desenvolvimento.
const authBypass = () => AUTH_DISABLED && !hubOnlyActive()

if (authBypass() && !AUTH_DISABLED_EMAIL.endsWith('@' + ALLOWED_DOMAIN)) {
  logger.error(`[auth] AUTH_DISABLED_EMAIL (${AUTH_DISABLED_EMAIL}) não é do domínio @${ALLOWED_DOMAIN} — ajuste o .env.`)
  process.exit(1)
}

const app = express()
// requestId + um log JSON por requisição (skill observabilidade-backend). Primeiro da cadeia: mede tudo.
app.use(requestLogger())
app.use(express.json({ limit: '2mb' }))

app.disable('x-powered-by')

// CORS: só origens que a própria instalação autoriza. Em produção o navegador e a
// API são da MESMA origem (o nginx do frontend faz o proxy de /api/), então nenhuma
// origem cruzada é necessária e a lista fica vazia. Antes o servidor devolvia
// QUALQUER Origin em Access-Control-Allow-Origin junto com Allow-Credentials:true —
// o que autoriza, por definição, qualquer site a ler respostas autenticadas de quem
// está logado. CORS_ORIGINS (separadas por vírgula) é só para quem serve o front em
// outro endereço (ex.: https://painel.exemplo.com.br).
const CORS_ORIGINS = new Set(
  (process.env.CORS_ORIGINS || '').split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean),
)

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', 'no-store')
  const origin = req.headers.origin
  res.setHeader('Vary', 'Origin')
  if (origin && CORS_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
    // A sessão é um cookie, não um header Authorization — sem isto o navegador
    // não envia o cookie em requisição de origem cruzada.
    res.setHeader('Access-Control-Allow-Credentials', 'true')
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204)
  next()
})

// ─── Auth ──────────────────────────────────────────────────────
// Sessão de servidor + cookie HttpOnly (ver server/sessions.mjs), aberta a
// partir do ID token do Firebase que o navegador manda uma vez, no login (ver
// server/firebaseToken.mjs e a rota POST /api/auth/session).
//
// O navegador guarda o ID token só o tempo de mandá-lo aqui; o que sustenta a
// navegação é o cookie, que o JavaScript não lê.
// Escrever no arquivo de sessões a cada requisição autenticada seria muito I/O
// (o front tem heartbeat periódico); o "visto por último" só precisa de
// granularidade de minuto.
const TOUCH_INTERVAL_MS = 60 * 1000

function readCookie(req, name) {
  const raw = req.headers.cookie
  if (!raw) return null
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim())
  }
  return null
}

// `Secure` só quando a requisição chegou por https: num servidor interno em
// http puro, marcar Secure faria o navegador DESCARTAR o cookie silenciosamente
// e o login nunca completaria.
function isSecureRequest(req) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || '').split(',')[0].trim()
  return proto === 'https'
}

function writeCookie(res, req, name, value, maxAgeMs) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    // Lax (e não Strict): com Strict, abrir um link da dashboard vindo de
    // fora (Slack, e-mail) não enviaria o cookie na PRIMEIRA navegação, e a
    // pessoa cairia no login mesmo com sessão válida. O login em si já não
    // depende disso — ele acontece por XHR de mesma origem.
    'SameSite=Lax',
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
  ]
  if (isSecureRequest(req)) parts.push('Secure')
  res.append('Set-Cookie', parts.join('; '))
}

function clearCookie(res, req, name) {
  const parts = [`${name}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0']
  if (isSecureRequest(req)) parts.push('Secure')
  res.append('Set-Cookie', parts.join('; '))
}

// Sessão aberta pelo Hub (ou pelo Data Hub dentro do Hub): o id vem no
// Authorization: Bearer, lido do sessionStorage do quadro — nunca em cookie.
// Assim abrir o endereço numa aba solta não herda a sessão do quadro.
function readBearer(req) {
  const raw = String(req.headers.authorization ?? '')
  const m = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(raw.trim())
  return m ? m[1] : null
}

// Cada origem de sessão anda num lugar só: a do Hub/Data Hub no Bearer, a do
// Google no cookie. Um id de sessão do Google mandado no Bearer, ou um do Hub
// enfiado no cookie, não vale — é o que impede trocar uma pela outra.
function sessionFromRequest(req) {
  const bearer = readBearer(req)
  if (bearer) {
    const s = getSession(bearer)
    return s && EMBEDDED_VIAS.has(sessionVia(s)) ? s : null
  }
  const s = getSession(readCookie(req, COOKIE_NAME))
  return s && !EMBEDDED_VIAS.has(sessionVia(s)) ? s : null
}

const HUB_ONLY_MESSAGE = 'Os Indicadores são acessados pelo Hub Apps. Abra o Hub e clique em Indicadores.'

function requireAuth() {
  return async (req, res, next) => {
    // Bypass de desenvolvimento (AUTH_DISABLED): nenhuma sessão é lida nem
    // criada, a identidade vem do .env. Fica sem access_token do Google — quem
    // depende dele são as fontes de planilha, e resolveSheetRows() já trata
    // token ausente caindo no cache, em vez de estourar. Desligado com HUB_ONLY.
    if (authBypass()) {
      req.user = { email: AUTH_DISABLED_EMAIL, name: AUTH_DISABLED_NAME }
      req.accessToken = null
      req.sessionId = null
      touchUser(AUTH_DISABLED_EMAIL, AUTH_DISABLED_NAME)
      return runAsViewer(req.user, next)
    }
    const session = sessionFromRequest(req)
    if (!session) return res.status(401).json({ error: 'Sessão inválida ou expirada. Entre novamente.' })
    // Só pelo Hub: sessão que não veio do Hub (login pelo Google, inclusive as
    // abertas ANTES de ligar o modo) para de valer — de qualquer pessoa,
    // administrador incluído. O cookie é apagado para não voltar a cada pedido.
    if (hubOnlyActive() && !EMBEDDED_VIAS.has(sessionVia(session))) {
      clearCookie(res, req, COOKIE_NAME)
      return res.status(403).json({ error: HUB_ONLY_MESSAGE, code: 'HUB_ONLY' })
    }
    // Revalidado a cada requisição, não só no login: se o domínio permitido
    // mudar, as sessões já abertas de fora dele param na hora.
    if (!session.email.endsWith('@' + ALLOWED_DOMAIN)) {
      return res.status(403).json({ error: `Acesso restrito a contas @${ALLOWED_DOMAIN}.` })
    }
    req.user = { email: session.email, name: session.name }
    // Token do Google para as rotas que falam com uma API dele em nome do
    // próprio usuário (planilhas — ver sheetSources.mjs/googleSheets.mjs).
    //
    // MUDOU COM O FIREBASE: não existe mais refresh_token. O que existe é o
    // access_token que veio junto do popup de login, guardado cifrado na
    // sessão, e que vence em ~1h. Vencido, vira `null` — e a leitura de
    // planilha cai no cache (resolveSheetRows já trata token ausente) até a
    // pessoa entrar de novo.
    //
    // E isso NÃO derruba a sessão, de propósito: token de PLANILHA vencido não
    // é sessão inválida. Encerrar a sessão aqui repetiria o erro que a skill
    // padrao-login-sso chama de mais caro — jogar quem está logado numa tela de
    // login por causa de uma credencial acessória.
    req.accessToken = validAccessToken(session)
    req.sessionId = session.id
    req.authVia = sessionVia(session)
    if (Date.now() - (session.lastSeenAt ?? 0) > TOUCH_INTERVAL_MS) touchSession(session.id)
    touchUser(session.email, session.name)
    // Daqui em diante, tudo que a rota fizer (inclusive depois de cada await)
    // sabe quem está vendo: é em nome dessa pessoa que uma fonte de acesso de
    // quem vê consulta o Data Hub (viewerContext.mjs, datahubQuery.mjs).
    runAsViewer(req.user, next)
  }
}

// ─── Login (Firebase Authentication) ──────────────────────────────
// O navegador faz o popup do Google pelo SDK do Firebase e manda AQUI o ID
// token. Este servidor confere a ASSINATURA localmente (server/firebaseToken.mjs)
// e, se fecha, abre a sessão de sempre: cookie HttpOnly com id opaco.
//
// Por que trocamos o fluxo de código de autorização por isto: ver a skill
// padrao-login-sso e a entrada de 13/09/2026 no HISTORICO. Em uma frase: o
// fluxo antigo dependia da saída para o Google a cada validação; este valida
// com a chave pública em cache, então um bloqueio de rede não derruba quem já
// tem token válido.
//
// A SESSÃO CONTINUA SENDO DO SERVIDOR. O ID token do Firebase vence em 1h e
// serve só para PROVAR QUEM É na hora de entrar; quem sustenta a navegação
// depois é o cookie (30 dias). Assim o front não precisa renovar token a cada
// requisição, e um logout de verdade invalida a sessão no servidor.
app.post('/api/auth/session', async (req, res) => {
  // Só pelo Hub: o login pelo Google é recusado AQUI, no servidor, antes de
  // olhar o token — esconder o botão na tela não seria controle de acesso.
  if (hubOnlyActive()) return res.status(403).json({ error: HUB_ONLY_MESSAGE, code: 'HUB_ONLY' })
  const idToken = String(req.body?.idToken ?? '')
  if (!idToken) return res.status(400).json({ error: 'Faltou o token de identificação.' })
  if (!firebaseProjectId()) {
    return res.status(503).json({ error: 'Login não configurado no servidor (falta FIREBASE_PROJECT_ID).' })
  }

  let claims
  try {
    claims = await verifyFirebaseIdToken(idToken)
  } catch (e) {
    // Só cai aqui por falha de INFRAESTRUTURA (primeira busca dos certificados
    // sem rede). Token inválido devolve null, não exceção.
    logger.error(`[auth] não foi possível validar o token: ${e.message}`)
    return res.status(503).json({ error: 'Não foi possível validar o login agora. Tente de novo em instantes.' })
  }
  if (!claims) return res.status(401).json({ error: 'Login inválido ou expirado. Entre novamente.' })

  // E-mail não verificado não entra: no Google corporativo isso praticamente
  // não acontece, mas é a diferença entre "provou que é dono do e-mail" e
  // "digitou um e-mail".
  if (!claims.emailVerified) {
    return res.status(403).json({ error: 'Esta conta Google ainda não teve o e-mail verificado.' })
  }
  // O domínio é validado AQUI, no servidor. O `hd` que o cliente manda ao
  // Google só filtra o seletor de contas — não é controle de acesso.
  if (!claims.email.endsWith('@' + ALLOWED_DOMAIN)) {
    return res.status(403).json({ error: `Acesso restrito a contas @${ALLOWED_DOMAIN}.` })
  }

  // O access_token do Google vem junto do popup (opcional): é o que permite ler
  // PLANILHA em nome de quem entrou. Sem refresh_token no fluxo web, então vale
  // ~1h — depois disso as planilhas respondem pelo cache até o próximo login.
  const googleAccessToken = String(req.body?.googleAccessToken ?? '') || null
  const expiresAt = Number(req.body?.googleAccessTokenExpiresAt)

  const user = { email: claims.email, name: claims.name ?? claims.email, picture: claims.picture ?? null }
  const session = createSession(user, {
    accessToken: googleAccessToken,
    refreshToken: null,
    expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 55 * 60 * 1000,
  }, { via: 'google' })
  writeCookie(res, req, COOKIE_NAME, session.id, SESSION_TTL_MS)
  touchUser(user.email, user.name)
  appendAuditLog({ email: user.email, name: user.name, action: 'auth.login', target: user.email, meta: { via: 'google' } })
  res.json({
    user: { email: user.email, name: user.name, picture: user.picture },
    isAdmin: isAdmin(user.email),
    manualPending: isManualPending(user.email),
  })
})

// ─── Entrada pelo Hub Apps (e pelo Data Hub dentro do Hub) ─────────────────
// Rotas PÚBLICAS: a tela pergunta como entrar e troca o token de 5 min por uma
// sessão. Ver server/hubSso.mjs.
//
// Como a tela de login deve se apresentar. Não revela nada além do que a
// própria tela mostra (e nunca o segredo: ele não sai do servidor).
app.get('/api/auth/config', (_req, res) => {
  res.json({ hubSso: hubSsoConfigured(), hubOnly: hubOnlyActive(), hubUrl: hubUrl() })
})

// Troca o token do Hub (ou do Data Hub) por uma sessão de 8 h. O id da sessão
// volta no CORPO, não em cookie: o front o guarda no sessionStorage do quadro e
// o manda no Authorization: Bearer (sessionFromRequest).
app.post('/api/auth/hub', (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : ''
  if (!token) return res.status(400).json({ error: 'Token de acesso ausente.' })

  const r = verifyLaunchToken(token)
  if (!r.ok) {
    logger.warn(`[auth] entrada pelo Hub recusada (${r.status}): ${r.error}`)
    return res.status(r.status).json({ error: r.error, ...(r.code ? { code: r.code } : {}) })
  }

  // Provisiona como o login normal: registra a pessoa em data/users.json (o
  // papel sai de lá, nunca do token) e a entrada na auditoria.
  const user = { email: r.email, name: r.name, picture: null }
  const session = createSession(user, { accessToken: null, refreshToken: null, expiresAt: 0 }, { via: r.via, ttlMs: HUB_SESSION_TTL_MS })
  touchUser(user.email, user.name)
  appendAuditLog({ email: user.email, name: user.name, action: 'auth.login', target: user.email, meta: { via: r.via } })
  // Admin ou master do Data Hub entra como admin aqui (e quem deixou de ser lá
  // volta a Padrão, se foi o Data Hub que deu o papel) — ver syncDatahubRole.
  if (r.datahubAdmin !== undefined) {
    const novo = syncDatahubRole(user.email, r.datahubAdmin)
    if (novo) {
      appendAuditLog({ email: user.email, name: user.name, action: 'user.role.datahub', target: user.email, meta: { role: novo } })
      logger.info(`[auth] papel de ${user.email} sincronizado com o Data Hub: ${novo}`)
    }
  }
  res.json({
    token: session.id,
    expiresAt: new Date(session.expiresAt).toISOString(),
    user: { email: user.email, name: user.name },
    isAdmin: isAdmin(user.email),
    manualPending: isManualPending(user.email),
  })
})

// Quem está logado — é o que o front chama ao carregar, em vez de guardar
// identidade no localStorage. `isAdmin` vem junto pra economizar um
// round-trip (a checagem de verdade continua sendo no servidor, por rota), e
// `manualPending` diz se é o primeiro acesso — quem ainda não viu o manual
// cai nele em vez de na primeira dashboard.
app.get('/api/auth/me', requireAuth(), (req, res) => {
  res.json({ user: req.user, isAdmin: isAdmin(req.user.email), manualPending: isManualPending(req.user.email) })
})

app.post('/api/auth/logout', async (req, res) => {
  const session = getSession(readBearer(req) || readCookie(req, COOKIE_NAME))
  if (session) {
    appendAuditLog({ email: session.email, name: session.name, action: 'auth.logout', target: session.email })
    destroySession(session.id)
  }
  clearCookie(res, req, COOKIE_NAME)
  res.sendStatus(204)
})

// Restringe uma rota a administradores — o papel salvo em data/users.json,
// ver server/accessLog.mjs. Usar sempre depois de requireAuth().
function requireAdmin() {
  return (req, res, next) => {
    if (!isAdmin(req.user?.email)) return res.status(403).json({ error: 'Acesso restrito a administradores.' })
    next()
  }
}

// ─── Permissões da hierarquia Pasta → Dashboard → Guia (server/workspace.mjs) ──
// Sempre depois de requireAuth(). `:fid` é o id da pasta na URL em toda rota
// de workspace — ver server/workspace.mjs pras regras de acesso em si.
function requireFolderAccess() {
  return (req, res, next) => {
    const folder = getFolder(req.params.fid)
    if (!folder) return res.status(404).json({ error: 'Pasta não encontrada.' })
    if (!hasFolderAccess(folder, req.user.email)) return res.status(403).json({ error: 'Sem acesso a esta pasta.' })
    next()
  }
}

function requireFolderManager() {
  return (req, res, next) => {
    const folder = getFolder(req.params.fid)
    if (!folder) return res.status(404).json({ error: 'Pasta não encontrada.' })
    if (!canManageFolder(folder, req.user.email)) return res.status(403).json({ error: 'Só administradores ou o gerente desta pasta podem fazer isso.' })
    next()
  }
}

// Quem muda quem entra na pasta: admin, ou o dono da pasta pessoal.
function requireFolderSharer() {
  return (req, res, next) => {
    const folder = getFolder(req.params.fid)
    if (!folder) return res.status(404).json({ error: 'Pasta não encontrada.' })
    if (!canShareFolder(folder, req.user.email)) return res.status(403).json({ error: 'Acesso restrito a administradores.' })
    next()
  }
}

function requireTabEdit() {
  return (req, res, next) => {
    const folder = getFolder(req.params.fid)
    if (!folder) return res.status(404).json({ error: 'Pasta não encontrada.' })
    const tab = getTab(req.params.fid, req.params.did, req.params.tid)
    if (!tab) return res.status(404).json({ error: 'Guia não encontrada.' })
    if (!canEditTabWidgets(folder, tab, req.user.email)) return res.status(403).json({ error: 'Você não tem permissão para editar esta guia.' })
    next()
  }
}

// ─── Disparo do ETL após alterar o catálogo de fontes ─────────────
let etlRunning = false
// Pedido que chegou com um ciclo já em andamento. NÃO dá pra simplesmente
// ignorá-lo: o ciclo em andamento leu o catálogo de fontes quando COMEÇOU,
// então ele não enxerga a fonte que acabou de ser cadastrada/editada. Descartar
// o pedido deixava essa fonte fora do snapshot até o próximo ciclo agendado —
// 60 min por padrão, e em dev não há scheduler nenhum rodando (só o serviço
// `scheduler` do compose tem), ou seja: nunca. O sintoma era exatamente "cadastrei a
// fonte, ela aparece em Configurações e as colunas não chegam em lugar nenhum".
let etlPending = null
// `forceIds`: fontes que o ciclo deve buscar mesmo fora da agenda — ações
// manuais ("Sincronizar agora", salvar edição, reativar). Ver FORCED em
// scripts/fetch-install.mjs.
function triggerEtlRefresh(reason, forceIds = []) {
  if (etlRunning) {
    // Acumula em vez de sobrescrever: dois pedidos manuais empilhados no mesmo
    // ciclo não podem fazer um engolir o outro — quem clicou primeiro também
    // está esperando o dado dele.
    etlPending = {
      reason,
      forceIds: new Set([...(etlPending?.forceIds ?? []), ...forceIds]),
    }
    logger.info(`[etl] ciclo em andamento — "${reason}" roda em seguida`)
    return
  }
  etlRunning = true
  const child = spawn(process.execPath, [ETL_SCRIPT], {
    stdio: 'inherit',
    env: { ...process.env, ETL_FORCE_IDS: forceIds.join(',') },
  })
  // 'error' e 'exit' podem vir os dois na mesma falha — sem a trava, o ciclo
  // enfileirado seria disparado duas vezes.
  let settled = false
  const done = () => {
    if (settled) return
    settled = true
    etlRunning = false
    if (etlPending !== null) {
      const next = etlPending
      etlPending = null
      triggerEtlRefresh(next.reason, [...next.forceIds])
    }
  }
  child.on('exit', done)
  child.on('error', (e) => { logger.error(`[etl] falha ao disparar: ${e.message}`); done() })
  logger.info(`[etl] atualizando snapshot em segundo plano (${reason})`)
}

// ─── Rotas ───────────────────────────────────────────────────────
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', ok: true, service: 'indicadores-sebratel-api', version: APP_VERSION, timestamp: new Date().toISOString() })
})

app.get('/api/dataset/status', requireAuth(), (_req, res) => {
  res.json(getStatus())
})

// Catálogo de fontes (uma por query com dados no snapshot) — alimenta os
// pickers de fonte/dimensão/medida/filtro/coluna no editor de widgets.
// ?folderId= filtra pra só as fontes liberadas naquela pasta (ver
// listSourceDefs em widgetQuery.mjs) — sem o parâmetro, devolve tudo.
app.get('/api/sources', requireAuth(), async (req, res) => {
  try {
    res.json({ sources: await listSourceDefs(req.query.folderId, req.accessToken) })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// ─── Dashboard Builder ───────────────────────────────────────────
// Ordenação por clique no cabeçalho (Tabela e Matriz, ver ColumnSort em
// src/features/builder/types.ts) — mesmo parsing pros dois, só o nome do
// campo no corpo da requisição muda.
function parseColumnSort(raw) {
  return raw && typeof raw.column === 'string'
    ? { column: raw.column, direction: raw.direction === 'desc' ? 'desc' : 'asc' }
    : undefined
}

app.post('/api/widget-data', requireAuth(), async (req, res) => {
  try {
    const b = req.body || {}
    const data = await runWidgetQuery({
      widget: b.widget,
      tabFilters: b.tabFilters ?? [],
      relations: Array.isArray(b.relations) ? b.relations : [],
      page: Number(b.page) || 1,
      pageSize: Math.min(200, Number(b.pageSize) || 50),
      accessToken: req.accessToken,
      tableSort: parseColumnSort(b.tableSort),
      matrixSort: parseColumnSort(b.matrixSort),
      dashboardMeasures: Array.isArray(b.dashboardMeasures) ? b.dashboardMeasures : [],
    })
    if (!data) return res.status(503).json({ error: 'Base ainda não materializada no backend.' })
    res.json({ data, meta: getStatus() })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

app.post('/api/field-values', requireAuth(), async (req, res) => {
  try {
    const b = req.body || {}
    const values = await runFieldValues({ source: b.source, field: b.field, accessToken: req.accessToken })
    if (!values) return res.status(503).json({ error: 'Base ainda não materializada no backend.' })
    res.json({ values })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// ─── Planilhas do Google (server/sheetSources.mjs) ────────────────
// Ao contrário das queries SQL (admin-only), qualquer usuário autenticado
// pode cadastrar/usar uma planilha própria — ver decisão no changelog.
// Metadados só (sem as rows) — a lista de gerenciamento no editor de widget.
app.get('/api/sheet-sources', requireAuth(), (_req, res) => {
  res.json({ sheets: listSheetSources() })
})

// Cria e já tenta buscar ao vivo (com o token de quem está criando) — se a
// planilha não existir/não tiver acesso, desfaz a criação e devolve o erro
// real do Google, em vez de deixar uma fonte cadastrada e inutilizável.
app.post('/api/sheet-sources', requireAuth(), async (req, res) => {
  const b = req.body || {}
  let entry
  try {
    entry = createSheetSource({ label: b.label, url: b.url, sheetName: b.sheetName }, req.user.email)
  } catch (e) {
    return res.status(400).json({ error: e.message })
  }
  try {
    await resolveSheetRows(entry.id, { accessToken: req.accessToken, force: true })
  } catch (e) {
    deleteSheetSource(entry.id, req.user.email, true)
    return res.status(400).json({ error: e.message })
  }
  appendAuditLog({ email: req.user.email, name: req.user.name, action: 'sheetSource.create', target: entry.id, meta: { label: entry.label } })
  res.json({ ok: true, sheet: listSheetSources().find((s) => s.id === entry.id) })
})

app.put('/api/sheet-sources/:id', requireAuth(), async (req, res) => {
  const existing = getSheetSource(req.params.id)
  if (!existing) return res.status(404).json({ error: 'Planilha não encontrada.' })
  if (existing.createdBy !== req.user.email && !isAdmin(req.user.email)) {
    return res.status(403).json({ error: 'Só quem cadastrou esta planilha (ou um administrador) pode editá-la.' })
  }
  try {
    const b = req.body || {}
    const saved = updateSheetSource(req.params.id, { label: b.label, url: b.url, sheetName: b.sheetName }, req.user.email)
    if (!saved.cache) await resolveSheetRows(saved.id, { accessToken: req.accessToken, force: true })
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'sheetSource.update', target: saved.id })
    res.json({ ok: true, sheet: listSheetSources().find((s) => s.id === saved.id) })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

app.delete('/api/sheet-sources/:id', requireAuth(), (req, res) => {
  try {
    deleteSheetSource(req.params.id, req.user.email, isAdmin(req.user.email))
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'sheetSource.delete', target: req.params.id })
    res.json({ ok: true })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// Em quais pastas/dashboards esta planilha já está sendo usada como fonte —
// mesma checagem das queries SQL (findFoldersUsingQuery aceita qualquer
// string de fonte, não é específico de SQL).
app.get('/api/sheet-sources/:id/usage', requireAuth(), (req, res) => {
  res.json({ folders: findFoldersUsingQuery(sheetSourceKey(req.params.id)) })
})

// Força buscar de novo agora (ignora o cache), com o token de quem clicou —
// mesmo espírito do "atualizar" que já existe por query SQL.
app.patch('/api/sheet-sources/:id/refresh', requireAuth(), async (req, res) => {
  try {
    const rows = await resolveSheetRows(req.params.id, { accessToken: req.accessToken, force: true })
    res.json({ ok: true, rowCount: rows.length })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// ─── Catálogo do Data Hub com ACESSO DE QUEM VÊ ───────────────────
// O jeito novo de trazer um conjunto: a pessoa escolhe no catálogo do Data Hub
// (só aparece o que ELA lê lá), sem endereço nem token, e ele entra na pasta.
// Cada leitura vai ao Data Hub em nome de quem está vendo (datahubCatalog.mjs),
// então pôr na pasta não abre o dado para ninguém que não o leia lá.
//
// ?folderId= marca os conjuntos que já estão naquela pasta.
app.get('/api/datahub/catalog', requireAuth(), async (req, res) => {
  if (!delegationConfigured()) return res.json({ configured: false, message: DELEGATION_OFF_MESSAGE, datasets: [] })
  try {
    const folderId = typeof req.query.folderId === 'string' ? req.query.folderId : null
    const attached = new Map(listLakehouseSources().filter(isDelegatedSource).map((s) => [s.datasetSlug, s]))
    const datasets = (await listDatahubCatalog(currentViewer())).map((d) => {
      const src = attached.get(d.slug)
      return {
        slug: d.slug, name: d.name, description: d.description ?? '', kind: d.kind, official: !!d.official,
        tags: d.tags ?? [], fieldCount: d.fieldCount ?? null, rowCount: d.rowCount ?? null,
        lastSyncAt: d.lastSyncAt ?? null,
        source: src ? {
          id: src.id, key: lakehouseSourceKey(src.id), enabled: src.enabled !== false,
          inFolder: !folderId || src.folderIds == null || src.folderIds.includes(folderId),
        } : null,
      }
    })
    res.json({ configured: true, datasets })
  } catch (e) {
    res.status(502).json({ error: e.message })
  }
})

// Põe um conjunto do catálogo na pasta. Pede quem pode montar na pasta
// (canAddSourcesToFolder) e que a pessoa leia o conjunto no Data Hub. Sem
// pasta, só administrador: a fonte vale para todas.
app.post('/api/datahub/sources', requireAuth(), async (req, res) => {
  const b = req.body || {}
  const slug = typeof b.slug === 'string' ? b.slug.trim() : ''
  const folderId = typeof b.folderId === 'string' && b.folderId ? b.folderId : null
  if (!slug) return res.status(400).json({ error: 'Escolha um conjunto do Data Hub.' })
  if (!delegationConfigured()) return res.status(503).json({ error: DELEGATION_OFF_MESSAGE })
  if (folderId) {
    const folder = getFolder(folderId)
    if (!folder) return res.status(404).json({ error: 'Pasta não encontrada.' })
    if (!canAddSourcesToFolder(folder, req.user.email)) {
      return res.status(403).json({ error: 'Só quem gerencia a pasta ou edita alguma guia dela pode trazer dados para ela.' })
    }
  } else if (!isAdmin(req.user.email)) {
    return res.status(400).json({ error: 'Diga em qual pasta o conjunto vai entrar.' })
  }
  let dataset
  try {
    dataset = await describeDatahubDataset(currentViewer(), slug)
  } catch (e) {
    return res.status(e instanceof DatahubAccessError ? 403 : 502).json({ error: e.message })
  }
  try {
    const { source, created } = attachDatahubDataset({ datasetSlug: dataset.slug, label: dataset.name, folderId }, req.user.email)
    appendAuditLog({
      email: req.user.email, name: req.user.name, action: created ? 'lakehouseSource.create' : 'lakehouseSource.attach',
      target: source.id, meta: { dataset: source.datasetSlug, auth: 'user', folderId },
    })
    res.status(created ? 201 : 200).json({ ok: true, created, source, key: lakehouseSourceKey(source.id) })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// ─── Fontes do Data Hub / lakehouse (server/lakehouseSources.mjs) ──
// Consumo da API pública do lakehouse como BARRAMENTO de dados: em vez de uma
// query SQL batendo no banco de origem, cadastra-se um dataset publicado lá
// mais um token de acesso. Todas estas rotas são só de admin: é o que a tela
// de Configurações usa, e ela deixou de existir para o usuário Padrão — que
// continua usando as fontes das pastas liberadas pra ele pelo Builder
// (/api/sources, /api/widget-data), não por aqui.
//
// O token nunca volta pro navegador em nenhuma destas rotas — a UI recebe só
// `tokenHint`. Quem precisa do token em claro é o ETL, que decifra na hora de
// buscar (ver scripts/fetch-install.mjs), e a leitura direta, que decifra a
// cada consulta (server/datahubQuery.mjs).
app.get('/api/lakehouse-sources', requireAuth(), requireAdmin(), (_req, res) => {
  res.json({ sources: listLakehouseSources(), defaultBaseUrl: DHUB_DEFAULT_BASE_URL })
})

// Testa credenciais AINDA NÃO SALVAS (o formulário acabou de digitá-las) e
// devolve total de linhas + colunas detectadas, pra pessoa confirmar que é o
// dataset certo antes de criar a fonte. Também serve pra revalidar uma fonte
// existente: sem `token` no corpo, reusa o token já cadastrado em `id`.
// `direct` diz se a leitura direta funciona com essas credenciais — um Data Hub
// sem a consulta pública ainda deixa a fonte funcionar, mas só como cópia.
app.post('/api/lakehouse-sources/test', requireAuth(), requireAdmin(), async (req, res) => {
  try {
    const b = req.body || {}
    let { baseUrl, datasetSlug, token } = b
    if (!token && b.id) {
      const saved = resolveCredentials(b.id)
      token = saved.token
      baseUrl = baseUrl || saved.baseUrl
      datasetSlug = datasetSlug || saved.datasetSlug
    }
    const preview = await previewDataset({ baseUrl, datasetSlug, token })
    res.json({ ...preview, direct: await testDirectQuery({ baseUrl, datasetSlug, token }) })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// Cria e já valida contra o Data Hub — se o token não abrir o dataset, nada é
// salvo e o erro real de lá volta pra tela (mesmo espírito de POST
// /api/sheet-sources). Na leitura direta, valida também a consulta: sem ela a
// fonte seria salva e nenhum widget dela abriria. Em seguida dispara o ETL —
// que copia a fonte (cópia local) ou só anota o total dela (direta).
app.post('/api/lakehouse-sources', requireAuth(), requireAdmin(), async (req, res) => {
  const b = req.body || {}
  const readMode = b.readMode === 'copy' ? 'copy' : 'direct'
  try {
    await previewDataset({ baseUrl: b.baseUrl, datasetSlug: b.datasetSlug, token: b.token })
  } catch (e) {
    return res.status(400).json({ error: e.message })
  }
  if (readMode === 'direct') {
    const direct = await testDirectQuery({ baseUrl: b.baseUrl, datasetSlug: b.datasetSlug, token: b.token })
    if (!direct.available) return res.status(400).json({ error: direct.error })
  }
  try {
    const entry = createLakehouseSource({
      label: b.label, baseUrl: b.baseUrl, datasetSlug: b.datasetSlug, token: b.token, enabled: b.enabled, readMode,
    }, req.user.email)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'lakehouseSource.create', target: entry.id, meta: { label: entry.label, dataset: entry.datasetSlug, readMode: entry.readMode } })
    triggerEtlRefresh(`fonte do Data Hub "${entry.datasetSlug}" cadastrada`)
    res.json({ ok: true, source: entry })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// `token` vazio/ausente no corpo mantém o token atual — a tela nunca recebe o
// token de volta, então não teria como reenviá-lo a cada edição.
app.put('/api/lakehouse-sources/:id', requireAuth(), requireAdmin(), async (req, res) => {
  const existing = getLakehouseSource(req.params.id)
  if (!existing) return res.status(404).json({ error: 'Fonte não encontrada.' })
  const b = req.body || {}
  // Acesso de quem vê: só o nome muda. O conjunto vem do catálogo do Data Hub,
  // e não há token para testar.
  if (isDelegatedSource(existing)) {
    try {
      const saved = updateLakehouseSource(req.params.id, { label: b.label }, req.user.email)
      appendAuditLog({ email: req.user.email, name: req.user.name, action: 'lakehouseSource.update', target: saved.id, meta: { dataset: saved.datasetSlug, auth: 'user' } })
      return res.json({ ok: true, source: saved })
    } catch (e) {
      return res.status(400).json({ error: e.message })
    }
  }
  const readMode = b.readMode === 'copy' || b.readMode === 'direct' ? b.readMode : readModeOf(existing)
  try {
    // Valida a combinação que vai ficar salva (o que mudou + o que ficou),
    // pra uma edição errada não deixar a fonte quebrada até o próximo ETL.
    const credentials = {
      baseUrl: b.baseUrl ?? existing.baseUrl,
      datasetSlug: b.datasetSlug ?? existing.datasetSlug,
      token: b.token || resolveCredentials(existing.id).token,
    }
    await previewDataset(credentials)
    if (readMode === 'direct') {
      const direct = await testDirectQuery(credentials)
      if (!direct.available) return res.status(400).json({ error: direct.error })
    }
  } catch (e) {
    return res.status(400).json({ error: e.message })
  }
  try {
    const saved = updateLakehouseSource(req.params.id, {
      label: b.label, baseUrl: b.baseUrl, datasetSlug: b.datasetSlug, token: b.token, readMode,
    }, req.user.email)
    forgetDirectSource(saved.id)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'lakehouseSource.update', target: saved.id, meta: { dataset: saved.datasetSlug, readMode: saved.readMode } })
    // Força: a edição pode ter trocado o dataset ou o token, e `lastRunAt`
    // continua o mesmo — sem forçar, a fonte seguiria servindo as linhas do
    // dataset ANTIGO até a agenda vencer.
    triggerEtlRefresh(`fonte do Data Hub "${saved.datasetSlug}" editada`, [saved.id])
    res.json({ ok: true, source: saved })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

app.delete('/api/lakehouse-sources/:id', requireAuth(), requireAdmin(), (req, res) => {
  try {
    deleteLakehouseSource(req.params.id, req.user.email, isAdmin(req.user.email))
    forgetDirectSource(req.params.id)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'lakehouseSource.delete', target: req.params.id })
    triggerEtlRefresh('fonte do Data Hub removida')
    res.json({ ok: true })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

app.patch('/api/lakehouse-sources/:id/enabled', requireAuth(), requireAdmin(), (req, res) => {
  try {
    const saved = setLakehouseEnabled(req.params.id, !!(req.body || {}).enabled, req.user.email)
    forgetDirectSource(saved.id)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'lakehouseSource.enabled', target: saved.id, meta: { enabled: saved.enabled } })
    // Força ao REATIVAR: enquanto desativada a fonte sai do snapshot por
    // inteiro, então não há "dado anterior" pra manter. Sem forçar, reativar
    // uma fonte agendada a deixava invisível no Builder até a agenda vencer.
    triggerEtlRefresh(
      `fonte do Data Hub "${saved.datasetSlug}" ${saved.enabled ? 'ativada' : 'desativada'}`,
      saved.enabled ? [saved.id] : [],
    )
    res.json({ ok: true, source: saved })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

app.patch('/api/lakehouse-sources/:id/refresh', requireAuth(), requireAdmin(), (req, res) => {
  try {
    const { mode, minutes } = req.body || {}
    const saved = setLakehouseRefresh(req.params.id, { mode, minutes }, req.user.email)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'lakehouseSource.refresh', target: saved.id, meta: { mode: saved.refreshMode, minutes: saved.refreshMinutes } })
    res.json({ ok: true, source: saved })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// Busca agora, sem esperar o ciclo. Dispara o ETL inteiro (é ele que escreve o
// snapshot) — a resposta volta na hora e a atualização acontece em segundo
// plano, igual ao que já acontece ao mexer no catálogo de queries. Na leitura
// direta não há o que copiar: o que muda é o cache da consulta, descartado
// aqui para os painéis lerem o Data Hub de novo já na próxima abertura.
app.patch('/api/lakehouse-sources/:id/sync', requireAuth(), requireAdmin(), (req, res) => {
  const entry = getLakehouseSource(req.params.id)
  if (!entry) return res.status(404).json({ error: 'Fonte não encontrada.' })
  forgetDirectSource(entry.id)
  // Força: o sentido do botão é "busca agora". Sem isso, uma fonte agendada
  // dentro da janela dela era simplesmente pulada pelo ciclo, e a tela dizia
  // "busca iniciada" tendo iniciado nada.
  triggerEtlRefresh(`sincronização manual da fonte do Data Hub "${entry.datasetSlug}"`, [entry.id])
  res.json({ ok: true, started: true })
})

// Em quais pastas esta fonte aparece no Builder — null (padrão) = todas.
// Mesma regra do equivalente por query SQL: só admin.
app.patch('/api/lakehouse-sources/:id/folders', requireAuth(), requireAdmin(), (req, res) => {
  try {
    const { folderIds } = req.body || {}
    const saved = setLakehouseFolders(req.params.id, folderIds === undefined ? null : folderIds, req.user.email)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'lakehouseSource.folders', target: saved.id, meta: { folderIds: saved.folderIds } })
    res.json({ ok: true, source: saved })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// Em quais pastas/dashboards esta fonte já está em uso — findFoldersUsingQuery
// aceita qualquer string de fonte, não é específico de SQL.
app.get('/api/lakehouse-sources/:id/usage', requireAuth(), requireAdmin(), (req, res) => {
  res.json({ folders: findFoldersUsingQuery(lakehouseSourceKey(req.params.id)) })
})

// ─── Montagem com IA (server/aiAssistant.mjs) ─────────────────────
// A IA propõe WidgetConfig; nada é gravado por estas rotas. Quem aplica na
// guia é o usuário, e mesmo aí é rascunho até ele clicar em "Salvar".
app.get('/api/ai/status', requireAuth(), (req, res) => {
  res.json(usageFor(req.user.email))
})

// ─── Provedor de IA (Configurações › Provedor de IA) ───────────────────
// Só administrador: aqui se decide quanto a empresa gasta com IA e com qual
// credencial. A chave NUNCA volta pro navegador — a resposta traz só a
// máscara (ver aiConfigPublic).
app.get('/api/ai/config', requireAuth(), requireAdmin(), (_req, res) => {
  res.json(aiConfigPublic())
})

app.put('/api/ai/config', requireAuth(), requireAdmin(), (req, res) => {
  try {
    const saved = saveAiConfig(req.body ?? {}, { email: req.user.email })
    // No log de auditoria vai o provedor e o modelo, nunca a credencial — e a
    // troca de provedor é exatamente o tipo de mudança que alguém vai querer
    // rastrear depois ("desde quando a conta da OpenAI está sendo usada?").
    appendAuditLog({
      email: req.user.email, name: req.user.name, action: 'ai.config.update',
      target: `${saved.provider} · ${saved.model}`,
    })
    res.json(saved)
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// Lista os modelos que a credencial alcança, perguntando ao provedor. Mesma
// regra de credencial do teste: usa a digitada, ou a já salva.
app.post('/api/ai/config/models', requireAuth(), requireAdmin(), async (req, res) => {
  const { provider, baseUrl } = req.body ?? {}
  const typed = String(req.body?.apiKey ?? '').trim()
  try {
    const models = await listProviderModels({
      provider,
      baseUrl: String(baseUrl ?? '').trim(),
      apiKey: typed || apiKeyFor(provider),
    })
    res.json({ models })
  } catch (e) {
    // Mesmo raciocínio do teste: chave sem permissão de listagem, ou provedor
    // fora do ar, é resultado da ação — e é a frase dele que explica.
    res.json({ models: [], error: e.message })
  }
})

// Testa credencial + modelo ANTES de salvar. Sem chave no corpo, testa a que
// já está salva para aquele provedor (ela não volta pro navegador, então
// exigi-la aqui obrigaria a redigitar uma chave que já existe).
app.post('/api/ai/config/test', requireAuth(), requireAdmin(), async (req, res) => {
  const { provider, model, baseUrl } = req.body ?? {}
  const typed = String(req.body?.apiKey ?? '').trim()
  try {
    const out = await testConnection({
      provider,
      model,
      baseUrl: String(baseUrl ?? '').trim(),
      apiKey: typed || apiKeyFor(provider),
    })
    res.json(out)
  } catch (e) {
    // 200 com ok:false, e não 4xx/5xx: a falha do teste é o RESULTADO
    // esperado da ação (chave errada, modelo inexistente, provedor fora do
    // ar), não um erro da nossa API — e a tela precisa mostrar o texto do
    // provedor, que é o que diz o que está errado.
    res.json({ ok: false, error: e.message })
  }
})

// Abre a conversa amarrada a uma pasta + um conjunto de fontes. O acesso à
// pasta é checado aqui, e listSourceDefs já respeita o folderIds de cada
// fonte — então a conversa nunca alcança dado que o usuário não veria no
// Builder.
app.post('/api/ai/conversations', requireAuth(), async (req, res) => {
  try {
    if (!isAiConfigured()) {
      return res.status(503).json({ error: 'Montagem com IA não configurada — um administrador precisa cadastrar o provedor em Configurações › Provedor de IA.' })
    }
    // `history`: só numa retomada — o que já foi dito, quando a conversa
    // anterior sumiu da memória do servidor (ver resumeHistory).
    const { folderId, sourceKeys, history } = req.body || {}
    const folder = getFolder(folderId)
    if (!folder) return res.status(404).json({ error: 'Pasta não encontrada.' })
    if (!hasFolderAccess(folder, req.user.email)) return res.status(403).json({ error: 'Sem acesso a esta pasta.' })
    if (!Array.isArray(sourceKeys) || sourceKeys.length === 0) {
      return res.status(400).json({ error: 'Selecione pelo menos uma fonte de dados.' })
    }
    const started = await startConversation({
      email: req.user.email, folderId, sourceKeys, accessToken: req.accessToken, history,
    })
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'ai.conversation.start', target: started.conversationId, meta: { folderId, sources: started.sources.map((s) => s.key), resumed: started.resumed } })
    res.json(started)
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// Um turno da conversa, em streaming (SSE). Resposta longa e incremental: o
// texto aparece digitando e os widgets chegam como um evento próprio.
app.post('/api/ai/conversations/:id/messages', requireAuth(), async (req, res) => {
  const { text, dashboardMeasures, sourceKeys, options, target, tab } = req.body || {}
  if (!text || !String(text).trim()) return res.status(400).json({ error: 'Escreva uma mensagem.' })
  // Antes do stream, com status próprio: dentro dele viraria só um evento de
  // erro. 410 é o que faz o navegador retomar a conversa com o que já foi dito.
  const access = conversationStatus(req.params.id, req.user.email)
  if (access === 'missing') return res.status(410).json({ error: 'Esta conversa expirou.', code: 'conversation_expired' })
  if (access === 'forbidden') return res.status(403).json({ error: 'Esta conversa pertence a outro usuário.' })

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  // Sem isto o nginx BUFFERIZA a resposta inteira e o streaming não chega ao
  // navegador em produção — a pessoa veria a tela parada e a resposta toda de
  // uma vez no fim (ver docker/nginx.conf).
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders?.()

  // Desconexão do navegador vem do `res`, não do `req`: desde o Node 16 o
  // 'close' do req dispara assim que o corpo termina de ser lido. Com ele, o
  // turno se achava sem ouvinte logo no início — não escrevia evento nenhum
  // nem fechava a resposta, e o nginx cortava a conexão em 60 s ("Falha ao
  // falar com a IA." na tela, com o turno concluído no servidor).
  let closed = false
  res.on('close', () => { if (!res.writableFinished) closed = true })
  const emit = (event) => {
    if (closed) return
    res.write(`data: ${JSON.stringify(event)}\n\n`)
  }
  // Comentário SSE a cada 15 s: uma ida longa ao modelo (raciocínio sem texto
  // saindo) passaria do proxy_read_timeout do nginx (60 s, ver
  // docker/nginx.conf). O leitor do navegador ignora linha que não é `data:`.
  const keepAlive = setInterval(() => { if (!closed) res.write(': ping\n\n') }, 15_000)

  try {
    await runTurn({
      conversationId: req.params.id, email: req.user.email, userText: String(text),
      accessToken: req.accessToken, emit,
      dashboardMeasures: Array.isArray(dashboardMeasures) ? dashboardMeasures : [],
      sourceKeys: Array.isArray(sourceKeys) ? sourceKeys.map(String) : undefined,
      options,
      // O widget do "Ajustar com IA" (ver sanitizeTarget em aiAssistant.mjs).
      target,
      // A guia em que os widgets vão entrar: nome e filtros (ver sanitizeTab).
      tab,
    })
  } catch (e) {
    logger.error(`[ai] turno falhou: ${e.message}`)
    emit({ type: 'error', message: e.message })
  } finally {
    clearInterval(keepAlive)
    if (!closed) res.end()
  }
})

// "Nova conversa" no painel: libera a anterior da memória na hora. Só a dona;
// id que não existe (ou de outra pessoa) não faz nada e responde igual.
app.delete('/api/ai/conversations/:id', requireAuth(), (req, res) => {
  endConversation(req.params.id, req.user.email)
  res.sendStatus(204)
})

// Leitura de UM gráfico ("que história ele conta"). Uma ida só ao modelo,
// sem streaming: são três parágrafos, chega junto. O "como foi calculado" que
// acompanha a resposta na tela não passa por aqui — sai do WidgetConfig no
// próprio navegador (ver src/features/builder/explainWidget.ts).
app.post('/api/ai/insight', requireAuth(), async (req, res) => {
  try {
    if (!isAiConfigured()) {
      return res.status(503).json({ error: 'Leitura com IA não configurada — um administrador precisa cadastrar o provedor em Configurações › Provedor de IA.' })
    }
    const b = req.body || {}
    const out = await explainWidgetData({
      email: req.user.email,
      widget: b.widget,
      tabFilters: b.tabFilters ?? [],
      relations: Array.isArray(b.relations) ? b.relations : [],
      calc: b.calc ?? [],
      force: !!b.force,
      accessToken: req.accessToken,
    })
    res.json(out)
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// ─── Dicionário & Tipo de dado (descrição/origem e tipo por coluna) ────
// Leitura liberada pra qualquer usuário (é o que alimenta o InfoHint nos
// seletores de campo do Builder); só admin escreve.
app.get('/api/field-dictionary', requireAuth(), (_req, res) => {
  res.json({ entries: listFieldDictionary() })
})

app.put('/api/field-dictionary', requireAuth(), requireAdmin(), (req, res) => {
  try {
    const b = req.body || {}
    const entry = upsertFieldDictionaryEntry({ source: b.source, field: b.field, description: b.description, dataType: b.dataType }, req.user.email)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'fieldDictionary.update', target: `${b.source}::${b.field}` })
    res.json({ ok: true, entry })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// ─── Comentários/anotações em widgets ─────────────────────────────
// Qualquer usuário autenticado pode ler/comentar (não é uma mudança
// estrutural do widget — não exige permissão de EDITAR, só de estar logado;
// a própria dashboard já está atrás de requireFolderAccess pra ser vista).
// Remover é restrito a quem escreveu (ou admin) — ver deleteComment.
app.get('/api/widget-comments/counts', requireAuth(), (req, res) => {
  const ids = String(req.query.ids || '').split(',').map((s) => s.trim()).filter(Boolean)
  const all = commentCountsByWidget()
  const counts = {}
  for (const id of ids) counts[id] = all.get(id) ?? 0
  res.json({ counts })
})

app.get('/api/widget-comments/:widgetId', requireAuth(), (req, res) => {
  res.json({ comments: listCommentsForWidget(req.params.widgetId) })
})

app.post('/api/widget-comments', requireAuth(), (req, res) => {
  try {
    const b = req.body || {}
    const comment = addComment({ widgetId: b.widgetId, text: b.text }, req.user)
    res.json({ ok: true, comment })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

app.delete('/api/widget-comments/:id', requireAuth(), (req, res) => {
  try {
    deleteComment(req.params.id, req.user.email, isAdmin(req.user.email))
    res.json({ ok: true })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// ─── Workspace: Pasta → Dashboard → Guia ──────────────────────────
// Árvore leve (pastas + dashboards visíveis, sem guias/widgets) — alimenta o
// menu lateral. Cada pasta vem anotada com `canManage` pro front decidir se
// mostra os controles de admin/gerente daquela pasta.
app.get('/api/workspace/tree', requireAuth(), (req, res) => {
  // Todo mundo monta: a pasta pessoal nasce aqui, na primeira vez.
  ensurePersonalFolder(req.user.email, req.user.name)
  res.json({ folders: getWorkspaceTreeForUser(req.user.email) })
})

// Dashboard completa (só as guias que o usuário pode ver, cada uma anotada
// com `canEdit`) — o que o DashboardBuilder de fato renderiza.
app.get('/api/workspace/folders/:fid/dashboards/:did', requireAuth(), requireFolderAccess(), (req, res) => {
  const result = getDashboardForUser(req.params.fid, req.params.did, req.user.email)
  if (result.error) return res.status(result.error).json({ error: result.message })
  res.json({ ...result, locks: visibleTabLocks(req, result.dashboard.tabs) })
})

// ─── Bloqueio de edição por guia (server/tabLocks.mjs) ───────────────────
// A janela se identifica com um `clientId` (gerado a cada carga da página).
function editorOf(req) {
  const raw = req.body?.clientId ?? req.query?.clientId
  return { email: req.user.email, name: req.user.name, clientId: normalizeClientId(raw) }
}

// Só os bloqueios das guias que esta pessoa enxerga.
function visibleTabLocks(req, tabs) {
  const all = listTabLocks(req.params.fid, req.params.did, editorOf(req))
  const visible = new Set(tabs.map((t) => t.id))
  return Object.fromEntries(Object.entries(all).filter(([tid]) => visible.has(tid)))
}

// Quem está editando cada guia, mais a versão (`rev`) de cada uma. A tela
// pergunta de tempos em tempos: mostra o cadeado nas guias bloqueadas e traz
// a versão nova de uma guia que outra pessoa acabou de salvar.
// E as permissões de quem pergunta, agora (ver getDashboardPulse) — mudou, a
// tela se atualiza sem F5.
app.get('/api/workspace/folders/:fid/dashboards/:did/locks', requireAuth(), requireFolderAccess(), (req, res) => {
  const pulse = getDashboardPulse(req.params.fid, req.params.did, req.user.email)
  if (!pulse) return res.status(404).json({ error: 'Dashboard não encontrada.' })
  res.json({ locks: visibleTabLocks(req, Object.keys(pulse.revs).map((id) => ({ id }))), ...pulse })
})

// Pega (ou renova, com `renew: true`) o bloqueio de uma guia. Só quem pode
// editar a guia. 409 = outra pessoa está editando — o corpo diz quem. No
// pedido novo (não na renovação), devolve a guia como está no servidor, pra
// edição começar da versão atual.
app.post('/api/workspace/folders/:fid/dashboards/:did/tabs/:tid/lock', requireAuth(), requireTabEdit(), (req, res) => {
  const editor = editorOf(req)
  if (!editor.clientId) return res.status(400).json({ error: 'Identificação da janela (clientId) ausente ou inválida.' })
  const renew = req.body?.renew === true
  const result = acquireTabLock(req.params.fid, req.params.did, req.params.tid, editor, { renew })
  if (!result.ok) {
    const who = result.lock.self ? 'você, em outra janela' : result.lock.name
    return res.status(409).json({ error: `Esta guia está sendo editada por ${who}.`, lock: result.lock })
  }
  res.json({
    lock: result.lock,
    ...(renew ? {} : { tab: getTabForUser(req.params.fid, req.params.did, req.params.tid, req.user.email) }),
  })
})

// Solta o bloqueio desta janela. Também chamado com `keepalive` quando a
// página fecha — por isso o clientId vem na query, e a resposta é sempre 204.
app.delete('/api/workspace/folders/:fid/dashboards/:did/tabs/:tid/lock', requireAuth(), requireFolderAccess(), (req, res) => {
  const editor = editorOf(req)
  if (editor.clientId) releaseTabLock(req.params.fid, req.params.did, req.params.tid, editor)
  res.sendStatus(204)
})

// Lista completa (accessEmails/managers reais) — só pra tela de gestão de
// pastas (admin). A árvore de navegação (/api/workspace/tree) é mais enxuta.
app.get('/api/workspace/folders', requireAuth(), requireAdmin(), (req, res) => {
  res.json({ folders: listFoldersFull(req.user.email) })
})

// Pessoas que já entraram (nome e e-mail, nada mais) — de onde o dono de uma
// pasta pessoal escolhe com quem compartilhar.
app.get('/api/workspace/people', requireAuth(), (_req, res) => {
  res.json({ people: listUsers().map((u) => ({ email: u.email, name: u.name })) })
})

// Uma pasta só, com accessEmails/managers reais — alimenta o botão de
// engrenagem ao lado da pasta no menu. Admin, ou o dono da pasta pessoal.
app.get('/api/workspace/folders/:fid', requireAuth(), requireFolderSharer(), (req, res) => {
  const folder = getFolderFull(req.params.fid, req.user.email)
  if (!folder) return res.status(404).json({ error: 'Pasta não encontrada.' })
  res.json({ folder })
})

// Pasta nova. Qualquer pessoa cria as PRÓPRIAS (pessoais, como a "Meus
// Painéis"); `kind: 'sector'` cria uma de setor, e essa é só do administrador.
// Sem `kind`, vale o de antes da 1.7: admin cria de setor (scripts e testes
// antigos chamam assim); a tela sempre manda o tipo.
app.post('/api/workspace/folders', requireAuth(), (req, res) => {
  const b = req.body || {}
  const sector = b.kind ? b.kind === 'sector' : isAdmin(req.user.email)
  if (sector && !isAdmin(req.user.email)) return res.status(403).json({ error: 'Só administradores criam pasta de setor.' })
  try {
    const folder = sector
      ? createFolder(b, req.user.email)
      : createPersonalFolder(b, req.user.email, req.user.name)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'folder.create', target: folder.id, meta: { kind: sector ? 'sector' : 'personal' } })
    res.json({ ok: true, folder })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// Renomear e excluir: o dono, na pasta pessoal; o administrador, na de setor.
function requireFolderEditor() {
  return (req, res, next) => {
    const folder = getFolder(req.params.fid)
    if (!folder) return res.status(404).json({ error: 'Pasta não encontrada.' })
    if (!canEditFolder(folder, req.user.email)) {
      return res.status(403).json({ error: folder.personalOf ? 'Só o dono renomeia ou exclui esta pasta.' : 'Acesso restrito a administradores.' })
    }
    next()
  }
}

app.put('/api/workspace/folders/:fid', requireAuth(), requireFolderEditor(), (req, res) => {
  try {
    // O dono da pessoal só muda o nome; ícone e ordem seguem de administrador.
    const b = req.body || {}
    const patch = isAdmin(req.user.email) ? b : { name: b.name }
    const folder = updateFolder(req.params.fid, patch, req.user.email)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'folder.update', target: folder.id, meta: patch.name !== undefined ? { name: folder.name } : undefined })
    res.json({ ok: true, folder: { ...folder, name: folderNameFor(folder, req.user.email) } })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

app.delete('/api/workspace/folders/:fid', requireAuth(), requireFolderEditor(), (req, res) => {
  const folder = getFolder(req.params.fid)
  // Guia aberta em edição (por outra pessoa ou por mim em outra aba) segura a
  // pasta: excluir agora jogaria fora o que está sendo montado.
  const viewer = { email: req.user.email, clientId: normalizeClientId(req.query?.clientId) }
  for (const dashboard of folder.dashboards) {
    const locks = listTabLocks(folder.id, dashboard.id, viewer)
    const lockedTabId = Object.keys(locks)[0]
    if (!lockedTabId) continue
    const lock = locks[lockedTabId]
    return res.status(409).json({
      code: 'locked',
      error: lock.self
        ? `Saia da edição de "${dashboard.name}" antes de excluir a pasta.`
        : `${lock.name} está editando "${dashboard.name}" agora. Exclua quando terminar.`,
    })
  }
  try {
    deleteFolder(req.params.fid, req.user.email)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'folder.delete', target: req.params.fid, meta: { name: folder.name, dashboards: folder.dashboards.length } })
    res.json({ ok: true })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// accessEmails: null = pasta aberta a qualquer autenticado; lista = só esses.
// Admin, ou o dono da pasta pessoal (só lista; ver setFolderAccess).
app.put('/api/workspace/folders/:fid/access', requireAuth(), requireFolderSharer(), (req, res) => {
  try {
    const emails = (req.body || {}).accessEmails
    const folder = setFolderAccess(req.params.fid, emails === null ? null : (emails || []), req.user.email)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'folder.access.update', target: folder.id, meta: { open: folder.accessEmails === null, count: folder.accessEmails?.length ?? null } })
    res.json({ ok: true, folder })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// Gerentes da pasta — cada um pode criar dashboards e gerenciar o acesso por
// guia dentro desta pasta, sem precisar ser admin global.
app.put('/api/workspace/folders/:fid/managers', requireAuth(), requireAdmin(), (req, res) => {
  try {
    const folder = setFolderManagers(req.params.fid, (req.body || {}).managers || [], req.user.email)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'folder.managers.update', target: folder.id, meta: { managers: folder.managers } })
    res.json({ ok: true, folder })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// Fonte do seletor de acesso por guia — só quem já tem acesso a esta pasta.
app.get('/api/workspace/folders/:fid/members', requireAuth(), requireFolderManager(), (req, res) => {
  try {
    res.json({ members: listFolderMembers(req.params.fid) })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

app.post('/api/workspace/folders/:fid/dashboards', requireAuth(), requireFolderManager(), (req, res) => {
  try {
    const dashboard = createDashboard(req.params.fid, req.body || {}, req.user.email)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'workspace.dashboard.create', target: `${req.params.fid}/${dashboard.id}` })
    res.json({ ok: true, dashboard })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// Duplica uma dashboard na mesma pasta ("Nome (cópia)") — quem gerencia a pasta.
app.post('/api/workspace/folders/:fid/dashboards/:did/duplicate', requireAuth(), requireFolderManager(), (req, res) => {
  try {
    const copy = duplicateDashboard(req.params.fid, req.params.did, req.user.email, req.user.name)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'workspace.dashboard.duplicate', target: `${req.params.fid}/${copy.id}`, meta: { from: req.params.did } })
    res.json({ ok: true, dashboard: { id: copy.id, name: copy.name } })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// Move a dashboard para outra pasta: quem gerencia as DUAS. Antes de mover:
// - guia sendo editada (por qualquer pessoa ou janela): 409. O bloqueio de
//   edição é pelo caminho da pasta, e a tela aberta gravaria no lugar antigo;
// - fonte do Data Hub que a dashboard usa e que não vale na pasta nova:
//   · com acesso de quem vê: passa a valer lá também, sem perguntar, porque
//     cada pessoa só lê o que já lê no Data Hub;
//   · com token (quem entra na pasta lê tudo): só o administrador libera, e só
//     confirmando (`grantSources: true`). Sem isso, 409 com a lista, para a
//     tela perguntar (admin) ou explicar (gerente).
app.post('/api/workspace/folders/:fid/dashboards/:did/move', requireAuth(), requireFolderManager(), (req, res) => {
  const b = req.body || {}
  const from = getFolder(req.params.fid)
  const dashboard = from.dashboards.find((d) => d.id === req.params.did)
  if (!dashboard) return res.status(404).json({ error: 'Dashboard não encontrada.' })
  const to = typeof b.toFolderId === 'string' && b.toFolderId ? getFolder(b.toFolderId) : null
  if (!to) return res.status(404).json({ error: 'Pasta de destino não encontrada.' })
  if (to.id === from.id) return res.status(400).json({ error: 'A dashboard já está nesta pasta.' })
  if (!canManageFolder(to, req.user.email)) {
    return res.status(403).json({ error: 'Você só pode mover para uma pasta que gerencia.' })
  }
  const toName = folderNameFor(to, req.user.email)

  const viewer = { email: req.user.email, clientId: normalizeClientId(b.clientId) }
  const locks = listTabLocks(from.id, dashboard.id, viewer)
  const lockedTabId = Object.keys(locks)[0]
  if (lockedTabId) {
    const lock = locks[lockedTabId]
    const tab = dashboard.tabs.find((t) => t.id === lockedTabId)
    return res.status(409).json({
      code: 'locked',
      error: lock.self
        ? 'Saia da edição desta dashboard antes de movê-la.'
        : `${lock.name} está editando a guia "${tab?.label ?? 'sem nome'}" agora. Mova quando terminar.`,
    })
  }

  const byKey = new Map(listLakehouseSources().map((s) => [lakehouseSourceKey(s.id), s]))
  const missing = dashboardSourceKeys(dashboard)
    .map((k) => byKey.get(k))
    .filter((s) => s && s.folderIds != null && !s.folderIds.includes(to.id))
  const withToken = missing.filter((s) => !isDelegatedSource(s))
  const admin = isAdmin(req.user.email)
  if (withToken.length && !(admin && b.grantSources === true)) {
    const names = withToken.map((s) => `"${s.label}"`).join(', ')
    return res.status(409).json({
      code: 'sources',
      sources: withToken.map((s) => s.label),
      canGrant: admin,
      error: admin
        ? `Esta dashboard usa fontes que ainda não valem em "${toName}": ${names}. Movendo, quem entra nessa pasta passa a ler esses dados.`
        : `Esta dashboard usa fontes que só um administrador libera em "${toName}": ${names}.`,
    })
  }

  try {
    for (const s of missing) setLakehouseFolders(s.id, [...s.folderIds, to.id], req.user.email)
    const moved = moveDashboard(from.id, dashboard.id, to.id, req.user.email)
    appendAuditLog({
      email: req.user.email, name: req.user.name, action: 'workspace.dashboard.move',
      target: `${to.id}/${moved.id}`, meta: { from: from.id, to: to.id, sources: missing.map((s) => s.id) },
    })
    res.json({
      ok: true, folderId: to.id, folderName: toName,
      dashboard: { id: moved.id, name: moved.name },
      sourcesAdded: missing.map((s) => s.label),
    })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

app.put('/api/workspace/folders/:fid/dashboards/:did', requireAuth(), requireFolderManager(), (req, res) => {
  try {
    const dashboard = updateDashboard(req.params.fid, req.params.did, req.body || {}, req.user.email)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'workspace.dashboard.update', target: `${req.params.fid}/${dashboard.id}` })
    res.json({ ok: true, dashboard })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

app.delete('/api/workspace/folders/:fid/dashboards/:did', requireAuth(), requireFolderManager(), (req, res) => {
  try {
    deleteDashboard(req.params.fid, req.params.did)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'workspace.dashboard.delete', target: `${req.params.fid}/${req.params.did}` })
    res.json({ ok: true })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// Salva a dashboard inteira (guias/filtros/canvas/widgets) — quem gerencia a
// pasta mexe livremente na estrutura.
// Grava guia por guia (ver saveDashboardFull): só as que esta tela mudou, e
// nunca uma guia que outra pessoa está editando. Devolve a dashboard como
// ficou no servidor — com as guias que outras pessoas salvaram nesse meio-tempo.
app.put('/api/workspace/folders/:fid/dashboards/:did/full', requireAuth(), requireFolderManager(), (req, res) => {
  try {
    const b = req.body || {}
    const editor = editorOf(req)
    const dashboard = saveDashboardFull(req.params.fid, req.params.did, b.tabs, req.user.email, b.measures, {
      changedTabIds: b.changedTabIds,
      removedTabIds: b.removedTabIds,
      measureChanges: b.measureChanges,
      actorName: req.user.name,
      lockedByOther: (tid) => blockingTabLock(req.params.fid, req.params.did, tid, editor),
    })
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'dashboard.save', target: `${req.params.fid}/${dashboard.id}` })
    const result = getDashboardForUser(req.params.fid, req.params.did, req.user.email)
    res.json({ ok: true, ...result })
  } catch (e) {
    if (e instanceof OutdatedClientError) return res.status(409).json({ error: e.message, code: e.code })
    if (e instanceof TabConflictError) return res.status(409).json({ error: e.message, lock: e.lock })
    res.status(400).json({ error: e.message })
  }
})

// Salva só os widgets de UMA guia — usado por um usuário padrão com edição
// liberada ali (não pode mexer na estrutura da dashboard). Recusa (409) se
// outra pessoa estiver editando a guia, ou se ela foi salva por outra pessoa
// depois que esta tela a leu (`baseRev`).
app.put('/api/workspace/folders/:fid/dashboards/:did/tabs/:tid/widgets', requireAuth(), requireTabEdit(), (req, res) => {
  try {
    const b = req.body || {}
    const lock = blockingTabLock(req.params.fid, req.params.did, req.params.tid, editorOf(req))
    if (lock) {
      const who = lock.self ? 'você, em outra janela' : lock.name
      return res.status(409).json({ error: `Esta guia está sendo editada por ${who} — não dá para salvar agora.`, lock })
    }
    const saved = saveTabWidgets(req.params.fid, req.params.did, req.params.tid, b.widgets, req.user.email, { baseRev: b.baseRev, actorName: req.user.name })
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'tab.widgets.save', target: `${req.params.fid}/${req.params.did}/${saved.id}` })
    res.json({ ok: true, tab: getTabForUser(req.params.fid, req.params.did, req.params.tid, req.user.email) ?? saved })
  } catch (e) {
    if (e instanceof OutdatedClientError) return res.status(409).json({ error: e.message, code: e.code })
    if (e instanceof TabConflictError) return res.status(409).json({ error: e.message, lock: e.lock })
    res.status(400).json({ error: e.message })
  }
})

// Cria, ajusta ou remove medidas da dashboard UMA A UMA (ver
// saveDashboardMeasures) — o que a IA usa pra uma medida já entrar salva.
// Quem gerencia a pasta muda qualquer uma; quem edita alguma guia só cria
// medida nova e remove uma que nenhum widget usa.
app.put('/api/workspace/folders/:fid/dashboards/:did/measures', requireAuth(), requireFolderAccess(), (req, res) => {
  try {
    const b = req.body || {}
    const measures = saveDashboardMeasures(req.params.fid, req.params.did, { upsert: b.upsert, remove: b.remove }, req.user.email)
    appendAuditLog({
      email: req.user.email, name: req.user.name, action: 'dashboard.measures.save', target: `${req.params.fid}/${req.params.did}`,
      meta: { upsert: (b.upsert ?? []).map((m) => m?.id), remove: b.remove ?? [] },
    })
    res.json({ ok: true, measures })
  } catch (e) {
    if (e instanceof WorkspaceAccessError) return res.status(403).json({ error: e.message })
    res.status(400).json({ error: e.message })
  }
})

// Define quem vê/edita uma guia — só admin ou o gerente da pasta.
app.put('/api/workspace/folders/:fid/dashboards/:did/tabs/:tid/access', requireAuth(), requireFolderManager(), (req, res) => {
  try {
    const tab = setTabAccess(req.params.fid, req.params.did, req.params.tid, req.body || {}, req.user.email)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'tab.access.update', target: `${req.params.fid}/${req.params.did}/${tab.id}`, meta: tab.access })
    res.json({ ok: true, tab })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// ─── Manual de uso (página /manual) ───────────────────────────────
// O manual é UM PDF. Para trocar o material, substitua manual/manual-de-uso.pdf
// por outro com o mesmo nome e publique (o Dockerfile.api copia a pasta) — ou
// aponte MANUAL_PATH para outro arquivo. A página conta as páginas sozinha:
// não existe lista de slides para manter em lugar nenhum.
//
// Sai pela API, e não pelo nginx a partir de public/, porque tudo que está em
// public/ fica alcançável sem login (ver o aviso sobre o snapshot no README).
const MANUAL_PATH = process.env.MANUAL_PATH
  ? resolve(process.env.MANUAL_PATH)
  : resolve(process.cwd(), 'manual/manual-de-uso.pdf')

app.get('/api/manual', requireAuth(), (_req, res) => {
  if (!existsSync(MANUAL_PATH)) return res.status(404).json({ error: 'O manual de uso ainda não foi publicado.' })
  // no-cache = revalida a cada abertura (304 quando nada mudou): o arquivo
  // trocado vale na próxima vez que alguém abrir a página.
  res.type('application/pdf')
  res.set('Cache-Control', 'private, no-cache')
  res.sendFile(MANUAL_PATH, { cacheControl: false }, (err) => {
    if (err && !res.headersSent) res.status(500).json({ error: 'Não foi possível ler o manual de uso.' })
  })
})

// A página do manual avisa que foi aberta — encerra o "primeiro acesso".
app.post('/api/manual/seen', requireAuth(), (req, res) => {
  markManualSeen(req.user.email)
  res.sendStatus(204)
})

// ─── Gestão de acessos (aba "Acessos", só administradores) ────────
app.get('/api/access/is-admin', requireAuth(), (req, res) => {
  res.json({ isAdmin: isAdmin(req.user.email) })
})

app.get('/api/access/users', requireAuth(), requireAdmin(), (_req, res) => {
  res.json({ users: listUsers(), onlineThresholdMs: ONLINE_THRESHOLD_MS })
})

// Promove/rebaixa um usuário — 'admin' ou 'standard'. Bloqueia remover o
// último administrador (ver setUserRole em accessLog.mjs).
app.patch('/api/access/users/:email/role', requireAuth(), requireAdmin(), (req, res) => {
  try {
    const target = req.params.email
    const updated = setUserRole(target, (req.body || {}).role)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: updated.role === 'admin' ? 'user.promote' : 'user.demote', target })
    res.json({ ok: true, user: updated })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

app.get('/api/access/log', requireAuth(), requireAdmin(), (req, res) => {
  res.json({ entries: listAuditLog({ limit: Number(req.query.limit) || 200 }) })
})

// ─── Solicitações de acesso a pastas (server/accessRequests.mjs) ──
// Catálogo da página "Manual de uso": TODAS as pastas, com o acesso de quem
// pergunta e o último pedido dele em cada uma. Só nome e status — o conteúdo
// de uma pasta continua invisível para quem não foi liberado.
app.get('/api/access/folders', requireAuth(), (req, res) => {
  const latest = latestRequestsByFolder(req.user.email)
  const folders = listFolderCatalogForUser(req.user.email).map((f) => {
    const r = latest.get(f.id)
    return { ...f, request: r ? { id: r.id, status: r.status, createdAt: r.createdAt, decidedAt: r.decidedAt } : null }
  })
  res.json({ folders })
})

// Qualquer logado pede acesso a uma pasta que ainda não enxerga. Um pedido
// pendente por pasta: pedir de novo só depois da resposta.
app.post('/api/access/requests', requireAuth(), (req, res) => {
  try {
    const { folderId, message } = req.body || {}
    const folder = getFolder(String(folderId ?? ''))
    if (!folder) return res.status(404).json({ error: 'Pasta não encontrada.' })
    if (hasFolderAccess(folder, req.user.email)) return res.status(409).json({ error: 'Você já tem acesso a esta pasta.' })
    const request = createRequest({ email: req.user.email, name: req.user.name, folderId: folder.id, folderName: folder.name, message })
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'access.request.create', target: folder.name, meta: { folderId: folder.id, requestId: request.id } })
    res.status(201).json({ ok: true, request })
  } catch (e) {
    res.status(e.status ?? 400).json({ error: e.message })
  }
})

// Fila do administrador (aba Acessos). Sem ?status, só as pendentes.
app.get('/api/access/requests', requireAuth(), requireAdmin(), (req, res) => {
  const status = ['pending', 'approved', 'rejected', 'all'].includes(req.query.status) ? req.query.status : 'pending'
  res.json({ requests: listRequests(status === 'all' ? {} : { status }) })
})

// Liberar põe o e-mail na lista de acesso da pasta e fecha o pedido. Guias
// restritas da pasta continuam dependendo da liberação por guia.
app.post('/api/access/requests/:id/approve', requireAuth(), requireAdmin(), (req, res) => {
  try {
    const pending = getRequest(req.params.id)
    if (!pending) return res.status(404).json({ error: 'Solicitação não encontrada.' })
    if (pending.status !== 'pending') return res.status(409).json({ error: 'Esta solicitação já foi respondida.' })
    if (!getFolder(pending.folderId)) {
      return res.status(404).json({ error: 'A pasta deste pedido não existe mais — recuse a solicitação.' })
    }
    grantFolderAccess(pending.folderId, pending.email, req.user.email)
    const request = decideRequest(pending.id, 'approved', req.user.email)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'access.request.approve', target: `${request.email} · ${request.folderName}`, meta: { folderId: request.folderId, requestId: request.id } })
    res.json({ ok: true, request })
  } catch (e) {
    res.status(e.status ?? 400).json({ error: e.message })
  }
})

app.post('/api/access/requests/:id/reject', requireAuth(), requireAdmin(), (req, res) => {
  try {
    const request = decideRequest(req.params.id, 'rejected', req.user.email)
    appendAuditLog({ email: req.user.email, name: req.user.name, action: 'access.request.reject', target: `${request.email} · ${request.folderName}`, meta: { folderId: request.folderId, requestId: request.id } })
    res.json({ ok: true, request })
  } catch (e) {
    res.status(e.status ?? 400).json({ error: e.message })
  }
})

// Ping periódico do front (ver src/hooks/useHeartbeat.ts) — mantém o usuário
// "online" mesmo numa tela parada sem nenhuma outra chamada de API.
app.post('/api/access/heartbeat', requireAuth(), (_req, res) => {
  res.sendStatus(204)
})

// O registro de login/logout na auditoria mudou de lugar: agora acontece no
// servidor, dentro do próprio fluxo (callback do Google e POST
// /api/auth/logout), em vez de depender de uma chamada extra do front que
// poderia simplesmente não acontecer.

app.listen(PORT, () => {
  logger.info(`Indicadores Sebratel API ouvindo em :${PORT}`)
  logger.info(`  domínio permitido: @${ALLOWED_DOMAIN}`)
  logger.info(`  entrada pelo Hub Apps: ${hubSsoConfigured() ? 'ligada' : 'desligada (sem HUB_SSO_SECRET)'}; pelo Data Hub: ${datahubSsoConfigured() ? 'ligada' : 'desligada'}`)
  if (hubOnlyActive()) logger.info('  HUB_ONLY ligado: só entra quem vem pelo Hub Apps (sem exceção)')
  else if (['1', 'true', 'sim', 'yes'].includes(String(process.env.HUB_ONLY ?? '').trim().toLowerCase())) {
    logger.warn('  HUB_ONLY=true IGNORADO: falta HUB_SSO_SECRET — sem ele ninguém entraria pelo Hub.')
  }
  const problemaDatahub = datahubSsoProblem()
  if (problemaDatahub) logger.warn(`  ${problemaDatahub}`)
  if (AUTH_DISABLED && hubOnlyActive()) logger.warn('  AUTH_DISABLED=true IGNORADO: HUB_ONLY está ligado.')
  if (authBypass()) {
    logger.warn('  ****************************************************************')
    logger.warn('  *  ATENÇÃO: LOGIN DESABILITADO (AUTH_DISABLED=true)            *')
    logger.warn(`  *  Toda requisição é atendida como ${AUTH_DISABLED_EMAIL}`)
    logger.warn('  *  Modo de teste — tire a flag do .env antes de publicar.      *')
    logger.warn('  ****************************************************************')
  }
})
