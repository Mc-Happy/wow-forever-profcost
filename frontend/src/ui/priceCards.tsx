// Price building blocks shared by the Alchemy and Merchant favor cards: deviation chip, range bar, price section,
// 14-day item chart, price alert with its chart.
import type { ItemsLike } from '../api/types'
import { priceAlert, type PriceAlert } from '../domain/alchemy'
import { HOUR } from '../domain/constants'
import { itemName } from '../domain/names'
import { bulk, vendorPrice } from '../domain/pricing'
import {
  hourProfile,
  PATTERN_DAYS,
  priceSeries,
  recentSeries,
  SUGGEST_DAYS,
  type PriceStats,
  type SeriesPoint,
} from '../domain/stats'
import { store } from '../domain/store'
import { hh, Money, shortPrice } from './format'
import { More, WIcon } from './primitives'

/** Deviation from the median: green = below (cheaper), red = above (dearer), grey = within ±5 %. */
export const devDir = (vs: number) => {
  const r = Math.round(vs * 100)
  return Math.abs(r) < 5 ? 'flat' : r < 0 ? 'down' : 'up'
}
export function Dev({ vs, cls = '' }: { vs: number; cls?: string }) {
  const r = Math.round(vs * 100)
  return (
    <span className={`dev ${devDir(vs)} ${cls}`}>
      {r > 0 ? '+' : r < 0 ? '−' : '±'}
      {Math.abs(r)}%
    </span>
  )
}

/** P10–P90 band, median tick and a dot for now (colored like the deviation), scaled to include now. */
export function RangeBar({ st, vs }: { st: PriceStats; vs: number }) {
  const lo = Math.min(st.p10, st.now)
  const hi = Math.max(st.p90, st.now)
  const W = 180
  const x = (v: number) => 4 + ((v - lo) / Math.max(1, hi - lo)) * (W - 8)
  return (
    <svg className="it-range" viewBox={`0 0 ${W} 14`} width={W} height={14} aria-hidden="true">
      <line x1={4} x2={W - 4} y1={7} y2={7} className="rb-axis" />
      <rect x={x(st.p10)} y={4} width={Math.max(2, x(st.p90) - x(st.p10))} height={6} rx={3} className="rb-band" />
      <line x1={x(st.med)} x2={x(st.med)} y1={1} y2={13} className="rb-med" />
      <circle cx={x(st.now)} cy={7} r={4.5} className={`rb-now ${devDir(vs)}`} />
    </svg>
  )
}

