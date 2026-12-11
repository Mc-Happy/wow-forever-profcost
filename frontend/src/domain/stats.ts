// Small statistics helpers over price series.
import { HOUR } from './constants'
import type { HourlyPoint } from '../api/types'

export interface SeriesPoint {
  t: number
  p: number
}

export const quantile = (sorted: number[], q: number): number =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))] : NaN
export const medianOf = (xs: number[]): number =>
  quantile(
    [...xs].sort((a, b) => a - b),
    0.5,
  )

/** At most this share of points may lie beyond a chart's scale on one side: more is a real move, not a spike. */
export const SPIKE_SHARE = 0.03

export interface ScaleRange {
  lo: number
  hi: number
  /** points above `hi` / below `lo` (drawn at the edge) */
  above: number
  below: number
}

/**
 * Value range for a chart axis that leaves out rare spikes (one mispriced listing at 50× the usual price would squash
 * the real line flat): the 10–90 % range widened by twice its width (at least 10 % of the median) on each side, as long
 * as no more than SPIKE_SHARE of the points fall beyond it on that side. `keep` values (the current price, the median
 * and percentile lines) are always on the scale.
 */
export function scaleRange(values: number[], keep: number[] = []): ScaleRange | null {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (!s.length) return null
  const min = s[0]
  const max = s[s.length - 1]
  if (s.length < 10) return { lo: min, hi: max, above: 0, below: 0 }
  const p10 = quantile(s, 0.1)
  const p90 = quantile(s, 0.9)
  const spread = Math.max(p90 - p10, Math.abs(quantile(s, 0.5)) * 0.1, 1)
  const must = keep.filter(Number.isFinite)
  let hi = Math.min(max, Math.max(p90 + 2 * spread, ...must))
  let lo = Math.max(min, Math.min(p10 - 2 * spread, ...must))
  let above = s.filter((v) => v > hi).length
  let below = s.filter((v) => v < lo).length
  if (above > s.length * SPIKE_SHARE) [hi, above] = [max, 0]
  if (below > s.length * SPIKE_SHARE) [lo, below] = [min, 0]
  return { lo, hi, above, below }
}

/** Buy-timing suggestions only look at the last few days - older prices say little about now. */
export const SUGGEST_DAYS = 3
export const PATTERN_DAYS = 7
export const recentSeries = (series: SeriesPoint[], days = SUGGEST_DAYS): SeriesPoint[] => {
  const cut = Date.now() - days * 24 * HOUR
  return series.filter((x) => x.t >= cut)
}

/**
 * Smoothed hourly price series of one item: hours with nothing listed are skipped (their price is stale), then a
 * 3-hour rolling median so one odd listing doesn't look like a market move.
 */
export function priceSeries(hourly: HourlyPoint[] | null | undefined): SeriesPoint[] {
  const raw = (hourly ?? [])
    .filter((h) => h.quantity > 0 && h.price > 0)
    .map((h) => ({ t: Math.round(Date.parse(h.snapshot) / HOUR) * HOUR, p: h.price }))
  return raw.map((x, i) => ({ t: x.t, p: medianOf(raw.slice(Math.max(0, i - 1), i + 2).map((y) => y.p)) }))
}

export interface PriceStats {
  now: number
  med: number
  p10: number
  p25: number
  p75: number
  p90: number
  min: number
  max: number
  cv: number
  /** share of hours at or below the current price */
  pct: number
  trend: number
  days: number
}

