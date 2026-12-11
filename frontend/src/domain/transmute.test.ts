// Transmutes tab: detection, profit per cast / batch (buy vs own mats), elemental ring, Philosopher's Stone, shopping
// list. Synthetic store (runs in CI); one smoke test over the golden fixtures when they are present.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Book, Catalog, ItemInfo, Recipe } from '../api/types'
import { frozenMs, goldenSource, hasFixtures } from '../test/golden'
import { HOUR } from './constants'
import { makeUnitCost } from './pricing'
import { dearHours } from './stats'
import { resetStore, store } from './store'
import {
  batchSteps,
  bestBatch,
  castsPerDay,
  elementalRing,
  isConversion,
  philosopherStone,
  postPrice,
  profitHistory,
  profitSeries,
  transmuteAucRows,
  transmuteList,
  transmuteProfit,
  transmuteShopping,
  type TEntry,
} from './transmute'

const recipe = (over: Partial<Recipe> = {}): Recipe => ({
  id: 1,
  name: 'Transmute: Test',
  learn: 275,
  colors: [275, 275, 282, 290],
  skillUps: 1,
  reagents: [[10, 1]],
  creates: [20, 1, 1],
  trainer: false,
  cost: 0,
  cooldown: 82800,
  starter: false,
  drop: false,
  quest: false,
  event: false,
  vendor: [],
  recipeItem: null,
  reputation: null,
  specialization: null,
  forever: false,
  tools: ['c12'],
  focus: null,
  ...over,
})

