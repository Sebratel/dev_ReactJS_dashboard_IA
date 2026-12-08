// ─────────────────────────────────────────────────────────────────────────
// Quem está vendo — a pessoa logada na requisição em curso.
//
// Uma fonte do Data Hub com acesso de quem vê (auth 'user', ver
// lakehouseSources.mjs) é lida EM NOME dessa pessoa. A consulta acontece lá no
// fim do caminho (datahubQuery.mjs), depois do motor de widgets, das medidas,
// das relações e da IA, que nunca precisaram saber quem pediu. Passar o e-mail
// por parâmetro em cada uma dessas camadas espalharia a regra por dezenas de
// funções, e uma esquecida viraria leitura sem dono.
//
// Por isso o e-mail viaja num AsyncLocalStorage: o requireAuth (index.mjs) abre
// o contexto com a pessoa que ele acabou de conferir, e tudo que a rota faz,
// inclusive depois de cada await, enxerga o mesmo contexto. Fora de uma
// requisição (ETL, scripts) não há contexto, e quem precisa dele recusa.
// ─────────────────────────────────────────────────────────────────────────
import { AsyncLocalStorage } from 'node:async_hooks'

const storage = new AsyncLocalStorage()

/** Roda `fn` com `user` ({ email, name }) como quem está vendo. */
export function runAsViewer(user, fn) {
  const email = String(user?.email ?? '').trim().toLowerCase()
  if (!email) return fn()
  return storage.run({ email, name: String(user?.name ?? '').trim() || email }, fn)
}

/** { email, name } de quem está vendo, ou null fora de uma requisição. */
export function currentViewer() {
  return storage.getStore() ?? null
}