/** AH price block (verdict, now, vs median, range bar, percentile) – vendor items: fixed price. */
export function PriceSection({ cat, id }: { cat: ItemsLike; id: number }) {
  const vp = vendorPrice(cat, id)
  if (vp != null)
    return (
      <>
        <div className="it-verdict">
          <span className="tag">vendor</span> <b>Fixed price</b> – no timing needed
        </div>
        <table className="it-kv">
          <tbody>
            <tr>
              <td>Price</td>
              <td>
                <Money c={vp} />
              </td>
            </tr>
          </tbody>
        </table>
      </>
    )
  const b = bulk(id)
  const a = priceAlert(id)
  const now = b ? (
    <>
      <Money c={b.price} />{' '}
      <span className="small muted">
        {b.stale ? 'not listed now (recent median)' : `${b.qty.toLocaleString('en-US')} listed`}
      </span>
    </>
  ) : (
    <span className="muted">no AH price</span>
  )
  if (a.kind === 'nodata' || !a.st)
    return (
      <>
        <div className="it-verdict">
          <span className="tag">no history</span>{' '}
          <span className="muted">No price history in the last {SUGGEST_DAYS} days</span>
        </div>
        <table className="it-kv">
          <tbody>
            <tr>
              <td>Now</td>
              <td>{now}</td>
            </tr>
          </tbody>
        </table>
      </>
    )
  const st = a.st
  const vs = st.now / st.med - 1
  const p = Math.round(st.pct * 100)
  const verdict = {
    bargain: [
      <span key="k15" className="tag good">
        Bargain
      </span>,
      <>
        <b>Buy now</b> – cheaper than usual
      </>,
    ],
    spike: [
      <span key="k13" className="tag warn">
        Spike
      </span>,
      <>
        <b>Wait if you can</b> – dearer than usual, it usually falls back
      </>,
    ],
    normal: [
      <span key="k14" className="tag">
        Normal
      </span>,
      'Usual price – buy when you need it',
    ],
    anomaly: [
      <span key="k15" className="tag warn">
        Unusual listing
      </span>,
      'One odd listing – not a timing signal',
    ],
  }[a.kind]
  const pctWords =
    p >= 100 ? (
      <>
        <b>the highest</b> price
      </>
    ) : p <= 1 ? (
      <>
        <b>the lowest</b> price
      </>
    ) : p >= 50 ? (
      <>
        higher than <b>{p}%</b> of hours
      </>
    ) : (
      <>
        lower than <b>{100 - p}%</b> of hours
      </>
    )
  return (
    <>
      <div className="it-verdict">
        {verdict[0]} {verdict[1]}
      </div>
      <table className="it-kv">
        <tbody>
          <tr>
            <td>Now</td>
            <td>{now}</td>
          </tr>
          <tr>
            <td>vs median</td>
            <td>
              <Dev vs={vs} cls="big" />{' '}
              <span className="small muted">
                median <Money c={st.med} />
              </span>
            </td>
          </tr>
          <tr>
            <td>Range</td>
            <td>
              <RangeBar st={st} vs={vs} />
              <div className="small muted">
                usual <Money c={st.p10} /> – <Money c={st.p90} /> (P10–P90)
              </div>
            </td>
          </tr>
          <tr>
            <td>Percentile</td>
            <td>
              {pctWords} <span className="small muted">· last {SUGGEST_DAYS} days</span>
            </td>
          </tr>
        </tbody>
      </table>
    </>
  )
}

const coinTxt = (v: number) =>
  v >= 10000
    ? `${(v / 10000).toFixed(v >= 1e6 ? 0 : 1)}g`
    : v >= 100
      ? `${(v / 100).toFixed(v >= 1000 ? 0 : 1)}s`
      : `${Math.round(v)}c`

