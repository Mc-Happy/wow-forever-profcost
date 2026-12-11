// Pricing primitives: AH summary price, "usual" price (anomaly guard), unit cost (vendor / AH / craft), sell value,
// and walking an order book for a quantity.
import type { Catalog, Copper, ItemsLike, Recipe } from '../api/types'
import { ahMode, activeHouses, cutOf, evalHouse, pinnedHouse, storeOfHouse } from './houses'
import { ANOMALY_HIGH, ANOMALY_LOW, BUY_TAIL_CAP, EMPTIED_MAX_QTY, EMPTIED_USUAL_QTY } from './constants'
import { recipeAvailable } from './recipes'
import { priceSeries, priceStats, quantile } from './stats'
import { store, type Store } from './store'
import type { Ctx } from './types'

export interface Bulk {
  price: Copper
  qty: number
  stale: boolean
  median: Copper | null
  seen?: string
}

/** Realm summary price of an item: lowest listing, or the recent median when nothing is listed (stale). */
export function bulk(id: number): Bulk | null {
  return bulkOf(store, id)
}

function bulkOf(st: Store, id: number): Bulk | null {
  const e = st.prices?.items?.[id]
  if (!e) return null
  if (e.quantity > 0) return { price: e.price, qty: e.quantity, stale: false, median: e.recentMedian ?? null }
  return { price: e.recentMedian ?? e.price, qty: 0, stale: true, seen: e.seen, median: e.recentMedian ?? null }
}

/** Houses the model buys from: every usable house in "use all my houses" mode, else the one it is reading. */
export function buyHouses(): string[] {
  return ahMode() === 'best' && !pinnedHouse() ? activeHouses().map((h) => h.key) : [evalHouse()]
}

/** Where to buy one unit: the cheapest listed house (best mode), else the current house's summary price. */
export function buyBulk(id: number): (Bulk & { house: string }) | null {
  const keys = buyHouses()
  if (keys.length < 2) {
    const b = bulk(id)
    return b && { ...b, house: evalHouse() }
  }
  let best: (Bulk & { house: string }) | null = null
  for (const k of keys) {
    const b = bulkOf(storeOfHouse(k), id)
    if (!b) continue
    const better = !best || (best.stale && !b.stale) || (best.stale === b.stale && b.price < best.price)
    if (better) best = { ...b, house: k }
  }
  return best
}

export interface Usual {
  med: number
  p25: number
  p75: number
  qty: number | null
  days: number | null
  src: 'history' | 'summary'
}

// "Usual" = the item's own hourly lowest-price history (last 3 h left out, so a fresh anomaly can't shift its own
// reference), else Undermine's recentMedian. Memoized per (history array, snapshot).
// One memo per house store (each house has its own history and summary).
const usualMemos = new WeakMap<Store, Map<number, { raw: unknown; snap: unknown; val: Usual | null }>>()
export function usualPrice(id: number): Usual | null {
  let usualMemo = usualMemos.get(store)
  if (!usualMemo) usualMemos.set(store, (usualMemo = new Map()))
  const raw = store.rawHist.get(id)?.hourly
  const snap = store.prices?.snapshot
  const m = usualMemo.get(id)
  if (m && m.raw === raw && m.snap === snap) return m.val
  let val: Usual | null = null
  if (raw?.length) {
    const ts = raw.map((h) => Date.parse(h.snapshot)).filter((t) => isFinite(t))
    const last = ts.length ? Math.max(...ts) : 0
    const older = raw.filter((h) => Date.parse(h.snapshot) <= last - 3 * 3600e3)
    const st = priceStats(priceSeries(older))
    if (st && st.med > 0) {
      const qs = older.map((h) => h.quantity ?? 0).sort((a, b) => a - b)
      val = { med: st.med, p25: st.p25, p75: st.p75, qty: quantile(qs, 0.5), days: st.days, src: 'history' }
    }
  }
  if (!val) {
    const e = store.prices?.items?.[id]
    const rm = e?.recentMedian
    if (rm != null && rm > 0) val = { med: rm, p25: rm, p75: rm, qty: null, days: null, src: 'summary' }
  }
  usualMemo.set(id, { raw, snap, val })
  return val
}

export interface Anomaly {
  kind: 'high' | 'low' | 'emptied'
  emptied: boolean
  now: number
  qty: number
  med: number
  p75: number
  usualQty: number | null
  ratio: number
  src: Usual['src']
}

