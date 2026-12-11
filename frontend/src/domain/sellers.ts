// Sell-through tab: every product and material of the chosen professions that the market collector follows, ranked by
// profit per day = margin per unit × units YOU can realistically sell per day (your share of buyers, the item's sale
// rate, posting at most 5 at a time; cooldowns cap crafted units). Collector data only (0 API points).
import type { Catalog, MarketIds, Recipe } from '../api/types'
import { MAX_POST_PER_ITEM } from './constants'
import { MERCHANTS_FAVOR } from './enchanterReq'
import { itemName } from './names'
import { avgYield, makeUnitCost, priceAnomaly, sellValue, vendorPrice, type Anomaly, type SellValue } from './pricing'
import { learnInfo, learnSkill, needsTrip, recipeAvailable } from './recipes'
import { priceSeries, priceStats, type PriceStats, type SeriesPoint } from './stats'
import { store } from './store'
import { castOf } from './time'
import { ahPriceFor, sellThrough, type SellThrough } from './turnover'
import type { Ctx } from './types'

export interface MarketGroup {
  crafted: number[]
  materials: number[]
}

/** This profession's products and materials that the collector follows (derived from the recipes). */
export function marketGroup(cat: Catalog, ids: MarketIds | null): MarketGroup {
  const crafted = new Set(ids?.crafted ?? [])
  const mats = new Set(ids?.materials ?? [])
  const group: MarketGroup = { crafted: [], materials: [] }
  for (const r of cat.recipes) {
    const out = r.creates?.[0]
    if (out && (crafted.has(out) || mats.has(out)) && !group.crafted.includes(out)) group.crafted.push(out)
    for (const [rid] of r.reagents ?? [])
      if ((mats.has(rid) || crafted.has(rid)) && !group.materials.includes(rid)) group.materials.push(rid)
  }
  return group
}

type CtxLite = Pick<Ctx, 'faction' | 'travel'>

export type SellerKind = 'product' | 'material'

export interface MatLine {
  id: number
  q: number
  /** copper per unit (null = no price) */
  unit: number | null
  source: 'vendor' | 'ah' | 'craft' | null
}

export interface SellerRow {
  id: number
  name: string
  kind: SellerKind
  /** professions whose recipes make / use it */
  profs: number[]
  /** products: the cheapest recipe you can learn at the cap (or the lowest-skill one when none is) */
  recipe: Recipe | null
  /** skill needed to learn that recipe */
  learn: number | null
  /** product whose every recipe needs more skill than the cap */
  aboveCap: boolean
  /** the recipe is only sold by a vendor you'd have to travel to */
  trip: boolean
  /** the recipe is bought with Merchant's Favor (this many), not gold */
  favor: number | null
  cooldownSec: number
  yld: number
  mats: MatLine[]
  /** materials per unit of product (0 for materials) */
  matUnit: number
  sv: SellValue
  /** realistic AH price per unit after the cut (flooding pulls it towards the usual low end) */
  net: number
  margin: number
  t: SellThrough
  /** units you can sell per day */
  perDay: number
  profitPerDay: number
  revenuePerDay: number
  /** products: profit per hour spent crafting (null = no margin data) */
  perCraftHour: number | null
  craftSec: number | null
  series: SeriesPoint[]
  st: PriceStats | null
  /** current price vs usual median: −0.3 = 30 % below */
  vs: number | null
  signal: 'bargain' | 'spike' | null
  anomaly: Anomaly | null
  noData: boolean
}

export interface SellerOpts {
  cap: number
  windowH: number
}

/** Units used for the sell-through badge in the list: one posting's worth. */
export const LIST_UNITS = MAX_POST_PER_ITEM

interface RecipePick {
  r: Recipe
  learn: number
  trip: boolean
  favor: number | null
  matUnit: number
  mats: MatLine[]
  ok: boolean
}

