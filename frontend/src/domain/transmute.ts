// Transmute profit: every Alchemy transmute priced from the live order books. Inputs are bought (order book walked
// for the batch) or valued at what your own mats would sell for; outputs at the AH value after the cut (capped at the
// usual P75, vendor floor) with a sell-through estimate for the batch. Plus the elemental ring's best conversions,
// the Philosopher's Stone, a merged shopping list, smelting bars from ore (miner), the profit history, the most
// profitable batch size and a suggested post price.
import type { Catalog, Copper, Recipe } from '../api/types'
import { cutOf } from './houses'
import type { AucRow } from './auctionator'
import { HOUR } from './constants'
import { itemName } from './names'
import { avgYield, bulk, sellValue, vendorPrice, walkBook, type SellValue, type UnitCostFn, type Walk } from './pricing'
import { oreRatio, smeltOf } from './smelting'
import { priceSeries, priceStats, type PriceStats, type SeriesPoint } from './stats'
import { store } from './store'
import { ahPriceFor, sellThrough, type SellThrough } from './turnover'

export const STONE_TOOL = 'c12' // Philosopher's Stone tool category in the Wowhead catalog
export const DEFAULT_SELL_WINDOW_H = 48

export type InputMode = 'buy' | 'own'
export interface TransmuteOpts {
  mode: InputMode
  /** hours you give the batch to sell (sell-through estimate) */
  windowH: number
  haveStone: boolean
  /** you (or an alt) can smelt: bars may come from AH ore */
  smelt: boolean
}
export const DEFAULT_TRANSMUTE_OPTS: TransmuteOpts = {
  mode: 'buy',
  windowH: DEFAULT_SELL_WINDOW_H,
  haveStone: true,
  smelt: false,
}
/** the options the profit maths reads */
export type ProfitOpts = Pick<TransmuteOpts, 'mode' | 'windowH'> & { smelt?: boolean }

export interface TEntry {
  r: Recipe
  out: number
  yld: number
  /** cooldown in seconds (0 = none) */
  cdSec: number
  needsStone: boolean
}

const isTransmute = (r: Recipe) =>
  !!r.creates?.[0] && (/^Transmute\b/i.test(r.name) || (r.tools.includes(STONE_TOOL) && r.cooldown > 0))

/** All transmutes in the (Alchemy) catalog, by learn skill then name. */
export function transmuteList(cat: Pick<Catalog, 'recipes'>): TEntry[] {
  return cat.recipes
    .filter(isTransmute)
    .map((r) => ({
      r,
      out: (r.creates as [number])[0],
      yld: avgYield(r),
      cdSec: Math.max(0, r.cooldown || 0),
      needsStone: r.tools.includes(STONE_TOOL),
    }))
    .sort((a, b) => a.r.learn - b.r.learn || a.r.name.localeCompare(b.r.name))
}

/** Casts per day the cooldown allows (Infinity without a cooldown). */
export const castsPerDay = (e: Pick<TEntry, 'cdSec'>): number => (e.cdSec > 0 ? 86400 / e.cdSec : Infinity)

/** Every item id the tab needs prices for: reagents and outputs. */
export function transmuteIds(list: TEntry[]): number[] {
  return [...new Set(list.flatMap((e) => [e.out, ...e.r.reagents.map(([id]) => id)]))]
}

// ---------------------------------------------------------------- inputs
export interface InputLine {
  id: number
  /** per cast */
  q: number
  /** for the batch (q × casts) */
  need: number
  /** cost of one cast's worth */
  castCost: Copper
  /** cost of the batch */
  cost: Copper
  unit: Copper
  source: 'vendor' | 'ah' | 'own' | 'smelt'
  noPrice: boolean
  walk: Walk | null
  /** smelted: the ore bought instead (ore per bar) */
  ore?: { id: number; ratio: number }
}

