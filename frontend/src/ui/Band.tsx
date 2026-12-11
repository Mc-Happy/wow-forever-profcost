// Section primitives of the armory look: sheet headers with the flourish divider and dotted-leader rows.
import type { ReactNode } from 'react'

/** The ornament under a sheet title (two lozenges on a rule). */
export function Flourish() {
  return (
    <svg className="flourish" viewBox="0 0 220 16" width="220" height="16" aria-hidden="true">
      <path d="M2 8h82M136 8h82" />
      <path d="M96 8l9-6 9 6-9 6z M106 8l9-6 9 6-9 6z" />
      <circle cx="2" cy="8" r="2" />
      <circle cx="218" cy="8" r="2" />
    </svg>
  )
}

export function SheetHeader({ kicker, title, children }: { kicker: string; title: ReactNode; children?: ReactNode }) {
  return (
    <header className="sheet-head">
      <div className="kicker">{kicker}</div>
      <h2>{title}</h2>
      <Flourish />
      {children}
    </header>
  )
}

/** "Label ........ value" row. */
export function Leader({ label, value, hint }: { label: ReactNode; value: ReactNode; hint?: string }) {
  return (
    <div className="leader" {...(hint ? { 'data-tip-text': hint } : {})}>
      <span className="leader-label">{label}</span>
      <span className="leader-dots" />
      <b className="leader-value">{value}</b>
    </div>
  )
}

/** The compass emblem used in the header, hero fallback and footer. */
export function Emblem({ size = 40 }: { size?: number }) {
  return (
    <svg className="emblem" viewBox="0 0 40 40" width={size} height={size} aria-hidden="true">
      <circle cx="20" cy="20" r="13" className="em-ring" />
      <circle cx="20" cy="20" r="9" className="em-core" />
      <path d="M20 9l2.2 8.8L31 20l-8.8 2.2L20 31l-2.2-8.8L9 20l8.8-2.2z" className="em-star" />
    </svg>
  )
}
