// Auction-house wiring between the form (picker in the controls) and the model (domain/houses.ts): loads the house
// list once, keeps the model's picked house / mode / faction in sync with the form, persists the choice and tells the
// loaded tabs to reload when the house changes.
import type { HouseInfo, HousesJson } from '../api/types'
import { StaticSource } from '../api/source'
import {
  ahMode,
  allHouses,
  pickedHouse,
  primaryKey,
  resolveHouse,
  selectHouse,
  setHouses,
  setHousesReady,
  type House,
} from '../domain/houses'
import { normalizeForm, useApp } from '../state/app'
import { source } from '../state/source'
import { ls } from '../state/storage'

let ready: Promise<void> | null = null

const toHouse = (h: HouseInfo): House => ({ key: h.key, name: h.name, side: h.side, cut: h.cut })

/** Load the house list (live `/ah/houses`, static `manifest.houses`) and apply the saved choice. Safe to call often. */
export function initHouses(): Promise<void> {
  ready ??= (async () => {
    const src = source()
    let list: HouseInfo[] = []
    let primary = ''
    try {
      if (src instanceof StaticSource) {
        const m = await src.houses()
        if (m) ({ list, primary } = { list: m.list, primary: m.primary })
      } else {
        const r = await src.getJSON<HousesJson>('/ah/houses')
        ;({ list, primary } = { list: r.houses, primary: r.primary })
      }
    } catch {
      /* older backend / snapshot: one house */
    }
    setHouses(list.map(toHouse), primary)
    useApp.getState().set({ housesInfo: list })
    const form = useApp.getState().form
    const saved = form.ah ?? ls.get('profcost.ah') ?? undefined
    const mode = form.ahMode ?? (ls.get('profcost.ahMode') === 'best' ? 'best' : 'one')
    applyForm({ ...form, ah: saved, ahMode: mode }, true)
  })()
  setHousesReady(ready)
  return ready
}

/**
 * Bring the model in line with the form. A house the faction can't use (Horde + Alliance house) moves to the first
 * usable one. Returns true when the house or mode changed (the caller bumps houseVersion).
 */
export function applyForm(form = useApp.getState().form, initial = false): boolean {
  const before = `${pickedHouse().key}|${ahMode()}`
  const key = resolveHouse(form.faction, form.ah || primaryKey())
  selectHouse(key, form.ahMode === 'best' ? 'best' : 'one', form.faction)
  const after = `${pickedHouse().key}|${ahMode()}`
  // keep the form's fields normalized: primary house / 'one' are stored as "missing"
  const ah = key === primaryKey() ? undefined : key
  const am = ahMode() === 'best' ? ('best' as const) : undefined
  const app = useApp.getState()
  if (app.form.ah !== ah || app.form.ahMode !== am) {
    const next = { ...app.form }
    delete next.ah
    delete next.ahMode
    app.set({ form: normalizeForm({ ...next, ah, ahMode: am }) })
  }
  ls.set('profcost.ah', key)
  ls.set('profcost.ahMode', am ?? 'one')
  syncHash(ah, am)
  const changed = before !== after
  // loaded tabs reload for the new house (also right after startup when the saved house isn't the primary one)
  if (changed) app.set({ houseVersion: app.houseVersion + 1, dataVersion: app.dataVersion + 1 })
  void initial
  return changed
}

function syncHash(ah: string | undefined, am: string | undefined) {
  const h = new URLSearchParams(location.hash.slice(1))
  if (ah) h.set('ah', ah)
  else h.delete('ah')
  if (am) h.set('am', am)
  else h.delete('am')
  const next = `#${h}`
  if (location.hash !== next && (location.hash || h.toString())) history.replaceState(null, '', next)
}

/** Keep the model following the form (faction / house / mode) for the page's lifetime. */
export function watchHouseForm() {
  let last = ''
  return useApp.subscribe((s) => {
    const k = `${s.form.faction}|${s.form.ah ?? ''}|${s.form.ahMode ?? ''}`
    if (k === last || !allHouses().length) return
    last = k
    if (ready) applyForm(s.form)
  })
}
