// The party: armory characters played together (saved names), loaded in parallel and shared by the Party hub, the
// hero's member switch and the Enchants tab (party crafters waive the tip).
import { create } from 'zustand'
import { pool } from '../api/source'
import { characterSlug, type Character } from '../domain/character'
import { fullName } from '../domain/party'
import { loadCharacter } from '../services/enchants'
import { useCharacter } from './character'
import { source } from './source'
import { ls } from './storage'

/** "First Surname" of every member, in roster order. */
export const PARTY_KEY = 'profcost.party'

interface PartyState {
  members: string[]
  /** slug → loaded character */
  chars: Map<string, Character>
  /** slug → load error */
  errors: Map<string, string>
  loading: boolean
  /** bumped whenever a member (re)loads, so dependents recompute */
  version: number
  loadAll: (refresh?: boolean) => Promise<void>
  add: (name: string) => Promise<string | null>
  remove: (slug: string) => void
  activate: (slug: string) => Promise<Character | null>
}

const save = (members: string[]) => ls.set(PARTY_KEY, JSON.stringify(members))

function initialMembers(): string[] {
  const saved = ls.json<string[]>(PARTY_KEY, [])
  if (Array.isArray(saved) && saved.length) return saved.filter((n) => typeof n === 'string' && characterSlug(n))
  const me = useCharacter.getState().name
  return me && characterSlug(me) ? [me] : []
}

export const useParty = create<PartyState>((set, get) => ({
  members: initialMembers(),
  chars: new Map(),
  errors: new Map(),
  loading: false,
  version: 0,
  loadAll: async (refresh = false) => {
    const todo = get().members.filter((n) => {
      const slug = characterSlug(n) as string
      return refresh || !get().chars.has(slug)
    })
    if (!todo.length) return
    set({ loading: true })
    await pool(todo, 2, async (n) => {
      const slug = characterSlug(n) as string
      try {
        const c = await loadCharacter(source(), slug, refresh)
        const chars = new Map(get().chars).set(slug, c)
        const errors = new Map(get().errors)
        errors.delete(slug)
        set({ chars, errors, version: get().version + 1 })
      } catch (e) {
        set({ errors: new Map(get().errors).set(slug, (e as Error).message) })
      }
    })
    set({ loading: false })
  },
  add: async (name) => {
    const slug = characterSlug(name)
    if (!slug) return 'Enter the first name and surname, e.g. "Ada Brightwood".'
    if (get().members.some((m) => characterSlug(m) === slug)) return 'Already in the party.'
    try {
      const c = await loadCharacter(source(), slug)
      const members = [...get().members, fullName(c)]
      save(members)
      set({ members, chars: new Map(get().chars).set(slug, c), version: get().version + 1 })
      return null
    } catch (e) {
      return (e as Error).message
    }
  },
  remove: (slug) => {
    const members = get().members.filter((m) => characterSlug(m) !== slug)
    save(members)
    const chars = new Map(get().chars)
    chars.delete(slug)
    set({ members, chars, version: get().version + 1 })
  },
  activate: (slug) => {
    const c = get().chars.get(slug)
    return useCharacter.getState().load(c ? fullName(c) : slug)
  },
}))

/** Loaded members in roster order. */
export function partyChars(s: Pick<PartyState, 'members' | 'chars'>): Character[] {
  return s.members.flatMap((m) => {
    const c = s.chars.get(characterSlug(m) as string)
    return c ? [c] : []
  })
}
