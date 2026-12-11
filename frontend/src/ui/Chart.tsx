// Line charts: a cost / price series (P10–P90 band, median hairline, "now" dot) and units listed over time;
// crosshair + tooltip on hover.
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { HOUR } from '../domain/constants'
import { scaleRange, type PriceStats, type SeriesPoint } from '../domain/stats'
import { ChartNoteContext } from './blocks'
import { Money, shortPrice } from './format'

/** Width of the chart's box in CSS px: the SVG is drawn 1:1 so text stays readable in narrow panels. */
function useWidth(fallback = 720) {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(fallback)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      const cw = Math.round(el.clientWidth)
      if (cw > 0) setW(cw)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, Math.max(300, Math.min(1400, w))] as const
}

/** Day ticks at least `minGap` px apart. */
function dayTicks(t0: number, t1: number, plotW: number, minGap = 70) {
  const spanDays = Math.max(1, (t1 - t0) / (24 * HOUR))
  const step = Math.max(1, Math.ceil(minGap / (plotW / spanDays)))
  const days: number[] = []
  for (let d = new Date(t0); d.getTime() <= t1; d.setDate(d.getDate() + 1)) {
    const m = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
    if (m >= t0 && (days.length === 0 || m - days[days.length - 1] >= step * 24 * HOUR - HOUR)) days.push(m)
  }
  return days
}

/** Right-edge labels without overlaps: pushed apart to `gap` px; optional ones are dropped when they would collide. */
function edgeLabels(items: { key: string; text: string; y: number; optional?: boolean }[], gap = 13) {
  const sorted = [...items].sort((a, b) => a.y - b.y)
  const kept: { key: string; text: string; y: number }[] = []
  for (const it of sorted) {
    const prev = kept[kept.length - 1]
    if (prev && it.y - prev.y < gap) {
      if (it.optional) continue
      kept.push({ ...it, y: prev.y + gap })
    } else kept.push(it)
  }
  return kept
}

/** Extra lines on a price chart (e.g. the same item at another auction house), drawn dashed. */
export interface CompareSeries {
  label: string
  series: SeriesPoint[]
}

