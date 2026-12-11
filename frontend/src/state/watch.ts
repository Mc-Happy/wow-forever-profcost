// Watchlist state (Zustand, persisted in localStorage): followed items with their rules, notification settings, the
// price points this browser has seen, and alerts held back during quiet hours.
import { create } from 'zustand'
import type { Copper, PriceSummary } from '../api/types'
import type { ItemRule, Rule, WatchState } from '../domain/watch'
import { ls } from './storage'

export interface WatchItem {
  id: number
  /** auction house key (missing = the primary house) */
  ah?: string
  name: string
  quality: number
  icon: string | null
  rule: ItemRule
  /** seconds */
  addedAt: number
  addedPrice: Copper | null
  /** rule state of the in-page checker */
  state: WatchState | null
}

export type Delivery = 'tab' | 'push' | 'both'

export interface WatchSettings {
  /** system notifications on/off (the list keeps updating either way) */
  notify: boolean
  /** who notifies: this tab, Web Push from the backend, or both */
  deliver: Delivery
  /** minutes between checks for a new AH snapshot */
  pollMin: number
  /** rule parts every item starts with (target is per item) */
  defaults: Omit<Rule, 'target'>
  cooldownH: number
  minQty: number
  /** quiet hours, minutes since midnight; equal = off */
  quietStart: number
  quietEnd: number
  silent: boolean
  requireInteraction: boolean
  /** price = average of the cheapest N units (1 = lowest buyout) */
  basisUnits: number
}

export const DEFAULT_WATCH_SETTINGS: WatchSettings = {
  notify: false,
  deliver: 'tab',
  pollMin: 10,
  defaults: { dropPct: 10, belowUsualPct: 20, rise: false, restock: true, anyChange: false },
  cooldownH: 6,
  minQty: 1,
  quietStart: 0,
  quietEnd: 0,
  silent: false,
  requireInteraction: false,
  basisUnits: 1,
}

/** `[ts seconds, price, qty]` */
export type HistPoint = [number, Copper, number]
export const HIST_KEEP_S = 30 * 86400

export interface QueuedAlert {
  id: number
  /** non-primary auction house of the item */
  ah?: string
  title: string
  body: string
  at: number
}

/** Watch key: `"123"` (primary house) or `"123@neutral"` – the item's identity on the list (same as the backend). */
export const wkOf = (id: number, ah?: string | null) => (ah ? `${id}@${ah}` : String(id))
export const wk = (it: Pick<WatchItem, 'id' | 'ah'>) => wkOf(it.id, it.ah)

export interface WatchStateStore {
  items: WatchItem[]
  settings: WatchSettings
  /** watch key -> price points this browser recorded */
  hist: Record<string, HistPoint[]>
  queued: QueuedAlert[]
  /** latest summary the checker read for the picked house (not persisted) */
  summary: PriceSummary | null
  /** latest summary per house key ('' = primary) the checker read (not persisted) */
  summaries: Record<string, PriceSummary>
  lastCheck: number | null
  /** primary house's last judged snapshot */
  lastSnapshot: string | null
  /** other houses' last judged snapshots (house key -> snapshot) */
  snaps: Record<string, string>
  checking: boolean
  /** bumped when backend histories for watched items arrive (not persisted) */
  histRev: number
  error: string | null
  push: { endpoint: string | null; error: string | null }
  /** item whose details the Watchlist should open (notification click) */
  focusId: number | null
  /** house of the item to open (notification click) */
  focusAh?: string
  add: (item: Omit<WatchItem, 'addedAt' | 'state' | 'rule'> & { rule?: ItemRule }) => void
  /** by watch key ([[wk]]) */
  remove: (key: string) => void
  setRule: (key: string, rule: ItemRule) => void
  setSettings: (patch: Partial<WatchSettings>) => void
  set: (patch: Partial<WatchStateStore>) => void
}

