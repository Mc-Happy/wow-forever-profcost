// The build's stat weights (saved per character) and the enchant plan's stat changes, shared by the Character hub's
// Enchants tool (which edits / computes them) and Overview (whose stat sheet shows what the plan would change).
import { create } from 'zustand'
import { findPreset, fullWeights, PRESETS, presetKey, type Preset, type Weights } from '../domain/buildWeights'
import type { Character } from '../domain/character'
import type { StatChange } from '../domain/charStats'
import { ls } from './storage'

export const weightsKey = (slug: string) => `profcost.enchantWeights.${slug}`

export interface SavedWeights {
  preset: string
  weights: Partial<Weights>
}

export const readSavedWeights = (slug: string) => ls.json<SavedWeights | null>(weightsKey(slug), null)

/** The weights preset (saved pick, else the one for the class + spec) and the full weights with the user's edits. */
export function buildFor(char: Pick<Character, 'className' | 'spec'>, saved: SavedWeights | null) {
  const preset: Preset | null = saved?.preset
    ? (PRESETS.find((p) => presetKey(p) === saved.preset) ?? null)
    : findPreset(char.className, char.spec)
  const weights = fullWeights({ ...(preset?.weights ?? {}), ...(saved?.weights ?? {}) })
  return { preset, weights }
}

interface CharPlanState {
  /** character the published plan belongs to */
  slug: string | null
  changes: StatChange[]
  /** bumped whenever saved weights change */
  savedVersion: number
  publish: (slug: string, changes: StatChange[]) => void
  bumpSaved: () => void
}

export const useCharPlan = create<CharPlanState>((set) => ({
  slug: null,
  changes: [],
  savedVersion: 0,
  publish: (slug, changes) => set({ slug, changes }),
  bumpSaved: () => set((s) => ({ savedVersion: s.savedVersion + 1 })),
}))
