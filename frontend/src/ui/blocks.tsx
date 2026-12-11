// Presentation blocks for a clean, sectioned UI: stat chips instead of "·"-chained lines, one-line insight callouts,
// collapsible footnotes, a consistent frame around every chart, and padded empty states.
import { createContext, useState, type ReactNode } from 'react'
import { sentences } from './format'

/** Charts inside a ChartPanel hand their "spikes off the scale" note to the panel. */
export const ChartNoteContext = createContext<((note: string | null) => void) | null>(null)

export interface Fact {
  label: ReactNode
  value: ReactNode
  /** glossary key (ⓘ hover) */
  tip?: string
  tone?: 'good' | 'bad' | 'warn'
  /** small line under the value */
  sub?: ReactNode
}

/** A wrapping row of label / value chips. */
export function Facts({ items, className = '' }: { items: (Fact | null | false | undefined)[]; className?: string }) {
  const list = items.filter(Boolean) as Fact[]
  if (!list.length) return null
  return (
    <dl className={`facts ${className}`}>
      {list.map((f, i) => (
        <div key={i} className={`fact${f.tone ? ` ${f.tone}` : ''}`}>
          <dt>
            {f.label}
            {f.tip ? (
              <>
                {' '}
                <span data-tip={f.tip} className="info" tabIndex={0}>
                  ⓘ
                </span>
              </>
            ) : null}
          </dt>
          <dd>{f.value}</dd>
          {f.sub ? <div className="fact-sub">{f.sub}</div> : null}
        </div>
      ))}
    </dl>
  )
}

const ICON: Record<string, string> = { tip: '✦', good: '▲', bad: '!', warn: '⏳', info: 'i', time: '◷' }

/** A one-idea callout: icon, bold title, one short line. */
export function Insight({
  tone = 'info',
  icon,
  title,
  children,
  className = '',
}: {
  tone?: 'info' | 'good' | 'bad' | 'warn' | 'tip'
  icon?: keyof typeof ICON | string
  title?: ReactNode
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={`insight insight-${tone} ${className}`}>
      <span className="insight-icon" aria-hidden="true">
        {ICON[icon ?? tone] ?? icon}
      </span>
      <div className="insight-body">
        {title ? <b className="insight-title">{title}</b> : null}
        {children ? <div className="insight-text">{children}</div> : null}
      </div>
    </div>
  )
}

/** Footnotes as a short bullet list; 3+ items collapse under "About these numbers". Strings are split into sentences. */
export function Notes({
  items,
  title = 'About these numbers',
  open,
  className = '',
}: {
  items: (ReactNode | string | null | false | undefined)[]
  title?: ReactNode
  /** force collapsed (false) / always open (true); default: collapsed from 3 items */
  open?: boolean
  className?: string
}) {
  const list = items
    .filter((x) => x != null && x !== false && x !== '')
    .flatMap((x) => (typeof x === 'string' ? sentences(x) : [x]))
  if (!list.length) return null
  const ul = (
    <ul className="notes-list">
      {list.map((x, i) => (
        <li key={i}>{x}</li>
      ))}
    </ul>
  )
  const collapse = open === undefined ? list.length >= 3 : !open
  if (!collapse) return <div className={`notes ${className}`}>{ul}</div>
  return (
    <details className={`notes collapsible ${className}`}>
      <summary>
        <span className="notes-i" aria-hidden="true">
          i
        </span>
        {title}
      </summary>
      {ul}
    </details>
  )
}

/** One frame for every chart: title row, stat chips, the chart, insights, collapsed notes. */
export function ChartPanel({
  title,
  tip,
  tag,
  facts,
  insights,
  notes,
  children,
  className = '',
}: {
  title?: ReactNode
  tip?: string
  tag?: ReactNode
  facts?: (Fact | null | false | undefined)[]
  insights?: ReactNode
  notes?: (ReactNode | string | null | false | undefined)[]
  children: ReactNode
  className?: string
}) {
  // the chart reports clipped spikes here (shown with the notes)
  const [chartNote, setChartNote] = useState<string | null>(null)
  return (
    <div className={`chart-panel ${className}`}>
      {title ? (
        <div className="cp-head">
          <h3>
            {title}
            {tip ? (
              <>
                {' '}
                <span data-tip={tip} className="info" tabIndex={0}>
                  ⓘ
                </span>
              </>
            ) : null}
          </h3>
          {tag}
        </div>
      ) : null}
      {facts ? <Facts items={facts} /> : null}
      <ChartNoteContext.Provider value={setChartNote}>
        <div className="cp-chart">{children}</div>
      </ChartNoteContext.Provider>
      {insights ? <div className="cp-insights">{insights}</div> : null}
      <Notes items={[chartNote, ...(notes ?? [])]} />
    </div>
  )
}

/** Padded empty / fallback state: a title and at most one short hint. */
export function Empty({ title, hint, action }: { title: ReactNode; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-block">
      <b>{title}</b>
      {hint ? <span>{hint}</span> : null}
      {action}
    </div>
  )
}