const K = {
  items: 'profcost.watch.items',
  settings: 'profcost.watch.settings',
  hist: 'profcost.watch.hist',
  queued: 'profcost.watch.queued',
  snap: 'profcost.watch.snapshot',
  snaps: 'profcost.watch.snaps',
  push: 'profcost.watch.push',
}

const loadSettings = (): WatchSettings => {
  const s = ls.json<Partial<WatchSettings>>(K.settings, {})
  return { ...DEFAULT_WATCH_SETTINGS, ...s, defaults: { ...DEFAULT_WATCH_SETTINGS.defaults, ...s.defaults } }
}

export const useWatch = create<WatchStateStore>((set, get) => ({
  items: ls.json<WatchItem[]>(K.items, []).filter((x) => x && Number(x.id) > 0),
  settings: loadSettings(),
  hist: ls.json<Record<string, HistPoint[]>>(K.hist, {}),
  queued: ls.json<QueuedAlert[]>(K.queued, []),
  summary: null,
  summaries: {},
  lastCheck: null,
  lastSnapshot: ls.get(K.snap),
  snaps: ls.json<Record<string, string>>(K.snaps, {}),
  checking: false,
  histRev: 0,
  error: null,
  push: { endpoint: ls.get(K.push), error: null },
  focusId: null,
  add: (it) => {
    const item = { rule: {}, ...it, addedAt: Math.floor(Date.now() / 1000), state: null }
    if (!item.ah) delete item.ah
    if (get().items.some((x) => wk(x) === wk(item))) return
    set({ items: [...get().items, item] })
  },
  remove: (key) => set({ items: get().items.filter((x) => wk(x) !== key) }),
  setRule: (key, rule) => set({ items: get().items.map((x) => (wk(x) === key ? { ...x, rule } : x)) }),
  setSettings: (patch) => set({ settings: { ...get().settings, ...patch } }),
  set: (patch) => set(patch),
}))

// persist what changed
useWatch.subscribe((s, p) => {
  if (s.items !== p.items) ls.set(K.items, JSON.stringify(s.items))
  if (s.settings !== p.settings) ls.set(K.settings, JSON.stringify(s.settings))
  if (s.hist !== p.hist) ls.set(K.hist, JSON.stringify(s.hist))
  if (s.queued !== p.queued) ls.set(K.queued, JSON.stringify(s.queued))
  if (s.lastSnapshot !== p.lastSnapshot && s.lastSnapshot) ls.set(K.snap, s.lastSnapshot)
  if (s.snaps !== p.snaps) ls.set(K.snaps, JSON.stringify(s.snaps))
  if (s.push.endpoint !== p.push.endpoint) {
    if (s.push.endpoint) ls.set(K.push, s.push.endpoint)
    else ls.remove(K.push)
  }
})

export const isWatched = (id: number, ah?: string) => useWatch.getState().items.some((x) => wk(x) === wkOf(id, ah))

/** The watchlist and settings as a JSON file (to move them between the GitHub Pages site and a local server). */
export function exportWatch(): string {
  const { items, settings } = useWatch.getState()
  return JSON.stringify({ version: 1, items: items.map(({ state: _s, ...x }) => x), settings }, null, 1)
}

export function importWatch(text: string): number {
  const d = JSON.parse(text) as { items?: WatchItem[]; settings?: Partial<WatchSettings> }
  const s = useWatch.getState()
  const have = new Set(s.items.map(wk))
  const fresh = (d.items ?? [])
    .filter((x) => x && Number(x.id) > 0 && (!x.ah || /^[a-z]+$/.test(x.ah)) && !have.has(wkOf(Number(x.id), x.ah)))
    .map((x) => ({ ...x, id: Number(x.id), rule: x.rule ?? {}, state: null }))
  s.set({
    items: [...s.items, ...fresh],
    settings: d.settings
      ? { ...s.settings, ...d.settings, defaults: { ...s.settings.defaults, ...d.settings.defaults } }
      : s.settings,
  })
  return fresh.length
}
