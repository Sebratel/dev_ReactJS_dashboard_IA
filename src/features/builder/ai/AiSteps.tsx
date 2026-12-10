// As etapas do trabalho da IA numa resposta — o mesmo jeito do assistente do
// Data Hub (AiPage.tsx de lá): uma linha por passo, com o que está sendo feito
// e sobre o quê, ✓ quando termina e o resultado ao lado ("12 pontos", "sem
// dados", o motivo de uma recusa).
//
// Enquanto a resposta chega, fica ABERTO e termina numa linha "em andamento"
// que diz em que fase ela está. Quando acaba, recolhe em "O que a IA fez (N
// passos)" — quem pediu quer ver os widgets, não o caminho. Fica aberto se a
// resposta terminou sem entregar nada: aí o caminho é a única informação que
// existe para entender onde ela parou.
import { useState } from 'react'
import { AlertTriangle, Check, ChevronDown, ChevronRight, Loader2 } from 'lucide-react'
import { cn } from '@/utils/cn'
import type { AiStep } from './aiApi'

function StepIcon({ step, live }: { step: AiStep; live: boolean }) {
  if (step.status === 'running' && live) return <Loader2 size={11} className="animate-spin text-brand-cyan" />
  if (step.status === 'error') return <AlertTriangle size={11} className="text-risk-high" />
  if (step.warn) return <AlertTriangle size={11} className="text-risk-medium" />
  // 'running' numa resposta que já parou (conexão caiu): não ficou pronta.
  if (step.status === 'running') return <span className="block h-1.5 w-1.5 rounded-full bg-gray-500" />
  return <Check size={11} className="text-emerald-500" />
}

function StepList({ steps, live }: { steps: AiStep[]; live: boolean }) {
  return (
    <ol className="space-y-1">
      {steps.map((s) => (
        <li key={s.id} className="flex items-start gap-1.5">
          <span className="mt-[3px] flex h-3 w-3 shrink-0 items-center justify-center"><StepIcon step={s} live={live} /></span>
          <span className="min-w-0 flex-1 leading-snug">
            <span className={cn(s.status === 'running' && live ? 'text-gray-200' : 'text-gray-400')}>{s.label}</span>
            {s.detail && (
              <span className={cn(
                'ml-1.5 break-words font-mono text-[9.5px]',
                s.status === 'error' ? 'text-risk-high' : s.warn ? 'text-risk-medium' : 'text-gray-500',
              )}>
                {s.status === 'error' ? `recusado: ${s.detail}` : s.detail}
              </span>
            )}
          </span>
        </li>
      ))}
    </ol>
  )
}

// Ferramentas que ENTREGAM (gravam na dashboard). Depois de uma delas dar
// certo, o que falta é a frase de fecho.
const DELIVERY_TOOLS = new Set(['propose_widgets', 'update_widget', 'propose_measures', 'update_measures'])

// A fase em que a resposta está quando nenhuma ferramenta está rodando — o
// modelo está pensando. Antes era um "pensando…" solto no fim do painel.
// Olha só o ÚLTIMO passo: uma recusa já corrigida não é mais a fase atual.
function phaseText(steps: AiStep[], hasText: boolean): string {
  if (hasText) return 'Escrevendo a resposta…'
  const worked = steps.filter((s) => s.id !== 'catalogo' && s.id !== 'alvo')
  const last = worked[worked.length - 1]
  if (!last) return 'Entendendo o pedido e escolhendo os campos…'
  if (last.status === 'error') return 'Corrigindo o que foi recusado…'
  if (last.tool && DELIVERY_TOOLS.has(last.tool)) return 'Fechando a resposta…'
  return 'Decidindo o próximo passo…'
}

export function AiSteps({ steps, streaming, hasText, openWhenDone }: {
  steps: AiStep[]
  // A resposta ainda está chegando.
  streaming: boolean
  // Já chegou texto da resposta (a fase vira "escrevendo").
  hasText: boolean
  // Terminou sem entregar nada: o caminho fica à vista.
  openWhenDone: boolean
}) {
  const [open, setOpen] = useState<boolean | null>(null)

  if (streaming) {
    const running = steps.some((s) => s.status === 'running')
    return (
      <div className="rounded-lg border border-app-border/70 bg-app-surface/40 px-2.5 py-2 text-[10.5px]">
        <StepList steps={steps} live />
        {!running && (
          <p className={cn('flex items-center gap-1.5 text-gray-300', steps.length > 0 && 'mt-1')}>
            <Loader2 size={11} className="shrink-0 animate-spin text-brand-cyan" /> {phaseText(steps, hasText)}
          </p>
        )}
        <p className="mt-1.5 text-[9.5px] text-gray-500">Pode fechar o painel: a resposta continua e fica nesta conversa.</p>
      </div>
    )
  }

  if (steps.length === 0) return null
  const isOpen = open ?? openWhenDone
  const work = steps.filter((s) => s.id !== 'catalogo' && s.id !== 'alvo')
  const refused = steps.filter((s) => s.status === 'error').length
  return (
    <div className="text-[10.5px]">
      <button
        type="button"
        onClick={() => setOpen(!isOpen)}
        className="flex items-center gap-1 text-gray-500 transition-colors hover:text-gray-200"
      >
        {isOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        O que a IA fez ({work.length} passo{work.length === 1 ? '' : 's'}
        {refused ? `, ${refused} recusado${refused === 1 ? '' : 's'} pela validação` : ''})
      </button>
      {isOpen && (
        <div className="mt-1.5 border-l border-app-border pl-2.5">
          <StepList steps={steps} live={false} />
        </div>
      )}
    </div>
  )
}