/** One odd listing (a troll price left after a buyout, a single dumped unit) must not drive the numbers. */
export function priceAnomaly(id: number): Anomaly | null {
  const e = store.prices?.items?.[id]
  if (!e || !(e.quantity > 0) || !(e.price > 0)) return null
  const u = usualPrice(id)
  if (!u) return null
  const ratio = e.price / u.med
  const kind = ratio >= ANOMALY_HIGH ? 'high' : ratio <= ANOMALY_LOW ? 'low' : null
  const emptied = u.qty != null && u.qty >= EMPTIED_USUAL_QTY && e.quantity <= EMPTIED_MAX_QTY
  if (!kind && !emptied) return null
  return {
    kind: kind ?? 'emptied',
    emptied,
    now: e.price,
    qty: e.quantity,
    med: u.med,
    p75: u.p75,
    usualQty: u.qty,
    ratio,
    src: u.src,
  }
}

export function vendorPrice(cat: ItemsLike, id: number): Copper | null {
  const it = cat.items?.[id]
  return it?.type === 'vendor' && it.price ? it.price : null
}

export const avgYield = (r: Recipe): number => ((r.creates?.[1] ?? 1) + (r.creates?.[2] ?? r.creates?.[1] ?? 1)) / 2

export interface UnitCost {
  price: Copper
  source: 'vendor' | 'ah' | 'craft'
  stale?: boolean
  overpriced?: boolean
  recipe?: Recipe
}
export type UnitCostFn = (id: number, stack?: Set<number>) => UnitCost | null

/**
 * Cheapest way to obtain one unit of an item: vendor, AH, or crafting it (recursively). Without `qtyOf` the AH price
 * is the lowest listing; with it (optimizer) the order book is walked for qtyOf(id) units, so a few cheap listings
 * don't make a 1000-unit plan look cheap.
 */
export function makeUnitCost(
  cat: Catalog,
  ctx: Pick<Ctx, 'faction'>,
  qtyOf: ((id: number) => number) | null = null,
): UnitCostFn {
  const memo = new Map<number, UnitCost | null>()
  const unitCost: UnitCostFn = (id, stack = new Set()) => {
    if (memo.has(id)) return memo.get(id) ?? null
    let best: UnitCost | null = null
    const vp = vendorPrice(cat, id)
    if (vp != null) best = { price: vp, source: 'vendor' }
    else {
      const b = buyBulk(id)
      if (b) {
        // only overpriced listings left (e.g. after a buyout): plan with the usual price - you'd wait rather than pay
        const u = b.stale ? null : usualPrice(id)
        const over = u && b.price > BUY_TAIL_CAP * u.p75
        best = { price: over ? u.med : b.price, source: 'ah', stale: b.stale, overpriced: !!over }
        if (qtyOf && buyHouses().some((k) => storeOfHouse(k).books.get(id)?.auctions?.length)) {
          const w = walkBook(id, Math.max(1, qtyOf(id)))
          if (!w.noPrice && w.unit > 0) best = { price: w.unit, source: 'ah', stale: b.stale, overpriced: w.tail }
        }
      }
      if (!stack.has(id)) {
        for (const r of cat.creators.get(id) ?? []) {
          if (!recipeAvailable(cat, r, ctx)) continue
          let sum = 0
          let ok = true
          const s2 = new Set(stack).add(id)
          for (const [rid, q] of r.reagents) {
            const u = unitCost(rid, s2)
            if (!u) {
              ok = false
              break
            }
            sum += u.price * q
          }
          if (!ok) continue
          const per = sum / avgYield(r)
          if (!best || per < best.price) best = { price: per, source: 'craft', recipe: r }
        }
      }
    }
    if (!stack.size) memo.set(id, best)
    return best
  }
  return unitCost
}

export interface SellValue {
  ah: Copper
  rawAh: Copper
  capped: boolean
  anomaly: Anomaly | null
  vendor: Copper
  bop: boolean
  stale: boolean
  hasAh: boolean
  listed: number
  unit: Copper
  chosen: 'AH' | 'vendor' | '—'
}