function catalog(recipes: Recipe[], items: Catalog['items'] = {}, tools: Catalog['tools'] = {}): Catalog {
  const byId = new Map(recipes.map((r) => [r.id, r]))
  const creators = new Map<number, Recipe[]>()
  for (const r of recipes) if (r.creates) creators.set(r.creates[0], [...(creators.get(r.creates[0]) ?? []), r])
  return { version: 1, skill: 300, recipes, items, vendors: {}, tools, byId, creators, toolItems: new Set() }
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

/** summary price + order book (levels [price, qty]) */
function list(id: number, levels: [number, number][], sell = 0) {
  const qty = levels.reduce((a, [, q]) => a + q, 0)
  const lo = Math.min(...levels.map(([p]) => p))
  store.prices!.items[String(id)] = { price: lo, quantity: qty, recentMedian: lo }
  const book: Book = {
    lastUpdated: 'u',
    lastSeen: 'u',
    price: lo,
    quantity: qty,
    auctions: levels.map(([price, quantity]) => ({ price, quantity })),
  }
  store.books.set(id, book)
  store.infos.set(id, info(id, sell))
}

const entry = (cat: Catalog, id: number): TEntry => transmuteList(cat).find((e) => e.r.id === id)!
const opts = { mode: 'buy' as const, windowH: 48 }

let snap = 0
beforeEach(() => {
  resetStore()
  // a fresh snapshot id per test: usualPrice memoizes per (history, snapshot)
  store.prices = { items: {}, snapshot: `s${++snap}`, lastUpdated: 'u' }
})

describe('transmute list', () => {
  it('finds transmutes by name or stone + cooldown, skips other recipes', () => {
    const cat = catalog([
      recipe({ id: 1, name: 'Transmute: Iron to Gold', learn: 225, cooldown: 3600 }),
      recipe({ id: 2, name: 'Odd Cooldown Thing', learn: 250 }),
      recipe({ id: 3, name: 'Major Healing Potion', cooldown: 0, tools: [] }),
      recipe({ id: 4, name: 'Transmute: Elemental Fire', learn: 300, cooldown: 0, creates: [30, 3, 3] }),
    ])
    const l = transmuteList(cat)
    expect(l.map((e) => e.r.id)).toEqual([1, 2, 4])
    expect(l[2].yld).toBe(3)
    expect(castsPerDay(l[0])).toBe(24)
    expect(castsPerDay(l[2])).toBe(Infinity)
    expect(l.every((e) => e.needsStone)).toBe(true)
  })
})

describe('transmute profit', () => {
  it('buy: cheapest listings per cast, order book walked for the batch, AH cut on the result', () => {
    const cat = catalog([recipe({ id: 1, reagents: [[10, 1]], creates: [20, 1, 1] })])
    list(10, [
      [1000, 2],
      [1500, 10],
    ])
    list(20, [[3000, 50]])
    const x = transmuteProfit(cat, entry(cat, 1), 0, opts)
    expect(x.costCast).toBe(1000)
    expect(x.valueCast).toBe(Math.floor(3000 * 0.95))
    expect(x.profitCast).toBe(2850 - 1000)
    expect(x.margin).toBeCloseTo(1.85)
    expect(x.perDay).toBeCloseTo((2850 - 1000) * (86400 / 82800))
    const b = transmuteProfit(cat, entry(cat, 1), 4, opts)
    expect(b.batchCost).toBe(2 * 1000 + 2 * 1500)
    expect(b.units).toBe(4)
    // no sales history: valued as if everything sells at today's price, flagged
    expect(b.flags.noSales).toBe(true)
    expect(b.batchProfit).toBe(4 * 2850 - 5000)
    // sell chance: one cast's output with no casts planned, the batch once casts are set
    expect(x.turn).toBeNull()
    expect(x.sell?.n).toBe(1)
    expect(b.sell).toBe(b.turn)
    expect(b.sell?.n).toBe(4)
  })

  it('own mats: reagents valued at what they would sell for', () => {
    const cat = catalog([recipe({ id: 1 })])
    list(10, [[1000, 5]], 50)
    list(20, [[3000, 5]])
    const x = transmuteProfit(cat, entry(cat, 1), 3, { mode: 'own', windowH: 48 })
    expect(x.costCast).toBe(950)
    expect(x.batchCost).toBe(3 * 950)
    expect(x.inputs[0].source).toBe('own')
  })

  it('multi-reagent and multi-yield, vendor floor on the result', () => {
    const cat = catalog(
      [
        recipe({
          id: 1,
          reagents: [
            [10, 1],
            [11, 2],
          ],
          creates: [20, 3, 3],
          cooldown: 0,
        }),
      ],
      { '11': { name: 'Vial', quality: 1, type: 'vendor', price: 100, gathered: false } },
    )
    list(10, [[500, 10]])
    store.infos.set(20, info(20, 400)) // not on the AH: vendor only
    const x = transmuteProfit(cat, entry(cat, 1), 0, opts)
    expect(x.costCast).toBe(500 + 200)
    expect(x.valueCast).toBe(3 * 400)
    expect(x.flags.vendorOnly).toBe(true)
    expect(x.perDay).toBeNull()
  })

  it('flags a missing price', () => {
    const cat = catalog([recipe({ id: 1 })])
    list(20, [[3000, 5]])
    expect(transmuteProfit(cat, entry(cat, 1), 0, opts).flags.noPrice).toBe(true)
  })
})

describe('elemental ring', () => {
  it('ranks conversions and picks the best per essence', () => {
    const cat = catalog([
      recipe({ id: 1, reagents: [[10, 1]], creates: [20, 1, 1] }), // A -> B
      recipe({ id: 2, reagents: [[10, 1]], creates: [30, 1, 1] }), // A -> C
      recipe({ id: 3, reagents: [[20, 1]], creates: [10, 1, 1] }), // B -> A
      recipe({ id: 4, name: 'Transmute: Iron to Gold', cooldown: 3600, reagents: [[40, 1]], creates: [50, 1, 1] }),
    ])
    list(10, [[1000, 10]])
    list(20, [[2000, 10]])
    list(30, [[5000, 10]])
    list(40, [[100, 10]])
    list(50, [[900, 10]])
    const results = transmuteList(cat).map((e) => transmuteProfit(cat, e, 0, opts))
    expect(results.filter((x) => isConversion(x.e)).length).toBe(3)
    const ring = elementalRing(results)
    expect(ring.routes.map((r) => [r.from, r.to])).toEqual([
      [10, 30],
      [10, 20],
      [20, 10],
    ])
    expect(ring.bestFrom.get(10)?.to).toBe(30)
    expect(ring.bestFrom.get(20)?.res.profitCast).toBeLessThan(0)
  })
})

describe('stone and shopping list', () => {
  const stoneRecipe = recipe({
    id: 9,
    name: "Philosopher's Stone",
    reagents: [
      [10, 4],
      [60, 1],
    ],
    creates: [99, 1, 1],
    tools: [],
    cooldown: 0,
    trainer: true,
  })
  const tools = { c12: { items: [99], name: "Philosopher's Stone" } }

  it('prices the stone by crafting it', () => {
    const cat = catalog([recipe({ id: 1 }), stoneRecipe], {}, tools)
    list(10, [[1000, 20]])
    list(60, [[500, 5]])
    const s = philosopherStone(cat, makeUnitCost(cat, { faction: 'A' }))
    expect(s?.id).toBe(99)
    expect(s?.source).toBe('craft')
    expect(s?.cost).toBe(4 * 1000 + 500)
  })

  it('merges reagents across transmutes, adds the stone without one, exports for Auctionator', () => {
    const cat = catalog(
      [
        recipe({ id: 1, reagents: [[10, 1]], creates: [20, 1, 1] }),
        recipe({ id: 2, reagents: [[10, 1]], creates: [30, 1, 1] }),
        stoneRecipe,
      ],
      {},
      tools,
    )
    list(10, [
      [1000, 3],
      [2000, 20],
    ])
    list(60, [[500, 5]])
    const plan = [
      { e: entry(cat, 1), n: 2 },
      { e: entry(cat, 2), n: 3 },
    ]
    const stone = philosopherStone(cat, makeUnitCost(cat, { faction: 'A' }))
    const have = transmuteShopping(cat, plan, stone, true)
    expect(have.lines).toHaveLength(1)
    expect(have.lines[0]).toMatchObject({ id: 10, n: 5, cost: 3 * 1000 + 2 * 2000, maxUnit: 2000 })
    const without = transmuteShopping(cat, plan, stone, false)
    expect(without.lines.find((l) => l.id === 10)?.n).toBe(9)
    expect(without.lines.find((l) => l.id === 60)?.n).toBe(1)
    expect(transmuteAucRows(cat, without.lines)).toEqual([
      { name: 'Item 10', qty: 9, max: 2000 },
      { name: 'Item 60', qty: 1, max: 500 },
    ])
    expect(transmuteShopping(cat, [], stone, false).lines).toHaveLength(0)
  })
})

describe.skipIf(!hasFixtures)('golden fixtures', () => {
  it('loads every transmute of the real catalog with prices', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(frozenMs())
    try {
      resetStore() // no synthetic price summary: load the fixture's
      const { loadTransmute } = await import('../services/tabs')
      const { cat, list: l } = await loadTransmute(goldenSource())
      expect(l).toHaveLength(13)
      const gold = l.find((e) => e.r.id === 11479)!
      const x = transmuteProfit(cat, gold, 5, { mode: 'buy', windowH: 48 })
      expect(x.costCast).toBeGreaterThan(0)
      expect(x.valueCast).toBeGreaterThan(0)
      expect(philosopherStone(cat, makeUnitCost(cat, { faction: 'A' }))?.id).toBe(9149)
      expect(
        elementalRing(l.map((e) => transmuteProfit(cat, e, 0, { mode: 'buy', windowH: 48 }))).routes.length,
      ).toBeGreaterThan(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('smelting (miner)', () => {
  it('buys ore instead of the bar when that is cheaper, in the profit and the shopping list', () => {
    const cat = catalog([
      recipe({ id: 1, name: 'Transmute: Iron to Gold', reagents: [[3575, 1]], creates: [3577, 1, 1] }),
    ])
    list(3575, [[1000, 50]])
    list(2772, [[800, 50]])
    list(3577, [[3000, 50]])
    const e = entry(cat, 1)
    const plain = transmuteProfit(cat, e, 0, opts)
    expect(plain.costCast).toBe(1000)
    const miner = transmuteProfit(cat, e, 4, { ...opts, smelt: true })
    expect(miner.costCast).toBe(800)
    expect(miner.inputs[0]).toMatchObject({ source: 'smelt', ore: { id: 2772, ratio: 1 } })
    expect(miner.batchCost).toBe(3200)
    // own mats: your bars are worth what they sell for, smelting doesn't apply
    expect(transmuteProfit(cat, e, 0, { mode: 'own', windowH: 48, smelt: true }).inputs[0].source).toBe('own')
    const shop = transmuteShopping(cat, [{ e, n: 4 }], null, true, true)
    expect(shop.lines).toHaveLength(1)
    expect(shop.lines[0]).toMatchObject({ id: 2772, n: 4, cost: 3200, smeltInto: 3575 })
    expect(transmuteAucRows(cat, shop.lines)[0]).toMatchObject({ name: 'Item 2772', qty: 4 })
  })

  it('keeps the bar when it is cheaper than the ore', () => {
    const cat = catalog([recipe({ id: 1, reagents: [[3575, 1]], creates: [3577, 1, 1] })])
    list(3575, [[700, 50]])
    list(2772, [[800, 50]])
    list(3577, [[3000, 50]])
    expect(transmuteProfit(cat, entry(cat, 1), 2, { ...opts, smelt: true }).inputs[0].source).toBe('ah')
    expect(transmuteShopping(cat, [{ e: entry(cat, 1), n: 2 }], null, true, true).lines[0].id).toBe(3575)
  })
})

describe('profit history', () => {
  it('joins hourly prices of every item and goes below zero', () => {
    const cat = catalog([recipe({ id: 1, reagents: [[10, 2]], creates: [20, 1, 1] })])
    store.infos.set(20, info(20, 0))
    const t0 = Date.parse('2026-11-01T00:00:00Z')
    const hourly = (f: (h: number) => number, skip?: number) =>
      Array.from({ length: 30 }, (_, h) => h)
        .filter((h) => h !== skip)
        .map((h) => ({ snapshot: new Date(t0 + h * HOUR).toISOString(), price: f(h), quantity: 5 }))
    // flat prices so the 3-hour smoothing keeps them; the output halves from hour 15
    store.rawHist.set(10, { hourly: hourly(() => 1000), daily: [] })
    store.rawHist.set(20, { hourly: hourly((h) => (h < 15 ? 4000 : 1000), 7), daily: [] })
    const h = profitHistory(cat, entry(cat, 1), { mode: 'buy' })
    expect(h.series).toHaveLength(29) // hour 7 has no result price
    expect(h.series[0].p).toBe(4000 * 0.95 - 2000)
    expect(h.series[h.series.length - 1].p).toBe(950 - 2000)
    expect(h.st?.min).toBeLessThan(0)
    // own mats: inputs after the cut
    expect(profitSeries(cat, entry(cat, 1), { mode: 'own' })[0].p).toBe(3800 - 1900)
  })
})

describe('best batch', () => {
  it('finds where the total profit peaks as dearer inputs are bought', () => {
    const cat = catalog([recipe({ id: 1, cooldown: 0 })])
    list(10, [
      [100, 5],
      [200, 5],
      [400, 10],
    ])
    store.prices!.items['10'].recentMedian = 250 // usual price: the 400 listings aren't an overpriced tail
    list(20, [[300, 500]])
    // no sales data: the result stays at 285 each; per cast 185 (5×), 85 (5×), then −115
    const b = bestBatch(cat, entry(cat, 1), opts)
    expect(b.best).toBe(10)
    expect(b.profit).toBe(5 * 185 + 5 * 85)
    expect(b.limit).toBe('market')
    expect(b.breakEven).toBe(20) // 1350 − 10 × 115 > 0; at 21 the listings run out
  })

  it('reports supply as the limit and null when nothing pays', () => {
    const cat = catalog([recipe({ id: 1, cooldown: 0 })])
    list(10, [[100, 3]])
    list(20, [[300, 500]])
    expect(bestBatch(cat, entry(cat, 1), opts)).toMatchObject({ best: 3, limit: 'supply' })
    list(20, [[50, 500]])
    expect(bestBatch(cat, entry(cat, 1), opts).best).toBeNull()
    expect(batchSteps(200).slice(28, 33)).toEqual([29, 30, 35, 40, 45])
  })
})

describe('post price', () => {
  it('undercuts the floor, ignores a dumped floor, never goes below the vendor', () => {
    list(20, [
      [1000, 3],
      [1040, 2],
      [1500, 5],
    ])
    store.prices!.items['20'].recentMedian = 1000
    expect(postPrice(20)).toMatchObject({ floor: 1000, suggest: 999, net: Math.floor(999 * 0.95), nearFloor: 5 })
    store.books.get(20)!.auctions[0].price = 500 // someone dumped 3 units
    store.prices!.snapshot = 'dumped' // new snapshot, as after a real refresh
    expect(postPrice(20)).toMatchObject({ floor: 500, dumped: true, low: false, suggest: 1000 })
    store.books.get(20)!.auctions[0].quantity = 40 // plenty that cheap: the market moved, still undercut
    store.prices!.snapshot = 'moved'
    expect(postPrice(20)).toMatchObject({ floor: 500, dumped: false, low: true, suggest: 499 })
    store.books.get(20)!.auctions[0].quantity = 3
    store.infos.set(20, info(20, 2000)) // the vendor pays more
    store.prices!.snapshot = 'vendor'
    expect(postPrice(20)).toMatchObject({ suggest: Math.ceil(2000 / 0.95), vendorBetter: true })
  })
})

describe('dear hours', () => {
  it('finds the priciest 3-hour window when it repeats daily', () => {
    const t0 = Date.parse('2026-11-01T00:00:00Z')
    const series = Array.from({ length: 7 * 24 }, (_, i) => ({
      t: t0 + i * HOUR,
      p: [18, 19, 20].includes(i % 24) ? 120 : 100,
    }))
    const w = dearHours(series)
    expect(w?.from).toBe(18)
    expect(w?.avg).toBeGreaterThan(1.1)
    expect(dearHours(series.map((x) => ({ ...x, p: 100 })))).toBeNull()
  })
})
