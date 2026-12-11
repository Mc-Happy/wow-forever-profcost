// Watchlist checker: every few minutes, read the realm summary (every AH item, gear included); on a new snapshot record
// a price point per watched item, run its rule, and notify. Runs from page load (any tab), not only on the Watchlist.
import type { Book, Copper, ItemsJson, PriceSummary } from '../api/types'
import { StaticSource } from '../api/source'
import { houseOf, houseUrl, primaryKey, skey, storeOfHouse } from '../domain/houses'
import { medianOf } from '../domain/stats'
import {
  advance,
  alertText,
  basisPrice,
  evaluate,
  inQuiet,
  resolveRule,
  type Guards,
  type Obs,
  type Rule,
} from '../domain/watch'
import { useApp } from '../state/app'
import { source } from '../state/source'
import {
  HIST_KEEP_S,
  useWatch,
  wk,
  wkOf,
  type HistPoint,
  type QueuedAlert,
  type WatchItem,
  type WatchSettings,
} from '../state/watch'
import { loadHistory } from './loaders'
import { showNotification } from './notify'
import { syncPushSoon } from './push'

const USUAL_DAYS = 14
/** Undermine history fetches per trigger (~3 API points each); the backend's collector fills in the rest. */
export const SEED_MAX = 5

const seedTried = new Set<string>()
/** house key of a watch item ('' / missing = primary) → the key loaders and stores use */
const houseKey = (ah?: string) => ah || primaryKey()
const histStore = (ah?: string) => storeOfHouse(houseKey(ah))
const hasServerHist = (id: number, ah?: string) => (histStore(ah).rawHist.get(id)?.hourly?.length ?? 0) > 0

/**
 * Price history for watched items the backend holds none for yet, fetched from Undermine through the backend (which
 * caches it and hands it to its market collector for free). Live backend only; each item once per page load, at most
 * `max` per call. Returns how many items got a history.
 */
export async function seedHistory(ids: number[], max = SEED_MAX, ah?: string): Promise<number> {
  const src = source()
  if (src instanceof StaticSource) return 0
  const todo = ids.filter((id) => !hasServerHist(id, ah) && !seedTried.has(wkOf(id, ah))).slice(0, max)
  if (!todo.length) return 0
  const st = histStore(ah)
  for (const id of todo) {
    seedTried.add(wkOf(id, ah))
    st.history.delete(id)
    st.rawHist.delete(id)
  }
  await loadHistory(src, todo, false, null, false, houseKey(ah)).catch(() => null) // rate limited: the collector retries later
  const w = useWatch.getState()
  w.set({ histRev: w.histRev + 1 })
  return todo.filter((id) => hasServerHist(id, ah)).length
}

let regTimer: ReturnType<typeof setTimeout> | null = null
let regSent = ''
/** Tell the live backend what this tab watches, so its market collector keeps their history (any delivery mode). */
export function registerWatchSoon(delay = 1500) {
  if (regTimer) clearTimeout(regTimer)
  regTimer = setTimeout(() => {
    regTimer = null
    const src = source()
    // watch keys: 123 (primary house) or 123@neutral
    const ids = [...new Set(useWatch.getState().items.map(wk))].sort().join(',')
    if (src instanceof StaticSource || !ids || ids === regSent) return
    regSent = ids
    src.getJSON(`/watch/register?ids=${ids}`).catch(() => {
      regSent = ''
    })
  }, delay)
}

export const guardsOf = (s: WatchSettings): Guards => ({ cooldownH: s.cooldownH, minQty: s.minQty })
export const defaultRule = (s: WatchSettings): Rule => ({ ...s.defaults, target: null })

/**
 * The usual price: the 14-day median of the backend's hourly history when loaded, else of the points this browser
 * recorded (at least a day of them), else the summary's recent median.
 */
export function usualPrice(id: number, sum: PriceSummary | null, ah?: string): Copper | null {
  const cut = Date.now() / 1000 - USUAL_DAYS * 86400
  const srv = (histStore(ah).rawHist.get(id)?.hourly ?? [])
    .filter((h) => h.price > 0 && Date.parse(h.snapshot) / 1000 >= cut)
    .map((h) => h.price)
  if (srv.length >= 24) return Math.round(medianOf(srv))
  const loc = (useWatch.getState().hist[wkOf(id, ah)] ?? []).filter((h) => h[0] >= cut && h[1] > 0).map((h) => h[1])
  if (loc.length >= 24) return Math.round(medianOf(loc))
  return sum?.items[id]?.recentMedian ?? null
}