export function priceStats(series: SeriesPoint[]): PriceStats | null {
  if (series.length < 12) return null
  const ps = series.map((x) => x.p)
  const sorted = [...ps].sort((a, b) => a - b)
  const mean = ps.reduce((a, b) => a + b, 0) / ps.length
  const sd = Math.sqrt(ps.reduce((a, b) => a + (b - mean) ** 2, 0) / ps.length)
  const now = ps[ps.length - 1]
  const last = series[series.length - 1].t
  const recent = series.filter((x) => x.t > last - 3 * 24 * HOUR).map((x) => x.p)
  const med = quantile(sorted, 0.5)
  return {
    now,
    med,
    p10: quantile(sorted, 0.1),
    p25: quantile(sorted, 0.25),
    p75: quantile(sorted, 0.75),
    p90: quantile(sorted, 0.9),
    min: sorted[0],
    max: sorted[sorted.length - 1],
    cv: mean > 0 ? sd / mean : 0,
    pct: sorted.filter((v) => v <= now).length / sorted.length,
    trend: med > 0 ? medianOf(recent) / med - 1 : 0,
    days: (last - series[0].t) / (24 * HOUR),
  }
}

export interface HourWindow {
  from: number
  to: number
  avg: number
  share: number
  days: number
}

/** Per-hour profile (local time): average ratio of each hour to its day's median and the cheapest 3-hour window. */
export function hourProfile(series: SeriesPoint[]) {
  const byDay = new Map<string, { h: number; p: number }[]>()
  for (const x of series) {
    const d = new Date(x.t)
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
    if (!byDay.has(key)) byDay.set(key, [])
    byDay.get(key)!.push({ h: d.getHours(), p: x.p })
  }
  const ratios: number[][] = Array.from({ length: 24 }, () => [])
  for (const pts of byDay.values()) {
    if (pts.length < 18) continue // incomplete day
    const m = medianOf(pts.map((x) => x.p))
    if (m > 0) for (const x of pts) ratios[x.h].push(x.p / m)
  }
  const days = Math.max(0, ...ratios.map((r) => r.length))
  const avg = ratios.map((r) => (r.length ? r.reduce((a, b) => a + b, 0) / r.length : null))
  let best: HourWindow | null = null
  for (let h = 0; h < 24; h += 1) {
    const win = [0, 1, 2].map((k) => ratios[(h + k) % 24]).flat()
    if (!win.length) continue
    const a = win.reduce((x, y) => x + y, 0) / win.length
    const share = win.filter((r) => r < 1).length / win.length
    if (!best || a < best.avg) best = { from: h, to: (h + 3) % 24, avg: a, share, days }
  }
  const reliable = !!best && days >= 4 && 1 - best.avg >= 0.02 && best.share >= 0.6
  // the priciest 3-hour window (selling): share = days the window was above its day's median
  let dear: HourWindow | null = null
  for (let h = 0; h < 24; h += 1) {
    const win = [0, 1, 2].map((k) => ratios[(h + k) % 24]).flat()
    if (!win.length) continue
    const a = win.reduce((x, y) => x + y, 0) / win.length
    const share = win.filter((r) => r > 1).length / win.length
    if (!dear || a > dear.avg) dear = { from: h, to: (h + 3) % 24, avg: a, share, days }
  }
  const dearReliable = !!dear && days >= 4 && dear.avg - 1 >= 0.02 && dear.share >= 0.6
  return { avg, days, best, reliable, dear, dearReliable }
}

export function cheapHours(series: SeriesPoint[]): HourWindow | null {
  const p = hourProfile(series)
  return p.reliable ? p.best : null
}

/** The priciest 3-hour window of the day (when to post), only when the pattern is reliable. */
export function dearHours(series: SeriesPoint[]): HourWindow | null {
  const p = hourProfile(series)
  return p.dearReliable ? p.dear : null
}

/** Price risk ± is measured on the recent window only. */
export const RISK_DAYS = 3
/** Half the P10–P90 spread of the last RISK_DAYS days, relative to that window's median. */
export function recentRisk(series: SeriesPoint[] | null | undefined): number {
  if (!series?.length) return 0
  const last = series[series.length - 1].t
  const ps = series
    .filter((x) => x.t > last - RISK_DAYS * 24 * HOUR)
    .map((x) => x.p)
    .sort((a, b) => a - b)
  if (ps.length < 12) return 0
  const med = quantile(ps, 0.5)
  return med > 0 ? (quantile(ps, 0.9) - quantile(ps, 0.1)) / 2 / med : 0
}
