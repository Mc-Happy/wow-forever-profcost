// UI state (Zustand). Market data lives in the domain store; `dataVersion` is bumped whenever it changes so views
// that read it re-render.
import type { ReactNode } from 'react'
import { create } from 'zustand'
import type { BnetStatus, HouseInfo, MarketStatus, RateStatus, TrackerStatus } from '../api/types'
import { SELL_MODES, type SellMode } from '../domain/constants'
import { DEFAULT_EARNED } from '../domain/legacy'
import type { PricedRun } from '../domain/run'
import type { Ctx, Mode } from '../domain/types'
import type { Alternative, LegacyResult } from '../services/estimate'
import { ls } from './storage'

export type Tab =
  | 'overview'
  | 'estimator'
  | 'legacy'
  | 'sellers'
  | 'alchemy'
  | 'favor'
  | 'enchants'
  | 'transmute'
  | 'watch'
  | 'party'
  | 'partyCrafters'
  | 'partyEnchants'
  | 'partyMats'
  | 'partyDungeons'
  | 'partyQuests'
  | 'gear'
export const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'enchants', label: 'Enchants' },
  { id: 'gear', label: 'Gear' },
  { id: 'estimator', label: 'Estimator' },
  { id: 'legacy', label: 'Legacy points' },
  { id: 'alchemy', label: 'Potions' },
  { id: 'transmute', label: 'Transmutes' },
  { id: 'sellers', label: 'Sell-through' },
  { id: 'watch', label: 'Watchlist' },
  { id: 'favor', label: 'Favor crates' },
  { id: 'party', label: 'Roster' },
  { id: 'partyCrafters', label: 'Crafters' },
  { id: 'partyEnchants', label: 'Enchants' },
  { id: 'partyMats', label: 'Mats & kit' },
  { id: 'partyDungeons', label: 'Dungeons' },
  { id: 'partyQuests', label: 'Quests' },
]

