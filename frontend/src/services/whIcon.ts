// Item icons for items the site has no info for (e.g. GearQuest dungeon drops): the browser asks Wowhead's tooltip
// API directly (CORS *, allowed by the CSP's connect-src), like the Wowhead tooltip script does. Cached for the session
// in memory and across visits in localStorage (icon names only).
import { useSyncExternalStore } from 'react'
import { store } from '../domain/store'

const KEY = 'profcost.whIcons'
const MAX = 3000
const icons = new Map<number, string | null>(Object.entries(read()).map(([k, v]) => [Number(k), v]))
const pending = new Set<number>()
const queue: number[] = []
const listeners = new Set<() => void>()
let active = 0
let saveTimer: ReturnType<typeof setTimeout> | null = null
let version = 0

function read(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string>
  } catch {
    return {}
  }
}

function save() {
  saveTimer ??= setTimeout(() => {
    saveTimer = null
    const o: Record<string, string> = {}
    for (const [k, v] of [...icons].slice(-MAX)) if (v) o[k] = v
    try {
      localStorage.setItem(KEY, JSON.stringify(o))
    } catch {
      /* storage full: memory only */
    }
  }, 1000)
}

function notify() {
  version++
  listeners.forEach((l) => l())
}

function pump() {
  while (active < 6 && queue.length) {
    const id = queue.shift()!
    active++
    fetch(`https://nether.wowhead.com/tooltip/item/${id}?dataEnv=16&locale=0`)
      .then((r) => (r.ok ? (r.json() as Promise<{ icon?: string }>) : null))
      .then((j) => {
        const icon = j?.icon && /^[\w-]+$/.test(j.icon) ? j.icon : null
        icons.set(id, icon)
        if (icon) save()
      })
      .catch(() => icons.set(id, null))
      .finally(() => {
        active--
        pending.delete(id)
        notify()
        pump()
      })
  }
}

/** The icon name of an item: the site's own item info first, else Wowhead (fetched once, then re-rendered). */
export function itemIcon(id: number): string | null | undefined {
  const own = store.infos.get(id)?.icon
  if (own) return own
  if (icons.has(id)) return icons.get(id)
  if (!pending.has(id)) {
    pending.add(id)
    queue.push(id)
    queueMicrotask(pump)
  }
  return undefined
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Re-render when icons arrive. */
export function useIconVersion(): number {
  return useSyncExternalStore(subscribe, () => version)
}
