// Cliente da montagem com IA (server/aiAssistant.mjs).
//
// O turno é lido como STREAM: a resposta do servidor é SSE, então o texto
// aparece digitando e os widgets propostos chegam como um evento próprio, sem
// esperar o modelo terminar. Não uso EventSource porque ele só faz GET — e o
// turno precisa mandar a mensagem no corpo; então é fetch + leitura do corpo.
import { apiFetch, ApiError } from '@/lib/apiClient'
import type { FilterConfig, MeasureDef, TabRelation, WidgetConfig } from '../types'

export { ApiError }

export interface AiStatus {
  configured: boolean
  model: string
  // Provedor ativo. Passou a existir quando a configuração deixou de ser fixa
  // no .env: com a troca virando um clique em Configurações, o modelo sozinho
  // não diz mais quem respondeu.
  provider: string
  spentUsd: number
  budgetUsd: number
  // false = o modelo escolhido não tem preço cadastrado, então o gasto exibido
  // é zero por falta de tabela, e não por a IA ser gratuita.
  priced: boolean
}

export interface AiConversation {
  conversationId: string
  // true quando a conversa foi aberta já com o histórico de uma retomada.
  resumed: boolean
  sources: { key: string; label: string; fieldCount: number }[]
}

// O que já foi dito, para retomar uma conversa que o servidor esqueceu (ver
// resumeHistory em server/aiAssistant.mjs). Só texto.
export interface ResumeMessage {
  role: 'user' | 'assistant'
  text: string
}

// Uma etapa do trabalho da IA, como o painel mostra (ver stepLabel em
// server/aiAssistant.mjs). Chega duas vezes com o mesmo id: 'running' com o
// rótulo, e depois 'done'/'error' com o resultado (`detail`). `warn`: deu
// certo mas merece atenção ("sem dados").
export type AiStepStatus = 'running' | 'done' | 'error'
export interface AiStep {
  id: string
  label: string
  status: AiStepStatus
  // A ferramenta da etapa (ausente nas etapas que não são ferramenta, como a
  // leitura do catálogo).
  tool?: string
  detail?: string | null
  warn?: boolean
}

export type AiEvent =
  | { type: 'text'; text: string }
  | { type: 'step'; id: string; status: AiStepStatus; tool?: string; label?: string; detail?: string | null; warn?: boolean }
  // `filters`: filtros da guia que vêm junto dos widgets (servidor de antes
  // desta regra não manda).
  | { type: 'widgets'; widgets: WidgetConfig[]; filters?: FilterConfig[]; tabTitle?: string; summary: string }
  | { type: 'measures'; measures: MeasureDef[]; summary: string }
  | { type: 'measureUpdates'; measures: MeasureDef[]; summary: string }
  // "Ajustar com IA": o widget escolhido, já com o ajuste (mesmo id e lugar).
  | { type: 'widgetUpdate'; widgetId: string; widget: WidgetConfig; summary: string }
  | { type: 'done'; usd: number; usage: AiStatus }
  | { type: 'error'; message: string }

async function parse<T>(res: Response): Promise<T> {
  let body: any = null
  try { body = await res.json() } catch { /* sem corpo */ }
  if (!res.ok) throw new ApiError(res.status, body?.error || `Erro ${res.status} no servidor.`)
  return body as T
}

export async function fetchAiStatus(): Promise<AiStatus> {
  return parse(await apiFetch('/api/ai/status'))
}

export async function startAiConversation(folderId: string, sourceKeys: string[], history?: ResumeMessage[]): Promise<AiConversation> {
  return parse(await apiFetch('/api/ai/conversations', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderId, sourceKeys, history }),
  }))
}

// "Nova conversa": libera a anterior no servidor. Falhar aqui não importa — o
// servidor a esquece sozinho depois de 2 h sem uso.
export async function endAiConversation(conversationId: string): Promise<void> {
  await apiFetch(`/api/ai/conversations/${encodeURIComponent(conversationId)}`, { method: 'DELETE' })
}

export interface WidgetInsight {
  text: string
  usd: number
  cached: boolean
}

// Leitura de um gráfico. Sem streaming: são três parágrafos, esperar por eles
// inteiros é mais simples que montar SSE pra ganhar meio segundo.
// `calc` são as linhas do "Como foi calculado" que a tela já está mostrando —
// vão junto pra que o modelo interprete exatamente o gráfico que a pessoa vê.
export async function fetchWidgetInsight(body: {
  widget: WidgetConfig
  tabFilters: unknown[]
  relations?: TabRelation[]
  calc: { label: string; value: string }[]
  force?: boolean
}): Promise<WidgetInsight> {
  return parse(await apiFetch('/api/ai/insight', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }))
}

// Gerador dos eventos de um turno. Quem consome faz `for await (const ev of
// streamAiTurn(...))` e reage a cada tipo.
// Preferências de cada pedido (passos 3 e 4 do painel, ver AiRequestOptions.tsx
// e server/aiRequestOptions.mjs): quanto a IA personaliza a aparência e que
// tipos de widget ela pode entregar — `deliver: null` = padrão, ela decide.
// Medidas nomeadas não entram na escolha: ela cria as que a análise pedir.
export type Personalization = 'minimal' | 'medium' | 'high'
export type Deliverable = 'tables' | 'charts' | 'cards'
export interface AiRequestOptions {
  personalization: Personalization
  deliver: Deliverable[] | null
}
export const DEFAULT_AI_OPTIONS: AiRequestOptions = { personalization: 'medium', deliver: null }

// "Ajustar com IA" num widget: ele como está agora, e os outros da mesma guia
// (só para a IA comparar — ver targetText em server/aiAssistant.mjs).
export interface AiTarget {
  widget: WidgetConfig
  others: Partial<WidgetConfig>[]
}

// `sourceKeys`: as fontes marcadas agora no painel — a pessoa pode pôr ou tirar
// fonte no meio da conversa, e vale a partir desta mensagem. `options`: as
// preferências deste pedido. `target`: o widget escolhido, se houver.
// A guia em que os widgets do pedido vão entrar: o nome (o provisório "Nova
// guia" a IA troca) e os filtros que a barra dela já tem (a IA não repete, e o
// servidor só completa filtros numa guia sem nenhum — ver sanitizeTab em
// server/aiAssistant.mjs).
export interface AiTabContext {
  label: string
  widgets: number
  filters: { source: string; field: string; label: string }[]
}

export async function* streamAiTurn(conversationId: string, text: string, dashboardMeasures: MeasureDef[] = [], sourceKeys?: string[], options?: AiRequestOptions, target?: AiTarget, tab?: AiTabContext): AsyncGenerator<AiEvent> {
  const res = await apiFetch(`/api/ai/conversations/${encodeURIComponent(conversationId)}/messages`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, dashboardMeasures, sourceKeys, options, target, tab }),
  })
  // Erro antes do stream começar (400/403/503) vem como JSON normal.
  if (!res.ok || !res.body) {
    let body: any = null
    try { body = await res.json() } catch { /* sem corpo */ }
    throw new ApiError(res.status, body?.error || 'Não foi possível falar com a IA.')
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    // Eventos SSE são separados por linha em branco; um chunk da rede pode
    // cortar no meio de um, então só consumo os completos e guardo o resto.
    const parts = buffer.split('\n\n')
    buffer = parts.pop() ?? ''
    for (const part of parts) {
      const line = part.split('\n').find((l) => l.startsWith('data: '))
      if (!line) continue
      try {
        yield JSON.parse(line.slice(6)) as AiEvent
      } catch { /* pedaço malformado — ignora em vez de derrubar a conversa */ }
    }
  }
}