/** Cheapest Merchant's Favor price of the recipe at a vendor of your side (null = not sold for favor). */
function favorCost(cat: Catalog, r: Recipe, faction: string): number | null {
  let best: number | null = null
  for (const v of r.vendor ?? []) {
    const c = v.currency
    if (!Array.isArray(c) || c[0] !== MERCHANTS_FAVOR || typeof c[1] !== 'number') continue
    const side = cat.vendors?.[String(v.npc)]?.side ?? 'N'
    if (side !== 'N' && side !== faction) continue
    if (best == null || c[1] < best) best = c[1]
  }
  return best
}

function pickRecipe(cat: Catalog, ctx: CtxLite, id: number, cap: number, unitCost: ReturnType<typeof makeUnitCost>) {
  const picks: RecipePick[] = []
  for (const r of cat.creators.get(id) ?? []) {
    if (!recipeAvailable(cat, r, ctx) || r.event || cat.toolItems.has(id)) continue
    const li = learnInfo(cat, r, ctx.faction, ctx.travel === true)
    // Forever recipes sold only for Merchant's Favor count as learnable (tagged with the favor cost)
    const favor = li.unknown ? favorCost(cat, r, ctx.faction) : null
    if (li.unknown && favor == null) continue
    let mat = 0
    let ok = true
    const mats: MatLine[] = r.reagents.map(([rid, q]) => {
      const u = unitCost(rid)
      if (!u) ok = false
      else mat += u.price * q
      return { id: rid, q, unit: u?.price ?? null, source: u?.source ?? null }
    })
    picks.push({ r, learn: learnSkill(r).skill, trip: needsTrip(li, ctx), favor, matUnit: mat / avgYield(r), mats, ok })
  }
  if (!picks.length) return null
  // within the cap: priced before unpriced, no trip before trip, gold before favor, then cheapest; above it: the
  // lowest skill
  const within = picks.filter((p) => p.learn <= cap)
  const pool = within.length ? within : [...picks].sort((a, b) => a.learn - b.learn).slice(0, 1)
  pool.sort(
    (a, b) =>
      Number(b.ok) - Number(a.ok) ||
      Number(a.trip) - Number(b.trip) ||
      Number(a.favor != null) - Number(b.favor != null) ||
      a.matUnit - b.matUnit,
  )
  return { pick: pool[0], aboveCap: !within.length }
}

function priceInfo(id: number) {
  const series = priceSeries(store.rawHist.get(id)?.hourly)
  const st = priceStats(series)
  const vs = st && st.med > 0 ? st.now / st.med - 1 : null
  const signal = st ? (st.now < st.p10 ? 'bargain' : st.now > st.p90 ? 'spike' : null) : null
  return { series, st, vs, signal } as const
}

/**
 * One row per item (products first, then materials not crafted here), sorted by profit per day; rows without sales
 * data sort last. Vendor-sold, soulbound and unlisted items are left out.
 */
