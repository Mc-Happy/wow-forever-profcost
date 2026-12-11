// Alchemy planner: potions & elixirs usable at the character level, pick + quantity, craft-or-buy per potion, and the
// shopping list priced from the live order books.
import type { Catalog, ItemInfo, Recipe } from '../api/types'
import { FIRST_AID } from './constants'
import {
  avgYield,
  bulk,
  makeUnitCost,
  priceAnomaly,
  vendorPrice,
  walkBook,
  type UnitCostFn,
  type Walk,
} from './pricing'
import { learnInfo, learnSkill, type LearnInfo } from './recipes'
import { priceSeries, priceStats, recentSeries, type PriceStats } from './stats'
import { store } from './store'
import type { Ctx } from './types'

export const ALCH_SUBCLASS: Record<number, string> = { 1: 'Potion', 2: 'Elixir' }
export const ALCH_DEFAULT_QTY = 5

export interface AlchOpts {
  pot: boolean
  elix: boolean
  skillOn: boolean
  skill: number
  learn: boolean
  buyCheaper: boolean
  fa: boolean
  faSkill: number
}
export const DEFAULT_ALCH_OPTS: AlchOpts = {
  pot: true,
  elix: true,
  skillOn: false,
  skill: 150,
  learn: false,
  buyCheaper: true,
  fa: true,
  faSkill: 150,
}

export interface Tier {
  family: string
  rank: number
}
export interface AlchEntry {
  r: Recipe
  out: number
  info: ItemInfo
  yld: number
  prof: number
  tier: Tier
}

/** One catalog view over several professions (originals untouched): recipes, items, vendors, lookups. */
export function mergeCatalogs(cats: Catalog[]): Catalog {
  const m: Catalog = {
    version: 1,
    skill: 0,
    recipes: [],
    items: {},
    vendors: {},
    tools: {},
    byId: new Map(),
    creators: new Map(),
    toolItems: new Set(),
  }
  for (const c of cats) {
    m.recipes.push(...c.recipes)
    for (const [k, v] of Object.entries(c.items ?? {}))
      if (!m.items[k] || (v?.type === 'vendor' && m.items[k].type !== 'vendor')) m.items[k] = v
    Object.assign(m.vendors as object, c.vendors ?? {})
    Object.assign(m.tools as object, c.tools ?? {})
    for (const [k, v] of c.byId) m.byId.set(k, v)
    for (const [k, v] of c.creators) m.creators.set(k, [...(m.creators.get(k) ?? []), ...v])
    for (const t of c.toolItems) m.toolItems.add(t)
  }
  return m
}

