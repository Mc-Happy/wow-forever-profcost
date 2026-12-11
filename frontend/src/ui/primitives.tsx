// Small building blocks used across the views (same markup and CSS classes as the original page).
import type { ReactNode } from 'react'
import type { ItemsLike, Recipe } from '../api/types'
import { WH_URL } from '../domain/constants'
import { itemName, itemQuality } from '../domain/names'
import { priceAnomaly } from '../domain/pricing'
import type { BasketRisk } from '../domain/risk'
import { scaleRange, type PriceStats, type SeriesPoint } from '../domain/stats'
import type { Warning } from '../domain/types'
import { Money, ordinal } from './format'
import { GLOSSARY } from './glossary'

/** Trusted, author-written static markup (glossary texts with <b>, illustration SVGs). Never pass data here. */
export const StaticHtml = ({
  html,
  as: Tag = 'span',
  className,
}: {
  html: string
  as?: 'span' | 'div' | 'p' | 'li'
  className?: string
}) => <Tag className={className} dangerouslySetInnerHTML={{ __html: html }} />

/** ⓘ icon with the glossary tooltip. */
export function Tip({ k }: { k: string }) {
  const g = GLOSSARY[k]
  if (!g) return null
  return (
    <span className="info" data-tip={k} tabIndex={0} aria-label={`What is ${g.term}?`}>
      ⓘ
    </span>
  )
}

/** Main figure with a dotted underline; the detail shows in the tooltip on hover / focus / tap. */
export function More({ children, detail, wide = false }: { children: ReactNode; detail?: ReactNode; wide?: boolean }) {
  if (detail == null || detail === false || detail === '') return <>{children}</>
  return (
    <span className="has-more" tabIndex={0}>
      {children}
      <span className={wide ? 'more wide' : 'more'}>{detail}</span>
    </span>
  )
}

export function ItemLink({
  cat,
  id,
  label,
  ownIcon = false,
}: {
  cat: ItemsLike
  id: number
  label?: string
  ownIcon?: boolean
}) {
  return (
    <a
      className={`q${itemQuality(cat, id)}`}
      href={`${WH_URL}/item=${id}`}
      target="_blank"
      rel="noopener"
      data-item={id}
      {...(ownIcon ? { 'data-wh-iconize-link': 'false' } : {})}
    >
      {label ?? itemName(cat, id)}
    </a>
  )
}

export function RecipeLink({ r }: { r: Recipe | undefined }) {
  if (!r) return null
  return (
    <a href={`${WH_URL}/spell=${r.id}`} target="_blank" rel="noopener">
      {r.name}
    </a>
  )
}

export const ICON_URL = (icon: string) =>
  `https://wow.zamimg.com/images/wow/icons/small/${encodeURIComponent(icon)}.jpg`
export const WIcon = ({ icon }: { icon: string | null | undefined }) =>
  icon ? <img className="wicon" src={ICON_URL(icon)} alt="" loading="lazy" width={18} height={18} /> : null

/** ±% chip with an arrow (meaning not by color alone). */
export function PctChip({
  v,
  goodWhenNegative = true,
  title = '',
}: {
  v: number | null | undefined
  goodWhenNegative?: boolean
  title?: string
}) {
  if (v == null || !isFinite(v)) return <span className="muted">—</span>
  const p = Math.round(v * 100)
  const good = goodWhenNegative ? p < 0 : p > 0
  const flat = Math.abs(p) < 2
  return (
    <span className={`chip ${flat ? '' : good ? 'up' : 'down'}`} {...(title ? { 'data-tip-text': title } : {})}>
      {flat ? '≈' : p > 0 ? '▲' : '▼'} {p > 0 ? '+' : p < 0 ? '−' : ''}
      {Math.abs(p)}%
    </span>
  )
}

const ANOMALY_TEXT = {
  high: 'listed far above its usual price – e.g. a lone expensive listing left after the cheap ones sold out',
  low: 'listed far below its usual price – a dump or a mistake; such a deal may vanish quickly',
  emptied: 'almost nothing listed where there usually is plenty – the current price says little',
}

