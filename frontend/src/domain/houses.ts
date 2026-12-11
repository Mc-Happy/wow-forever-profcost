// Auction houses: the backend's list (`/ah/houses`, or `manifest.houses` on the static site), the picked house and the
// "use all my houses" mode. Market data lives in one store per house (domain/store.ts): the primary house under the
// store key '' (so a single-house setup behaves exactly as before), others under their key.
import { AH_CUT } from './constants'
import { currentStoreKey, storeFor, switchStore, withStore, type Store } from './store'

export interface House {
  key: string
  name: string
  /** 'A' Alliance, 'H' Horde, 'N' neutral (both factions) */
  side: 'A' | 'H' | 'N'
  /** AH cut on sales */
  cut: number
}

/** 'one' = only the picked house; 'best' = buy wherever it's cheapest among the houses your faction can use. */
export type AhMode = 'one' | 'best'

const FALLBACK: House = { key: '', name: 'Auction House', side: 'N', cut: AH_CUT }

let houses: House[] = [FALLBACK]
let primary = ''
let picked = ''
let mode: AhMode = 'one'
let faction = 'A'

/** Set the house list (primary first). Unknown/old backends: one unnamed house with the default cut. */
export function setHouses(list: House[] | null | undefined, primaryKey?: string) {
  const ok = (list ?? []).filter((h) => h && /^[a-z]+$/.test(h.key))
  houses = ok.length ? ok : [FALLBACK]
  primary = primaryKey && houses.some((h) => h.key === primaryKey) ? primaryKey : houses[0].key
  houses = [houses.find((h) => h.key === primary) as House, ...houses.filter((h) => h.key !== primary)]
  if (!houses.some((h) => h.key === picked)) picked = primary
  switchStore(skey(picked))
}

export const allHouses = (): readonly House[] => houses
export const primaryKey = () => primary
export const houseOf = (key: string): House => houses.find((h) => h.key === key) ?? houses[0]
/** Store key of a house ('' for the primary one). */
export const skey = (key: string) => (key === primary ? '' : key)
export const storeOfHouse = (key: string): Store => storeFor(skey(key))

/** Houses a character of `fac` can use: its own faction's and neutral ones. */
export function usableHouses(fac = faction): House[] {
  const u = houses.filter((h) => h.side === 'N' || h.side === fac)
  return u.length ? u : houses.slice(0, 1)
}

/** A faction house of `fac` that isn't collected (e.g. Horde with only Alliance + neutral enabled). */
export function missingFactionHouse(fac = faction): boolean {
  return houses.length > 1 && !houses.some((h) => h.side === fac)
}

/** The house to use for (faction, wanted key): the wanted one if usable, else the first usable. */
export function resolveHouse(fac: string, want: string | undefined): string {
  const u = usableHouses(fac)
  return (u.find((h) => h.key === want) ?? u[0]).key
}

/** Apply the form's choice: picked house, mode and faction (the store follows the picked house). */
export function selectHouse(key: string, m: AhMode = mode, fac = faction) {
  faction = fac
  picked = resolveHouse(fac, key)
  mode = m
  if (currentStoreKey() !== skey(picked)) switchStore(skey(picked))
}

export const pickedHouse = (): House => houseOf(picked)
export const ahMode = (): AhMode => (houses.length > 1 ? mode : 'one')
/** Houses whose data the current calculation reads: all usable ones in best mode, else the picked one. */
export const activeHouses = (): House[] => (ahMode() === 'best' ? usableHouses() : [pickedHouse()])
export const multiHouse = () => houses.length > 1

/** house whose data model code is reading right now (inside `inHouse`), else null = the picked one */
let evalKey: string | null = null

/** AH cut of a house (default: the house the model is reading – the picked one outside `inHouse`). */
export const cutOf = (key?: string): number => houseOf(key ?? evalKey ?? picked).cut

/** True inside `inHouse` (model code pinned to one house: no cross-house buying). */
export const pinnedHouse = () => evalKey != null

/** Key of the house the model is reading right now. */
export const evalHouse = (): string => evalKey ?? picked

/** Run synchronous model code against another house's data (its store and its cut). */
export function inHouse<T>(key: string, fn: () => T): T {
  const prev = evalKey
  evalKey = key
  try {
    return withStore(skey(key), fn)
  } finally {
    evalKey = prev
  }
}

/** `/ah/...` URL for a house: `?ah=` / `&ah=` for non-primary houses, unchanged for the primary one. */
export function houseUrl(url: string, key: string = picked): string {
  if (!key || key === primary) return url
  return `${url}${url.includes('?') ? '&' : '?'}ah=${encodeURIComponent(key)}`
}

/** "5%" */
export const pctText = (cut: number) => `${Math.round(cut * 1000) / 10}%`

/** Short label: "Alliance", "Blackwater (neutral)". */
export const houseLabel = (h: House) => (h.side === 'N' && !/neutral/i.test(h.name) ? `${h.name} (neutral)` : h.name)

let ready: Promise<void> = Promise.resolve()
/** The page sets this while it loads the house list; loaders wait for it so the saved house applies first. */
export function setHousesReady(p: Promise<void>) {
  ready = p.catch(() => undefined)
}
export const housesReady = () => ready

/** Test helper: back to one unnamed house. */
export function resetHouses() {
  houses = [FALLBACK]
  primary = ''
  picked = ''
  mode = 'one'
  faction = 'A'
}