// ---- tiers: "Minor / Lesser / – / Greater / Superior / Major X" are one family; a selected higher tier greys out the
// lower ones. The tier word decides (Wowhead's required levels are not always in tier order).
const TIER_RANK: Record<string, number> = {
  minor: 1,
  lesser: 2,
  strong: 3.5,
  greater: 4,
  potent: 4.5,
  superior: 5,
  mighty: 5.5,
  powerful: 5.8,
  major: 6,
}
const TIER_RE = new RegExp(`\\b(${Object.keys(TIER_RANK).join('|')})\\b`, 'i')
export function potionTier(name: string | null | undefined): Tier {
  const n = String(name ?? '')
  const m = n.match(TIER_RE)
  const family = n
    .replace(TIER_RE, ' ')
    .replace(/\b(elixir of the|elixir of|potion of|draught of)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
  return { family, rank: m ? TIER_RANK[m[1].toLowerCase()] : 3 }
}

/** recipe id -> the highest selected entry of the same family that outranks it (whole list, filters ignored). */
export function supersededBy(list: AlchEntry[], sel: Map<number, number>): Map<number, AlchEntry> {
  const best = new Map<string, AlchEntry>()
  for (const x of list) {
    const cur = best.get(x.tier.family)
    if (sel.has(x.r.id) && x.tier && (!cur || x.tier.rank > cur.tier.rank)) best.set(x.tier.family, x)
  }
  const out = new Map<number, AlchEntry>()
  for (const x of list) {
    const b = x.tier && best.get(x.tier.family)
    if (b && b.tier.rank > x.tier.rank) out.set(x.r.id, b)
  }
  return out
}

/** Visible potions for the inputs and filters, highest level first. */
export function alchVisible(list: AlchEntry[], ctx: Pick<Ctx, 'level'>, o: AlchOpts): AlchEntry[] {
  return list
    .filter(
      (x) =>
        (x.info.subclass === 1 ? o.pot : o.elix) &&
        (x.prof !== FIRST_AID || o.fa) &&
        (x.info.reqLevel ?? 1) <= ctx.level &&
        (!o.skillOn || learnSkill(x.r).skill <= (x.prof === FIRST_AID ? o.faSkill : o.skill)),
    )
    .sort(
      (a, b) =>
        (b.info.reqLevel ?? 1) - (a.info.reqLevel ?? 1) ||
        learnSkill(b.r).skill - learnSkill(a.r).skill ||
        (a.info.name ?? '').localeCompare(b.info.name ?? ''),
    )
}

export interface CraftLine {
  r: Recipe
  n: number
  /** true for selected potions; undefined for intermediates (as the original) */
  top?: boolean
}

/** Selection -> crafts and raw ingredients. Intermediates are crafted when that is cheaper than buying. */
export function alchExpand(cat: Catalog, ctx: Pick<Ctx, 'faction'>, sel: Map<number, number>) {
  const unitCost = makeUnitCost(cat, ctx)
  const need = new Map<number, number>()
  const crafts = new Map<number, CraftLine>()
  const addCraft = (r: Recipe, units: number, depth: number) => {
    const n = Math.ceil(units / avgYield(r) - 1e-9)
    if (n <= 0) return
    crafts.set(r.id, { r, n: (crafts.get(r.id)?.n ?? 0) + n, top: depth === 0 || crafts.get(r.id)?.top })
    for (const [id, q] of r.reagents) {
      const u = unitCost(id)
      if (u?.source === 'craft' && u.recipe && depth < 3) addCraft(u.recipe, n * q, depth + 1)
      else need.set(id, (need.get(id) ?? 0) + n * q)
    }
  }
  for (const [rid, qty] of sel) {
    const r = cat.byId.get(rid)
    if (r) addCraft(r, qty, 0)
  }
  return { need, crafts }
}

export interface CraftVsBuy {
  per: number | null
  buy: number | null
  stale: boolean
  diff: number | null
}

/** Materials per potion vs the cheapest listing of the potion; diff > 0 = crafting is cheaper. */
export function craftVsBuy(_cat: Catalog, r: Recipe, unitCost: UnitCostFn): CraftVsBuy {
  let mat: number | null = 0
  for (const [id, q] of r.reagents) {
    const u = unitCost(id)
    if (!u) {
      mat = null
      break
    }
    mat += u.price * q
  }
  const per = mat == null ? null : mat / avgYield(r)
  const b = bulk((r.creates as [number])[0])
  const buy = b ? b.price : null
  return { per, buy, stale: !!b?.stale, diff: per != null && buy != null ? buy - per : null }
}

export interface PotionPlan {
  r: Recipe
  out: number
  qty: number
  cvb: CraftVsBuy
  w: Walk | null
  mode: 'buy' | 'craft'
  cheaper: boolean
  short: boolean
}

/** Buy a selected potion on the AH when that is cheaper (and enough is listed), else craft it. */
export function alchPlan(
  cat: Catalog,
  ctx: Pick<Ctx, 'faction'>,
  sel: Map<number, number>,
  o: Pick<AlchOpts, 'buyCheaper'>,
) {
  const unitCost = makeUnitCost(cat, ctx)
  const plan = new Map<number, PotionPlan>()
  for (const [rid, qty] of sel) {
    const r = cat.byId.get(rid)
    if (!r) continue
    const cvb = craftVsBuy(cat, r, unitCost)
    const out = (r.creates as [number])[0]
    const w = bulk(out) ? walkBook(out, qty) : null
    const cheaper = cvb.diff != null && cvb.diff < 0
    const enough = !!w && !w.noPrice && !w.tail && w.available >= w.n
    const mode = o.buyCheaper !== false && cheaper && enough ? 'buy' : 'craft'
    plan.set(rid, { r, out, qty, cvb, w, mode, cheaper, short: cheaper && !enough })
  }
  const craftSel = new Map([...plan].filter(([, p]) => p.mode === 'craft').map(([rid, p]) => [rid, p.qty]))
  return { plan, craftSel }
}

// ---- price alert against the item's own recent history
export interface PriceAlert {
  kind: 'nodata' | 'anomaly' | 'bargain' | 'spike' | 'normal'
  st: PriceStats | null
}
export function priceAlert(id: number): PriceAlert {
  const st = priceStats(recentSeries(priceSeries(store.rawHist.get(id)?.hourly)))
  if (!st) return { kind: 'nodata', st: null }
  if (priceAnomaly(id)) return { kind: 'anomaly', st }
  if (st.now < st.p10) return { kind: 'bargain', st }
  if (st.now > st.p90) return { kind: 'spike', st }
  return { kind: 'normal', st }
}

// ---- checkout checklist: got/crafted = quantity at the time it was ticked, unit = locked price (copper)
export interface CheckEntry {
  manual?: boolean
  skip?: boolean
  got?: number
  crafted?: number
  unit?: number
}
export interface Check {
  items: Record<string, CheckEntry>
  potions: Record<string, CheckEntry>
  started: string | null
}
export const emptyCheck = (): Check => ({ items: {}, potions: {}, started: null })
export function parseCheck(stored: unknown): Check {
  const c = (stored ?? {}) as Partial<Check>
  return { items: c.items ?? {}, potions: c.potions ?? {}, started: c.started ?? null }
}
/** Selection without the potions marked "in inventory". */
export const effSel = (sel: Map<number, number>, check: Check) =>
  new Map([...sel].filter(([rid]) => !check.potions[rid]?.skip))

/** "2s 50c", "1g 5c", "1.25g", "45s" -> copper; a plain number is copper; '' -> '' (clear); invalid -> null. */
export function parseMoney(str: unknown): number | '' | null {
  const t = String(str ?? '')
    .trim()
    .toLowerCase()
  if (!t) return ''
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(Number(t))
  let total = 0
  const rest = t.replace(/(\d+(?:\.\d+)?)\s*([gsc])/g, (_, n: string, u: 'g' | 's' | 'c') => {
    total += Number(n) * { g: 10000, s: 100, c: 1 }[u]
    return ' '
  })
  return rest.replace(/[\s,]+/g, '') === '' && total >= 0 ? Math.round(total) : null
}

export function fmtMoneyPlain(c: number | null | undefined): string {
  if (c == null || !isFinite(c)) return ''
  c = Math.round(c)
  const g = Math.floor(c / 10000)
  const sv = Math.floor((c % 10000) / 100)
  const cc = c % 100
  return [g ? `${g}g` : '', sv ? `${sv}s` : '', cc || (!g && !sv) ? `${cc}c` : ''].filter(Boolean).join(' ')
}

export type ShopRow = Partial<Walk> & {
  id: number
  n: number
  source: 'have' | 'vendor' | 'ah' | 'none'
  unit: number
  cost: number
  alert: PriceAlert | null
}

export function alchShopping(
  cat: Catalog,
  ctx: Pick<Ctx, 'faction' | 'travel'>,
  sel: Map<number, number>,
  o: AlchOpts,
  check: Check = emptyCheck(),
) {
  const { plan, craftSel } = alchPlan(cat, ctx, effSel(sel, check), o)
  const { need, crafts } = alchExpand(cat, ctx, craftSel)
  const rows: ShopRow[] = [...need]
    .map(([id, n]): ShopRow => {
      if (check.items[id]?.skip) return { id, n, source: 'have', unit: 0, cost: 0, alert: null } // already in the bags
      const vp = vendorPrice(cat, id)
      if (vp != null) return { id, n, source: 'vendor', unit: vp, cost: n * vp, alert: null }
      const w = walkBook(id, n)
      return { ...w, id, n, source: w.noPrice ? 'none' : 'ah', alert: priceAlert(id) }
    })
    .sort((a, b) => b.cost - a.cost)
  const ah = rows.filter((x) => x.source === 'ah')
  const vendor = rows.filter((x) => x.source === 'vendor')
  // potions bought on the AH instead of crafted
  const bought = [...plan.values()]
    .filter((p) => p.mode === 'buy')
    .map((p) => ({ ...(p.w as Walk), id: p.out, r: p.r, n: p.qty, cvb: p.cvb, alert: priceAlert(p.out) }))
    .sort((a, b) => b.cost - a.cost)
  const learn: (CraftLine & { li: LearnInfo })[] = [...crafts.values()].map((c) => ({
    ...c,
    li: learnInfo(cat, c.r, ctx.faction, ctx.travel === true),
  }))
  const learnCost = learn.reduce((s, c) => s + (c.li.unknown ? 0 : c.li.cost || 0), 0)
  const base = {
    ah: ah.reduce((s, x) => s + x.cost, 0),
    vendor: vendor.reduce((s, x) => s + x.cost, 0),
    bought: bought.reduce((s, x) => s + x.cost, 0),
    learn: learnCost,
  }
  const mats = base.ah + base.vendor
  const totals = { ...base, mats, total: mats + base.bought + (o.learn ? learnCost : 0) }
  // per selected potion: crafted ones = their own ingredients at the list's average unit prices (so they add up to the
  // materials total); bought ones = the walked AH cost of the potion itself
  const unitOf = new Map(rows.map((x) => [x.id, x.n > 0 ? x.cost / x.n : 0]))
  const noPriceIds = new Set(rows.filter((x) => x.source === 'none').map((x) => x.id))
  const potions = [...plan.entries()]
    .map(([rid, p]) => {
      const buyCost = p.w && !p.w.noPrice ? p.w.cost : null
      if (p.mode === 'buy') {
        const w = p.w as Walk
        return {
          ...p,
          crafts: 0,
          cost: w.cost,
          missing: false,
          parts: [{ id: p.out, n: p.qty, cost: w.cost, noPrice: false, bought: true }],
          buy: buyCost,
        }
      }
      const one = alchExpand(cat, ctx, new Map([[rid, p.qty]]))
      const parts = [...one.need].map(([id, n]) => ({
        id,
        n,
        cost: n * (unitOf.get(id) ?? 0),
        noPrice: noPriceIds.has(id),
      }))
      return {
        ...p,
        crafts: one.crafts.get(rid)?.n ?? 0,
        cost: parts.reduce((a, x) => a + x.cost, 0),
        missing: parts.some((x) => x.noPrice),
        parts,
        buy: buyCost,
      }
    })
    .sort((a, b) => b.cost - a.cost)
  return {
    rows,
    ah,
    vendor,
    bought,
    crafts,
    learn,
    totals,
    potions,
    plan,
    check,
    noPrice: rows.filter((x) => x.source === 'none'),
  }
}
export type AlchShopping = ReturnType<typeof alchShopping>

/** Merge cost parts of several potions by item. */
export function mergeParts(parts: { id: number; n: number; cost: number; noPrice: boolean; bought?: boolean }[]) {
  const m = new Map<number, { id: number; n: number; cost: number; noPrice: boolean; bought: boolean }>()
  for (const x of parts) {
    const o = m.get(x.id) ?? { id: x.id, n: 0, cost: 0, noPrice: false, bought: !!x.bought }
    o.n += x.n
    o.cost += x.cost
    o.noPrice ||= x.noPrice
    m.set(x.id, o)
  }
  return [...m.values()]
}

export interface CheckLine {
  group: 'potionBuy' | 'craft' | 'ah' | 'vendor'
  rid?: number
  id: number
  need: number
  got: number
  unit?: number | null
  manual?: boolean
  skip: boolean
  cur?: number | null
  matCost?: number | null
  viaCraft?: boolean
  left: number
  done: boolean
  spent: number
  leftCost: number
}

/** Checkout checklist: what's left to buy / craft, prices locked when ticked, "have it" skips. */
export function checklistLines(
  cat: Catalog,
  ctx: Pick<Ctx, 'faction' | 'travel'>,
  o: AlchOpts,
  sel: Map<number, number>,
  sh: AlchShopping,
): CheckLine[] {
  const check = sh.check
  const all = alchPlan(cat, ctx, sel, o).plan
  const lines: Omit<CheckLine, 'done' | 'spent' | 'leftCost'>[] = []
  const leftCost = (id: number, n: number) => {
    if (n <= 0) return 0
    const vp = vendorPrice(cat, id)
    if (vp != null) return n * vp
    const w = walkBook(id, n)
    return w.noPrice ? 0 : w.cost
  }
  const curUnit = (id: number, n: number) => {
    const vp = vendorPrice(cat, id)
    if (vp != null) return vp
    const w = walkBook(id, Math.max(1, n))
    return w.noPrice ? null : w.unit
  }
  for (const [rid, p] of all) {
    const pc = check.potions[rid] ?? {}
    if (p.mode === 'buy') {
      const it = check.items[p.out] ?? {}
      const got = Math.min(it.got || 0, p.qty)
      lines.push({
        group: 'potionBuy',
        rid,
        id: p.out,
        need: p.qty,
        got,
        unit: it.unit ?? null,
        manual: !!it.manual,
        skip: !!pc.skip,
        cur: curUnit(p.out, p.qty),
        left: pc.skip ? 0 : p.qty - got,
      })
    } else {
      const done = Math.min(pc.crafted || 0, p.qty)
      const part = sh.potions.find((x) => x.r.id === rid)
      lines.push({
        group: 'craft',
        rid,
        id: p.out,
        need: p.qty,
        got: done,
        skip: !!pc.skip,
        matCost: part?.cost ?? null,
        left: pc.skip ? 0 : p.qty - done,
      })
    }
  }
  // ingredients of fully crafted potions were obviously there: they count as got ("used in crafting")
  const craftedDone = new Map(
    [...all]
      .filter(
        ([rid, p]) => p.mode === 'craft' && !check.potions[rid]?.skip && (check.potions[rid]?.crafted || 0) >= p.qty,
      )
      .map(([rid, p]) => [rid, p.qty]),
  )
  const covered = craftedDone.size ? alchExpand(cat, ctx, craftedDone).need : new Map<number, number>()
  for (const x of sh.rows) {
    const it = check.items[x.id] ?? {}
    const vendor = vendorPrice(cat, x.id) != null
    const ticked = Math.min(it.got || 0, x.n)
    const cov = Math.min(x.n, covered.get(x.id) ?? 0)
    const got = Math.max(ticked, cov)
    lines.push({
      group: vendor ? 'vendor' : 'ah',
      id: x.id,
      need: x.n,
      got,
      viaCraft: cov > ticked,
      unit: vendor ? vendorPrice(cat, x.id) : (it.unit ?? null),
      manual: !!it.manual,
      skip: !!it.skip,
      cur: curUnit(x.id, x.n),
      left: it.skip ? 0 : x.n - got,
    })
  }
  return lines.map((l) => ({
    ...l,
    done: l.skip || l.left <= 0,
    spent: l.group === 'craft' || l.skip ? 0 : l.got * (l.unit ?? l.cur ?? 0),
    leftCost: l.group === 'craft' || l.skip ? 0 : leftCost(l.id, l.left),
  }))
}
