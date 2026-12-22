// Data access: the live backend (ProxySource) or a static snapshot on GitHub Pages (StaticSource). Both answer the
// same route URLs with the same JSON, so everything above this layer is unaware of where data comes from.
import type { CompactSeries, Manifest } from './types'
import { derive, open, type SealedFile } from './unlisted'

/** What a visitor sees for a name the static site does not carry (the site cannot say which names it has). */
export const UNLISTED_MISS =
  'Not found on this site. Characters here are unlisted: type the exact name and surname. For any character, run the app locally (profcost serve).'

interface SealedExtras {
  item?: Record<string, unknown>
  tip?: Record<string, unknown>
}

export class HttpError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export interface DataSource {
  /** GET a backend route (e.g. `/ah/items/2589/now.json?refresh=1`) and parse its JSON. */
  getJSON<T = unknown>(url: string): Promise<T>
  /** True for the GitHub Pages snapshot (no refresh, no tracker registration). */
  readonly isStatic: boolean
  /** Build time of the static snapshot, else null. */
  readonly builtAt: string | null
}

/** Live backend: same-origin HTTP. Reports the Undermine rate-limit header to `onRate`. */
export class ProxySource implements DataSource {
  readonly isStatic = false
  readonly builtAt = null
  private readonly base: string
  private readonly onRate?: (remaining: number) => void
  constructor(opts: { base?: string; onRate?: (remaining: number) => void } = {}) {
    this.base = opts.base ?? ''
    this.onRate = opts.onRate
  }

  async getJSON<T>(url: string): Promise<T> {
    const res = await fetch(this.base + url)
    const rl = res.headers.get('X-RateLimit-Remaining')
    if (rl) this.onRate?.(Number(rl))
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      body = null
    }
    if (!res.ok) {
      const msg = (body as { error?: string } | null)?.error || `HTTP ${res.status}`
      throw new HttpError(`${url}: ${msg}`, res.status)
    }
    return body as T
  }
}

/** Reads one file of the snapshot (relative path); null when it does not exist. `fresh` = revalidate with the server. */
export type FileReader = (rel: string, fresh?: boolean) => Promise<string | null>

export const browserReader: FileReader = async (rel, fresh = false) => {
  const r = await fetch(rel, fresh ? { cache: 'no-cache' } : undefined)
  if (r.status === 404) return null
  if (!r.ok) throw new HttpError(`${rel}: HTTP ${r.status}`, r.status)
  return r.text()
}

type ManifestSets = Manifest & {
  /** per non-primary house: its now/series sets */
  houseSets: Map<string, { nowTs: string | null; now: Set<number>; series: Set<number> }>
  sets: {
    now: Set<number>
    series: Set<number>
    item: Set<number>
    spell: Set<number>
    guide: Set<string>
    tip: Set<string>
  }
}

const SERIES_FRESH_MS = 6 * 3600e3 // market collector: GAP_REFILL_H
/** Same format as the backend's timestamps (no milliseconds). */
const isoSec = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z')

/** Compact market series -> the backend's hourly.json shape. */
export function seriesAsHourly(id: number, v: CompactSeries, now = Date.now()) {
  const last = v.h.length ? v.h[v.h.length - 1][0] * 1000 : 0
  return {
    request: { itemId: id, period: 'hourly', source: 'market-store' },
    result: {
      lastUpdated: last ? isoSec(last) : null,
      fresh: now - last <= SERIES_FRESH_MS,
      hourly: v.h.map(([t, p, q]) => ({ snapshot: isoSec(t * 1000), price: p, quantity: q })),
      daily: v.d.map(([d, lo, med, hi, aq]) => ({
        day: isoSec(d * 1000),
        min: lo,
        median: med,
        max: hi,
        avgQuantity: aq,
      })),
    },
  }
}

/**
 * GitHub Pages snapshot written by `profcost build-static`: one file per route (see README) plus manifest.json.
 * Files are fetched once and parsed per call, so callers may mutate their copy.
 */
export class StaticSource implements DataSource {
  readonly isStatic = true
  readonly builtAt: string
  private readonly read: FileReader
  private readonly texts = new Map<string, Promise<string | null>>()
  private manifest: Promise<ManifestSets> | null = null
  /** item infos / tooltip texts that arrived inside an unlisted character's file (`_extras`), as JSON text */
  private readonly sealedExtras = new Map<string, string>()
  /** set once the site was rebuilt while the page was open: later reads revalidate */
  private fresh = false

