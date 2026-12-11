// Sell-through tab: ranking by profit per day, skill cap, products vs materials, filters, batch outcome.
import { beforeEach, describe, expect, it } from 'vitest'
import type { Book, Catalog, ItemInfo, Recipe, TrackerStats } from '../api/types'
import { batchOutcome, DEFAULT_FILTER, filterRows, marketGroup, sellerRows, type MarketGroup } from './sellers'
import { resetStore, store } from './store'

const recipe = (over: Partial<Recipe> = {}): Recipe => ({
  id: 1,
  name: 'Test Recipe',
  learn: 50,
  colors: [50, 60, 70, 80],
  skillUps: 1,
  reagents: [[10, 1]],
  creates: [20, 1, 1],
  trainer: true,
  cost: 0,
  cooldown: 0,
  starter: false,
  drop: false,
  quest: false,
  event: false,
  vendor: [],
  recipeItem: null,
  reputation: null,
  specialization: null,
  forever: false,
  tools: [],
  focus: null,
  ...over,
})

function catalog(recipes: Recipe[], items: Catalog['items'] = {}): Catalog {
  const byId = new Map(recipes.map((r) => [r.id, r]))
  const creators = new Map<number, Recipe[]>()
  for (const r of recipes) if (r.creates) creators.set(r.creates[0], [...(creators.get(r.creates[0]) ?? []), r])
  return { version: 1, skill: 300, recipes, items, vendors: {}, tools: {}, byId, creators, toolItems: new Set() }
}

const info = (id: number, sell = 0): ItemInfo => ({
  id,
  name: `Item ${id}`,
  reqLevel: null,
  icon: null,
  subclass: null,
  subclassName: null,
  use: null,
  quality: 1,
  sell,
  bop: false,
  found: true,
})

function list(id: number, price: number, qty = 50, sell = 0) {
  store.prices!.items[String(id)] = { price, quantity: qty, recentMedian: price }
  const book: Book = { lastUpdated: 'u', lastSeen: 'u', price, quantity: qty, auctions: [{ price, quantity: qty }] }
  store.books.set(id, book)
  store.infos.set(id, info(id, sell))
}

/** tracker numbers: soldPerDay with a 50 % sale rate */
function sells(id: number, soldPerDay: number) {
  const t: TrackerStats = {
    observedHours: 100,
    soldPerDay,
    definiteSoldPerDay: soldPerDay,
    expiredPerDay: soldPerDay,
    ambiguousPerDay: 0,
    avgListed: 10,
    sold: 50,
    expired: 50,
    ambiguous: 0,
    reposted: 0,
    since: null,
    lastTs: null,
  }
  store.tracked.set(id, t)
}

const ctx = { faction: 'A', travel: false } as const
const opts = { cap: 300, windowH: 24 }
const g = (crafted: number[], materials: number[]): { prof: number; group: MarketGroup }[] => [
  { prof: 164, group: { crafted, materials } },
]

let snap = 0
beforeEach(() => {
  resetStore()
  store.prices = { items: {}, snapshot: `s${++snap}`, lastUpdated: 'u' }
})

describe('marketGroup', () => {
  it('keeps the recipes’ outputs and reagents the collector follows', () => {
    const cat = catalog([
      recipe({
        reagents: [
          [10, 2],
          [11, 1],
        ],
        creates: [20, 1, 1],
      }),
    ])
    expect(marketGroup(cat, { crafted: [20], materials: [10], byProfession: {} })).toEqual({
      crafted: [20],
      materials: [10],
    })
  })
})