/** What one unit fetches: AH (after the cut, capped at the usual P75) or vendor. */
export function sellValue(_cat: Catalog, id: number): SellValue {
  const info = store.infos.get(id)
  const b = bulk(id)
  const bop = info?.bop || false
  // never count more than the item usually sold for (its 14-day P75): one lone expensive listing isn't a market price
  const u = b && !b.stale ? usualPrice(id) : null
  const capped = !!(u && b && b.price > u.p75)
  const listPrice = b ? (capped && u ? u.p75 : b.price) : 0
  const ah = !bop && b ? Math.floor(listPrice * (1 - cutOf())) : 0
  const rawAh = !bop && b ? Math.floor(b.price * (1 - cutOf())) : 0
  const vendor = info?.sell ?? 0
  return {
    ah,
    rawAh,
    capped,
    anomaly: b ? priceAnomaly(id) : null,
    vendor,
    bop,
    stale: b?.stale ?? false,
    hasAh: !!b && !bop,
    listed: b?.qty ?? 0,
    unit: Math.max(ah, vendor),
    chosen: ah >= vendor && ah > 0 ? 'AH' : vendor > 0 ? 'vendor' : '—',
  }
}

export interface Walk {
  n: number
  cost: Copper
  unit: Copper
  maxUnit: Copper
  available: number
  thin: boolean
  tail: boolean
  tailUnits: number
  usualMed: number | null
  anomaly: Anomaly | null
  noPrice: boolean
  listed: number
  /** units bought per house (only when buying from several houses) */
  byHouse?: Record<string, number>
}

/**
 * Buy `qty` units from the order book, cheapest first, never walking into an overpriced tail. In "use all my houses"
 * mode the books of every usable house are merged (each listing remembers its house).
 */
export function walkBook(id: number, qty: number): Walk {
  const n = Math.ceil(qty - 1e-6)
  const keys = buyHouses()
  const multi = keys.length > 1
  const book = multi ? mergedBook(id, keys) : store.books.get(id)
  const b = multi ? buyBulk(id) : bulk(id)
  const byHouse: Record<string, number> = {}
  let cost = 0
  let rem = n
  let last: number | null = null
  let maxUnit = 0
  let tail = false
  const u = usualPrice(id)
  const tailCap = u ? BUY_TAIL_CAP * u.p75 : Infinity
  if (book?.auctions?.length) {
    const auctions = [...book.auctions].sort((a, z) => a.price - z.price)
    for (const a of auctions) {
      if (rem <= 0) break
      if (a.price > tailCap) {
        tail = true // only overpriced listings left: don't walk into them
        break
      }
      const take = Math.min(rem, a.quantity ?? 1)
      cost += take * a.price
      rem -= take
      if (multi) {
        const h = (a as { house?: string }).house ?? keys[0]
        byHouse[h] = (byHouse[h] ?? 0) + take
      }
      last = a.price
      maxUnit = a.price
    }
  }
  const available = n - rem
  let thin = false
  let noPrice = false
  const tailUnits = tail ? rem : 0
  if (rem > 0 && tail && u) {
    cost += rem * u.med
    maxUnit = Math.max(maxUnit, u.med)
  } else if (rem > 0) {
    const fallback = b?.median ?? last ?? b?.price ?? null
    if (fallback == null) noPrice = true
    else {
      cost += rem * fallback
      thin = true
      maxUnit = Math.max(maxUnit, fallback)
    }
  }
  return {
    n,
    cost: noPrice ? 0 : cost,
    unit: n ? cost / n : 0,
    maxUnit,
    available,
    thin,
    tail,
    tailUnits,
    usualMed: u?.med ?? null,
    anomaly: priceAnomaly(id),
    noPrice,
    listed: book?.quantity ?? b?.qty ?? 0,
    ...(multi ? { byHouse } : {}),
  }
}

/** One book from several houses: every listing tagged with its house. */
function mergedBook(
  id: number,
  keys: string[],
): { auctions: { price: number; quantity: number; house: string }[]; quantity: number } | null {
  const auctions: { price: number; quantity: number; house: string }[] = []
  let quantity = 0
  let any = false
  for (const k of keys) {
    const bk = storeOfHouse(k).books.get(id)
    if (!bk) continue
    any = true
    quantity += bk.quantity ?? 0
    for (const a of bk.auctions ?? []) auctions.push({ price: a.price, quantity: a.quantity ?? 1, house: k })
  }
  return any ? { auctions, quantity } : null
}