/** Price points for an item: the backend's history merged with this browser's (by hour). */
export function mergedHistory(id: number, ah?: string): HistPoint[] {
  const byHour = new Map<number, HistPoint>()
  for (const h of histStore(ah).rawHist.get(id)?.hourly ?? []) {
    const t = Math.floor(Date.parse(h.snapshot) / 1000)
    if (h.price > 0) byHour.set(Math.floor(t / 3600), [t, h.price, h.quantity])
  }
  for (const p of useWatch.getState().hist[wkOf(id, ah)] ?? []) if (p[1] > 0) byHour.set(Math.floor(p[0] / 3600), p)
  return [...byHour.values()].sort((a, b) => a[0] - b[0])
}

/** What counts as "the price" of an item now (lowest buyout, or the cheapest-N average from its order book). */
export function observe(id: number, sum: PriceSummary, units: number, book?: Book | null): Obs {
  const it = sum.items[id]
  const qty = it?.quantity ?? 0
  if (!it || qty <= 0) return { price: 0, qty: 0 }
  const avg = units > 1 && book?.auctions?.length ? basisPrice(book.auctions, units) : null
  return { price: avg ?? it.price, qty }
}

async function loadBooksFresh(ids: number[], ah?: string): Promise<Map<number, Book | null>> {
  const src = source()
  const out = new Map<number, Book | null>()
  for (const id of ids) {
    try {
      out.set(id, (await src.getJSON<{ result: Book }>(houseUrl(`/ah/items/${id}/now.json`, houseKey(ah)))).result)
    } catch {
      out.set(id, null)
    }
  }
  return out
}

/** The tab shows notifications itself unless Web Push from the backend covers them. */
export function tabNotifies(): boolean {
  const { settings: s, push } = useWatch.getState()
  if (!s.notify) return false
  return s.deliver !== 'push' || !push.endpoint || source().isStatic
}

const minuteNow = () => {
  const d = new Date()
  return d.getHours() * 60 + d.getMinutes()
}

async function deliver(list: QueuedAlert[], icons: Map<string, string | null>) {
  const w = useWatch.getState()
  const s = w.settings
  if (inQuiet(minuteNow(), s.quietStart, s.quietEnd)) {
    if (list.length) w.set({ queued: [...w.queued, ...list].slice(-50) })
    return
  }
  const held = w.queued
  if (held.length) {
    w.set({ queued: [] })
    const lines = held.slice(0, 4).map((q) => `${q.title}: ${q.body}`)
    if (held.length > 4) lines.push(`…and ${held.length - 4} more`)
    await showNotification(
      `${held.length} price alert${held.length > 1 ? 's' : ''} during quiet hours`,
      lines.join('\n'),
    )
  }
  for (const a of list)
    await showNotification(a.title, a.body, { id: a.id, icon: icons.get(wkOf(a.id, a.ah)), ah: a.ah })
}

/** Read the realm summary without judging anything (search hints and prices before the first check). */
export async function loadWatchSummary(): Promise<void> {
  try {
    const sum = (await source().getJSON<ItemsJson>(houseUrl('/ah/items.json'))).result
    if (!useWatch.getState().summary) useWatch.getState().set({ summary: sum })
  } catch {
    /* the next check reports errors */
  }
}

/** Display name in alerts: "Arcanite Bar (Blackwater)" for items on a non-primary house. */
const alertName = (it: WatchItem) => (it.ah && it.ah !== primaryKey() ? `${it.name} (${houseOf(it.ah).name})` : it.name)

/**
 * One check: read each watched house's summary; on a new snapshot update that house's items. Returns true when any
 * snapshot was new.
 */
