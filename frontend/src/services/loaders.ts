// Loading data into the store through a DataSource (ports of the page's loadProfession / loadBooks / ...).
import { HttpError, pool, type DataSource } from '../api/source'
import type {
  Book,
  Catalog,
  CatalogJson,
  CompactSeries,
  Guide,
  HourlyPoint,
  ItemInfo,
  ItemsJson,
  MarketStatus,
  SpellInfo,
  TrackerStats,
  TrackerStatus,
} from '../api/types'
import { activeHouses, houseUrl, housesReady, pickedHouse, storeOfHouse, usableHouses } from '../domain/houses'
import { store, type Store } from '../domain/store'
import { turnoverStats } from '../domain/turnover'

export type Progress = (done: number, total: number) => void
const RATE_LIMIT = 'Undermine rate limit reached – wait a bit and retry.'

export async function loadProfession(src: DataSource, profId: number): Promise<{ cat: Catalog; guides: Guide[] }> {
  if (!store.catalogs.has(profId)) {
    const [cat, off, com] = await Promise.all([
      src.getJSON<{ catalog?: CatalogJson }>(`/wh/catalog?skill=${profId}`),
      src.getJSON<{ guides?: Guide[] }>(`/wh/guides?skill=${profId}`),
      src.getJSON<{ guides?: Guide[] }>(`/wh/community?skill=${profId}`).catch(() => ({ guides: [] as Guide[] })),
    ])
    if (cat?.catalog?.version !== 1) throw new Error('Unexpected Wowhead catalog format (version changed?)')
    const raw = cat.catalog
    const c: Catalog = {
      ...raw,
      byId: new Map(raw.recipes.map((r) => [r.id, r])),
      creators: new Map(),
      toolItems: new Set(),
    }
    for (const r of c.recipes) {
      const out = r.creates?.[0]
      if (out && !c.items?.[out]?.gathered) c.creators.set(out, [...(c.creators.get(out) ?? []), r])
    }
    c.toolItems = new Set(Object.values(c.tools ?? {}).flatMap((t) => t.items))
    store.catalogs.set(profId, c)
    const list = [...(off.guides ?? [])]
    for (const g of com.guides ?? []) if (!list.some((x) => x.id === g.id)) list.push(g)
    store.guides.set(profId, list)
  }
  return { cat: store.catalogs.get(profId) as Catalog, guides: store.guides.get(profId) as Guide[] }
}

export async function guideSteps(src: DataSource, profId: number, guideId: number): Promise<Guide> {
  const list = store.guides.get(profId) ?? []
  let g = list.find((x) => x.id === guideId)
  if (g?.steps) return g
  const data = await src.getJSON<{ guides?: Guide[] }>(`/wh/guides?skill=${profId}&guide=${guideId}`)
  g = (data.guides ?? []).find((x) => x.id === guideId)
  if (!g) throw new Error(`Guide ${guideId} not found`)
  const i = list.findIndex((x) => x.id === guideId)
  if (i >= 0) list[i] = g
  else list.push(g)
  return g
}

/**
 * Auction-house data is per house. `house` given: load that house only. Omitted: every active house (the picked one,
 * or all houses the faction can use in "use all my houses" mode), so the model can compare them.
 */
async function eachHouse<T>(house: string | undefined, fn: (st: Store, key: string) => Promise<T>): Promise<T> {
  await housesReady() // the saved house must be applied before the first load
  if (house != null) return fn(storeOfHouse(house), house)
  const picked = pickedHouse().key
  const others = activeHouses().filter((h) => h.key !== picked)
  const [mine] = await Promise.all([
    fn(storeOfHouse(picked), picked),
    ...others.map((h) => fn(storeOfHouse(h.key), h.key)),
  ])
  return mine
}

export async function loadPrices(src: DataSource, refresh = false, house?: string) {
  return eachHouse(house, async (st, key) => {
    if (st.prices && !refresh) return st.prices
    const data = await src.getJSON<ItemsJson>(houseUrl(`/ah/items.json${refresh ? '?refresh=1' : ''}`, key))
    st.prices = { items: data.result.items, snapshot: data.result.snapshot, lastUpdated: data.result.lastUpdated }
    if (refresh) st.books.clear()
    return st.prices
  })
}

export async function loadBooks(
  src: DataSource,
  ids: number[],
  refresh: boolean,
  onProgress?: Progress | null,
  house?: string,
) {
  await eachHouse(house, async (st, key) => {
    const todo = ids.filter((id) => !st.books.has(id))
    let done = 0
    await pool(todo, 4, async (id) => {
      try {
        const d = await src.getJSON<{ result: Book }>(
          houseUrl(`/ah/items/${id}/now.json${refresh ? '?refresh=1' : ''}`, key),
        )
        st.books.set(id, d.result)
      } catch (e) {
        if (e instanceof HttpError && e.status === 429) throw new Error(RATE_LIMIT)
        st.books.set(id, null)
      }
      if (st === store) onProgress?.(++done, todo.length)
    })
  })
}

