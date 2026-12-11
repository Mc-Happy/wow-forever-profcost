// Merchant favor planner (WoW Forever Waylaid Crates): buy an empty crate, fill it with ONE of its bundles, turn it in
// for Merchant's Favor + silver. Crate / fill ids verified against Wowhead tooltips (dataEnv=16).
// Decisions (keep): only real listings at real prices - no overpriced-tail substitution or median fallback (with them,
// Expert Parts crates listed at 55s+ were priced at the ~26s median with unlimited supply); shortfall is reported.
import favorData from './favor-data.json'
import { priceAnomaly, type Anomaly } from './pricing'
import { store } from './store'

/** Fill item names (the crate tables live in favor-data.json, shared with the backend's static build). */
export const FAVOR_ITEMS: Record<number, string> = Object.fromEntries(
  Object.entries(favorData.items).map(([k, v]) => [Number(k), v]),
)

export type FavorTier = 'Apprentice' | 'Journeyman' | 'Expert' | 'Artisan'
export interface Crate {
  id: number
  name: string
  short: string
  tier: FavorTier
  quality: 1 | 2
  reqLevel: number
  /** fill bundles - pick one: [itemId, qty] */
  options: [number, number][]
}

const CRATE_ROWS = favorData.crates as [number, string, FavorTier, 1 | 2, number, [number, number][]][]
export const FAVOR_CRATES: Crate[] = CRATE_ROWS.map(([id, name, tier, quality, reqLevel, options]) => ({
  id,
  name: `Waylaid Crate: ${name}`,
  short: name,
  tier,
  quality,
  reqLevel,
  options,
}))
export const FAVOR_TIERS: FavorTier[] = ['Apprentice', 'Journeyman', 'Expert', 'Artisan']
/** [white, green] favor per turn-in */
export const FAVOR_DEFAULTS: Record<FavorTier, [number, number]> = {
  Apprentice: [5, 10],
  Journeyman: [10, 20],
  Expert: [15, 30],
  Artisan: [20, 40],
}
export const FAVOR_REPORTED = new Set<FavorTier>(['Expert', 'Artisan']) // not confirmed in-game yet
export const FAVOR_SILVER = 50 // copper back per base favor point (reported: 5 favor -> 2.5 s)
export const PERF_BONUS_PER_RANK = 0.05 // Performance Bonus legacy perk: +5% chance per rank (3/3 = 15%) of double favor
/** Pseudo catalog for item names / qualities of crates and fills. */
export const FAVOR_CAT = {
  items: Object.fromEntries([
    ...Object.entries(FAVOR_ITEMS).map(([id, name]) => [id, { name }]),
    ...FAVOR_CRATES.map((c) => [c.id, { name: c.name, quality: c.quality }]),
  ]) as Record<string, { name: string; quality?: number }>,
}
export const favorIds = (): number[] => [
  ...new Set(FAVOR_CRATES.flatMap((c) => [c.id, ...c.options.map(([id]) => id)])),
]

export type FavorValues = Record<FavorTier, [number, number]>
export interface FavorOpts {
  target: number
  bonus: number
  locked: boolean
}

/** Stored per-tier values (editable in the UI) over the defaults. */
export function favorValues(stored: unknown = {}): FavorValues {
  const o = (stored ?? {}) as Partial<Record<FavorTier, unknown[]>>
  const v = {} as FavorValues
  for (const t of FAVOR_TIERS)
    v[t] = [0, 1].map((i) => {
      const x = Number(o[t]?.[i])
      return isFinite(x) && x > 0 ? x : FAVOR_DEFAULTS[t][i]
    }) as [number, number]
  return v
}

export function favorOpts(stored: unknown = {}): FavorOpts {
  const o = (stored ?? {}) as { target?: unknown; bonus?: unknown; locked?: unknown }
  const rank = Number(o.bonus)
  return {
    target: Math.max(1, Math.round(Number(o.target) || 1000)),
    bonus: isFinite(rank) && o.bonus != null ? Math.max(0, Math.min(3, Math.round(rank))) : 3,
    locked: !!o.locked,
  }
}