/** Smelting a bar from AH ore: the same shape as an AH line, or null without an ore price. */
function smeltCost(id: number, q: number, n: number): InputLine | null {
  const sm = smeltOf(id)
  if (!sm) return null
  const ratio = oreRatio(sm)
  const need = q * n
  const one = walkBook(sm.ore, q * ratio)
  if (one.noPrice) return null
  const w = n > 0 ? walkBook(sm.ore, need * ratio) : null
  const cost = w && !w.noPrice ? w.cost : one.unit * need * ratio
  return {
    id,
    q,
    need,
    castCost: one.cost,
    cost,
    unit: need ? cost / need : one.cost / q,
    source: 'smelt',
    noPrice: false,
    walk: w ?? one,
    ore: { id: sm.ore, ratio },
  }
}

/** What `q` units of a reagent cost: vendor, AH (book walked), smelted from AH ore, or your own mats at their sell value. */
function inputCost(cat: Catalog, id: number, q: number, n: number, mode: InputMode, smelt = false): InputLine {
  const ah = ahCost(cat, id, q, n, mode)
  if (!smelt || mode !== 'buy' || ah.source === 'vendor') return ah
  const sm = smeltCost(id, q, n)
  if (!sm) return ah
  const cheaper = ah.noPrice || (n > 0 ? sm.cost < ah.cost : sm.castCost < ah.castCost)
  return cheaper ? sm : ah
}

function ahCost(cat: Catalog, id: number, q: number, n: number, mode: InputMode): InputLine {
  const need = q * n
  const vp = vendorPrice(cat, id)
  if (vp != null)
    return { id, q, need, castCost: vp * q, cost: vp * need, unit: vp, source: 'vendor', noPrice: false, walk: null }
  if (mode === 'own') {
    const u = sellValue(cat, id).unit
    return { id, q, need, castCost: u * q, cost: u * need, unit: u, source: 'own', noPrice: !(u > 0), walk: null }
  }
  const one = walkBook(id, q)
  const w = n > 0 ? walkBook(id, need) : null
  if (!one.noPrice) {
    const cost = w && !w.noPrice ? w.cost : one.unit * need
    return {
      id,
      q,
      need,
      castCost: one.cost,
      cost,
      unit: need ? cost / need : one.unit,
      source: 'ah',
      noPrice: false,
      walk: w ?? one,
    }
  }
  // no order book: the summary price (lowest listing or recent median)
  const b = bulk(id)
  const p = b?.price ?? 0
  return { id, q, need, castCost: p * q, cost: p * need, unit: p, source: 'ah', noPrice: !b, walk: null }
}

// ---------------------------------------------------------------- profit
export interface TransmuteResult {
  e: TEntry
  /** casts in the batch (0 = per-cast view only) */
  n: number
  inputs: InputLine[]
  sv: SellValue
  costCast: Copper
  valueCast: Copper
  profitCast: Copper
  /** profit / cost (null when the cost is 0) */
  margin: number | null
  /** profit per day at full cooldown use (null without a cooldown) */
  perDay: Copper | null
  // batch
  units: number
  batchCost: Copper
  /** realistic AH price per unit for the batch (flooding pushes it to the usual low end) */
  price: Copper
  batchValue: Copper
  batchProfit: Copper
  turn: SellThrough | null
  /** chance of selling the planned batch (or one cast's output when no casts are planned) within the window */
  sell: SellThrough | null
  /** units expected to sell within the window */
  sold: number
  /** days to sell the whole batch at the rate you can move it (null = unknown) */
  days: number | null
  flags: { noPrice: boolean; thin: boolean; tail: boolean; stale: boolean; noSales: boolean; vendorOnly: boolean }
}