/** Small 14-day lowest-listing chart with the usual band and an optional "you pay" line. */
export function ItemPriceChart({
  series,
  st,
  name,
  avg,
}: {
  series: SeriesPoint[]
  st: PriceStats | null
  name: string
  avg: number | null
}) {
  const W = 300
  const H = 124
  const L = 38
  const R = 50
  const T = 8
  const B = 18
  const t0 = series[0].t
  const last = series[series.length - 1]
  const t1 = last.t
  const ps = series.map((p) => p.p).concat(avg ?? [], st ? [st.p10, st.p90] : [])
  const lo0 = Math.min(...ps)
  const hi0 = Math.max(...ps)
  const pad = Math.max(1, (hi0 - lo0) * 0.08)
  const lo = Math.max(0, lo0 - pad)
  const hi = hi0 + pad
  const x = (t: number) => L + ((t - t0) / Math.max(1, t1 - t0)) * (W - L - R)
  const y = (v: number) => T + (1 - (v - lo) / Math.max(1, hi - lo)) * (H - T - B)
  const path = series.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.p).toFixed(1)}`).join('')
  const days: number[] = []
  for (let d = new Date(t0); d.getTime() <= t1; d.setDate(d.getDate() + 1)) {
    const m = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
    if (m >= t0 && (!days.length || m - days[days.length - 1] >= (t1 - t0 > 6 * 24 * HOUR ? 4 : 1) * 24 * HOUR))
      days.push(m)
  }
  const lab: { v: number; txt: string; ty: number }[] = []
  if (st) lab.push({ v: st.med, txt: 'median', ty: 0 })
  if (avg != null) lab.push({ v: avg, txt: 'you pay', ty: 0 })
  lab
    .sort((a, z) => y(a.v) - y(z.v))
    .forEach((l, i, arr) => {
      l.ty = y(l.v) + 4
      if (i && l.ty - arr[i - 1].ty < 11) l.ty = arr[i - 1].ty + 11 // right-edge labels never overlap
    })
  return (
    <div className="viz fv-chart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${name}: lowest listing over ${Math.round((t1 - t0) / (24 * HOUR))} days, now ${coinTxt(last.p)}${st ? `, median ${coinTxt(st.med)}` : ''}`}
      >
        {[lo + (hi - lo) * 0.15, hi - (hi - lo) * 0.15].map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="grid" />
            <text x={L - 4} y={y(v) + 4} textAnchor="end" className="axis">
              {coinTxt(v)}
            </text>
          </g>
        ))}
        {days.map((d) => (
          <text key={d} x={x(d)} y={H - 5} textAnchor="middle" className="axis">
            {new Date(d).toLocaleDateString([], { day: 'numeric', month: 'short' })}
          </text>
        ))}
        {st ? (
          <>
            <rect x={L} y={y(st.p90)} width={W - L - R} height={Math.max(1, y(st.p10) - y(st.p90))} className="band" />
            <line x1={L} x2={W - R} y1={y(st.med)} y2={y(st.med)} className="median" />
          </>
        ) : null}
        {avg != null ? <line x1={L} x2={W - R} y1={y(avg)} y2={y(avg)} className="fv-pay" /> : null}
        <path d={path} className="line" />
        <circle cx={x(last.t)} cy={y(last.p)} r={4} className="now" />
        {lab.map((l) => (
          <text key={l.txt} x={W - R + 4} y={l.ty} className="axis">
            {l.txt}
          </text>
        ))}
      </svg>
    </div>
  )
}

function AlertText({ a }: { a: PriceAlert }) {
  if (a.kind === 'nodata' || !a.st) return <span className="small muted">no history yet</span>
  const pct = (
    <>
      <Dev vs={a.st.now / a.st.med - 1} /> vs median
    </>
  )
  if (a.kind === 'anomaly')
    return (
      <>
        <span className="tag warn">unusual listing</span> <span className="small">{pct}</span>
      </>
    )
  if (a.kind === 'bargain')
    return (
      <>
        <span className="tag good">bargain – buy now</span> <span className="small">{pct}</span>
      </>
    )
  if (a.kind === 'spike')
    return (
      <>
        <span className="tag warn">spike – wait</span> <span className="small">{pct}</span>
      </>
    )
  return (
    <span className="small">
      <span className="muted">normal</span> {pct}
    </span>
  )
}

/** Price alert cell with a hover card: 7-day chart (last-3-day band, cheap hours shaded), hour-of-day strip, advice. */
export function AlertCell({ cat, id, a }: { cat: ItemsLike; id: number; a: PriceAlert }) {
  const series = recentSeries(priceSeries(store.rawHist.get(id)?.hourly), PATTERN_DAYS)
  if (series.length < 2) return <AlertText a={a} />
  return (
    <More wide detail={<AlertDetail cat={cat} id={id} a={a} series={series} />}>
      <span className="alert-hover">
        <AlertText a={a} /> <span className="small muted">📈</span>
      </span>
    </More>
  )
}

