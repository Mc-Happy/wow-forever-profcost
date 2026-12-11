// Loaded market data the model reads (was the page's global `state`). One instance per page; tests reset it.
import type {
  Book,
  Catalog,
  Guide,
  History,
  ItemInfo,
  MarketStatus,
  PriceSummary,
  TrackerStats,
  TrackerStatus,
} from '../api/types'
import type { Turnover } from './turnover'

export interface Store {
  catalogs: Map<number, Catalog>
  guides: Map<number, Guide[]>
  prices: PriceSummary | null
  /** itemId -> order book (null = could not be loaded) */
  books: Map<number, Book | null>
  infos: Map<number, ItemInfo | null>
  /** itemId -> turnover model from the hourly history */
  history: Map<number, Turnover>
  /** recipe spell id -> cast time in seconds (null = unknown) */
  cast: Map<number, number | null>
  /** itemId -> raw hourly/daily history (price risk, usual price) */
  rawHist: Map<number, History>
  /** itemId -> tracker stats (sold vs expired) */
  tracked: Map<number, TrackerStats>
  /** Working Overtime legacy ranks of the current calculation (read by `chance`) */
  overtime: number
  trackerStatus: TrackerStatus | null
  marketStatus: MarketStatus | null
  marketCoverage: { profId: number; ready: number; total: number } | null
}

/** `shared`: house-independent data (catalogs, guides, item infos, cast times) is shared with this store. */
export function createStore(shared?: Store): Store {
  return {
    catalogs: shared?.catalogs ?? new Map(),
    guides: shared?.guides ?? new Map(),
    prices: null,
    books: new Map(),
    infos: shared?.infos ?? new Map(),
    history: new Map(),
    cast: shared?.cast ?? new Map(),
    rawHist: new Map(),
    tracked: new Map(),
    overtime: 0,
    trackerStatus: null,
    marketStatus: null,
    marketCoverage: null,
  }
}

/**
 * The page's store for the current auction house (ES module live binding: `resetStore` / `switchStore` replace it
 * everywhere). Market data (prices, books, history, tracker stats) is per house; catalogs, guides, item infos and cast
 * times are shared by all houses.
 */
export let store: Store = createStore()
/** store key -> its store: '' = the primary house, else the house key */
let byHouse = new Map<string, Store>([['', store]])
let current = ''

export function resetStore(): Store {
  store = createStore()
  byHouse = new Map([['', store]])
  current = ''
  return store
}

/** The store of store key `key` (created on first use, sharing house-independent data). `''` = the primary house. */
export function storeFor(key: string): Store {
  let s = byHouse.get(key)
  if (!s) {
    s = createStore(store)
    byHouse.set(key, s)
  }
  return s
}

/** Make store key `key` current: `store` then points at its data. */
export function switchStore(key: string) {
  store = storeFor(key)
  current = key
}

/** Run `fn` with `store` pointing at store key `key` (synchronous model code only). */
export function withStore<T>(key: string, fn: () => T): T {
  const prev = store
  const prevKey = current
  store = key === current ? store : storeFor(key)
  current = key
  try {
    return fn()
  } finally {
    store = prev
    current = prevKey
  }
}

export const currentStoreKey = () => current
