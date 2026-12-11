// One tooltip for the whole page: data-tip = a GLOSSARY key, data-tip-text = free text, .has-more = hover card whose
// detail is its hidden .more child. Hover, keyboard focus and tap all work.
// Motion: hover waits a moment before the first tooltip (no flicker while the pointer crosses a form); once one was
// open, the next shows at once and only crossfades ("warm"). Enter/exit are CSS animations keyed by data-state; the box
// follows its target on scroll / resize, flips above when there is no room below and goes beside it when neither fits.
import { useEffect, useRef } from 'react'
import { useApp } from '../../state/app'
import { GLOSSARY } from '../glossary'
import { GA } from '../glossaryArt'
import { HelpBody } from './HelpDrawer'

const SEL = '[data-tip],[data-tip-text],.has-more'
const OPEN_DELAY = 180 // ms before the first tooltip on hover
const WARM_FOR = 450 // ms after a tooltip closed during which the next one opens at once
const GAP = 10 // px between target and box (room for the arrow)
const MARGIN = 8 // px from the viewport edges
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)

type Side = 'bottom' | 'top' | 'right' | 'left'

export function Tooltip() {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = box.current as HTMLDivElement
    const body = el.querySelector('.tt-body') as HTMLDivElement
    const arrow = el.querySelector('.tt-arrow') as HTMLSpanElement
    let openTimer: ReturnType<typeof setTimeout> | undefined
    let closeTimer: ReturnType<typeof setTimeout> | undefined
    let tipFor: HTMLElement | null = null
    let closedAt = 0
    let raf = 0
    const isOpen = () => !el.hidden && el.dataset.state === 'open'

    const place = (target: Element) => {
      const r = target.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight
      const bw = el.offsetWidth
      const bh = el.offsetHeight
      let side: Side = 'bottom'
      if (r.bottom + GAP + bh > vh - MARGIN) {
        if (r.top - GAP - bh >= MARGIN) side = 'top'
        else side = vw - r.right >= r.left ? 'right' : 'left'
      }
      let left: number
      let top: number
      if (side === 'bottom' || side === 'top') {
        left = Math.min(vw - bw - MARGIN, Math.max(MARGIN, r.left + r.width / 2 - bw / 2))
        top = side === 'bottom' ? r.bottom + GAP : r.top - GAP - bh
        arrow.style.left = `${Math.min(bw - 16, Math.max(16, r.left + r.width / 2 - left))}px`
        arrow.style.top = ''
      } else {
        left = side === 'right' ? r.right + GAP : r.left - GAP - bw
        left = Math.min(vw - bw - MARGIN, Math.max(MARGIN, left))
        top = Math.min(vh - bh - MARGIN, Math.max(MARGIN, r.top + r.height / 2 - bh / 2))
        arrow.style.top = `${Math.min(bh - 16, Math.max(16, r.top + r.height / 2 - top))}px`
        arrow.style.left = ''
      }
      el.dataset.side = side
      el.style.left = `${Math.round(left)}px`
      el.style.top = `${Math.round(top)}px`
    }

    /** Fill the box for a target; false when the target has nothing to show. */
    const fill = (target: HTMLElement) => {
      const key = target.dataset.tip
      const g = key ? GLOSSARY[key] : null
      const detail = target.classList.contains('has-more') ? target.querySelector(':scope > .more') : null
      el.classList.toggle('wide', !!detail?.classList.contains('wide'))
      el.classList.toggle('has-art', !!(g && key && GA[key]))
      if (detail) {
        body.innerHTML = detail.innerHTML // a rendered React subtree of this page (already escaped)
      } else if (g && key) {
        body.innerHTML = `${GA[key] ? `<div class="tip-art">${GA[key]}</div>` : ''}<b class="term">${esc(g.term)}</b><span class="tt-text">${esc(g.short)}</span>${g.long ? `<a href="#" class="tt-more" data-glossary="${key}">More <span aria-hidden="true">→</span></a>` : ''}`
      } else if (target.dataset.tipText) {
        body.innerHTML = esc(target.dataset.tipText).replace(/\n/g, '<br>')
      } else return false
      return true
    }

    const open = (target: HTMLElement) => {
      clearTimeout(openTimer)
      clearTimeout(closeTimer)
      const warm = isOpen()
      if (!fill(target)) return
      tipFor = target
      if (warm) {
        // already open: swap the content in place (a short crossfade), glide to the new target
        body.classList.remove('swap')
        void body.offsetWidth
        body.classList.add('swap')
        el.classList.add('gliding')
      } else {
        el.classList.remove('gliding')
        el.hidden = false
        el.dataset.state = 'open'
      }
      place(target)
    }

    const show = (target: HTMLElement, immediate = false) => {
      clearTimeout(closeTimer)
      if (tipFor === target && !el.hidden) {
        if (el.dataset.state === 'closing') el.dataset.state = 'open'
        return
      }
      clearTimeout(openTimer)
      const warm = isOpen() || el.dataset.state === 'closing' || performance.now() - closedAt < WARM_FOR
      if (immediate || warm) open(target)
      else openTimer = setTimeout(() => open(target), OPEN_DELAY)
    }

    const finishClose = () => {
      if (el.dataset.state !== 'closing') return
      el.hidden = true
      el.dataset.state = ''
      el.classList.remove('gliding')
      tipFor = null
      closedAt = performance.now()
    }
    const hide = (delay = 120) => {
      clearTimeout(openTimer)
      clearTimeout(closeTimer)
      closeTimer = setTimeout(() => {
        if (el.hidden) {
          tipFor = null
          return
        }
        el.dataset.state = 'closing'
        // the exit animation ends in animationend; fallback when animations are off (reduced motion, background tab)
        closeTimer = setTimeout(finishClose, 180)
      }, delay)
    }
    el.addEventListener('animationend', (e) => {
      if (e.target === el) finishClose()
    })

    // follow the target while scrolling / resizing; close once it is gone or off-screen
    const follow = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        if (el.hidden || !tipFor) return
        const r = tipFor.getBoundingClientRect()
        if (!tipFor.isConnected || r.bottom < 0 || r.top > window.innerHeight || (r.width === 0 && r.height === 0))
          hide(0)
        else place(tipFor)
      })
    }

    // a hover card (.has-more) wins over the exact-price tooltips of the prices inside it
    const pick = (t: EventTarget | null) => {
      const e = t as Element | null
      return (e?.closest?.('.has-more') ?? e?.closest?.(SEL)) as HTMLElement | null
    }
    const over = (e: MouseEvent) => {
      if ((e.target as Element).closest?.('#tooltip')) {
        clearTimeout(closeTimer)
        if (el.dataset.state === 'closing') el.dataset.state = 'open'
        return
      }
      const t = pick(e.target)
      if (t) show(t)
    }
    const out = (e: MouseEvent) => {
      const t = e.target as Element
      const to = e.relatedTarget as Element | null
      if (!(t.closest?.(SEL) || t.closest?.('#tooltip'))) return
      // moving inside the same target or onto the tooltip is not leaving
      if (to && (to.closest?.('#tooltip') || (tipFor && tipFor.contains(to)))) return
      hide()
    }
    const focusIn = (e: FocusEvent) => {
      // keyboard focus only: a mouse click on a button with a tip must not leave the tooltip stuck open
      const target = e.target as Element
      if (!target.matches?.(':focus-visible')) return
      const t = pick(target)
      if (t) show(t, true)
    }
    const focusOut = (e: FocusEvent) => {
      if ((e.target as Element).closest?.(SEL)) hide(0)
    }
    const click = (e: MouseEvent) => {
      const t = e.target as Element
      const g = t.closest?.('[data-glossary]') as HTMLElement | null
      if (g) {
        e.preventDefault()
        hide(0)
        useApp.getState().openDrawer('Help & glossary', <HelpBody focus={g.dataset.glossary} />)
        return
      }
      const info = (t.closest?.('.info') ?? (t.closest?.('a') ? null : t.closest?.('.has-more'))) as HTMLElement | null
      if (info) {
        e.preventDefault()
        e.stopPropagation()
        if (tipFor === info && isOpen()) hide(0)
        else show(info, true)
      }
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide(0)
    }
    document.addEventListener('mouseover', over)
    document.addEventListener('mouseout', out)
    document.addEventListener('focusin', focusIn)
    document.addEventListener('focusout', focusOut)
    document.addEventListener('click', click, true)
    document.addEventListener('keydown', key)
    window.addEventListener('scroll', follow, { capture: true, passive: true })
    window.addEventListener('resize', follow, { passive: true })
    return () => {
      clearTimeout(openTimer)
      clearTimeout(closeTimer)
      cancelAnimationFrame(raf)
      document.removeEventListener('mouseover', over)
      document.removeEventListener('mouseout', out)
      document.removeEventListener('focusin', focusIn)
      document.removeEventListener('focusout', focusOut)
      document.removeEventListener('click', click, true)
      document.removeEventListener('keydown', key)
      window.removeEventListener('scroll', follow, { capture: true })
      window.removeEventListener('resize', follow)
    }
  }, [])
  return (
    <div id="tooltip" role="tooltip" hidden ref={box}>
      <span className="tt-arrow" aria-hidden="true" />
      <div className="tt-body" />
    </div>
  )
}
