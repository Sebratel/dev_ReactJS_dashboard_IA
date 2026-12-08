// ─────────────────────────────────────────────────────────────────────────
// Delegação para o Data Hub: o token que este servidor manda ao ler um
// conjunto EM NOME de quem está logado aqui. Lá, vale a permissão da pessoa
// (core/access.ts do Data Hub); aqui, nenhum token de API precisa ser colado.
//
// Contrato (o Data Hub confere em apps/api/src/modules/auth/dashiaDelegation.ts):
//   JWT HS256, chave = HMAC-SHA256(DATAHUB_SSO_SECRET, 'dashia-delegacao-v1'),
//   { iss: 'dashia', aud: 'data-hub', sub, email, name, iat, exp, jti },
//   3 min de validade, no Authorization: Bearer.
//
// O segredo é o MESMO da entrada pelo menu "Painéis" (DATAHUB_SSO_SECRET), que
// já está nas duas stacks. A chave é derivada dele: o token de lançamento que o
// Data Hub assina para abrir os Painéis usa o segredo cru e viaja na URL do
// quadro, e com chaves diferentes um não vale pelo outro.
//
// O token nunca sai deste servidor: vai só no Authorization das chamadas ao
// Data Hub, servidor a servidor.
// ─────────────────────────────────────────────────────────────────────────
import { createHmac, randomUUID } from 'node:crypto'
import { datahubSecret } from './hubSso.mjs'

const ISS = 'dashia'
const AUD = 'data-hub'
const TTL_S = 180
// Reaproveita o token enquanto falta mais que isto para vencer: uma tela com
// 12 widgets não assina 12 tokens, e nenhum chega lá quase vencido.
const REUSE_MARGIN_S = 60
const MAX_CACHED = 500

const cache = new Map() // e-mail → { token, exp }

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')

export function delegationConfigured() {
  return !!datahubSecret()
}

export const DELEGATION_OFF_MESSAGE =
  'A ligação com o Data Hub não está configurada neste servidor (DATAHUB_SSO_SECRET, o mesmo segredo da entrada pelo menu "Painéis").'

function key() {
  return createHmac('sha256', datahubSecret()).update('dashia-delegacao-v1').digest()
}

/** Token de delegação para `viewer` ({ email, name }). */
export function delegationToken(viewer) {
  if (!delegationConfigured()) throw new Error(DELEGATION_OFF_MESSAGE)
  const email = String(viewer?.email ?? '').trim().toLowerCase()
  if (!email) throw new Error('Leitura do Data Hub sem ninguém logado.')
  const now = Math.floor(Date.now() / 1000)
  const hit = cache.get(email)
  if (hit && hit.exp - now > REUSE_MARGIN_S) return hit.token

  const exp = now + TTL_S
  const data = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    iss: ISS, aud: AUD, sub: email, email, name: viewer?.name || email, iat: now, exp, jti: randomUUID(),
  })}`
  const token = `${data}.${createHmac('sha256', key()).update(data).digest('base64url')}`
  cache.set(email, { token, exp })
  if (cache.size > MAX_CACHED) {
    for (const [k, v] of cache) if (v.exp - now <= REUSE_MARGIN_S) cache.delete(k)
  }
  return token
}

/** Só para teste: esquece os tokens já emitidos (ex.: depois de trocar o segredo). */
export function __resetDelegationCache() {
  cache.clear()
}