export function transmuteProfit(cat: Catalog, e: TEntry, n: number, o: ProfitOpts): TransmuteResult {
  const inputs = e.r.reagents.map(([id, q]) => inputCost(cat, id, q, n, o.mode, o.smelt))
  const sv = sellValue(cat, e.out)
  const costCast = inputs.reduce((a, x) => a + x.castCost, 0)
  const valueCast = sv.unit * e.yld
  const profitCast = valueCast - costCast
  const units = n * e.yld
  const batchCost = inputs.reduce((a, x) => a + x.cost, 0)
  let price = sv.unit
  let turn: SellThrough | null = null
  let sold = units
  let days: number | null = null
  if (units > 0 && sv.ah > sv.vendor) {
    turn = sellThrough(e.out, units, o.windowH)
    if (!turn.noData) {
      price = Math.max(sv.vendor, ahPriceFor(e.out, sv, turn))
      sold = Math.min(units, turn.sold)
      days = (turn.ourPerDay ?? 0) > 0 ? units / (turn.ourPerDay as number) : null
    }
  }
  const batchValue = units * price
  const cpd = castsPerDay(e)
  const sellN = units > 0 ? units : Math.max(1, Math.round(e.yld))
  const sell = turn ?? (sv.ah > 0 ? sellThrough(e.out, sellN, o.windowH) : null)
  return {
    e,
    n,
    inputs,
    sv,
    costCast,
    valueCast,
    profitCast,
    margin: costCast > 0 ? profitCast / costCast : null,
    perDay: Number.isFinite(cpd) ? profitCast * cpd : null,
    units,
    batchCost,
    price,
    batchValue,
    batchProfit: batchValue - batchCost,
    turn,
    sell,
    sold,
    days,
    flags: {
      noPrice: inputs.some((x) => x.noPrice) || !(sv.unit > 0),
      thin: inputs.some((x) => x.walk?.thin),
      tail: inputs.some((x) => x.walk?.tail),
      stale: sv.stale || inputs.some((x) => x.source === 'ah' && bulk(x.id)?.stale),
      noSales: !!turn?.noData,
      vendorOnly: sv.chosen === 'vendor',
    },
  }
}

// ---------------------------------------------------------------- elemental ring
/** Essence-style transmutes: one reagent in, one item out, daily-ish cooldown. */
export const isConversion = (e: TEntry) =>
  e.r.reagents.length === 1 && e.r.reagents[0][1] === 1 && e.yld === 1 && e.cdSec >= 20 * 3600

export interface RingRoute {
  from: number
  to: number
  res: TransmuteResult
}
export interface Ring {
  /** every conversion, most profitable first */
  routes: RingRoute[]
  /** per input item: the best thing to turn it into */
  bestFrom: Map<number, RingRoute>
}

export function elementalRing(results: TransmuteResult[]): Ring {
  const routes = results
    .filter((x) => isConversion(x.e) && !x.flags.noPrice)
    .map((res) => ({ from: res.e.r.reagents[0][0], to: res.e.out, res }))
    .sort((a, b) => b.res.profitCast - a.res.profitCast)
  const bestFrom = new Map<number, RingRoute>()
  for (const rt of routes) if (!bestFrom.has(rt.from)) bestFrom.set(rt.from, rt)
  return { routes, bestFrom }
}

// ---------------------------------------------------------------- Philosopher's Stone
export interface Stone {
  id: number
  recipe: Recipe | null
  /** cheapest way to get one (craft from AH mats, or buy) */
  cost: Copper | null
  source: 'vendor' | 'ah' | 'craft' | null
}

export function philosopherStone(cat: Catalog, unitCost: UnitCostFn): Stone | null {
  const id = cat.tools?.[STONE_TOOL]?.items?.[0]
  if (!id) return null
  const recipe = cat.recipes.find((r) => r.creates?.[0] === id) ?? null
  const u = unitCost(id)
  return { id, recipe, cost: u?.price ?? null, source: u?.source ?? null }
}

// ---------------------------------------------------------------- shopping list
export interface ShopLine {
  id: number
  n: number
  cost: Copper
  unit: Copper
  maxUnit: Copper
  vendor: boolean
  noPrice: boolean
  thin: boolean
  /** what it's for */
  forWhat: string[]
  /** ore bought to smelt into this bar */
  smeltInto?: number
  /** units per auction house ("buy at all my houses") */
  byHouse?: Record<string, number>
}

/**
 * Everything to buy for the planned casts (reagents merged across transmutes, then one order-book walk per item) and,
 * without a Philosopher's Stone, its reagents.
 */
