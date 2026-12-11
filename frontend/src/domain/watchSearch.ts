// Item search for the watchlist: names this page already knows (profession catalogs, looked-up items), merged with
// Wowhead's name search on the live backend. Items listed on the AH right now rank first.
import type { PriceSummary } from '../api/types'
import { store } from './store'

export interface SearchHit {
  id: number
  name: string
  quality: number
  icon: string | null
  /** listed in the current AH summary */
  listed: boolean
}

/** Wowhead's search, as `/wh/search` returns it. */
export interface WhSearchItem {
  id: number
  name: string
  quality: number | null
  icon: string | null
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')

function score(name: string, words: string[]): number | null {
  const n = norm(name)
  if (!words.every((w) => n.includes(w))) return null
  if (n === words.join(' ')) return 0
  return n.startsWith(words[0]) ? 1 : 2
}

/** Known items matching every word of `q` (case- and accent-insensitive), best first. */
export function searchItems(q: string, sum: PriceSummary | null, extra: WhSearchItem[] = [], limit = 25): SearchHit[] {
  const words = norm(q).split(/\s+/).filter(Boolean)
  if (!words.length || q.trim().length < 2) return []
  const seen = new Map<number, SearchHit & { s: number }>()
  const consider = (
    id: number,
    name: string | null | undefined,
    quality: number | null | undefined,
    icon: string | null,
  ) => {
    if (!name || !(id > 0)) return
    const s = score(name, words)
    if (s == null) return
    const prev = seen.get(id)
    if (prev) {
      prev.icon ??= icon
      return
    }
    const listed = (sum?.items[id]?.quantity ?? 0) > 0
    seen.set(id, { id, name, quality: quality ?? 1, icon, listed, s })
  }
  for (const it of extra) consider(it.id, it.name, it.quality, it.icon)
  for (const [id, info] of store.infos) consider(id, info?.name, info?.quality, info?.icon ?? null)
  for (const cat of store.catalogs.values())
    for (const [k, it] of Object.entries(cat.items ?? {})) consider(Number(k), it?.name, it?.quality, null)
  return [...seen.values()]
    .sort((a, b) => Number(b.listed) - Number(a.listed) || a.s - b.s || a.name.length - b.name.length || a.id - b.id)
    .slice(0, limit)
    .map(({ s: _s, ...h }) => h)
}