export async function checkWatch(): Promise<boolean> {
  const w = useWatch.getState()
  if (!w.items.length || w.checking) return false
  w.set({ checking: true, error: null })
  try {
    const src = source()
    if (src instanceof StaticSource) await src.refreshIfRebuilt()
    const now = Math.floor(Date.now() / 1000)
    // the houses on the list ('' = primary), plus the picked one for the tab's prices
    const houses = [...new Set([...w.items.map((x) => skey(houseKey(x.ah))), skey(houseKey(pickedAh()))])]
    const sums: Record<string, PriceSummary> = { ...useWatch.getState().summaries }
    const freshHouses = new Set<string>()
    for (const h of houses) {
      try {
        const sum = (await src.getJSON<ItemsJson>(houseUrl('/ah/items.json', h || primaryKey()))).result
        sums[h] = sum
        const last = h ? useWatch.getState().snaps[h] : useWatch.getState().lastSnapshot
        if (sum.snapshot !== last) freshHouses.add(h)
      } catch (e) {
        if (!h) throw e // the primary house must answer; another house failing only skips its items
      }
    }
    const pickedSum = sums[skey(houseKey(pickedAh()))] ?? sums[''] ?? null
    useWatch.getState().set({ summary: pickedSum, summaries: sums, lastCheck: now })
    if (!freshHouses.size) return false
    const { items, settings, hist } = useWatch.getState()
    const units = Math.max(1, Math.round(settings.basisUnits))
    const guards = guardsOf(settings)
    const defs = defaultRule(settings)
    const notifyHere = tabNotifies()
    const alerts: QueuedAlert[] = []
    const icons = new Map<string, string | null>()
    const nextHist = { ...hist }
    const books = new Map<string, Map<number, Book | null>>()
    for (const h of freshHouses) {
      if (units > 1)
        books.set(
          h,
          await loadBooksFresh(
            items.filter((x) => skey(houseKey(x.ah)) === h).map((x) => x.id),
            h || primaryKey(),
          ),
        )
    }
    const nextItems = items.map((it) => {
      const h = skey(houseKey(it.ah))
      if (!freshHouses.has(h)) return it
      const sum = sums[h]
      const cur = observe(it.id, sum, units, books.get(h)?.get(it.id))
      const a = evaluate(resolveRule(it.rule, defs), it.state, cur, usualPrice(it.id, sum, it.ah), now, guards)
      if (a && notifyHere) {
        alerts.push({ id: it.id, ...(it.ah ? { ah: it.ah } : {}), ...alertText(alertName(it), a), at: now })
        icons.set(wk(it), it.icon)
      }
      const snapTs = Math.floor(Date.parse(sum.snapshot) / 1000) || now
      const pts = (nextHist[wk(it)] ?? []).filter((p) => p[0] >= now - HIST_KEEP_S && p[0] !== snapTs)
      pts.push([snapTs, cur.price, cur.qty])
      nextHist[wk(it)] = pts
      return {
        ...it,
        state: advance(it.state, cur, a, now, guards),
        addedPrice: it.addedPrice ?? (cur.price || null),
      }
    })
    const keys = new Set(items.map(wk))
    for (const k of Object.keys(nextHist)) if (!keys.has(k)) delete nextHist[k]
    const snaps = { ...useWatch.getState().snaps }
    let lastSnapshot = useWatch.getState().lastSnapshot
    for (const h of freshHouses) {
      if (h) snaps[h] = sums[h].snapshot
      else lastSnapshot = sums[h].snapshot
    }
    useWatch.getState().set({ items: nextItems, hist: nextHist, lastSnapshot, snaps })
    await deliver(alerts, icons)
    return true
  } catch (e) {
    useWatch.getState().set({ error: e instanceof Error ? e.message : String(e) })
    return false
  } finally {
    useWatch.getState().set({ checking: false })
  }
}

/** The picked auction house's key, or undefined for the primary one. */
function pickedAh(): string | undefined {
  const k = houseKey(useApp.getState().form.ah)
  return k === primaryKey() ? undefined : k
}

let timer: ReturnType<typeof setTimeout> | null = null
let started = false

function schedule(ms?: number) {
  if (timer) clearTimeout(timer)
  const min = Math.max(1, useWatch.getState().settings.pollMin)
  timer = setTimeout(
    async () => {
      await checkWatch()
      schedule()
    },
    ms ?? min * 60e3,
  )
}

/** Start the background checker (once per page). */
export function startWatch() {
  if (started) return
  started = true
  schedule(3000)
  document.addEventListener('visibilitychange', () => {
    const last = useWatch.getState().lastCheck
    if (document.visibilityState === 'visible' && (!last || Date.now() / 1000 - last > 120)) schedule(500)
  })
  // a click on a Web Push notification while the page is open: show the item
  navigator.serviceWorker?.addEventListener('message', (e: MessageEvent) => {
    if ((e.data as { type?: string })?.type !== 'watch-open') return
    const h = new URL(String((e.data as { url: string }).url)).hash
    openWatchHash(h)
  })
  registerWatchSoon(3000)
  useWatch.subscribe((s, p) => {
    if (s.settings.pollMin !== p.settings.pollMin) schedule()
    if (s.items !== p.items) {
      const had = new Set(p.items.map(wk))
      const added = s.items.filter((x) => !had.has(wk(x)))
      for (const ah of new Set(added.map((x) => x.ah)))
        void seedHistory(
          added.filter((x) => x.ah === ah).map((x) => x.id),
          SEED_MAX,
          ah,
        )
      registerWatchSoon()
    }
    if (s.items.length && !p.items.length)
      schedule(500) // first item: check right away
    else if (s.items.length > p.items.length) {
      // a new item: evaluate it against the current snapshot on the next check
      s.set({ lastSnapshot: null, snaps: {} })
      schedule(500)
    }
    if (s.items !== p.items || s.settings !== p.settings) syncPushSoon()
  })
  window.addEventListener('hashchange', () => openWatchHash(location.hash))
}

/** `#tab=watch&item=ID[&ah=house]` → the Watchlist tab with that item's details open. */
export function openWatchHash(hash: string) {
  const h = new URLSearchParams(hash.replace(/^#/, ''))
  if (h.get('tab') !== 'watch') return
  useApp.getState().set({ tab: 'watch' })
  const id = Number(h.get('item'))
  if (id > 0) useWatch.getState().set({ focusId: id, focusAh: h.get('ah') ?? undefined })
}
