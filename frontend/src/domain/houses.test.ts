// Auction houses: picker rules, per-house stores and cut, merged buying, comparisons and arbitrage, static layout.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StaticSource } from '../api/source'
import type { Book, Catalog, ItemInfo, TrackerStats } from '../api/types'
import { betterAt, crossRows, houseQuotes } from './compare'
import {
  activeHouses,
  cutOf,
  houseUrl,
  inHouse,
  missingFactionHouse,
  pickedHouse,
  resetHouses,
  resolveHouse,
  selectHouse,
  setHouses,
  storeOfHouse,
  usableHouses,
  type House,
} from './houses'
import { buyBulk, sellValue, walkBook } from './pricing'
import { resetStore, store } from './store'

const HOUSES: House[] = [
  { key: 'alliance', name: 'Alliance', side: 'A', cut: 0.05 },
  { key: 'neutral', name: 'Blackwater', side: 'N', cut: 0.15 },
  { key: 'horde', name: 'Horde', side: 'H', cut: 0.05 },
]

const cat = {
  version: 1,
  items: {},
  recipes: [],
  byId: new Map(),
  creators: new Map(),
  toolItems: new Set(),
} as unknown as Catalog
const info = (id: number): ItemInfo => ({
  id,
  name: `Item ${id}`,
  reqLevel: null,
  icon: null,
  subclass: null,
  subclassName: null,
  use: null,
  quality: 1,
  sell: 0,
  bop: false,
  found: true,
})

/** list an item at a house: summary + book (levels: [price, qty]) + optional tracked sales */
function list(house: string, id: number, levels: [number, number][], soldPerDay?: number) {
  const st = storeOfHouse(house)
  st.prices ??= { items: {}, snapshot: 's', lastUpdated: 'u' }
  const qty = levels.reduce((a, l) => a + l[1], 0)
  st.prices.items[String(id)] = { price: levels[0][0], quantity: qty, recentMedian: levels[0][0] }
  const book: Book = {
    lastUpdated: 'u',
    lastSeen: 'u',
    price: levels[0][0],
    quantity: qty,
    auctions: levels.map(([price, quantity]) => ({ price, quantity })),
  }
  st.books.set(id, book)
  st.infos.set(id, info(id))
  if (soldPerDay != null) {
    const t: TrackerStats = {
      soldPerDay,
      expiredPerDay: soldPerDay,
      observedHours: 48,
      sold: 40,
      expired: 40,
      avgListed: 10,
      source: 'blizzard',
    } as TrackerStats
    st.tracked.set(id, t)
  }
}

beforeEach(() => {
  resetStore()
  resetHouses()
  setHouses(HOUSES.slice(0, 2), 'alliance')
})
afterEach(() => {
  resetHouses()
  resetStore()
})

describe('picker rules', () => {
  it('offers the faction house and neutral ones; Horde without a Horde house gets Blackwater only', () => {
    expect(usableHouses('A').map((h) => h.key)).toEqual(['alliance', 'neutral'])
    expect(usableHouses('H').map((h) => h.key)).toEqual(['neutral'])
    expect(missingFactionHouse('H')).toBe(true)
    expect(missingFactionHouse('A')).toBe(false)
    // switching to Horde while Alliance is picked moves to Blackwater
    expect(resolveHouse('H', 'alliance')).toBe('neutral')
    expect(resolveHouse('A', 'neutral')).toBe('neutral')
    expect(resolveHouse('A', undefined)).toBe('alliance')
  })

  it('primary house URLs stay unchanged, others get ?ah=', () => {
    expect(houseUrl('/ah/items.json', 'alliance')).toBe('/ah/items.json')
    expect(houseUrl('/ah/items.json', 'neutral')).toBe('/ah/items.json?ah=neutral')
    expect(houseUrl('/ah/items/1/now.json?refresh=1', 'neutral')).toBe('/ah/items/1/now.json?refresh=1&ah=neutral')
  })

  it('an unknown backend leaves one house with the default cut', () => {
    resetHouses()
    setHouses(null)
    expect(cutOf()).toBe(0.05)
    expect(houseUrl('/ah/items.json')).toBe('/ah/items.json')
  })
})

describe('per-house store and cut', () => {
  it('the picked house drives `store` and the cut used for sale values', () => {
    list('alliance', 7, [[1000, 5]])
    list('neutral', 7, [[1000, 5]])
    expect(sellValue(cat, 7).ah).toBe(950)
    selectHouse('neutral', 'one', 'A')
    expect(store).toBe(storeOfHouse('neutral'))
    expect(cutOf()).toBe(0.15)
    expect(sellValue(cat, 7).ah).toBe(850)
    // inHouse pins model code to another house's data and cut
    expect(inHouse('alliance', () => sellValue(cat, 7).ah)).toBe(950)
    expect(cutOf()).toBe(0.15)
  })

  it('house-independent data (item infos, catalogs) is shared', () => {
    storeOfHouse('alliance').infos.set(99, info(99))
    expect(storeOfHouse('neutral').infos.get(99)?.id).toBe(99)
  })
})