export function transmuteShopping(
  cat: Catalog,
  plan: { e: TEntry; n: number }[],
  stone: Stone | null,
  haveStone: boolean,
  smelt = false,
): { lines: ShopLine[]; total: Copper; noPrice: boolean } {
  const need = new Map<number, { n: number; forWhat: Set<string> }>()
  const add = (id: number, n: number, what: string) => {
    if (!(n > 0)) return
    const x = need.get(id) ?? { n: 0, forWhat: new Set<string>() }
    x.n += n
    x.forWhat.add(what)
    need.set(id, x)
  }
  for (const { e, n } of plan)
    for (const [id, q] of e.r.reagents) add(id, q * n, e.r.name.replace(/^Transmute:\s*/i, ''))
  const planned = plan.some((p) => p.n > 0)
  if (planned && !haveStone && stone?.recipe && plan.some((p) => p.n > 0 && p.e.needsStone))
    for (const [id, q] of stone.recipe.reagents) add(id, q, itemName(cat, stone.id))
  // a miner buys the ore instead of the bar when the merged amount is cheaper that way
  const into = new Map<number, number>()
  if (smelt)
    for (const [id, x] of [...need]) {
      const sm = smeltOf(id)
      if (!sm || vendorPrice(cat, id) != null) continue
      const ore = walkBook(sm.ore, x.n * oreRatio(sm))
      const bar = walkBook(id, x.n)
      if (ore.noPrice || (!bar.noPrice && bar.cost <= ore.cost)) continue
      need.delete(id)
      add(sm.ore, x.n * oreRatio(sm), `smelt into ${itemName(cat, id)}`)
      for (const w of x.forWhat) need.get(sm.ore)!.forWhat.add(w)
      into.set(sm.ore, id)
    }
  const lines: ShopLine[] = [...need].map(([id, { n, forWhat }]): ShopLine => {
    const vp = vendorPrice(cat, id)
    if (vp != null)
      return {
        id,
        n,
        cost: vp * n,
        unit: vp,
        maxUnit: vp,
        vendor: true,
        noPrice: false,
        thin: false,
        forWhat: [...forWhat],
      }
    const w = walkBook(id, n)
    if (w.noPrice) {
      const b = bulk(id)
      const p = b?.price ?? 0
      return { id, n, cost: p * n, unit: p, maxUnit: p, vendor: false, noPrice: !b, thin: true, forWhat: [...forWhat] }
    }
    return {
      id,
      n,
      cost: w.cost,
      unit: w.unit,
      maxUnit: w.maxUnit,
      vendor: false,
      noPrice: false,
      thin: w.thin,
      forWhat: [...forWhat],
      ...(w.byHouse ? { byHouse: w.byHouse } : {}),
    }
  })
  for (const l of lines) if (into.has(l.id)) l.smeltInto = into.get(l.id)
  lines.sort((a, b) => b.cost - a.cost)
  return { lines, total: lines.reduce((a, x) => a + x.cost, 0), noPrice: lines.some((x) => x.noPrice) }
}

/** Auctionator rows for the AH part of the shopping list (vendor items left out). */
export function transmuteAucRows(cat: Catalog, lines: ShopLine[]): AucRow[] {
  return lines
    .filter((x) => !x.vendor && !x.noPrice && x.n > 0)
    .map((x) => ({ name: itemName(cat, x.id), qty: Math.ceil(x.n), max: Math.ceil(x.maxUnit) }))
}

// ---------------------------------------------------------------- profit history
export const HISTORY_DAYS = 14

/** Smoothed hourly lowest-listing series as hour -> price. */
const seriesMap = (id: number): Map<number, number> =>
  new Map(priceSeries(store.rawHist.get(id)?.hourly).map((x) => [x.t, x.p]))

/**
 * Profit per cast over the last 14 days of price history: result at its lowest listing after the AH cut (vendor price
 * as the floor) minus the inputs at theirs (own mats: after the cut; miner: the cheaper of bar and ore). Only hours where
 * every traded item has a price. Uses raw lowest listings, so it can differ a little from the table's capped values.
 */