function AlertDetail({ cat, id, a, series }: { cat: ItemsLike; id: number; a: PriceAlert; series: SeriesPoint[] }) {
  const st = a.st
  const prof = hourProfile(series)
  const best = prof.best
  const W = 440
  const H = 160
  const L = 40
  const R = 8
  const T = 10
  const B = 20
  const t0 = series[0].t
  const t1 = series[series.length - 1].t
  const cut = Date.now() - SUGGEST_DAYS * 24 * HOUR
  const ps = series.map((p) => p.p)
  const lo = Math.min(...ps, st?.p10 ?? Infinity) * 0.96
  const hi = Math.max(...ps, st?.p90 ?? 0) * 1.04
  const x = (t: number) => L + ((t - t0) / Math.max(1, t1 - t0)) * (W - L - R)
  const y = (v: number) => T + (1 - (v - lo) / Math.max(1, hi - lo)) * (H - T - B)
  const path = series.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.p).toFixed(1)}`).join('')
  const stripes: { a0: number; a1: number }[] = []
  if (best) {
    for (let d = new Date(t0); d.getTime() <= t1 + 24 * HOUR; d.setDate(d.getDate() + 1)) {
      const s0 = new Date(d.getFullYear(), d.getMonth(), d.getDate(), best.from).getTime()
      const a0 = Math.max(s0, t0)
      const a1 = Math.min(s0 + 3 * HOUR, t1)
      if (a1 > a0) stripes.push({ a0, a1 })
    }
  }
  const days: number[] = []
  for (let d = new Date(t0); d.getTime() <= t1; d.setDate(d.getDate() + 1)) {
    const m = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
    if (m > t0) days.push(m)
  }
  const cx = Math.max(x(cut), L)
  const last = series[series.length - 1]
  const ticks = [lo + (hi - lo) * 0.15, (lo + hi) / 2, hi - (hi - lo) * 0.15]
  const hNow = new Date().getHours()
  const inWin = best && (hNow - best.from + 24) % 24 < 3
  const startsIn = best ? (best.from - hNow + 24) % 24 : null
  const win = best ? (
    <>
      <b>
        {hh(best.from)}–{hh(best.to)}
      </b>{' '}
      (your time)
    </>
  ) : null
  const pctCheaper = best ? Math.round((1 - best.avg) * 100) : 0
  const when = !best ? (
    'Not enough complete days for an hour-of-day pattern yet.'
  ) : !prof.reliable ? (
    <>
      No reliable cheap hours – the cheapest window {win} is only {pctCheaper}% below the daily median
      {prof.days < 4 ? ` (only ${prof.days} complete days)` : ''}, so buy whenever it suits you.
    </>
  ) : inWin ? (
    <>
      You're in the cheap window now: {win}, typically <b>{pctCheaper}% cheaper</b> than the day's median (cheaper on{' '}
      {Math.round(best.share * 100)}% of {best.days} days).
    </>
  ) : (
    <>
      Best hours to buy: {win}, typically <b>{pctCheaper}% cheaper</b> than the day's median (on{' '}
      {Math.round(best.share * 100)}% of {best.days} days) – next window in {startsIn} h.
    </>
  )
  const head = {
    bargain: (
      <>
        <span className="tag good">Bargain</span> <b>Buy now</b> – it's already cheaper than 90% of the last{' '}
        {SUGGEST_DAYS} days; don't wait for the cheap hours.
      </>
    ),
    spike: (
      <>
        <span className="tag warn">Spike</span> <b>Wait</b> – dearer than 90% of the last {SUGGEST_DAYS} days; it
        usually falls back.
      </>
    ),
    normal: (
      <>
        <span className="tag">Normal</span> Usual price level.
      </>
    ),
    anomaly: (
      <>
        <span className="tag warn">Unusual listing</span> One odd listing – skip it if you can and buy from the next
        ones.
      </>
    ),
    nodata: (
      <>
        <span className="tag">No recent data</span> No price history in the last {SUGGEST_DAYS} days.
      </>
    ),
  }[a.kind]
  return (
    <>
      <div className="ac-title">
        <WIcon icon={store.infos.get(id)?.icon} />
        <b>{itemName(cat, id)}</b>
        {st ? (
          <>
            {' '}
            <span className="small muted">
              now <Money c={st.now} /> · median <Money c={st.med} /> ·
            </span>{' '}
            <Dev vs={st.now / st.med - 1} />
          </>
        ) : null}
      </div>
      <div className="ac-head">{head}</div>
      {a.kind === 'bargain' ? null : <div className="ac-when">{when}</div>}
      <svg
        className="ac-chart"
        viewBox={`0 0 ${W} ${H}`}
        width={W}
        height={H}
        role="img"
        aria-label={`Price of ${itemName(cat, id)} over the last ${PATTERN_DAYS} days`}
      >
        {stripes.map((s, i) => (
          <rect
            key={i}
            x={x(s.a0).toFixed(1)}
            y={T}
            width={Math.max(1, x(s.a1) - x(s.a0)).toFixed(1)}
            height={H - T - B}
            className={`ac-cheap${prof.reliable ? '' : ' weak'}`}
          />
        ))}
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="ac-grid" />
            <text x={L - 4} y={y(v) + 3} textAnchor="end" className="ac-axis">
              {shortPrice(v)}
            </text>
          </g>
        ))}
        {days.map((d) => (
          <g key={d}>
            <line x1={x(d)} x2={x(d)} y1={T} y2={H - B} className="ac-day" />
            <text x={x(d) + 2} y={H - 7} className="ac-axis">
              {new Date(d).toLocaleDateString([], { weekday: 'short', day: 'numeric' })}
            </text>
          </g>
        ))}
        {st ? (
          <>
            <rect
              x={cx}
              y={y(st.p90)}
              width={Math.max(1, W - R - cx)}
              height={Math.max(1, y(st.p10) - y(st.p90))}
              className="ac-band"
            />
            <line x1={cx} x2={W - R} y1={y(st.med)} y2={y(st.med)} className="ac-med" />
          </>
        ) : null}
        {cut > t0 ? (
          <>
            <line x1={cx} x2={cx} y1={T} y2={H - B} className="ac-cut" />
            <text x={cx + 3} y={T + 9} className="ac-axis">
              last {SUGGEST_DAYS} days
            </text>
          </>
        ) : null}
        <path d={path} className="ac-line" />
        <circle cx={x(last.t)} cy={y(last.p)} r={4} className={`ac-now ${st ? devDir(st.now / st.med - 1) : 'flat'}`} />
      </svg>
      <div className="ac-legend">
        <span>
          <i className="lg-band" />
          usual range (last {SUGGEST_DAYS} days)
        </span>
        <span>
          <i className="lg-med" />
          median
        </span>
        {best ? (
          <span>
            <i className={`lg-cheap${prof.reliable ? '' : ' weak'}`} />
            best hours{prof.reliable ? '' : ' (weak pattern)'}
          </span>
        ) : null}
      </div>
      {prof.days ? (
        <>
          <div className="ac-k">
            Typical price by hour of day{' '}
            <span className="small muted">
              (last {PATTERN_DAYS} days, {prof.days} complete)
            </span>
          </div>
          <div className="ac-hours">
            {prof.avg.map((r, h) => {
              const inBest = best && (h - best.from + 24) % 24 < 3
              const col =
                r == null
                  ? 'transparent'
                  : r < 1
                    ? `rgba(95,208,104,${Math.min(0.9, 0.15 + (1 - r) * 8)})`
                    : `rgba(255,107,107,${Math.min(0.9, 0.15 + (r - 1) * 8)})`
              return (
                <i
                  key={h}
                  style={{ background: col }}
                  className={inBest ? 'best' : ''}
                  aria-label={`${hh(h)}: ${r == null ? 'no data' : `${r < 1 ? '−' : '+'}${Math.abs(Math.round((r - 1) * 100))}% vs day median`}`}
                />
              )
            })}
          </div>
          <div className="ac-hlabels">
            {[0, 6, 12, 18].map((h) => (
              <span key={h} style={{ left: `${(h / 24) * 100}%` }}>
                {hh(h)}
              </span>
            ))}
          </div>
        </>
      ) : null}
    </>
  )
}