export async function loadHistory(
  src: DataSource,
  ids: number[],
  refresh: boolean,
  onProgress?: Progress | null,
  localOnly = false,
  house?: string,
) {
  await eachHouse(house, async (st, key) => {
    const todo = ids.filter((id) => !st.history.has(id))
    let done = 0
    await pool(todo, localOnly ? 8 : 4, async (id) => {
      try {
        const d = await src.getJSON<{ result?: { hourly?: HourlyPoint[]; daily?: [] } }>(
          houseUrl(`/ah/items/${id}/hourly.json${refresh ? '?refresh=1' : localOnly ? '?local=1' : ''}`, key),
        )
        st.history.set(id, turnoverStats(d.result?.hourly ?? []))
        st.rawHist.set(id, { hourly: d.result?.hourly ?? [], daily: d.result?.daily ?? [] })
      } catch (e) {
        const status = e instanceof HttpError ? e.status : 0
        if (status === 429) throw new Error(RATE_LIMIT)
        if (!(localOnly && status === 404)) st.history.set(id, { D: 0, noData: true, days: 0 }) // local miss: fetch later
      }
      if (st === store) onProgress?.(++done, todo.length)
    })
  })
}

/** Tracker stats (sold vs expired); registering asks the backend to follow the items. */
export async function loadTracked(src: DataSource, ids: number[], register = true, house?: string) {
  if (!ids.length) return
  await eachHouse(house, async (st, key) => {
    try {
      if (register) await src.getJSON(houseUrl(`/tracker/register?ids=${ids.join(',')}`, key))
      const stats = await src.getJSON<Record<string, TrackerStats | null>>(
        houseUrl(`/tracker/stats?ids=${ids.join(',')}`, key),
      )
      for (const [id, v] of Object.entries(stats)) if (v) st.tracked.set(Number(id), v)
      st.trackerStatus = await src.getJSON<TrackerStatus>(houseUrl('/tracker/status', key))
    } catch (e) {
      console.warn('tracker unavailable', e)
    }
  })
}

export async function loadInfos(src: DataSource, ids: number[]) {
  const todo = ids.filter((id) => !store.infos.has(id))
  await pool(todo, 6, async (id) => {
    try {
      store.infos.set(id, await src.getJSON<ItemInfo>(`/wh/item/${id}`))
    } catch {
      store.infos.set(id, null)
    }
  })
}

export async function loadCastTimes(src: DataSource, ids: Iterable<number>) {
  const todo = [...new Set(ids)].filter((id) => id && !store.cast.has(id))
  await pool(todo, 6, async (id) => {
    try {
      const d = await src.getJSON<SpellInfo>(`/wh/spell/${id}`)
      store.cast.set(id, d.found ? d.castSec : null)
    } catch {
      store.cast.set(id, null)
    }
  })
}

/** Price history from the market collector (0 API points) into store.rawHist. Returns ids not collected (picked house). */
export async function loadSeries(src: DataSource, ids: number[], house?: string): Promise<number[]> {
  return eachHouse(house, async (st, key) => {
    const want = [...new Set(ids)].filter((id) => !st.rawHist.has(id))
    for (let i = 0; i < want.length; i += 300) {
      const part = await src.getJSON<Record<string, CompactSeries | null>>(
        houseUrl(`/market/series?ids=${want.slice(i, i + 300).join(',')}`, key),
      )
      for (const [id, v] of Object.entries(part))
        if (v)
          st.rawHist.set(Number(id), {
            hourly: v.h.map(([t, p, q]) => ({ snapshot: new Date(t * 1000).toISOString(), price: p, quantity: q })),
            daily: v.d.map(([d, lo, med, hi, aq]) => ({
              day: new Date(d * 1000).toISOString(),
              min: lo,
              median: med,
              max: hi,
              avgQuantity: aq,
            })),
          })
    }
    return want.filter((id) => !st.rawHist.has(id))
  })
}

export async function loadMarketStatus(src: DataSource, house?: string) {
  await eachHouse(house, async (st, key) => {
    try {
      st.marketStatus = await src.getJSON<MarketStatus>(houseUrl('/market/status', key))
    } catch {
      /* backend without market collector */
    }
  })
}

/**
 * Comparison data for the other houses the faction can use (summary prices, collector series, sales stats; 0 API
 * points): enough for their sale value and sell-through. No-op with a single house.
 */
export async function loadCompare(src: DataSource, ids: number[], onlyPrices = false) {
  await housesReady()
  const picked = pickedHouse().key
  const others = usableHouses().filter((h) => h.key !== picked)
  await Promise.all(
    others.map(async (h) => {
      try {
        await loadPrices(src, false, h.key)
        if (onlyPrices || !ids.length) return
        const st = storeOfHouse(h.key)
        await loadSeries(src, ids, h.key)
        const todo = ids.filter((id) => !st.tracked.has(id))
        for (let i = 0; i < todo.length; i += 200) await loadTracked(src, todo.slice(i, i + 200), false, h.key)
        for (const id of ids) {
          const hh = st.rawHist.get(id)?.hourly
          if (!st.history.has(id) && hh?.length) st.history.set(id, turnoverStats(hh))
        }
      } catch (e) {
        console.warn(`auction house ${h.key} unavailable`, e)
      }
    }),
  )
}
