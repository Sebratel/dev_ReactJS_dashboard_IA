// Menu "⋯" de ações de um item (ex. uma dashboard no menu lateral). Abre num
// portal com posição fixa: o menu lateral rola (overflow), e um menu absoluto
// dentro dele seria cortado. Fecha com Esc, clique fora, rolagem ou redimensão.
// Setas sobem e descem entre as ações.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { ModalPortal } from './ModalPortal'
import { cn } from '@/utils/cn'

export interface ActionMenuItem {
  label: string
  icon?: ReactNode
  onSelect: () => void
  danger?: boolean
  disabled?: boolean
}

const GAP = 4
const EDGE = 8

export function ActionMenu({ items, label, className }: {
  items: ActionMenuItem[]
  label: string // aria-label do botão, ex. "Ações de Meu painel"
  className?: string
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const open = !!anchor

  const close = (refocus = false) => {
    setAnchor(null)
    setPos(null)
    if (refocus) btn.current?.focus()
  }

  // Abaixo do botão; sem espaço embaixo, acima. Nunca fora da janela.
  useLayoutEffect(() => {
    if (!anchor || !menu.current) return
    const { width, height } = menu.current.getBoundingClientRect()
    const below = anchor.bottom + GAP
    const top = below + height > window.innerHeight - EDGE ? Math.max(EDGE, anchor.top - GAP - height) : below
    const left = Math.min(Math.max(EDGE, anchor.left), window.innerWidth - width - EDGE)
    setPos({ top, left })
  }, [anchor])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (!menu.current?.contains(t) && !btn.current?.contains(t)) close()
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(true) } }
    const onMove = () => close()
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    document.addEventListener('scroll', onMove, true)
    window.addEventListener('resize', onMove)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('scroll', onMove, true)
      window.removeEventListener('resize', onMove)
    }
  }, [open])

  // Foco na primeira ação assim que o menu tem lugar na tela.
  useEffect(() => {
    if (pos) menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  }, [pos])

  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const list = [...(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
    const i = list.indexOf(document.activeElement as HTMLButtonElement)
    const next = e.key === 'ArrowDown' ? (i + 1) % list.length : (i - 1 + list.length) % list.length
    list[next]?.focus()
  }

  return (
    <>
      <button
        ref={btn}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Mais ações"
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (open) close()
          else setAnchor(e.currentTarget.getBoundingClientRect())
        }}
        className={className}
      >
        <MoreHorizontal size={13} />
      </button>
      {open && (
        <ModalPortal>
          <div
            ref={menu}
            role="menu"
            aria-label={label}
            onKeyDown={onMenuKey}
            style={{ position: 'fixed', top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
            className="z-[70] min-w-[12rem] rounded-md border border-app-border bg-app-card py-1 shadow-card-lg"
          >
            {items.map((it) => (
              <button
                key={it.label}
                type="button"
                role="menuitem"
                disabled={it.disabled}
                onClick={() => { close(); it.onSelect() }}
                className={cn(
                  'flex h-8 w-full items-center gap-2 px-3 text-left text-[12px] outline-none disabled:opacity-50',
                  it.danger
                    ? 'text-risk-critical hover:bg-risk-critical/10 focus:bg-risk-critical/10'
                    : 'text-gray-200 hover:bg-app-surface focus:bg-app-surface',
                )}
              >
                {it.icon && <span className="flex w-4 shrink-0 justify-center">{it.icon}</span>}
                {it.label}
              </button>
            ))}
          </div>
        </ModalPortal>
      )}
    </>
  )
}
