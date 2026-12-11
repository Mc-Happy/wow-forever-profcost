// Companion tooltip (#ingrTip): a card shown right under Wowhead's item tooltip (or near the cursor until that appears),
// following it. Used by the Alchemy planner (ingredient / potion cards) and Merchant favor (price cards).
import { useEffect, useRef, type ReactNode } from 'react'
import { create } from 'zustand'

interface CompanionState {
  key: string | null
  node: ReactNode
  cls: string
  mx: number
  my: number
}
export const useCompanion = create<CompanionState>(() => ({ key: null, node: null, cls: '', mx: 0, my: 0 }))

export const companion = {
  move(mx: number, my: number) {
    useCompanion.setState({ mx, my })
  },
  show(key: string, node: () => ReactNode, cls = '', at?: { x: number; y: number }) {
    const s = useCompanion.getState()
    if (at) useCompanion.setState({ mx: at.x, my: at.y })
    if (s.key === key) return
    useCompanion.setState({ key, node: node(), cls })
  },
  hide() {
    useCompanion.setState({ key: null, node: null })
  },
}

function wowheadTipRect(): DOMRect | null {
  for (const el of document.querySelectorAll('.wowhead-tooltip')) {
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    if (
      r.width > 0 &&
      r.height > 0 &&
      cs.visibility !== 'hidden' &&
      cs.display !== 'none' &&
      Number(cs.opacity || 1) > 0
    )
      return r
  }
  return null
}

export function CompanionTip() {
  const { key, node, cls } = useCompanion()
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!key) return
    let raf = 0
    const place = () => {
      const el = box.current
      if (!el) return
      const { mx, my } = useCompanion.getState()
      const bw = el.offsetWidth
      const bh = el.offsetHeight
      const W = window.innerWidth
      const H = window.innerHeight
      const wh = wowheadTipRect()
      let left: number
      let top: number
      if (wh) {
        // right under Wowhead's tooltip; no room below -> beside it; else above it
        left = wh.left
        top = wh.bottom + 6
        if (top + bh > H - 8) {
          if (wh.right + 6 + bw <= W - 8) {
            left = wh.right + 6
            top = wh.top
          } else if (wh.top - bh - 6 >= 8) top = wh.top - bh - 6
          else {
            left = wh.left - bw - 6
            top = wh.top
          }
        }
      } else {
        left = mx + 16
        top = my + 22
        if (top + bh > H - 8) top = my - bh - 12
      }
      el.style.left = `${Math.max(8, Math.min(W - bw - 8, left))}px`
      el.style.top = `${Math.max(8, Math.min(H - bh - 8, top))}px`
      raf = requestAnimationFrame(place) // Wowhead's tooltip follows the cursor – follow it
    }
    place()
    const onScroll = () => companion.hide()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('scroll', onScroll)
    }
  }, [key])
  return (
    <div id="ingrTip" role="tooltip" hidden={!key} ref={box} className={cls}>
      {node}
    </div>
  )
}