describe('sellerRows', () => {
  it('product margin = AH after the cut − materials per unit; profit/day = margin × units you sell', () => {
    const cat = catalog([recipe({ reagents: [[10, 2]], creates: [20, 2, 2] })])
    list(10, 100)
    list(20, 1000)
    sells(20, 10)
    const [r] = sellerRows(cat, ctx, g([20], []), opts)
    expect(r.kind).toBe('product')
    expect(r.matUnit).toBe(100) // 2 × 100 for 2 units
    expect(r.margin).toBe(r.net - 100)
    expect(r.perDay).toBeGreaterThan(0)
    expect(r.profitPerDay).toBeCloseTo(r.margin * r.perDay)
  })

  it('recipes sold only for Merchant’s Favor count as learnable, tagged with the favor cost', () => {
    const favorVendor = { npc: 1, price: 0, currency: [3402, 240], item: null, limited: false }
    const cat = catalog([recipe({ trainer: false, vendor: [favorVendor], recipeItem: 999, forever: true })])
    list(10, 100)
    list(20, 1000)
    sells(20, 10)
    const [r] = sellerRows(cat, ctx, g([20], []), opts)
    expect(r.kind).toBe('product')
    expect(r.recipe).not.toBeNull()
    expect(r.favor).toBe(240)
  })

  it('recipes with an unknown source (no favor vendor) are still left out', () => {
    const cat = catalog([recipe({ trainer: false, recipeItem: 999, drop: true })])
    list(10, 100)
    list(20, 1000)
    sells(20, 10)
    expect(sellerRows(cat, ctx, g([20], []), opts)).toEqual([])
  })

  it('materials count at their full sale price; vendor items are left out', () => {
    const cat = catalog(
      [
        recipe({
          reagents: [
            [10, 1],
            [11, 1],
          ],
        }),
      ],
      {
        11: { name: 'Thread', quality: 1, type: 'vendor', price: 10, gathered: false },
      },
    )
    list(10, 500)
    list(11, 20)
    sells(10, 20)
    const rows = sellerRows(cat, ctx, g([], [10, 11]), opts)
    expect(rows.map((r) => r.id)).toEqual([10])
    expect(rows[0].kind).toBe('material')
    expect(rows[0].margin).toBe(rows[0].net)
  })

  it('ranks by profit per day, rows without sales data last', () => {
    const cat = catalog([
      recipe({ id: 1, reagents: [[10, 1]], creates: [20, 1, 1] }),
      recipe({ id: 2, reagents: [[10, 1]], creates: [21, 1, 1] }),
      recipe({ id: 3, reagents: [[10, 1]], creates: [22, 1, 1] }),
    ])
    list(10, 100)
    list(20, 400)
    list(21, 2000)
    list(22, 5000) // no sales data
    sells(20, 30)
    sells(21, 30)
    const rows = sellerRows(cat, ctx, g([20, 21, 22], []), opts)
    expect(rows.map((r) => r.id)).toEqual([21, 20, 22])
    expect(rows[2].noData).toBe(true)
  })

  it('skill cap: picks a recipe you can learn; a product above the cap is flagged', () => {
    const cat = catalog([
      recipe({ id: 1, learn: 200, colors: [200, 210, 220, 230], reagents: [[10, 1]], creates: [20, 1, 1] }),
      recipe({ id: 2, learn: 50, reagents: [[10, 3]], creates: [21, 1, 1] }),
      recipe({ id: 3, learn: 150, colors: [150, 160, 170, 180], reagents: [[10, 1]], creates: [21, 1, 1] }),
    ])
    list(10, 100)
    list(20, 1000)
    list(21, 1000)
    const at100 = sellerRows(cat, ctx, g([20, 21], []), { ...opts, cap: 100 })
    expect(at100.find((r) => r.id === 20)?.aboveCap).toBe(true)
    expect(at100.find((r) => r.id === 21)?.recipe?.id).toBe(2) // the only one within the cap, though dearer
    const at300 = sellerRows(cat, ctx, g([20, 21], []), opts)
    expect(at300.find((r) => r.id === 21)?.recipe?.id).toBe(3) // cheapest once both are learnable
    expect(at300.find((r) => r.id === 20)?.aboveCap).toBe(false)
  })

  it('a cooldown caps the units you can make a day', () => {
    const cat = catalog([recipe({ cooldown: 86400, reagents: [[10, 1]], creates: [20, 1, 1] })])
    list(10, 100)
    list(20, 1000)
    sells(20, 50)
    const [r] = sellerRows(cat, ctx, g([20], []), opts)
    expect(r.perDay).toBeLessThanOrEqual(1)
  })
})