  constructor(builtAt: string, read: FileReader = browserReader) {
    this.builtAt = builtAt
    this.read = read
  }

  private async file<T>(rel: string): Promise<T> {
    let p = this.texts.get(rel)
    if (!p) {
      p = this.read(rel, this.fresh)
      this.texts.set(rel, p)
      p.catch(() => this.texts.delete(rel)) // allow a retry after a network error
    }
    const text = await p
    if (text == null) throw new HttpError(`${rel}: not in this snapshot`, 404)
    return JSON.parse(text) as T
  }

  private getManifest(): Promise<ManifestSets> {
    this.manifest ??= this.file<Manifest>('manifest.json').then((m) => ({
      ...m,
      houseSets: new Map(
        Object.entries(m.houses?.byKey ?? {}).map(([k, v]) => [
          k,
          { nowTs: v.nowTs, now: new Set(v.now), series: new Set(v.series) },
        ]),
      ),
      sets: {
        now: new Set(m.now),
        series: new Set(m.series),
        item: new Set(m.item),
        spell: new Set(m.spell),
        guide: new Set(m.guide),
        tip: new Set(m.tip ?? []),
      },
    }))
    return this.manifest
  }

  async getJSON<T>(url: string): Promise<T> {
    return (await this.resolve(url)) as T
  }

  /**
   * The hourly rebuild replaces the whole snapshot: when manifest.json has a new build time, forget every file read
   * so far (the watchlist polls this). True when the site was rebuilt.
   */
  async refreshIfRebuilt(): Promise<boolean> {
    const text = await this.read('manifest.json', true)
    if (text == null) return false
    const loaded = this.manifest ? (await this.manifest).builtAt : this.builtAt
    if ((JSON.parse(text) as Manifest).builtAt === loaded) return false
    this.texts.clear()
    this.texts.set('manifest.json', Promise.resolve(text))
    this.manifest = null
    this.fresh = true
    return true
  }

  /** The auction houses of this snapshot (null = a single-house site). */
  async houses(): Promise<Manifest['houses'] | null> {
    return (await this.getManifest()).houses ?? null
  }

