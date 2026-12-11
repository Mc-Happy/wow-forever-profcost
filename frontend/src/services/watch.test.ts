// @vitest-environment jsdom
// Watchlist checker: one evaluation per AH snapshot, price points recorded, the rule state advanced on an alert.
import { beforeEach, describe, expect, it } from 'vitest'
import { StaticSource, type DataSource } from '../api/source'
import type { PriceSummary } from '../api/types'
import { setSource } from '../state/source'
import { DEFAULT_WATCH_SETTINGS, useWatch } from '../state/watch'
import { store } from '../domain/store'
import { checkWatch, observe, seedHistory } from './watch'

let sum: PriceSummary
const fake: DataSource = {
  isStatic: false,
  builtAt: null,
  async getJSON<T>(url: string): Promise<T> {
    if (url.startsWith('/ah/items.json')) return { result: structuredClone(sum) } as T
    throw new Error(`unexpected ${url}`)
  },
}

describe('checkWatch', () => {
  beforeEach(() => {
    setSource(fake)
    useWatch.setState({
      items: [
        {
          id: 1,
          name: 'Robe',
          quality: 2,
          icon: null,
          rule: { target: 150 },
          addedAt: 0,
          addedPrice: null,
          state: null,
        },
      ],
      settings: { ...DEFAULT_WATCH_SETTINGS, notify: true },
      hist: {},
      queued: [],
      lastSnapshot: null,
      summary: null,
      checking: false,
    })
  })

  it('judges each snapshot once', async () => {
    sum = { snapshot: '2026-12-08T10:00:00Z', lastUpdated: '', items: { 1: { price: 200, quantity: 2 } } }
    expect(await checkWatch()).toBe(true)
    let it = useWatch.getState().items[0]
    expect(it.state).toMatchObject({ price: 200, qty: 2, notifiedAt: null })
    expect(it.addedPrice).toBe(200)
    expect(useWatch.getState().hist[1]).toHaveLength(1)

    expect(await checkWatch()).toBe(false) // same snapshot: nothing new
    expect(useWatch.getState().hist[1]).toHaveLength(1)

    sum = { snapshot: '2026-12-08T11:00:00Z', lastUpdated: '', items: { 1: { price: 140, quantity: 1 } } }
    expect(await checkWatch()).toBe(true)
    it = useWatch.getState().items[0]
    expect(it.state).toMatchObject({ price: 140, notifiedPrice: 140 }) // target alert
    expect(it.addedPrice).toBe(200)
    expect(useWatch.getState().hist[1].map((p) => p[1])).toEqual([200, 140])
    expect(useWatch.getState().lastSnapshot).toBe('2026-12-08T11:00:00Z')
  })

  it('an item missing from the summary is sold out', () => {
    const s = { snapshot: 'x', lastUpdated: '', items: { 2: { price: 5, quantity: 1 } } }
    expect(observe(1, s, 1)).toEqual({ price: 0, qty: 0 })
    expect(observe(2, s, 1)).toEqual({ price: 5, qty: 1 })
    const book = {
      auctions: [
        { price: 5, quantity: 1 },
        { price: 9, quantity: 5 },
      ],
    } as never
    expect(observe(2, s, 3, book)).toEqual({ price: 8, qty: 1 }) // (5 + 9 + 9) / 3 = 7.67 → 8
  })
})

describe('seedHistory', () => {
  const live = (urls: string[]): DataSource => ({
    isStatic: false,
    builtAt: null,
    async getJSON<T>(url: string): Promise<T> {
      urls.push(url)
      const id = Number(url.match(/items\/(\d+)\//)?.[1])
      const hourly = id === 13 ? [] : [{ snapshot: '2026-12-08T10:00:00Z', price: 100, quantity: 1 }]
      return { result: { hourly, daily: [] } } as T
    },
  })

  it('fetches Undermine history once per item, a few at a time, live only', async () => {
    const urls: string[] = []
    setSource(live(urls))
    store.rawHist.set(11, { hourly: [{ snapshot: '2026-12-08T10:00:00Z', price: 5, quantity: 1 }], daily: [] })
    expect(await seedHistory([11, 12, 13, 14, 15, 16, 17, 18], 5)).toBe(4) // 11 has history; 13 has none upstream
    expect(urls.sort()).toEqual([12, 13, 14, 15, 16].map((i) => `/ah/items/${i}/hourly.json`)) // no ?local=1
    expect(store.rawHist.get(12)?.hourly).toHaveLength(1)
    urls.length = 0
    expect(await seedHistory([12, 13])).toBe(0) // tried already this page load
    expect(urls).toEqual([])

    let reads = 0
    setSource(
      new StaticSource('2026-12-08T10:00:00Z', async () => {
        reads++
        throw new Error('offline')
      }),
    )
    expect(await seedHistory([90])).toBe(0)
    expect(reads).toBe(0)
  })
})