describe('filterRows', () => {
  it('hides unprofitable and above-cap rows; search ignores the filters', () => {
    const cat = catalog([
      recipe({ id: 1, reagents: [[10, 1]], creates: [20, 1, 1] }),
      recipe({ id: 2, reagents: [[10, 10]], creates: [21, 1, 1] }), // loses money
      recipe({ id: 3, learn: 290, colors: [290, 295, 300, 305], reagents: [[10, 1]], creates: [22, 1, 1] }),
    ])
    list(10, 100)
    list(20, 1000)
    list(21, 500)
    list(22, 3000)
    for (const id of [20, 21, 22]) sells(id, 10)
    const rows = sellerRows(cat, ctx, g([20, 21, 22], [10]), { ...opts, cap: 200 })
    const f = filterRows(rows, { ...DEFAULT_FILTER, kind: 'all' })
    expect(f.shown.map((r) => r.id)).toEqual([20])
    expect(f.noData.map((r) => r.id)).toEqual([10]) // the material has no sales data
    expect(filterRows(rows, { ...DEFAULT_FILTER, profitable: false, kind: 'product' }).shown.map((r) => r.id)).toEqual([
      20, 21,
    ])
    expect(filterRows(rows, DEFAULT_FILTER).noData).toEqual([]) // default: crafted only
    expect(filterRows(rows, { ...DEFAULT_FILTER, query: 'item 22' }).shown.map((r) => r.id)).toEqual([22])
  })
})

describe('filterRows cooldown', () => {
  it('“No cooldown” hides products whose recipe has a cooldown', () => {
    const cat = catalog([
      recipe({ id: 1, reagents: [[10, 1]], creates: [20, 1, 1] }),
      recipe({ id: 2, reagents: [[10, 1]], creates: [21, 1, 1], cooldown: 86400 }),
    ])
    list(10, 100)
    list(20, 1000)
    list(21, 1000)
    sells(20, 10)
    sells(21, 10)
    const rows = sellerRows(cat, ctx, g([20, 21], [10]), opts)
    expect(
      filterRows(rows, DEFAULT_FILTER)
        .shown.map((r) => r.id)
        .sort(),
    ).toEqual([20, 21])
    expect(filterRows(rows, { ...DEFAULT_FILTER, noCooldown: true }).shown.map((r) => r.id)).toEqual([20])
  })
})

describe('batchOutcome', () => {
  it('unsold units go to the vendor; materials are paid for every unit', () => {
    const cat = catalog([recipe({ reagents: [[10, 1]], creates: [20, 1, 1] })])
    list(10, 100)
    list(20, 1000, 50, 40)
    sells(20, 2)
    const [r] = sellerRows(cat, ctx, g([20], []), opts)
    const b = batchOutcome(r, 30, 24)
    expect(b.sold).toBeLessThan(30)
    expect(b.cost).toBe(3000)
    expect(b.income).toBeGreaterThan((30 - b.sold) * 40) // unsold at the 40c vendor price, plus AH sales
    expect(b.profit).toBeCloseTo(b.income - b.cost)
    expect(b.clearDays).toBeCloseTo(30 / r.perDay)
  })
})

describe('unmakeable products', () => {
  it('a product without a usable recipe is left out unless it is also a material', () => {
    const cat = catalog([
      recipe({ id: 1, specialization: 'x', reagents: [[10, 1]], creates: [20, 1, 1] }),
      recipe({ id: 2, specialization: 'x', reagents: [[10, 1]], creates: [21, 1, 1] }),
      recipe({ id: 3, reagents: [[21, 1]], creates: [22, 1, 1] }),
    ])
    for (const id of [10, 20, 21, 22]) list(id, 1000)
    const rows = sellerRows(cat, ctx, g([20, 21, 22], [10, 21]), opts)
    expect(rows.find((r) => r.id === 20)).toBeUndefined()
    expect(rows.find((r) => r.id === 21)?.kind).toBe('material')
  })
})