export function SeriesChart({
  series,
  st,
  label = 'Shopping list cost',
  name,
  compare = [],
}: {
  series: SeriesPoint[]
  st: PriceStats
  label?: string
  /** legend name of the main line (only shown with `compare`) */
  name?: string
  compare?: CompareSeries[]
}) {
  const svg = useRef<SVGSVGElement>(null)
  const [box, W] = useWidth()
  const setNote = useContext(ChartNoteContext)
  const [hover, setHover] = useState<{ p: SeriesPoint; left: number; top: number } | null>(null)
  const narrow = W < 480
  const H = narrow ? 170 : 200
  const L = narrow ? 46 : 58
  const R = narrow ? 50 : 64
  const T = 12
  const B = 26
  const t0 = series[0].t
  const t1 = series[series.length - 1].t
  const last = series[series.length - 1]
  // comparison lines: only the main line's time span, sorted
  const cmp = compare
    .map((c) => ({ ...c, series: c.series.filter((p) => p.t >= t0 && p.t <= t1 && p.p > 0).sort((a, b) => a.t - b.t) }))
    .filter((c) => c.series.length > 1)
  // rare spikes stay off the scale (drawn at the edge, true value in the tooltip); now, median and P10/P90 stay on it
  const sr = scaleRange(
    [...series.map((p) => p.p), ...cmp.flatMap((c) => c.series.map((p) => p.p))],
    [last.p, st.med, st.p10, st.p90],
  ) ?? { lo: st.min, hi: st.max, above: 0, below: 0 }
  // positive series (prices): ±3 % of the values, as always; series that go below zero (profit): ±3 % of the range
  const rawLo = sr.lo
  const rawHi = sr.hi
  const pad = (rawHi - rawLo) * 0.03 || Math.abs(rawHi) * 0.03 || 1
  const lo = rawLo < 0 ? rawLo - pad : rawLo * 0.97
  const hi = rawLo < 0 ? rawHi + pad : rawHi * 1.03
  const x = (t: number) => L + ((t - t0) / Math.max(1, t1 - t0)) * (W - L - R)
  const y = (v: number) => T + (1 - (Math.min(hi, Math.max(lo, v)) - lo) / Math.max(1, hi - lo)) * (H - T - B)
  const spikes = series.filter((p) => p.p > rawHi || p.p < rawLo)
  const toPath = (ps: SeriesPoint[]) =>
    ps.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.p).toFixed(1)}`).join('')
  const path = toPath(series)
  const nearest = (ps: SeriesPoint[], t: number) => {
    let best: SeriesPoint | null = null
    for (const p of ps) if (!best || Math.abs(p.t - t) < Math.abs(best.t - t)) best = p
    return best && Math.abs(best.t - t) <= 2 * HOUR ? best : null
  }
  // prices in their own coin (45s, 1.2g, 320g); profit series can be negative
  const gold = (v: number) => (v < 0 ? `−${shortPrice(-v)}` : shortPrice(v))
  // y ticks: three levels, labels that read the same are shown once
  const ticks = [lo + (hi - lo) * 0.15, (lo + hi) / 2, hi - (hi - lo) * 0.15].filter(
    (v, i, a) => a.findIndex((u) => gold(u) === gold(v)) === i,
  )
  const days = dayTicks(t0, t1, W - L - R)
  const edge = edgeLabels([
    { key: 'p90', text: 'P90', y: y(st.p90) + 4 },
    { key: 'med', text: 'median', y: y(st.med) + 4, optional: true },
    { key: 'p10', text: 'P10', y: y(st.p10) + 4 },
  ])
  const onMove = (ev: React.MouseEvent) => {
    const r = (svg.current as SVGSVGElement).getBoundingClientRect()
    const vx = ((ev.clientX - r.left) / r.width) * W
    const t = t0 + ((vx - L) / (W - L - R)) * (t1 - t0)
    let best = series[0]
    for (const p of series) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p
    const px = (x(best.t) / W) * r.width
    setHover({ p: best, left: Math.min(r.width - 150, Math.max(0, px + 12)), top: (y(best.p) / H) * r.height - 10 })
  }
  const spikeText = spikes.length
    ? `${[
        spikeNote(sr.above, 'above', rawHi, Math.max(...spikes.map((p) => p.p)), gold),
        spikeNote(sr.below, 'below', rawLo, Math.min(...spikes.map((p) => p.p)), gold),
      ]
        .filter(Boolean)
        .join(' · ')}: off the scale (hover the markers for the price).`
    : null
  // inside a ChartPanel the note goes to the panel's notes, else it is shown under the chart
  useEffect(() => {
    if (!setNote) return
    setNote(spikeText)
    return () => setNote(null)
  }, [setNote, spikeText])
  return (
    <div className="viz" ref={box}>
      <svg
        ref={svg}
        viewBox={`0 0 ${W} ${H}`}
        width={W}
        height={H}
        role="img"
        aria-label={`${label} over the last ${Math.round(st.days)} days: now ${gold(st.now)}, median ${gold(st.med)}, 10–90% range ${gold(st.p10)}–${gold(st.p90)}`}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="grid" />
            <text x={L - 6} y={y(v) + 4} textAnchor="end" className="axis">
              {gold(v)}
            </text>
          </g>
        ))}
        {days.map((d) => (
          <text key={d} x={x(d)} y={H - 8} textAnchor="middle" className="axis">
            {new Date(d).toLocaleDateString([], { day: 'numeric', month: 'short' })}
          </text>
        ))}
        <rect x={L} y={y(st.p90)} width={W - L - R} height={Math.max(1, y(st.p10) - y(st.p90))} className="band" />
        <line x1={L} x2={W - R} y1={y(st.med)} y2={y(st.med)} className="median" />
        {edge.map((e) => (
          <text key={e.key} x={W - R + 8} y={e.y} className="axis">
            {e.text}
          </text>
        ))}
        {lo < 0 && hi > 0 ? <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="zero" /> : null}
        {cmp.map((c, i) => (
          <path key={c.label} d={toPath(c.series)} className={`line compare compare-${i}`} />
        ))}
        <path d={path} className="line" />
        {spikes.map((p) => {
          const up = p.p > rawHi
          const cx = x(p.t)
          const cy = up ? T : H - B
          const d = up ? 6 : -6
          return (
            <path key={p.t} className="spike" d={`M${cx - 4},${cy + d}L${cx + 4},${cy + d}L${cx},${cy}Z`}>
              <title>{gold(p.p)}</title>
            </path>
          )
        })}
        <circle cx={x(last.t)} cy={y(last.p)} r={4.5} className="now" />
        <line
          className="cross"
          x1={hover ? x(hover.p.t) : 0}
          x2={hover ? x(hover.p.t) : 0}
          y1={T}
          y2={H - B}
          visibility={hover ? 'visible' : 'hidden'}
        />
        <circle
          className="crossdot"
          r={4}
          cx={hover ? x(hover.p.t) : 0}
          cy={hover ? y(hover.p.p) : 0}
          visibility={hover ? 'visible' : 'hidden'}
        />
        <rect
          className="hit"
          x={L}
          y={T}
          width={W - L - R}
          height={H - T - B}
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
        />
      </svg>
      {spikeText && !setNote ? <div className="viz-note">{spikeText}</div> : null}
      <div className="viz-tip" hidden={!hover} style={hover ? { left: hover.left, top: hover.top } : undefined}>
        {hover ? (
          <>
            {new Date(hover.p.t).toLocaleString([], {
              weekday: 'short',
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })}
            <br />
            {cmp.length ? `${name ?? label}: ` : null}
            <b>
              <Money c={Math.round(hover.p.p)} />
            </b>
            {cmp.map((c) => {
              const q = nearest(c.series, hover.p.t)
              return (
                <span key={c.label}>
                  <br />
                  {c.label}: {q ? <Money c={Math.round(q.p)} /> : '—'}
                </span>
              )
            })}
          </>
        ) : null}
      </div>
      {cmp.length ? (
        <div className="viz-legend small">
          <span className="lg-main">{name ?? label}</span>
          {cmp.map((c, i) => (
            <span key={c.label} className={`lg-compare compare-${i}`}>
              {c.label}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function spikeNote(n: number, side: 'above' | 'below', edge: number, extreme: number, gold: (v: number) => string) {
  if (!n) return ''
  return `${n} spike${n > 1 ? 's' : ''} ${side} ${gold(edge)} (${side === 'above' ? 'highest' : 'lowest'} ${gold(extreme)})`
}

/** Units listed over time (hourly), with the usual (median) level; crosshair + tooltip on hover. */
export function QtyChart({ points }: { points: { t: number; q: number }[] }) {
  const svg = useRef<SVGSVGElement>(null)
  const [box, W] = useWidth()
  const [hover, setHover] = useState<{ p: { t: number; q: number }; left: number; top: number } | null>(null)
  if (points.length < 12) return null
  const narrow = W < 480
  const H = narrow ? 130 : 150
  const L = narrow ? 46 : 58
  const R = narrow ? 58 : 70
  const T = 12
  const B = 26
  const t0 = points[0].t
  const t1 = points[points.length - 1].t
  const qs = points.map((p) => p.q)
  const hi = Math.max(1, ...qs) * 1.08
  const med = [...qs].sort((a, b) => a - b)[Math.floor(qs.length / 2)]
  const x = (t: number) => L + ((t - t0) / Math.max(1, t1 - t0)) * (W - L - R)
  const y = (v: number) => T + (1 - v / hi) * (H - T - B)
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.q).toFixed(1)}`).join('')
  const area = `${line}L${x(t1).toFixed(1)},${y(0).toFixed(1)}L${x(t0).toFixed(1)},${y(0).toFixed(1)}Z`
  const fmt = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v)))
  const days = dayTicks(t0, t1, W - L - R)
  const last = points[points.length - 1]
  const onMove = (ev: React.MouseEvent) => {
    const r = (svg.current as SVGSVGElement).getBoundingClientRect()
    const t = t0 + ((((ev.clientX - r.left) / r.width) * W - L) / (W - L - R)) * (t1 - t0)
    let best = points[0]
    for (const p of points) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p
    const px = (x(best.t) / W) * r.width
    setHover({ p: best, left: Math.min(r.width - 150, Math.max(0, px + 12)), top: (y(best.q) / H) * r.height - 10 })
  }
  return (
    <div className="viz" ref={box}>
      <svg
        ref={svg}
        viewBox={`0 0 ${W} ${H}`}
        width={W}
        height={H}
        role="img"
        aria-label={`Units listed over the last ${Math.round((t1 - t0) / (24 * HOUR))} days: now ${last.q}, usually ${med}`}
      >
        {[hi / 2, hi / 1.08].map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="grid" />
            <text x={L - 6} y={y(v) + 4} textAnchor="end" className="axis">
              {fmt(v)}
            </text>
          </g>
        ))}
        <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="grid" />
        {days.map((d) => (
          <text key={d} x={x(d)} y={H - 8} textAnchor="middle" className="axis">
            {new Date(d).toLocaleDateString([], { day: 'numeric', month: 'short' })}
          </text>
        ))}
        <path d={area} className="area" />
        <line x1={L} x2={W - R} y1={y(med)} y2={y(med)} className="median" />
        <text x={W - R + 8} y={y(med) + 4} className="axis">
          usual {fmt(med)}
        </text>
        <path d={line} className="line" />
        <circle cx={x(last.t)} cy={y(last.q)} r={4.5} className="now" />
        <line
          className="cross"
          x1={hover ? x(hover.p.t) : 0}
          x2={hover ? x(hover.p.t) : 0}
          y1={T}
          y2={H - B}
          visibility={hover ? 'visible' : 'hidden'}
        />
        <circle
          className="crossdot"
          r={4}
          cx={hover ? x(hover.p.t) : 0}
          cy={hover ? y(hover.p.q) : 0}
          visibility={hover ? 'visible' : 'hidden'}
        />
        <rect
          className="hit"
          x={L}
          y={T}
          width={W - L - R}
          height={H - T - B}
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
        />
      </svg>
      <div className="viz-tip" hidden={!hover} style={hover ? { left: hover.left, top: hover.top } : undefined}>
        {hover ? (
          <>
            {new Date(hover.p.t).toLocaleString([], {
              weekday: 'short',
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })}
            <br />
            <b>{hover.p.q.toLocaleString('en-US')}</b> listed
          </>
        ) : null}
      </div>
    </div>
  )
}
