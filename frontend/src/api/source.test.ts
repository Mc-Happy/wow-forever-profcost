import { describe, expect, it } from 'vitest'
import { HttpError, seriesAsHourly, StaticSource } from './source'

const files: Record<string, unknown> = {
  'manifest.json': {
    builtAt: 'b',
    nowTs: '2026-01-01T00:00:00Z',
    now: [5],
    series: [5],
    item: [5],
    spell: [],
    guide: ['171/2'],
  },
  'ah/now/5.json': { result: { quantity: 3 } },
  'market/series/5.json': { h: [[1700000000, 10, 2]], d: [] },
  'tracker/stats.json': { '5': { soldPerDay: 1 } },
  'wh/catalog/171.json': { catalog: { version: 1 } },
  'wh/guides/171/2.json': { guides: [] },
  'questie/levels.json': { source: 'QuestieDB', quests: {} },
}
const src = new StaticSource('b', async (rel) => (rel in files ? JSON.stringify(files[rel]) : null))

describe('StaticSource maps backend routes to snapshot files', () => {
  it('books: listed file, else an empty book', async () => {
    expect(await src.getJSON('/ah/items/5/now.json')).toEqual({ result: { quantity: 3 } })
    expect(((await src.getJSON('/ah/items/6/now.json')) as { result: { quantity: number } }).result.quantity).toBe(0)
  })
  it('history comes from the compact series', async () => {
    const h = (await src.getJSON('/ah/items/5/hourly.json?local=1')) as { result: { hourly: unknown[] } }
    expect(h.result.hourly).toEqual([{ snapshot: '2023-11-14T22:13:20Z', price: 10, quantity: 2 }])
  })
  it('tracker stats subset, register is a no-op', async () => {
    expect(await src.getJSON('/tracker/stats?ids=5,7')).toEqual({ '5': { soldPerDay: 1 }, '7': null })
    expect(await src.getJSON('/tracker/register?ids=5')).toEqual({ tracked: 0, new: 0, enabled: false })
  })
  it('QuestieDB quest levels', async () => {
    expect(await src.getJSON('/questie/levels')).toEqual({ source: 'QuestieDB', quests: {} })
  })
  it('wowhead files, guides by manifest, misses are 404', async () => {
    expect(await src.getJSON('/wh/catalog?skill=171')).toEqual({ catalog: { version: 1 } })
    expect(await src.getJSON('/wh/guides?skill=171&guide=2')).toEqual({ guides: [] })
    await expect(src.getJSON('/wh/item/6')).rejects.toBeInstanceOf(HttpError)
    await expect(src.getJSON('/nope')).rejects.toMatchObject({ status: 404 })
  })
  it('seriesAsHourly marks freshness', () => {
    expect(seriesAsHourly(1, { h: [[100, 1, 1]], d: [] }, 100_000 + 3600e3).result.fresh).toBe(true)
  })
})
