// Markdown mínimo para o texto que a IA escreve — a resposta no painel "Montar
// com IA" e o widget de texto: **negrito**, *itálico*, `código`, listas com
// "- " ou "1." e linha começando com "#" (vira linha em negrito). Antes o texto
// saía cru e a tela mostrava os asteriscos ("**Painel Preditivo:**").
// Só elementos do React, nunca HTML montado a partir do texto: ele vem do
// modelo e de quem edita o widget. Sem link, tabela nem imagem — de propósito.
import { Fragment, type ReactNode } from 'react'
import { cn } from '@/utils/cn'

// `*itálico*` só com letra encostada nos dois asteriscos: "2 * 3 * 4" fica como está.
const INLINE_RE = /(\*\*[^*\n]+?\*\*|__[^_\n]+?__|`[^`\n]+`|\*(?![\s*])[^*\n]*?[^\s*]\*)/g

export function renderInline(text: string, keyBase = 'i'): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  let n = 0
  for (const m of text.matchAll(INLINE_RE)) {
    const at = m.index ?? 0
    if (at > last) out.push(text.slice(last, at))
    const tok = m[0]
    const key = `${keyBase}-${n++}`
    if (tok.startsWith('**') || tok.startsWith('__')) out.push(<strong key={key} className="font-semibold">{tok.slice(2, -2)}</strong>)
    else if (tok.startsWith('`')) out.push(<code key={key} className="rounded bg-black/10 px-1 font-mono text-[0.92em]">{tok.slice(1, -1)}</code>)
    else out.push(<em key={key}>{tok.slice(1, -1)}</em>)
    last = at + tok.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

type Block =
  | { kind: 'p'; lines: string[] }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'h'; text: string }
  | { kind: 'gap' }

export function parseMiniMarkdown(src: string): Block[] {
  const blocks: Block[] = []
  for (const raw of src.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd()
    const last = blocks[blocks.length - 1]
    const ul = /^\s*[-*•]\s+(.*)$/.exec(line)
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    const h = /^\s*#{1,6}\s+(.*)$/.exec(line)
    if (ul || ol) {
      const ordered = !ul
      const item = (ul ?? ol)![1]
      if (last && last.kind === 'list' && last.ordered === ordered) last.items.push(item)
      else blocks.push({ kind: 'list', ordered, items: [item] })
    } else if (h) {
      blocks.push({ kind: 'h', text: h[1] })
    } else if (!line.trim()) {
      if (last && last.kind !== 'gap') blocks.push({ kind: 'gap' })
    } else if (last && last.kind === 'p') {
      last.lines.push(line)
    } else {
      blocks.push({ kind: 'p', lines: [line] })
    }
  }
  return blocks
}

export function MiniMarkdown({ text, className }: { text: string; className?: string }) {
  const blocks = parseMiniMarkdown(text)
  return (
    <div className={cn('space-y-1.5', className)}>
      {blocks.map((b, i) => {
        if (b.kind === 'gap') return null
        if (b.kind === 'h') return <p key={i} className="font-semibold">{renderInline(b.text, `h${i}`)}</p>
        if (b.kind === 'list') {
          const items = b.items.map((it, j) => <li key={j}>{renderInline(it, `${i}-${j}`)}</li>)
          return b.ordered
            ? <ol key={i} className="list-decimal space-y-0.5 pl-4">{items}</ol>
            : <ul key={i} className="list-disc space-y-0.5 pl-4">{items}</ul>
        }
        return (
          <p key={i}>
            {b.lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{renderInline(l, `${i}-${j}`)}</Fragment>)}
          </p>
        )
      })}
    </div>
  )
}
