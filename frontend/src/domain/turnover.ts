// Turnover (sell-through) model: sales per day separated from expirations, and the share of our units that sell.
import type { HourlyPoint } from '../api/types'
import { cutOf } from './houses'
import {
  COMPETE_LISTED_SHARE,
  DEFAULT_EXPIRY_ALPHA,
  DEFAULT_SALE_RATE,
  EXPIRY_LAGS_H,
  FLOOD_SPAN,
  MAX_POST_PER_ITEM,
  MIN_POST_EVENTS,
  NEAR_FLOOR,
  TRACK_HIGH_HOURS,
  TRACK_MIN_HOURS,
} from './constants'
import { bulk, usualPrice, type SellValue } from './pricing'
import { store } from './store'

/** Non-negative least squares by coordinate descent. */
export function nnlsCD(X: number[][], y: number[], sweeps = 300): number[] {
  const k = X[0].length
  const G = Array.from({ length: k }, () => new Array<number>(k).fill(0))
  const c = new Array<number>(k).fill(0)
  for (let i = 0; i < X.length; i += 1) {
    const r = X[i]
    for (let a = 0; a < k; a += 1) {
      c[a] += r[a] * y[i]
      for (let b = 0; b < k; b += 1) G[a][b] += r[a] * r[b]
    }
  }
  const beta = new Array<number>(k).fill(0)
  for (let it = 0; it < sweeps; it += 1) {
    let delta = 0
    for (let j = 0; j < k; j += 1) {
      if (G[j][j] <= 0) continue
      let gb = 0
      for (let b = 0; b < k; b += 1) gb += G[j][b] * beta[b]
      const nv = Math.max(0, beta[j] + (c[j] - gb) / G[j][j])
      delta = Math.max(delta, Math.abs(nv - beta[j]))
      beta[j] = nv
    }
    if (delta < 1e-9) break
  }
  return beta
}

export interface Turnover {
  D: number
  noData: boolean
  days: number
  presence?: number
  avgListed?: number
  drops?: number
  expired?: number
  salesShare?: number
  alphas?: Record<number, number>
  events?: number
  hours?: number
  confidence?: 'low' | 'medium' | 'high'
  lowData?: boolean
}

/**
 * Estimated sales per day. An unsold auction disappears exactly one duration (2/8/24 h) after it was posted, so
 * hourly drops are regressed on postings 2/8/24 h earlier: drop[t] ≈ c + Σ α_d · rise[t−d] (NNLS, α_d ≤ 1);
 * expired = Σ α_d · rise[t−d]; sales = drops − expired.
 */
export function turnoverStats(hourly: HourlyPoint[] | null | undefined): Turnover {
  const pts = (hourly ?? [])
    .map((h) => ({ t: Date.parse(h.snapshot), q: h.quantity ?? 0 }))
    .filter((h) => !isNaN(h.t))
    .sort((a, b) => a.t - b.t)
  if (pts.length < 2 || !pts.some((p) => p.q > 0)) return { D: 0, noData: true, days: 0, presence: 0 }
  const t0 = pts[0].t
  const H = Math.round((pts[pts.length - 1].t - t0) / 3600e3)
  const q: (number | null)[] = new Array(H + 1).fill(null)
  for (const p of pts) q[Math.round((p.t - t0) / 3600e3)] = p.q
  const rise: (number | null)[] = new Array(H + 1).fill(null)
  const drop: (number | null)[] = new Array(H + 1).fill(null)
  for (let i = 1; i <= H; i += 1) {
    const a = q[i - 1]
    const b = q[i]
    if (b == null || a == null) continue
    rise[i] = Math.max(0, b - a)
    drop[i] = Math.max(0, a - b)
  }
  const maxLag = Math.max(...EXPIRY_LAGS_H)
  const X: number[][] = []
  const y: number[] = []
  for (let t = maxLag + 1; t <= H; t += 1) {
    const d = drop[t]
    if (d == null || EXPIRY_LAGS_H.some((l) => rise[t - l] == null)) continue
    X.push([1, ...EXPIRY_LAGS_H.map((l) => rise[t - l] as number)])
    y.push(d)
  }
  const presence = pts.filter((p) => p.q > 0).length / pts.length
  const avgListed = pts.reduce((s, p) => s + p.q, 0) / pts.length
  const hours = y.length
  if (hours < 24) return { D: 0, noData: true, days: 0, presence, avgListed }
  const events = rise.filter((v) => v != null && v > 0).length
  const lowData = events < MIN_POST_EVENTS || hours < 72
  const alphas = lowData
    ? EXPIRY_LAGS_H.map((l) => DEFAULT_EXPIRY_ALPHA[l])
    : nnlsCD(X, y)
        .slice(1)
        .map((a) => Math.min(1, a))
  const totalDrop = y.reduce((s, v) => s + v, 0)
  let expired = 0
  for (const r of X) for (let j = 0; j < alphas.length; j += 1) expired += alphas[j] * r[j + 1]
  expired = Math.min(expired, totalDrop)
  const perDay = (v: number) => (v / hours) * 24
  const D = perDay(totalDrop - expired)
  const days = hours / 24
  const confidence = lowData ? 'low' : events >= 50 && days >= 7 ? 'high' : 'medium'
  return {
    D,
    drops: perDay(totalDrop),
    expired: perDay(expired),
    salesShare: totalDrop > 0 ? (totalDrop - expired) / totalDrop : 0,
    alphas: Object.fromEntries(EXPIRY_LAGS_H.map((l, j) => [l, alphas[j]])),
    events,
    hours,
    days: Math.round(days * 10) / 10,
    confidence,
    lowData,
    presence,
    avgListed,
    noData: false,
  }
}