export interface FavorOf {
  base: number
  eff: number
  silver: number
}

/** Expected favor of one turn-in (base value × Performance Bonus) and the silver that comes back (on the base value). */
export function favorOf(c: Crate, vals: FavorValues, bonus: number): FavorOf {
  const base = vals[c.tier][c.quality === 2 ? 1 : 0]
  return { base, eff: base * (1 + PERF_BONUS_PER_RANK * bonus), silver: base * FAVOR_SILVER }
}

export interface Curve {
  id: number
  lv: { p: number; q: number }[]
  cum: number[]
  cc: number[]
  depth: number
  anomaly: Anomaly | null
}

/**
 * Order book as a price curve: F(n) = cost of the n cheapest units actually listed now. Nothing is priced past the
 * listed supply and overpriced listings keep their real price: a crate type simply runs out when its listings do.
 */
export function favorCurve(id: number): Curve {
  const book = store.books.get(id)
  const lv = [...(book?.auctions ?? [])]
    .filter((a) => a.price > 0)
    .sort((x, z) => x.price - z.price)
    .map((a) => ({ p: a.price, q: a.quantity ?? 1 }))
  const cum = [0]
  const cc = [0]
  for (const l of lv) {
    cum.push((cum.at(-1) as number) + l.q)
    cc.push((cc.at(-1) as number) + l.q * l.p)
  }
  return { id, lv, cum, cc, depth: cum.at(-1) as number, anomaly: priceAnomaly(id) }
}

export function curveCost(cv: Curve, n: number): number {
  if (n <= 0) return 0
  if (n > cv.depth) return NaN // not listed
  let lo = 0
  let hi = cv.lv.length - 1 // last level whose start (cum) is < n
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1
    if (cv.cum[m] < n) lo = m
    else hi = m - 1
  }
  return cv.cc[lo] + (n - cv.cum[lo]) * cv.lv[lo].p
}

/** Next qty units after `off` already taken: cost, dearest listing touched, noPrice when not enough is listed. */
export function curveNext(cv: Curve, off: number, qty: number): { cost: number; maxUnit: number; noPrice: boolean } {
  const cost = curveCost(cv, off + qty) - curveCost(cv, off)
  if (!isFinite(cost)) return { cost: Infinity, noPrice: true, maxUnit: 0 }
  const end = off + qty
  let i = cv.lv.length - 1
  while (i > 0 && cv.cum[i] >= end) i -= 1
  return { cost, maxUnit: cv.lv[i].p, noPrice: false }
}

export interface FillOption {
  id: number
  q: number
  cost: number
  maxUnit: number
  noPrice: boolean
}
export interface FavorStep {
  c: Crate
  crate: { cost: number; maxUnit: number; noPrice: boolean }
  fill: FillOption
  opts: FillOption[]
  net: number
  per: number
  f: FavorOf
}

/** One more crate of type c, given what the plan already took (taken: id -> units): crate + cheapest fill option. */
export function favorStep(
  c: Crate,
  curves: Map<number, Curve>,
  taken: Map<number, number>,
  f: FavorOf,
): FavorStep | null {
  const crate = curveNext(curves.get(c.id) as Curve, taken.get(c.id) ?? 0, 1)
  if (crate.noPrice) return null
  const opts = c.options
    .map(([id, q]) => ({ id, q, ...curveNext(curves.get(id) as Curve, taken.get(id) ?? 0, q) }))
    .filter((o) => !o.noPrice)
    .sort((a, z) => a.cost - z.cost)
  if (!opts.length) return null
  const fill = opts[0]
  const net = crate.cost + fill.cost - f.silver
  return { c, crate, fill, opts, net, per: net / f.eff, f }
}

export const favorCurves = (ids: number[] = favorIds()): Map<number, Curve> =>
  new Map(ids.map((id) => [id, favorCurve(id)]))
export const favorEligible = (c: Crate, level: number, locked: boolean): boolean => locked || c.reqLevel <= level

