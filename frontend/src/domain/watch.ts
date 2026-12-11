// Watchlist rules: when does a price change deserve a notification? Pure functions, mirrored 1:1 by the backend
// (backend/crates/core/src/watch.rs) so the page and Web Push agree; both run the cases in watch-cases.json.
import type { Copper } from '../api/types'

/** A rule with every part resolved (item overrides on top of the settings' defaults). */
export interface Rule {
  /** notify when the price is at or below this (copper) */
  target: Copper | null
  /** notify when the price fell this % from its high since the last alert; also the step for "dropped further" */
  dropPct: number | null
  /** notify when the price is this % below the usual price (14-day median) */
  belowUsualPct: number | null
  /** the same thresholds upwards: rose dropPct % from its low since the last alert */
  rise: boolean
  /** back on the AH after selling out */
  restock: boolean
  /** every price change (ignores the cooldown) */
  anyChange: boolean
}

/** A rule as stored per item: unset parts take the defaults. */
export type ItemRule = Partial<Rule>

export interface Guards {
  /** no repeat alert for an item within this many hours, unless the price dropped a further step */
  cooldownH: number
  /** fewer units listed than this counts as "not listed" */
  minQty: number
}

/** What the AH shows for an item now: price 0 / quantity 0 = nothing listed. */
export interface Obs {
  price: Copper
  qty: number
}

/** Per item, carried from one snapshot to the next. Times in seconds. */
export interface WatchState {
  /** last price seen while listed (null = not listed last time) */
  price: Copper | null
  qty: number
  /** high / low since the last alert (references for drop / rise) */
  hi: Copper | null
  lo: Copper | null
  notifiedAt: number | null
  notifiedPrice: Copper | null
}

export type AlertKind = 'restock' | 'target' | 'belowUsual' | 'drop' | 'rise' | 'change'

export interface Alert {
  kind: AlertKind
  price: Copper
  qty: number
  /** the reference the change is measured against (target, usual, high, low or previous price) */
  from: Copper | null
  /** price / from − 1 */
  pct: number | null
}

export const DEFAULT_STEP_PCT = 5

export function resolveRule(item: ItemRule | undefined, defaults: Rule): Rule {
  const r = { ...defaults }
  for (const [k, v] of Object.entries(item ?? {})) if (v !== undefined) (r as Record<string, unknown>)[k] = v
  return r
}

const ratio = (a: number, b: number | null) => (b ? a / b - 1 : null)
/** p is at least pct % below / above ref (scaled so whole numbers compare exactly, the same in Rust) */
const atOrBelow = (p: number, ref: number, pct: number) => p * 100 <= ref * (100 - pct)
const atOrAbove = (p: number, ref: number, pct: number) => p * 100 >= ref * (100 + pct)

/**
 * The alert this observation triggers, or null. Order of precedence: restock, target, below usual, drop, rise, change.
 * Level conditions (target, below usual) fire when they become true, or again when the price dropped a further step
 * below the last alert; anything within the cooldown needs that further step (rise: a step above).
 */
export function evaluate(
  rule: Rule,
  last: WatchState | null,
  cur: Obs,
  usual: Copper | null,
  now: number,
  guards: Guards,
): Alert | null {
  const listed = cur.price > 0 && cur.qty >= Math.max(1, guards.minQty)
  const step = rule.dropPct ?? DEFAULT_STEP_PCT
  const cooling = last?.notifiedAt != null && now - last.notifiedAt < guards.cooldownH * 3600
  const np = last?.notifiedPrice ?? null
  const deeper = np != null && atOrBelow(cur.price, np, step)
  const higher = np != null && atOrAbove(cur.price, np, step)
  const prev = last?.price ?? null
  const mk = (kind: AlertKind, from: Copper | null): Alert => ({
    kind,
    price: cur.price,
    qty: cur.qty,
    from,
    pct: ratio(cur.price, from),
  })

  if (rule.restock && last && prev == null && listed && !cooling) return mk('restock', null)
  if (!listed) return null
  const down = (newly: boolean) => (newly || deeper) && (!cooling || deeper)

  if (rule.target != null && rule.target > 0 && cur.price <= rule.target) {
    if (down(prev == null || prev > rule.target)) return mk('target', rule.target)
  }
  if (rule.belowUsualPct != null && usual != null && usual > 0) {
    const pct = rule.belowUsualPct
    if (atOrBelow(cur.price, usual, pct) && down(prev == null || !atOrBelow(prev, usual, pct)))
      return mk('belowUsual', usual)
  }
  if (rule.dropPct != null && last?.hi != null && atOrBelow(cur.price, last.hi, rule.dropPct)) {
    if (!cooling || deeper) return mk('drop', last.hi)
  }
  if (rule.rise && rule.dropPct != null && last?.lo != null && atOrAbove(cur.price, last.lo, rule.dropPct)) {
    if (!cooling || higher) return mk('rise', last.lo)
  }
  if (rule.anyChange && prev != null && cur.price !== prev) return mk('change', prev)
  return null
}