/** Expected share of our n units that sell within windowH hours at the lowest price: E[min(Poisson(λ), n)]. */
export function sellThroughFromRate(D: number, n: number, windowH: number) {
  const lambda = (Math.max(0, D) * windowH) / 24
  if (n <= 0) return { pct: 0, sold: 0, pAny: 0, lambda }
  let p = Math.exp(-lambda)
  let cdf = 0
  let partial = 0 // sum_{k<n} k*pmf
  for (let k = 0; k < n; k += 1) {
    partial += k * p
    cdf += p
    p *= lambda / (k + 1)
    if (p < 1e-15 && k > lambda) {
      cdf = Math.min(1, cdf)
      break
    }
  }
  const sold = Math.min(n, partial + n * Math.max(0, 1 - cdf))
  return { pct: sold / n, sold, pAny: 1 - Math.exp(-lambda), lambda }
}

/** Share of listings that actually sell (tracker: sold vs expired), else a cautious default. */
export function saleRateOf(id: number): { r: number; src: 'tracked' | 'assumed' } {
  const tr = store.tracked.get(id)
  if (
    tr &&
    tr.soldPerDay != null &&
    tr.observedHours >= TRACK_MIN_HOURS &&
    (tr.sold ?? 0) + (tr.expired ?? 0) + (tr.ambiguous ?? 0) >= 10
  ) {
    const sd = tr.soldPerDay
    const ed = Math.max(0, tr.expiredPerDay ?? 0)
    if (sd + ed > 0) return { r: Math.min(0.95, sd / (sd + ed)), src: 'tracked' }
  }
  return { r: DEFAULT_SALE_RATE, src: 'assumed' }
}

export function competitorsOf(id: number, avgListed: number | null | undefined): { c: number; src: 'book' | 'listed' } {
  const book = store.books.get(id)
  if (book?.auctions?.length) {
    const fl = Math.min(...book.auctions.map((a) => a.price))
    return {
      c: book.auctions.filter((a) => a.price <= fl * NEAR_FLOOR).reduce((t, a) => t + (a.quantity ?? 1), 0),
      src: 'book',
    }
  }
  return { c: COMPETE_LISTED_SHARE * (avgListed ?? bulk(id)?.qty ?? 0), src: 'listed' }
}

export interface Outcome {
  pct: number
  sold: number
  pAny: number
  lambda: number
  share: number
  competitors: number
  compSrc: 'book' | 'listed'
  saleRate: number
  rateSrc: 'tracked' | 'assumed'
  rw: number
  flood: number
  postable: number
  ourPerDay: number
}