export function profitSeries(cat: Catalog, e: TEntry, o: Pick<ProfitOpts, 'mode' | 'smelt'>): SeriesPoint[] {
  const vendorSell = store.infos.get(e.out)?.sell ?? 0
  const out = seriesMap(e.out)
  const ins = e.r.reagents.map(([id, q]) => {
    const vp = vendorPrice(cat, id)
    if (vp != null) return { q, at: () => vp as number | undefined }
    const bar = seriesMap(id)
    const sm = o.smelt && o.mode === 'buy' ? smeltOf(id) : undefined
    const ore = sm ? seriesMap(sm.ore) : null
    const ratio = sm ? oreRatio(sm) : 1
    const own = o.mode === 'own' ? 1 - cutOf() : 1
    return {
      q,
      at: (t: number) => {
        const b = bar.get(t)
        const r = ore?.get(t)
        const p = b != null && r != null ? Math.min(b, r * ratio) : (b ?? (r != null ? r * ratio : undefined))
        return p == null ? undefined : p * own
      },
    }
  })
  const times = [...out.keys()].sort((a, b) => a - b)
  const last = times[times.length - 1] ?? 0
  const pts: SeriesPoint[] = []
  for (const t of times) {
    if (t < last - HISTORY_DAYS * 24 * HOUR) continue
    let cost = 0
    let ok = true
    for (const x of ins) {
      const p = x.at(t)
      if (p == null) {
        ok = false
        break
      }
      cost += p * x.q
    }
    if (!ok) continue
    const value = Math.max(Math.floor((out.get(t) as number) * (1 - cutOf())), vendorSell) * e.yld
    pts.push({ t, p: value - cost })
  }
  return pts
}

export interface ProfitHistory {
  series: SeriesPoint[]
  st: PriceStats | null
}
export function profitHistory(cat: Catalog, e: TEntry, o: Pick<ProfitOpts, 'mode' | 'smelt'>): ProfitHistory {
  const series = profitSeries(cat, e, o)
  return { series, st: priceStats(series) }
}

// ---------------------------------------------------------------- most profitable batch
export interface BestBatch {
  /** casts with the highest total profit (null = no cast is profitable) */
  best: number | null
  profit: Copper
  /** last sampled cast count whose batch still makes money */
  breakEven: number | null
  /** what stops the batch: the market (profit peaks), input supply, or the sampling cap */
  limit: 'market' | 'supply' | 'cap'
  curve: { n: number; profit: Copper }[]
}

/** Sampled cast counts: every count to 30, then by 5 to 100, then by 10. */
export function batchSteps(cap: number): number[] {
  const out: number[] = []
  for (let n = 1; n <= cap; n += n < 30 ? 1 : n < 100 ? 5 : 10) out.push(n)
  return out
}

/**
 * Batch profit (inputs walked through the book, result priced for flooding) for growing cast counts: where it peaks,
 * and how far it stays positive. Stops when an input's listings run out (only overpriced or no listings left).
 */
export function bestBatch(cat: Catalog, e: TEntry, o: ProfitOpts, cap = 200): BestBatch {
  const curve: { n: number; profit: Copper }[] = []
  let limit: BestBatch['limit'] = 'cap'
  for (const n of batchSteps(cap)) {
    const x = transmuteProfit(cat, e, n, o)
    if (x.flags.noPrice) break
    const short = x.inputs.some((i) => i.walk && (i.walk.tail || i.walk.thin))
    if (short && curve.length) {
      limit = 'supply'
      break
    }
    curve.push({ n, profit: x.batchProfit })
    if (short) {
      limit = 'supply'
      break
    }
  }
  let bestAt = -1
  for (let i = 0; i < curve.length; i += 1) if (bestAt < 0 || curve[i].profit > curve[bestAt].profit) bestAt = i
  const peak = bestAt >= 0 ? curve[bestAt] : null
  if (peak && bestAt < curve.length - 1) limit = 'market' // profit peaked before supply or the cap ran out
  const positive = curve.filter((c) => c.profit > 0)
  return {
    best: peak && peak.profit > 0 ? peak.n : null,
    profit: peak && peak.profit > 0 ? peak.profit : 0,
    breakEven: positive.length ? positive[positive.length - 1].n : null,
    limit,
    curve,
  }
}

// ---------------------------------------------------------------- post price (shared with the Sell-through tab)
export { DUMP_MAX_SHARE, DUMP_MAX_UNITS, postPrice, type PostPrice } from './postPrice'