  private async resolve(url: string): Promise<unknown> {
    const u = new URL(url, 'http://static.invalid')
    const p = u.pathname
    const q = u.searchParams
    const m = await this.getManifest()
    const miss = () => new HttpError(`${url}: not in this snapshot`, 404)
    const ids = () => (q.get('ids') ?? '').split(',').filter((x) => /^\d+$/.test(x))
    const skill = (q.get('skill') ?? '').replace(/\D/g, '')
    let r: RegExpMatchArray | null
    if ((r = p.match(/^\/wh\/(catalog|guides|community)$/))) {
      const g = (q.get('guide') ?? '').replace(/\D/g, '')
      if (!g) return this.file(`wh/${r[1]}/${skill}.json`)
      if (!m.sets.guide.has(`${skill}/${g}`)) throw miss()
      return this.file(`wh/guides/${skill}/${g}.json`)
    }
    if ((r = p.match(/^\/wh\/(item|spell)\/(\d+)$/))) {
      const kind = r[1] as 'item' | 'spell'
      const sealed = this.sealedExtras.get(`item:${r[2]}`)
      if (kind === 'item' && sealed && !m.sets.item.has(Number(r[2]))) return JSON.parse(sealed) as unknown
      if (!m.sets[kind].has(Number(r[2]))) throw miss()
      return this.file(`wh/${kind}/${r[2]}.json`)
    }
    if ((r = p.match(/^\/wh\/tip\/(spell|item)\/(\d+)$/))) {
      const sealed = this.sealedExtras.get(`tip:${r[1]}:${r[2]}`)
      if (sealed && !m.sets.tip.has(`${r[1]}:${r[2]}`)) return JSON.parse(sealed) as unknown
      if (!m.sets.tip.has(`${r[1]}:${r[2]}`)) throw miss()
      return this.file(`wh/tip/${r[1]}/${r[2]}.json`)
    }
    if ((r = p.match(/^\/bnet\/character\/([^/]+)$/))) {
      // unlisted: the file is named and encrypted by the name (see api/unlisted.ts); no list exists to check against
      const d = await derive(decodeURIComponent(r[1]).trim().toLowerCase().replace(/\s+/g, '-'))
      let sealed: SealedFile
      try {
        sealed = await this.file<SealedFile>(`bnet/c/${d.id}.json`)
      } catch (e) {
        if (e instanceof HttpError && e.status === 404) throw new HttpError(UNLISTED_MISS, 404)
        throw e
      }
      const bundle = JSON.parse(await open(d, sealed)) as { _extras?: SealedExtras }
      // the character's gear infos and tooltips travel inside its file (the open site does not list anyone's gear)
      for (const [id, v] of Object.entries(bundle._extras?.item ?? {}))
        this.sealedExtras.set(`item:${id}`, JSON.stringify(v))
      for (const [k, v] of Object.entries(bundle._extras?.tip ?? {}))
        this.sealedExtras.set(`tip:${k}`, JSON.stringify(v))
      delete bundle._extras
      return bundle
    }
    if (p === '/questie/levels') return this.file('questie/levels.json')
    if ((r = p.match(/^\/bnet\/history\/([^/]+)$/))) {
      // the character's change log: sealed like its file, under AAD "{id}.h" (backend history.rs)
      const d = await derive(decodeURIComponent(r[1]).trim().toLowerCase().replace(/\s+/g, '-'))
      const sealed = await this.file<SealedFile>(`bnet/c/${d.id}.h.json`)
      return JSON.parse(await open({ ...d, id: `${d.id}.h` }, sealed)) as unknown
    }
    // per auction house: the primary house at the top level, others under h/<key>/ with their own manifest sets
    const ah = q.get('ah')
    const hs = ah && ah !== m.houses?.primary ? m.houseSets.get(ah) : null
    if (ah && ah !== m.houses?.primary && !hs) throw new HttpError(`${url}: auction house not in this snapshot`, 404)
    const pre = hs ? `h/${ah}/` : ''
    const nowSet = hs?.now ?? m.sets.now
    const seriesSet = hs?.series ?? m.sets.series
    const nowTs = hs ? hs.nowTs : m.nowTs
    if (p === '/ah/items.json') return this.file(`${pre}ah/items.json`)
    if ((r = p.match(/^\/ah\/items\/(\d+)\/now\.json$/))) {
      const id = Number(r[1])
      if (nowSet.has(id)) return this.file(`${pre}ah/now/${id}.json`)
      if (!nowTs) throw miss()
      // full AH snapshot: not listed = empty book
      return {
        request: { itemId: id, period: 'now', source: 'blizzard' },
        result: { lastUpdated: nowTs, lastSeen: null, price: 0, quantity: 0, auctions: [], source: 'blizzard' },
      }
    }
    if ((r = p.match(/^\/ah\/items\/(\d+)\/hourly\.json$/))) {
      const id = Number(r[1])
      if (!seriesSet.has(id)) throw miss()
      return seriesAsHourly(id, await this.file<CompactSeries>(`${pre}market/series/${id}.json`))
    }
    if (p === '/tracker/register') return { tracked: 0, new: 0, enabled: false }
    if (p === '/watch/register') return { ok: false, collected: 0 } // the static site publishes watchItems only
    if (p === '/wh/search') return [] // name search needs the live backend
    if (p === '/tracker/stats') {
      const all = await this.file<Record<string, unknown>>(`${pre}tracker/stats.json`)
      return Object.fromEntries(ids().map((i) => [i, all[i] ?? null]))
    }
    if (p === '/market/ids') return this.file(`${pre}market/ids.json`)
    if (p === '/market/series') {
      const out: Record<string, unknown> = {}
      await pool(
        ids().filter((i) => seriesSet.has(Number(i))),
        8,
        async (i) => {
          out[i] = await this.file(`${pre}market/series/${i}.json`).catch(() => null)
        },
      )
      return out
    }
    if ((r = p.match(/^\/(ah|tracker|market|bnet)\/status$/)))
      return this.file(`${r[1] === 'ah' ? '' : pre}status/${r[1]}.json`)
    if (p === '/ah/houses') {
      const hm = m.houses
      return hm ? { primary: hm.primary, houses: hm.list } : { primary: '', houses: [] }
    }
    throw miss()
  }
}

/** Run `fn` over `items` with at most `limit` in flight. */
export async function pool<T>(items: Iterable<T>, limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items]
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift() as T)
  })
  await Promise.all(workers)
}

/** The page's data source: static when built by build-static (`<meta name="static-build">`), else the backend. */
export function detectSource(onRate?: (remaining: number) => void): DataSource {
  const built = document.querySelector<HTMLMetaElement>('meta[name="static-build"]')?.content
  return built ? new StaticSource(built) : new ProxySource({ onRate })
}