/** "Unusual price" tag: current listing far from what the item usually sells for. */
export function AnomalyTag({
  id,
  counted = null,
  side = 'sell',
}: {
  id: number
  counted?: number | null
  side?: 'sell' | 'buy'
}) {
  const a = priceAnomaly(id)
  if (!a) return null
  const usual = a.src === 'history' ? 'usual (14-day median)' : 'usual (recent median)'
  const how =
    counted != null ? (
      <>
        <br />
        counted at{' '}
        <b>
          <Money c={counted} />
        </b>
      </>
    ) : side === 'sell' && a.kind !== 'low' ? (
      <>
        <br />
        sell value capped at the usual P75 <Money c={a.p75} />
      </>
    ) : side === 'buy' && a.kind !== 'low' ? (
      <>
        <br />
        overpriced listings are not bought – the rest is priced at the usual median
      </>
    ) : null
  const qty = a.usualQty != null ? ` · ${a.qty} listed (usually ~${Math.round(a.usualQty)})` : ` · ${a.qty} listed`
  const ratio = a.ratio >= 1 ? `${a.ratio.toFixed(a.ratio >= 10 ? 0 : 1)}×` : `${Math.round(a.ratio * 100)}%`
  return (
    <>
      {' '}
      <More
        detail={
          <>
            <b>Unusual price</b> <Tip k="anomaly" />
            <br />
            now <Money c={a.now} /> · {usual} <Money c={a.med} /> ({ratio}){qty}
            <br />
            {ANOMALY_TEXT[a.kind]}
            {how}
          </>
        }
      >
        <span className="tag warn anomaly">⚠ unusual price</span>
      </More>
    </>
  )
}

/** P10–P90 strip with the median tick and a "now" dot; exact numbers in the hover. */
export function RangeStrip({ st }: { st: PriceStats }) {
  const lo = Math.min(st.p10, st.now)
  const hi = Math.max(st.p90, st.now)
  const span = Math.max(1, hi - lo)
  const x = (v: number) => 2 + ((v - lo) / span) * 76
  return (
    <span className="has-more" tabIndex={0}>
      <svg
        className="strip"
        viewBox="0 0 80 14"
        width={80}
        height={14}
        aria-label="P10 to P90 range with median and current price"
      >
        <rect x={x(st.p10)} y={5} width={Math.max(1, x(st.p90) - x(st.p10))} height={4} rx={2} className="strip-band" />
        <line x1={x(st.med)} x2={x(st.med)} y1={2} y2={12} className="strip-med" />
        <circle cx={x(st.now)} cy={7} r={3.5} className="strip-now" />
      </svg>
      <span className="more">
        P10 <Money c={st.p10} /> · median <Money c={st.med} /> · P90 <Money c={st.p90} />
        <br />
        now <Money c={st.now} />
      </span>
    </span>
  )
}

export function Sparkline({ series }: { series: SeriesPoint[] }) {
  const pts = series.slice(-14 * 24)
  if (pts.length < 2) return null
  const W = 120
  const H = 26
  const last = pts[pts.length - 1]
  const ps = pts.map((p) => p.p)
  // rare spikes are cut at the edge (see scaleRange) so one odd listing does not flatten the line
  const { lo, hi } = scaleRange(ps, [last.p]) ?? { lo: Math.min(...ps), hi: Math.max(...ps) }
  const t0 = pts[0].t
  const t1 = pts[pts.length - 1].t
  const x = (t: number) => 1 + ((t - t0) / Math.max(1, t1 - t0)) * (W - 6)
  const y = (v: number) => 3 + (1 - (Math.min(hi, Math.max(lo, v)) - lo) / Math.max(1, hi - lo)) * (H - 6)
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true">
      <path d={pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.p).toFixed(1)}`).join('')} />
      <circle cx={x(last.t)} cy={y(last.p)} r={2.5} />
    </svg>
  )
}

export function Warnings({ list }: { list: Warning[] }) {
  if (!list.length) return null
  const bad = list.some((w) => w.level === 'bad')
  return (
    <div className={`warnings${bad ? ' bad' : ''}`}>
      <b>Warnings</b>
      <ul>
        {list.map((w, i) => (
          <li key={i}>{w.text}</li>
        ))}
      </ul>
    </div>
  )
}

const VERDICT = {
  good: ['good', 'good time to buy'],
  normal: ['', 'normal price level'],
  wait: ['warn', 'expensive now – consider waiting'],
} as const

export function VerdictTag({ r, short = false }: { r: BasketRisk | null | undefined; short?: boolean }) {
  if (!r?.verdict || !r.stats) return null
  const [cls, text] = VERDICT[r.verdict]
  return (
    <span
      className={`tag ${cls}`}
      data-tip-text={`Shopping list cost now is at the ${ordinal(Math.round(r.stats.pct * 100))} percentile of the last ${Math.round(r.stats.days)} days`}
    >
      {short ? r.verdict : text}
    </span>
  )
}

/** Copy to the clipboard (falls back to selecting a textarea); the button briefly shows the result. */
export async function copyText(text: string, textarea: HTMLTextAreaElement | null, button: HTMLButtonElement | null) {
  let ok = false
  try {
    await navigator.clipboard.writeText(text)
    ok = true
  } catch {
    if (textarea) {
      textarea.value = text
      textarea.select()
      ok = document.execCommand('copy')
    }
  }
  if (button) {
    const old = button.textContent
    button.textContent = ok ? 'Copied ✓' : 'Copy failed – select the text and press Ctrl+C'
    setTimeout(() => {
      button.textContent = old
    }, 2000)
  }
}