/** n units, market-wide D sales/day, sell window in hours: you don't get every buyer, most listings don't sell. */
export function sellOutcome(
  id: number,
  D: number,
  n: number,
  windowH: number,
  avgListed: number | null | undefined,
): Outcome {
  const cycles = Math.max(1, windowH / 24)
  const { r, src: rateSrc } = saleRateOf(id)
  const rw = 1 - (1 - r) ** cycles // a listing (re)posted for the whole window sells at least once
  const posted = Math.min(n, MAX_POST_PER_ITEM)
  const { c, src: compSrc } = competitorsOf(id, avgListed)
  const share = posted > 0 ? posted / (posted + c) : 0 // buyers take the cheapest: split with what's near the floor
  const postable = Math.min(n, Math.round(MAX_POST_PER_ITEM * cycles))
  const buyers = sellThroughFromRate(Math.max(0, D) * share, postable, windowH)
  const sold = Math.min(buyers.sold, n * rw)
  const daily = Math.max(0, D) * share
  const flood = n <= 0 ? 0 : daily > 0 ? Math.min(1, Math.max(0, (n / (daily * cycles) - 1) / FLOOD_SPAN)) : 1
  const ourPerDay = Math.min(daily, MAX_POST_PER_ITEM * r) // units/day you can expect to move
  return {
    pct: n > 0 ? sold / n : 0,
    sold,
    pAny: Math.min(buyers.pAny, 1 - (1 - rw) ** Math.max(1, posted)),
    lambda: buyers.lambda,
    share,
    competitors: c,
    compSrc,
    saleRate: r,
    rateSrc,
    rw,
    flood,
    postable,
    ourPerDay,
  }
}

/** Realistic AH price per unit (after the cut): flooding drags it towards the usual low end. */
export function ahPriceFor(id: number, sv: SellValue, t: { flood?: number } | null | undefined): number {
  const f = t?.flood ?? 0
  if (!(f > 0)) return sv.ah
  const u = usualPrice(id)
  // usual low end (P25 of the item's history); with only a summary median, assume 20 % below the price
  const low = Math.max(sv.vendor, u?.src === 'history' ? Math.floor(u.p25 * (1 - cutOf())) : Math.floor(sv.ah * 0.8))
  return Math.min(sv.ah, Math.round((1 - f) * sv.ah + f * Math.min(low, sv.ah)))
}

export type SellThrough = Partial<Omit<Turnover, 'expired'>> &
  Partial<Outcome> & {
    pct: number
    sold: number
    pAny: number
    lambda: number
    D: number
    noData: boolean
    n: number
    windowH: number
    source?: 'tracked' | 'estimate'
    exact?: boolean
    expired?: number | null
    observedHours?: number
    seenSold?: number
    ambiguous?: number
    reposted?: number
    trackingNote?: string
  }

export function sellThrough(id: number, n: number, windowH: number): SellThrough {
  // 1) listing tracker (individual price levels followed over time) once it has enough observation
  const tr = store.tracked.get(id)
  if (tr && tr.soldPerDay != null && tr.observedHours >= TRACK_MIN_HOURS) {
    return {
      ...sellOutcome(id, tr.soldPerDay, n, windowH, tr.avgListed),
      source: 'tracked',
      exact: tr.source === 'blizzard',
      D: tr.soldPerDay,
      expired: tr.expiredPerDay,
      observedHours: tr.observedHours,
      seenSold: tr.sold,
      ambiguous: tr.ambiguous,
      reposted: tr.reposted,
      avgListed: tr.avgListed,
      confidence: tr.observedHours >= TRACK_HIGH_HOURS ? 'high' : 'medium',
      noData: false,
      n,
      windowH,
    }
  }
  // 2) statistical estimate from hourly totals (timing of drops vs postings)
  const h = store.history.get(id)
  const trackingNote = tr ? `tracking for ${Math.round(tr.observedHours)} h so far` : 'not tracked yet'
  if (!h || h.noData)
    return { pct: 0, sold: 0, pAny: 0, lambda: 0, D: 0, noData: true, days: h?.days ?? 0, trackingNote, n, windowH }
  return {
    ...h,
    ...sellOutcome(id, h.D, n, windowH, h.avgListed),
    source: 'estimate',
    trackingNote,
    noData: false,
    n,
    windowH,
  }
}