export function sellerRows(
  cat: Catalog,
  ctx: CtxLite,
  groups: { prof: number; group: MarketGroup }[],
  o: SellerOpts,
): SellerRow[] {
  const unitCost = makeUnitCost(cat, ctx)
  const profsOf = new Map<number, Set<number>>()
  const kindOf = new Map<number, SellerKind>()
  const usedAsMat = new Set<number>()
  for (const { prof, group } of groups) {
    for (const id of group.crafted) {
      kindOf.set(id, 'product')
      profsOf.set(id, (profsOf.get(id) ?? new Set()).add(prof))
    }
    for (const id of group.materials) {
      usedAsMat.add(id)
      if (!kindOf.has(id)) kindOf.set(id, 'material')
      profsOf.set(id, (profsOf.get(id) ?? new Set()).add(prof))
    }
  }
  const rows: SellerRow[] = []
  for (const [id, k0] of kindOf) {
    if (vendorPrice(cat, id) != null) continue
    const sv = sellValue(cat, id)
    if (!sv.hasAh || !(sv.ah > 0)) continue
    const p = k0 === 'product' ? pickRecipe(cat, ctx, id, o.cap, unitCost) : null
    // a product you can't make (drop, specialization or reputation recipe) counts only if it's also a material
    if (k0 === 'product' && !p && !usedAsMat.has(id)) continue
    const kind: SellerKind = p ? 'product' : 'material'
    const pick = p?.pick ?? null
    const t = sellThrough(id, LIST_UNITS, o.windowH)
    const net = ahPriceFor(id, sv, t)
    const yld = pick ? avgYield(pick.r) : 1
    const matUnit = pick && pick.ok ? pick.matUnit : 0
    const margin = net - matUnit
    const cd = pick?.r.cooldown ?? 0
    let perDay = t.noData ? 0 : Math.max(0, t.ourPerDay ?? 0)
    if (cd > 0) perDay = Math.min(perDay, (86400 / cd) * yld)
    const craftSec = pick ? castOf(cat, pick.r).sec : null
    rows.push({
      id,
      name: itemName(cat, id),
      kind,
      profs: [...(profsOf.get(id) ?? [])],
      recipe: pick?.r ?? null,
      learn: pick?.learn ?? null,
      aboveCap: p?.aboveCap ?? false,
      trip: pick?.trip ?? false,
      favor: pick?.favor ?? null,
      cooldownSec: cd,
      yld,
      mats: pick?.mats ?? [],
      matUnit,
      sv,
      net,
      margin: pick && !pick.ok ? NaN : margin,
      t,
      perDay,
      profitPerDay: pick && !pick.ok ? NaN : margin * perDay,
      revenuePerDay: net * perDay,
      perCraftHour: pick && pick.ok && craftSec && craftSec > 0 ? (margin * yld * 3600) / craftSec : null,
      craftSec,
      ...priceInfo(id),
      anomaly: priceAnomaly(id),
      noData: t.noData,
    })
  }
  const key = (r: SellerRow) => (r.noData || !Number.isFinite(r.profitPerDay) ? -Infinity : r.profitPerDay)
  rows.sort((a, b) => key(b) - key(a) || b.t.D - a.t.D)
  return rows
}

export interface SellerFilter {
  kind: 'all' | SellerKind
  profitable: boolean
  bargains: boolean
  /** hide products whose recipe has a cooldown (transmutes, Mooncloth, …) */
  noCooldown: boolean
  minSold: number
  query: string
}

export const DEFAULT_FILTER: SellerFilter = {
  kind: 'product',
  profitable: true,
  bargains: false,
  noCooldown: false,
  minSold: 0,
  query: '',
}

/**
 * Rows to show. A search matches item names over every row (filters off, recipes above the cap included); otherwise
 * the filters apply and recipes above the cap are hidden. Rows without sales data come back separately.
 */
export function filterRows(rows: SellerRow[], f: SellerFilter): { shown: SellerRow[]; noData: SellerRow[] } {
  const q = f.query.trim().toLowerCase()
  const pass = (r: SellerRow) => {
    if (q) return r.name.toLowerCase().includes(q)
    if (r.aboveCap) return false
    if (f.kind !== 'all' && r.kind !== f.kind) return false
    if (f.bargains && r.signal !== 'bargain') return false
    if (f.noCooldown && r.cooldownSec > 0) return false
    if (r.noData) return true
    if (f.profitable && !(r.profitPerDay > 0)) return false
    return r.t.D >= f.minSold
  }
  const all = rows.filter(pass)
  return { shown: all.filter((r) => !r.noData), noData: all.filter((r) => r.noData) }
}

export interface BatchOutcome {
  n: number
  t: SellThrough
  sold: number
  /** what selling earns: sold units on the AH, the rest at the vendor */
  income: number
  /** materials for n units (0 for materials you already have) */
  cost: number
  profit: number
  /** days to sell all n at your rate (null = never) */
  clearDays: number | null
}

/** Craft (or hold) n units and list them for windowH hours: expected sales, income and profit. */
export function batchOutcome(row: SellerRow, n: number, windowH: number): BatchOutcome {
  const t = sellThrough(row.id, n, windowH)
  const net = ahPriceFor(row.id, row.sv, t)
  const sold = t.noData ? 0 : t.sold
  const income = sold * net + (n - sold) * row.sv.vendor
  const cost = row.kind === 'product' ? n * row.matUnit : 0
  return {
    n,
    t,
    sold,
    income,
    cost,
    profit: income - cost,
    clearDays: row.perDay > 0 ? n / row.perDay : null,
  }
}