/** The state after this observation (and its alert, if one was sent). */
export function advance(
  last: WatchState | null,
  cur: Obs,
  alert: Alert | null,
  now: number,
  guards: Guards,
): WatchState {
  const listed = cur.price > 0 && cur.qty >= Math.max(1, guards.minQty)
  const p = listed ? cur.price : null
  const base: WatchState = last ?? { price: null, qty: 0, hi: null, lo: null, notifiedAt: null, notifiedPrice: null }
  if (alert && p != null) return { price: p, qty: cur.qty, hi: p, lo: p, notifiedAt: now, notifiedPrice: p }
  return {
    ...base,
    price: p,
    qty: cur.qty,
    hi: p == null ? base.hi : Math.max(base.hi ?? p, p),
    lo: p == null ? base.lo : Math.min(base.lo ?? p, p),
    ...(alert ? { notifiedAt: now } : {}),
  }
}

/** Minutes since midnight inside quiet hours [start, end) (wrapping past midnight); start == end = off. */
export function inQuiet(minute: number, start: number, end: number): boolean {
  if (start === end) return false
  return start < end ? minute >= start && minute < end : minute >= start || minute < end
}

/** Average unit price of the cheapest `n` units of an order book (levels sorted by price); null when empty. */
export function basisPrice(levels: { price: Copper; quantity: number }[], n: number): Copper | null {
  let left = Math.max(1, Math.floor(n))
  let units = 0
  let cost = 0
  for (const lv of levels) {
    if (lv.quantity <= 0 || lv.price <= 0) continue
    const take = Math.min(left, lv.quantity)
    units += take
    cost += take * lv.price
    left -= take
    if (!left) break
  }
  return units ? Math.round(cost / units) : null
}

/** Item id from an id, a Wowhead link (`…/item=12345/…`) or an in-game item link (`|Hitem:12345:…`). */
export function parseItemRef(raw: string): number | null {
  const s = raw.trim()
  const m = s.match(/^#?(\d{1,7})$/) ?? s.match(/[?&/]item=(\d{1,7})/) ?? s.match(/\|Hitem:(\d{1,7})/)
  const id = m ? Number(m[1]) : NaN
  return id > 0 ? id : null
}

/** "14g 20s": the two largest coins that matter, as the page shows prices (gold only from 100 g). */
export function coinText(c: Copper): string {
  const v = Math.round(Math.abs(c))
  const unit = (n: number, u: string) => `${n.toLocaleString('en-US')}${u}`
  if (v >= 1000000) return unit(Math.round(v / 10000), 'g')
  if (v >= 10000) {
    const s2 = Math.round(v / 100)
    return s2 % 100 ? `${unit(Math.floor(s2 / 100), 'g')} ${s2 % 100}s` : unit(Math.floor(s2 / 100), 'g')
  }
  if (v >= 100) return v % 100 ? `${Math.floor(v / 100)}s ${v % 100}c` : `${Math.floor(v / 100)}s`
  return `${v}c`
}

const pctText = (p: number | null) => (p == null ? '' : `${Math.abs(Math.round(p * 100))}%`)

/** Notification title and body (the backend builds the same text for Web Push). */
export function alertText(name: string, a: Alert): { title: string; body: string } {
  const now = coinText(a.price)
  const from = a.from != null ? coinText(a.from) : ''
  const listed = ` · ${a.qty} listed`
  const body = {
    restock: `Back on the AH at ${now}`,
    target: `▼ ${now} – at or below your target ${from}`,
    belowUsual: `▼ ${now} – ${pctText(a.pct)} below the usual ${from}`,
    drop: `▼ ${pctText(a.pct)} to ${now} (from ${from})`,
    rise: `▲ ${pctText(a.pct)} to ${now} (from ${from})`,
    change: `${now} (was ${from})`,
  }[a.kind]
  return { title: name, body: body + listed }
}
