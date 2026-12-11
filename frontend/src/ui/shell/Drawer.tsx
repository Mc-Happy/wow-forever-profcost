// Right-edge drawer: item details, help & glossary, data & API status. Focus is trapped while open; Esc closes.
import { useEffect, useRef } from 'react'
import { useApp } from '../../state/app'

export function Drawer() {
  const drawer = useApp((s) => s.drawer)
  const close = useApp((s) => s.closeDrawer)
  const ref = useRef<HTMLElement>(null)
  const closeBtn = useRef<HTMLButtonElement>(null)
  const returnTo = useRef<Element | null>(null)
  const open = !!drawer
  useEffect(() => {
    if (open) {
      returnTo.current ??= document.activeElement
      closeBtn.current?.focus()
    } else if (returnTo.current) {
      ;(returnTo.current as HTMLElement).focus?.()
      returnTo.current = null
    }
  }, [open, drawer])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!useApp.getState().drawer) return
      if (e.key === 'Escape') close()
      if (e.key !== 'Tab' || !ref.current) return
      const f = [
        ...ref.current.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex="0"]'),
      ].filter((x) => !(x as HTMLButtonElement).disabled && x.offsetParent !== null)
      if (!f.length) return
      if (e.shiftKey && document.activeElement === f[0]) {
        e.preventDefault()
        f[f.length - 1].focus()
      } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) {
        e.preventDefault()
        f[0].focus()
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [close])
  return (
    <>
      <div id="drawerOverlay" hidden={!open} onClick={close} />
      <aside
        id="drawer"
        ref={ref}
        className={`drawer${open ? ' open' : ''}`}
        aria-hidden={!open}
        role="dialog"
        aria-modal="true"
        aria-labelledby="drawerTitle"
      >
        <div className="drawer-head">
          <h2 id="drawerTitle">{drawer?.title}</h2>
          <button type="button" className="icon-btn" ref={closeBtn} aria-label="Close" onClick={close}>
            ✕
          </button>
        </div>
        <div className="drawer-body" id="drawerBody">
          {drawer?.body}
        </div>
      </aside>
    </>
  )
}
