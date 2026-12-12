// GearQuest data per class (loaded on demand from the addon's GitHub), Wowhead tooltips of worn items the addon has no
// stats for, and the user's choices: pinned or latest addon revision, and a spec per character.
import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { TooltipText } from '../api/types'
import { pool } from '../api/source'
import type { Character } from '../domain/character'
import {
  GQ_CLASSES,
  GQ_PINNED,
  gearScore,
  GqFormatError,
  gqFaction,
  gqSpecFor,
  needsTooltip,
  type Ctx,
  type GearScore,
  type GqData,
} from '../domain/gearquest'
import { loadGqClass, pruneGqCache, resetGqClasses } from '../services/gearquest'
import { source } from './source'
import { ls } from './storage'

const LATEST_KEY = 'profcost.gqLatest'
const SPEC_KEY = 'profcost.gqSpec'

interface GqState {
  /** follow the addon's main branch instead of the pinned revision */
  latest: boolean
  /** character slug → spec id chosen by hand */
  specs: Record<string, string>
  /** `${class}|${early}` → data */
  data: Map<string, GqData>
  /** class → error text (format: the addon's tables changed) */
  errors: Map<string, { msg: string; format: boolean }>
  loading: Set<string>
  /** item id → Wowhead tooltip text ('' = none) */
  tips: Map<number, string>
  version: number
  ensure: (className: string, early: boolean) => Promise<void>
  ensureTips: (ids: number[]) => Promise<void>
  setLatest: (on: boolean) => void
  setSpec: (slug: string, spec: string | null) => void
}

export const gqRef = (latest: boolean) => (latest ? 'main' : GQ_PINNED.ref)
const dataKey = (className: string, early: boolean) => `${className}|${early}`

export const useGq = create<GqState>((set, get) => ({
  latest: ls.get(LATEST_KEY) === '1',
  specs: ls.json<Record<string, string>>(SPEC_KEY, {}),
  data: new Map(),
  errors: new Map(),
  loading: new Set(),
  tips: new Map(),
  version: 0,
  ensure: async (className, early) => {
    const k = dataKey(className, early)
    if (get().data.has(k) || get().loading.has(k) || !GQ_CLASSES.includes(className)) return
    set({ loading: new Set(get().loading).add(k) })
    const { latest } = get()
    try {
      const d = await loadGqClass(className, gqRef(latest), !latest, early)
      if (get().latest !== latest) return // switched revision meanwhile
      const errors = new Map(get().errors)
      errors.delete(className)
      set({ data: new Map(get().data).set(k, d), errors, version: get().version + 1 })
    } catch (e) {
      console.error(e)
      const errors = new Map(get().errors).set(className, {
        msg: (e as Error).message,
        format: e instanceof GqFormatError,
      })
      set({ errors, version: get().version + 1 })
    } finally {
      const loading = new Set(get().loading)
      loading.delete(k)
      set({ loading })
    }
  },
  ensureTips: async (ids) => {
    const todo = [...new Set(ids)].filter((id) => !get().tips.has(id))
    if (!todo.length) return
    const got = new Map<number, string>()
    await pool(todo, 3, async (id) => {
      try {
        const t = await source().getJSON<TooltipText>(`/wh/tip/item/${id}`)
        got.set(id, t.found ? t.text : '')
      } catch {
        got.set(id, '')
      }
    })
    set({ tips: new Map([...get().tips, ...got]), version: get().version + 1 })
  },
  setLatest: (on) => {
    ls.set(LATEST_KEY, on ? '1' : '0')
    resetGqClasses()
    void pruneGqCache([GQ_PINNED.ref, ...(on ? ['main'] : [])])
    set({ latest: on, data: new Map(), errors: new Map(), loading: new Set(), version: get().version + 1 })
  },
  setSpec: (slug, spec) => {
    const specs = { ...get().specs }
    if (spec) specs[slug] = spec
    else delete specs[slug]
    ls.set(SPEC_KEY, JSON.stringify(specs))
    set({ specs, version: get().version + 1 })
  },
}))

export interface CharGq {
  d: GqData | null
  ctx: Ctx | null
  score: GearScore | null
  tips: Map<number, string>
  loading: boolean
  error: { msg: string; format: boolean } | null
}

/** GearQuest data, context and gear score of a character (loads what is missing). */
export function useCharGq(char: Character | null): CharGq {
  const ensure = useGq((s) => s.ensure)
  const ensureTips = useGq((s) => s.ensureTips)
  const latest = useGq((s) => s.latest)
  const specs = useGq((s) => s.specs)
  const tips = useGq((s) => s.tips)
  const allData = useGq((s) => s.data)
  const errors = useGq((s) => s.errors)
  const loadingSet = useGq((s) => s.loading)
  const className = char?.className ?? ''
  const early = !!char && char.level < 10
  const k = dataKey(className, early)
  const d = allData.get(k) ?? null
  const has = !!char
  useEffect(() => {
    if (has) void ensure(className, early)
  }, [className, early, latest, has, ensure])
  const missingKey = char && d ? needsTooltip(char, d).join(',') : ''
  useEffect(() => {
    if (missingKey) void ensureTips(missingKey.split(',').map(Number))
  }, [missingKey, ensureTips])
  const tipsReady = !missingKey || missingKey.split(',').every((id) => tips.has(Number(id)))
  const error = errors.get(className) ?? null
  const loading = loadingSet.has(k)
  const spec = char ? specs[char.slug] : undefined
  return useMemo(() => {
    if (!char || !d) return { d: null, ctx: null, score: null, tips, loading, error }
    const ctx: Ctx = { d, spec: gqSpecFor(char, d, spec), faction: gqFaction(char.faction), level: char.level }
    return {
      d,
      ctx,
      score: tipsReady ? gearScore(ctx, char, tips) : null,
      tips,
      loading: !tipsReady,
      error,
    }
  }, [char, d, spec, tips, tipsReady, loading, error])
}