export interface RankRow {
  c: Crate
  f: FavorOf
  s: FavorStep | null
  depth: number
  ok: boolean
  locked: boolean
}

/** First crate of each type at current prices + how many can be done before cost per favor is 10% worse. */
export function favorRanking(
  { level, bonus, locked }: { level: number; bonus: number; locked: boolean },
  vals: FavorValues = favorValues(),
  curves: Map<number, Curve> = favorCurves(),
): RankRow[] {
  return FAVOR_CRATES.map((c) => {
    const f = favorOf(c, vals, bonus)
    const s = favorStep(c, curves, new Map(), f)
    let depth = 0
    if (s) {
      const taken = new Map<number, number>()
      for (; depth < 500; depth++) {
        const n = favorStep(c, curves, taken, f)
        if (!n || n.per > s.per * 1.1 + 1e-9) break
        taken.set(c.id, (taken.get(c.id) ?? 0) + 1)
        taken.set(n.fill.id, (taken.get(n.fill.id) ?? 0) + n.fill.q)
      }
    }
    return { c, f, s, depth, ok: favorEligible(c, level, locked), locked: c.reqLevel > level }
  }).sort((a, z) => Number(z.ok) - Number(a.ok) || (a.s?.per ?? Infinity) - (z.s?.per ?? Infinity))
}

export interface FavorPlan {
  target: number
  favor: number
  spend: number
  silver: number
  net: number
  per: number | null
  turnIns: number
  short: number
  crates: { c: Crate; n: number; favor: number; fills: Map<number, number> }[]
  items: { id: number; n: number; cost: number; max: number }[]
}

/** Target plan: greedy, always the next crate with the lowest cost per favor (books deplete as the plan "buys"). */
export function favorPlan(
  target: number,
  { level, bonus, locked }: { level: number; bonus: number; locked: boolean },
  vals: FavorValues = favorValues(),
  curves: Map<number, Curve> = favorCurves(),
): FavorPlan {
  const taken = new Map<number, number>()
  const crates = new Map<number, FavorPlan['crates'][number]>()
  const items = new Map<number, FavorPlan['items'][number]>()
  const pool = FAVOR_CRATES.filter((c) => favorEligible(c, level, locked)).map((c) => ({
    c,
    f: favorOf(c, vals, bonus),
  }))
  let favor = 0
  let spend = 0
  let silver = 0
  let turnIns = 0
  const buy = (id: number, q: number, cost: number, maxUnit: number) => {
    const o = items.get(id) ?? { id, n: 0, cost: 0, max: 0 }
    o.n += q
    o.cost += cost
    o.max = Math.max(o.max, maxUnit)
    items.set(id, o)
    taken.set(id, (taken.get(id) ?? 0) + q)
  }
  while (favor < target - 1e-9 && turnIns < 20000) {
    let best: FavorStep | null = null
    for (const { c, f } of pool) {
      const s = favorStep(c, curves, taken, f)
      if (s && (!best || s.per < best.per)) best = s
    }
    if (!best) break
    buy(best.c.id, 1, best.crate.cost, best.crate.maxUnit)
    buy(best.fill.id, best.fill.q, best.fill.cost, best.fill.maxUnit)
    const k = crates.get(best.c.id) ?? { c: best.c, n: 0, favor: 0, fills: new Map<number, number>() }
    k.n += 1
    k.favor += best.f.eff
    k.fills.set(best.fill.id, (k.fills.get(best.fill.id) ?? 0) + 1)
    crates.set(best.c.id, k)
    favor += best.f.eff
    spend += best.crate.cost + best.fill.cost
    silver += best.f.silver
    turnIns += 1
  }
  const net = spend - silver
  return {
    target,
    favor,
    spend,
    silver,
    net,
    per: favor ? net / favor : null,
    turnIns,
    short: Math.max(0, target - favor),
    crates: [...crates.values()].sort((a, z) => z.n - a.n),
    items: [...items.values()],
  }
}