/** Top-level sections; each groups related tools (shown as a pill toggle). */
export type Hub = 'character' | 'party' | 'leveling' | 'alchemy' | 'market'
export const HUBS: { id: Hub; label: string; blurb: string; tools: Tab[] }[] = [
  {
    id: 'character',
    label: 'Character',
    blurb: 'Your armory character: stats, enchant upgrades and gear',
    tools: ['overview', 'enchants', 'gear'],
  },
  {
    id: 'party',
    label: 'Party',
    blurb: 'Your group: roles, activity, quests together, dungeon upgrades, crafters and supplies',
    tools: ['party', 'partyQuests', 'partyDungeons', 'partyCrafters', 'partyEnchants', 'partyMats'],
  },
  {
    id: 'leveling',
    label: 'Leveling',
    blurb: 'Cheapest way to level a profession and earn legacy points',
    tools: ['estimator', 'legacy'],
  },
  { id: 'alchemy', label: 'Alchemy', blurb: 'Potion batches and transmute profits', tools: ['alchemy', 'transmute'] },
  {
    id: 'market',
    label: 'Market',
    blurb: 'What sells, price alerts and merchant favor',
    tools: ['sellers', 'watch', 'favor'],
  },
]
export const hubOf = (t: Tab): Hub => HUBS.find((h) => h.tools.includes(t))?.id ?? 'character'
export const tabLabel = (t: Tab) => TABS.find((x) => x.id === t)?.label ?? t
const LAST_TOOL = 'profcost.lastTool'
/** The tool a hub opens with: the one used last in it, else its first. */
export function hubTool(h: Hub): Tab {
  const hub = HUBS.find((x) => x.id === h) ?? HUBS[0]
  const last = ls.json<Partial<Record<Hub, Tab>>>(LAST_TOOL, {})[h]
  return last && hub.tools.includes(last) ? last : hub.tools[0]
}
export function rememberTool(t: Tab) {
  const all = ls.json<Partial<Record<Hub, Tab>>>(LAST_TOOL, {})
  all[hubOf(t)] = t
  ls.set(LAST_TOOL, JSON.stringify(all))
}
/** `#tab=<tool>` (old tab ids and `market` included) or `#hub=<hub>` → the tool to open. */
export function tabFromHash(hash: string): Tab | null {
  const h = new URLSearchParams(hash.replace(/^#/, ''))
  const raw = h.get('tab')
  const t = raw === 'market' ? 'sellers' : raw // the Market tab became Sell-through
  if (t && TABS.some((x) => x.id === t)) return t as Tab
  const hub = h.get('hub')
  if (hub && HUBS.some((x) => x.id === hub)) return hubTool(hub as Hub)
  return null
}

export interface Alts {
  for: PricedRun
  list: Alternative[]
  loading: boolean
  points: number | null
}

export interface Drawer {
  title: ReactNode
  body: ReactNode
}

export interface AppState {
  tab: Tab
  form: Ctx
  exactPrices: boolean
  compact: boolean
  compare: boolean
  aucMaxPrice: boolean
  viewMode: Mode
  status: { msg: string; error: boolean }
  busy: boolean
  runs: PricedRun[] | null
  alts: Alts | null
  inputsCollapsed: boolean
  legacy: LegacyResult | null
  earned: Record<number, number[]>
  drawer: Drawer | null
  rate: number | null
  rateInfo: RateStatus | null
  trackerStatus: TrackerStatus | null
  marketStatus: MarketStatus | null
  bnetStatus: BnetStatus | null
  dataVersion: number
  /** bumped when the auction house (or "use all my houses") changes: loaded tabs reload their data */
  houseVersion: number
  /** the backend's auction houses with health/snapshot (live) or the snapshot's list (static) */
  housesInfo: HouseInfo[]
  set: (patch: Partial<AppState>) => void
  setForm: (patch: Partial<Ctx>) => void
  setStatus: (msg: string, error?: boolean) => void
  bump: () => void
  openDrawer: (title: ReactNode, body: ReactNode) => void
  closeDrawer: () => void
}

/** The form as the page reads it: clamped to valid values (readInputs). */
export function normalizeForm(f: Partial<Ctx>): Ctx {
  const from = Math.max(1, Math.min(299, Number(f.from) || 1))
  const to = Math.max(from + 1, Math.min(300, Number(f.to) || 300))
  const window = [12, 24, 48].includes(Number(f.window)) ? Number(f.window) : 24
  return {
    prof: Number(f.prof) || 202,
    from,
    to,
    level: Math.max(1, Math.min(60, Number(f.level) || 1)),
    faction: f.faction === 'H' ? 'H' : 'A',
    guide: f.guide || 'cheapest',
    relevel: f.relevel ?? true,
    travel: !!f.travel,
    window,
    sellMode: f.sellMode && SELL_MODES[f.sellMode as SellMode] ? (f.sellMode as SellMode) : 'ahFirst',
    timeValue: Math.max(0, Number(f.timeValue) || 0),
    overtime: Math.max(0, Math.min(5, Math.round(Number(f.overtime) || 0))),
    // house fields only when set, so single-house forms stay exactly as before
    ...(f.ah && /^[a-z]+$/.test(f.ah) ? { ah: f.ah } : {}),
    ...(f.ahMode === 'best' ? { ahMode: 'best' as const } : {}),
  }
}

/** Saved inputs (localStorage `profcost`), overridden by a shared link (#p=…&f=…). */
function restoreForm(): Ctx {
  const saved = ls.json<Partial<Ctx>>('profcost', {})
  const base: Partial<Ctx> = { level: 28, relevel: true, ...saved }
  base.timeValue = Number(ls.get('profcost.timeValue') ?? base.timeValue ?? 0)
  base.overtime = Number(ls.get('profcost.overtime') ?? base.overtime ?? 0)
  const h = new URLSearchParams(location.hash.slice(1))
  if (h.has('p')) {
    Object.assign(base, {
      prof: +(h.get('p') ?? 0),
      from: +(h.get('f') ?? 1),
      to: +(h.get('t') ?? 300),
      level: +(h.get('l') ?? 28),
      faction: h.get('fa') ?? 'A',
      guide: h.get('g') ?? 'cheapest',
      relevel: h.get('r') === '1',
      travel: h.get('tr') === '1',
      window: +(h.get('w') || 24),
      sellMode: (h.get('s') || 'ahFirst') as SellMode,
    })
  }
  // auction house: a shared link wins, else the saved choice
  if (h.has('ah')) base.ah = h.get('ah') ?? undefined
  if (h.has('am')) base.ahMode = h.get('am') === 'best' ? 'best' : 'one'
  return normalizeForm(base)
}

export function saveForm(ctx: Ctx, tab: Tab) {
  ls.set('profcost', JSON.stringify(ctx))
  ls.set('profcost.timeValue', String(ctx.timeValue ?? 0))
  ls.set('profcost.overtime', String(ctx.overtime ?? 0))
  const h = new URLSearchParams({
    p: String(ctx.prof),
    f: String(ctx.from),
    t: String(ctx.to),
    l: String(ctx.level),
    fa: ctx.faction,
    g: ctx.guide,
    r: ctx.relevel ? '1' : '0',
    tr: ctx.travel ? '1' : '0',
    w: String(ctx.window),
    s: ctx.sellMode,
    tab,
  })
  if (ctx.ah) h.set('ah', ctx.ah)
  if (ctx.ahMode === 'best') h.set('am', 'best')
  history.replaceState(null, '', `#${h}`)
}

const initialTab = (): Tab => tabFromHash(location.hash) ?? 'overview'

export const useApp = create<AppState>((set) => ({
  tab: initialTab(),
  form: restoreForm(),
  exactPrices: ls.get('profcost.exactPrices') === '1',
  compact: ls.get('profcost.density') === 'compact',
  compare: ls.get('profcost.compare') !== '0',
  aucMaxPrice: ls.get('profcost.aucMaxPrice') !== '0',
  viewMode: 'typical',
  status: { msg: '', error: false },
  busy: false,
  runs: null,
  alts: null,
  inputsCollapsed: false,
  legacy: null,
  earned: ls.json<Record<number, number[]>>('profcost.earned', { ...DEFAULT_EARNED }),
  drawer: null,
  rate: null,
  rateInfo: null,
  trackerStatus: null,
  marketStatus: null,
  bnetStatus: null,
  dataVersion: 0,
  houseVersion: 0,
  housesInfo: [],
  set: (patch) => set(patch),
  setForm: (patch) => set((s) => ({ form: { ...s.form, ...patch } })),
  setStatus: (msg, error = false) => set({ status: { msg, error } }),
  bump: () => set((s) => ({ dataVersion: s.dataVersion + 1 })),
  openDrawer: (title, body) => set({ drawer: { title, body } }),
  closeDrawer: () => set({ drawer: null }),
}))

/** Persisted boolean preferences. */
export function setPref(key: 'exactPrices' | 'compare' | 'aucMaxPrice', value: boolean) {
  ls.set(`profcost.${key}`, value ? '1' : '0')
  useApp.getState().set({ [key]: value })
}
