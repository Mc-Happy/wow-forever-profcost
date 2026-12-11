// Formatting: money (coin dots, exact value on hover), durations, rates.
import { useApp } from '../state/app'

const parts = (c: number, exact: boolean) => {
  const v = Math.round(Math.abs(c))
  const G = Math.floor(v / 10000)
  const S = Math.floor((v % 10000) / 100)
  const C = v % 100
  let p: [number, 'g' | 's' | 'c'][]
  if (exact)
    p = G
      ? [
          [G, 'g'],
          [S, 's'],
          [C, 'c'],
        ]
      : S
        ? [
            [S, 's'],
            [C, 'c'],
          ]
        : [[C, 'c']]
  else if (v >= 1000000)
    p = [[Math.round(v / 10000), 'g']] // ≥ 100 g: gold only
  else if (v >= 10000) {
    const s2 = Math.round(v / 100)
    const g2 = Math.floor(s2 / 100)
    const s3 = s2 % 100
    p = s3
      ? [
          [g2, 'g'],
          [s3, 's'],
        ]
      : [[g2, 'g']]
  } else if (v >= 100) {
    const s2 = Math.floor(v / 100)
    const c2 = v % 100
    p = c2
      ? [
          [s2, 's'],
          [c2, 'c'],
        ]
      : [[s2, 's']]
  } else p = [[v, 'c']]
  return { p, G, S, C }
}

/**
 * Prices: at most two coin units (the largest that matter), colored coin dots instead of g/s/c letters. The exact value
 * is in the tooltip / aria-label and in data-c (used for sorting); "Exact prices" in the top bar shows full g/s/c.
 * Negative amounts are green by default (a negative cost is money back); `profit` marks a profit, where negative is a
 * loss and shows red.
 */
export function Money({
  c,
  signed = false,
  profit = false,
  exact,
}: {
  c: number | null | undefined
  signed?: boolean
  profit?: boolean
  exact?: boolean
}) {
  const exactPref = useApp((s) => s.exactPrices)
  if (c == null || !isFinite(c)) return <span className="muted">—</span>
  const neg = c < 0
  const sign = neg ? '−' : signed ? '+' : ''
  const { p, G, S, C } = parts(c, exact ?? exactPref)
  const exactTxt = `${G ? `${G.toLocaleString('en-US')} g ` : ''}${G || S ? `${S} s ` : ''}${C} c`
  return (
    <span
      className={`money${neg ? (profit ? ' loss' : ' neg') : ''}`}
      data-c={Math.round(c)}
      data-tip-text={`${sign}${exactTxt}`}
      role="img"
      aria-label={`${sign}${G} gold ${S} silver ${C} copper`}
    >
      {sign}
      {p.map(([n, u], i) => (
        <span key={u}>
          {i > 0 ? ' ' : ''}
          {n.toLocaleString('en-US')}
          <i className={`coin coin-${u}`} />
        </span>
      ))}
    </span>
  )
}

export function fmtDuration(sec: number): string {
  sec = Math.max(0, Math.round(sec || 0))
  if (sec < 60) return `${sec} s`
  if (sec < 3600) {
    const m = Math.floor(sec / 60)
    const s = sec % 60
    return s ? `${m} min ${s} s` : `${m} min`
  }
  const h = Math.floor(sec / 3600)
  const m = Math.round((sec % 3600) / 60)
  return m === 60 ? `${h + 1} h` : m ? `${h} h ${m} min` : `${h} h`
}
export const timeTxt = (t: { sec: number; known: number }) => `${t.known < 0.999 ? '~' : ''}${fmtDuration(t.sec)}`
export const fmtRate = (v: number) =>
  v >= 100 ? Math.round(v).toLocaleString('en-US') : v >= 10 ? v.toFixed(0) : v.toFixed(1)
export const fmtDays = (d: number | null | undefined) =>
  d == null || !isFinite(d)
    ? '—'
    : d < 1
      ? `${Math.max(1, Math.round(d * 24))} h`
      : `${d < 10 ? d.toFixed(1) : Math.round(d)} days`
export const shortPrice = (c: number) =>
  c >= 10000
    ? `${(c / 10000).toFixed(c >= 100000 ? 0 : 1)}g`
    : c >= 100
      ? `${(c / 100).toFixed(c >= 1000 ? 0 : 1)}s`
      : `${Math.round(c)}c`
export const fmtTime = (iso: string | null | undefined) => {
  if (!iso) return '?'
  const d = new Date(iso)
  return isNaN(d.getTime()) ? iso : d.toLocaleString()
}
export const fmtMins = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60000))
  return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`
}
export const hh = (h: number) => `${String(h).padStart(2, '0')}:00`
export const ordinal = (n: number) =>
  `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th')}`

const ABBR = /\b(e\.g|i\.e|vs|approx|etc|incl)\.$/i
/** Prose → sentences (for bullet lists): splits after . ! ? when the next one starts with a capital, digit, quote or
 *  bracket; abbreviations like "e.g." and "vs." don't end a sentence. */
export function sentences(text: string): string[] {
  const parts = text.split(/(?<=[.!?])\s+(?=[A-Z0-9"“(*])/)
  const out: string[] = []
  for (const p of parts) {
    if (out.length && ABBR.test(out[out.length - 1])) out[out.length - 1] += ` ${p}`
    else out.push(p)
  }
  return out.map((s) => s.trim()).filter(Boolean)
}

/** Score in points of the build's stat weights (not a stat): "+2.9 pts", with a hover note saying what a point is. */
export const fmtPts = (v: number) => (Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(1))
export function Pts({ v, sign = true, bold = false }: { v: number; sign?: boolean; bold?: boolean }) {
  const n = `${sign && v > 0 ? '+' : ''}${fmtPts(v)}`
  return (
    <span
      className="pts"
      data-tip-text="Score in your stat weights, not a stat on the item: 1 point = 1 unit of your build's reference stat (see Stat weights)."
    >
      {bold ? <b>{n}</b> : n}
      <span className="pts-u"> pts</span>
    </span>
  )
}