describe('buy at all my houses', () => {
  it('walks the merged books cheapest first and says where each unit comes from', () => {
    list('alliance', 3, [
      [100, 2],
      [130, 10],
    ])
    list('neutral', 3, [
      [110, 3],
      [200, 10],
    ])
    expect(walkBook(3, 6).cost).toBe(2 * 100 + 4 * 130) // one house: own book only
    expect(walkBook(3, 6).byHouse).toBeUndefined()
    selectHouse('alliance', 'best', 'A')
    expect(activeHouses().map((h) => h.key)).toEqual(['alliance', 'neutral'])
    const w = walkBook(3, 6)
    expect(w.cost).toBe(2 * 100 + 3 * 110 + 1 * 130)
    expect(w.byHouse).toEqual({ alliance: 3, neutral: 3 })
    expect(buyBulk(3)).toMatchObject({ price: 100, house: 'alliance' })
    // pinned to one house (e.g. a comparison), no cross-house buying
    expect(inHouse('neutral', () => walkBook(3, 2).byHouse)).toBeUndefined()
  })

  it('a Horde character in best mode only buys from houses it can use', () => {
    resetHouses()
    setHouses(HOUSES, 'alliance')
    selectHouse('neutral', 'best', 'H')
    expect(activeHouses().map((h) => h.key)).toEqual(['neutral', 'horde'])
  })
})

describe('comparisons', () => {
  it('better at: another usable house with a clearly higher net after its own cut', () => {
    list('alliance', 5, [[1000, 3]], 20)
    list('neutral', 5, [[1500, 3]], 20)
    const q = houseQuotes(cat, 5)
    expect(q.map((x) => x.house.key)).toEqual(['alliance', 'neutral'])
    expect(q[0].net).toBe(950)
    expect(q[1].net).toBe(1275) // 15% cut
    expect(betterAt(q)?.house.key).toBe('neutral')
    // dearer by less than the extra 10% cut: not better
    list('neutral', 5, [[1100, 3]], 20)
    expect(betterAt(houseQuotes(cat, 5))).toBeNull()
  })

  it('cross-house: listings below the other house’s net, limited by what it sells per day', () => {
    list('alliance', 8, [[2000, 4]], 20)
    list('neutral', 8, [
      [1000, 2],
      [1500, 5],
      [3000, 1],
    ])
    const rows = crossRows(cat, [8])
    const r = rows.find((x) => x.buy.key === 'neutral' && x.sell.key === 'alliance')
    expect(r).toBeDefined()
    expect(r!.sellNet).toBe(1900)
    expect(r!.buyable).toBe(7) // 1000×2 + 1500×5 are below 1900; 3000 is not
    expect(r!.buyUnit).toBeCloseTo((2 * 1000 + 5 * 1500) / 7)
    expect(r!.estimated).toBe(false)
    // no sales data at the neutral house: never a sell side
    expect(rows.some((x) => x.sell.key === 'neutral')).toBe(false)
    expect(pickedHouse().key).toBe('alliance')
  })
})

describe('static snapshot', () => {
  it('reads other houses from h/<key>/ with their own manifest sets', async () => {
    const files: Record<string, string> = {
      'manifest.json': JSON.stringify({
        builtAt: 'b',
        nowTs: 't1',
        now: [1],
        series: [],
        item: [],
        spell: [],
        guide: [],
        houses: {
          primary: 'alliance',
          list: HOUSES.slice(0, 2),
          byKey: { neutral: { nowTs: 't2', now: [2], series: [] } },
        },
      }),
      'ah/items.json': '{"which":"alliance"}',
      'h/neutral/ah/items.json': '{"which":"neutral"}',
      'h/neutral/ah/now/2.json': '{"which":"neutral-book"}',
      'h/neutral/status/bnet.json': '{"auctionHouse":116}',
    }
    const src = new StaticSource('b', async (rel) => files[rel] ?? null)
    expect(await src.getJSON('/ah/items.json')).toEqual({ which: 'alliance' })
    expect(await src.getJSON('/ah/items.json?ah=alliance')).toEqual({ which: 'alliance' })
    expect(await src.getJSON('/ah/items.json?ah=neutral')).toEqual({ which: 'neutral' })
    expect(await src.getJSON('/ah/items/2/now.json?ah=neutral')).toEqual({ which: 'neutral-book' })
    // full snapshot: not listed at that house = empty book with its own snapshot time
    expect(await src.getJSON('/ah/items/1/now.json?ah=neutral')).toMatchObject({
      result: { lastUpdated: 't2', quantity: 0 },
    })
    expect(await src.getJSON('/bnet/status?ah=neutral')).toEqual({ auctionHouse: 116 })
    expect(await src.getJSON('/ah/houses')).toEqual({ primary: 'alliance', houses: HOUSES.slice(0, 2) })
    await expect(src.getJSON('/ah/items.json?ah=horde')).rejects.toThrow(/not in this snapshot/)
  })
})
