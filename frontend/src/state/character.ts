// The armory character, loaded once in the hero banner and shared by every tool: the Character hub (gear, enchants,
// stats), Sell-through (profession skill caps) and the shared form (level / faction follow it).
import { create } from 'zustand'
import { characterSlug, type Character } from '../domain/character'
import { loadCharacter } from '../services/enchants'
import { loadInfos } from '../services/loaders'
import { useApp } from './app'
import { source } from './source'
import { ls } from './storage'

/** "First Surname" of the last loaded character (key kept from the Enchants tab). */
export const CHAR_KEY = 'profcost.enchantChar'

interface CharState {
  /** the name as typed / saved */
  name: string
  char: Character | null
  loading: boolean
  error: string | null
  /** bumped on every successful load (refresh included) so dependents reload */
  version: number
  /** the last load asked Blizzard for fresh data (the enchant plan then re-reads live order books too) */
  refreshed: boolean
  load: (who?: string, refresh?: boolean) => Promise<Character | null>
  clear: () => void
}

export const useCharacter = create<CharState>((set, get) => ({
  name: ls.get(CHAR_KEY) ?? '',
  char: null,
  loading: false,
  error: null,
  version: 0,
  refreshed: false,
  load: async (who = get().name, refresh = false) => {
    const slug = characterSlug(who)
    if (!slug) {
      set({ error: 'Enter the first name and surname, e.g. "Ada Brightwood".' })
      return null
    }
    set({ loading: true, error: null, name: who.trim() })
    try {
      const char = await loadCharacter(source(), slug, refresh)
      ls.set(CHAR_KEY, who.trim())
      // icons for the paper-doll (best effort; the doll shows slot glyphs without them)
      await loadInfos(
        source(),
        char.gear.map((g) => g.id),
      ).catch(() => {})
      set({ char, loading: false, version: get().version + 1, refreshed: refresh })
      // the shared form follows the character (level / faction filters elsewhere)
      useApp.getState().setForm({ level: char.level, faction: char.faction })
      return char
    } catch (e) {
      console.error(e)
      set({ loading: false, error: (e as Error).message })
      return null
    }
  },
  clear: () => {
    ls.remove(CHAR_KEY)
    set({ char: null, name: '', error: null })
  },
}))

/** Skill of a profession on the loaded character, or null. */
export function charSkill(char: Character | null, prof: string): number | null {
  return char?.professions.find((p) => p.name === prof)?.skill ?? null
}
