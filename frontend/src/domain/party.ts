// The party: a few armory characters played together. Roles from class + talents, the professions the group covers,
// and an enchant audit per member (empty enchantable slots, enchants whose stats the member's build doesn't use).
// Pure functions, no store access.
import { fullWeights, presetForCharacter, statValue, type Weights } from './buildWeights'
import type { Character, Gear } from './character'
import { BLACKSMITHING, ENCHANTING, ENGINEERING, fits, LEATHERWORKING, type SlotRule } from './enchantCatalog'
import { ALCHEMY } from './constants'

export type Role = 'tank' | 'healer' | 'dps'
export const ROLE_LABEL: Record<Role, string> = { tank: 'Tank', healer: 'Healer', dps: 'DPS' }

const HEAL_SPECS = new Set(['restoration', 'holy', 'discipline'])
const TANK_SPECS = new Set(['protection'])

/** Role from the spec with the most points (Protection → tank; Restoration / Holy / Discipline → healer). */
export function roleOf(c: Pick<Character, 'className' | 'spec'>): Role {
  const s = (c.spec ?? '').toLowerCase()
  if (TANK_SPECS.has(s) && /warrior|paladin/i.test(c.className)) return 'tank'
  if (HEAL_SPECS.has(s)) return 'healer'
  return 'dps'
}

export interface Composition {
  counts: Record<Role, number>
  /** short warnings: "No tank", "No healer" */
  gaps: string[]
}

export function composition(chars: Pick<Character, 'className' | 'spec'>[]): Composition {
  const counts: Record<Role, number> = { tank: 0, healer: 0, dps: 0 }
  for (const c of chars) counts[roleOf(c)]++
  const gaps: string[] = []
  if (chars.length) {
    if (!counts.tank) gaps.push('No tank')
    if (!counts.healer) gaps.push('No healer')
  }
  return { counts, gaps }
}

/** Profession name (armory) → profession id of the catalogs. */
export const PROF_ID: Record<string, number> = {
  Enchanting: ENCHANTING,
  Leatherworking: LEATHERWORKING,
  Engineering: ENGINEERING,
  Blacksmithing: BLACKSMITHING,
  Alchemy: ALCHEMY,
  Tailoring: 197,
  Mining: 186,
  Herbalism: 182,
  Skinning: 393,
  Cooking: 185,
  'First Aid': 129,
  Fishing: 356,
}

export const GATHERING = new Set(['Herbalism', 'Mining', 'Skinning', 'Fishing'])
export const SECONDARY = new Set(['Cooking', 'First Aid', 'Fishing'])

export interface PartyCrafter {
  prof: number
  name: string
  skill: number
  max: number
  /** "First Surname" */
  who: string
  slug: string
}

/** Every member's professions, best skill first per profession. */
export function partyProfessions(chars: Character[]): Map<string, PartyCrafter[]> {
  const m = new Map<string, PartyCrafter[]>()
  for (const c of chars)
    for (const p of c.professions) {
      const list = m.get(p.name) ?? []
      list.push({
        prof: PROF_ID[p.name] ?? 0,
        name: p.name,
        skill: p.skill,
        max: p.max,
        who: `${c.name} ${c.surname}`.trim(),
        slug: c.slug,
      })
      m.set(p.name, list)
    }
  for (const l of m.values()) l.sort((a, b) => b.skill - a.skill)
  return m
}

/** The best party member per profession id (what the enchant planner needs). */
export function partyCrafters(chars: Character[]): PartyCrafter[] {
  return [...partyProfessions(chars).values()].map((l) => l[0]).filter((c) => c.prof)
}

// Slots that can carry a permanent enchant (enchanting spells, armor kits on legs, scopes).
const HANDS = ['MAIN_HAND', 'OFF_HAND']
const ENCHANTABLE: SlotRule[] = [
  { label: 'Back', slots: ['BACK'] },
  { label: 'Chest', slots: ['CHEST'] },
  { label: 'Wrist', slots: ['WRIST'] },
  { label: 'Hands', slots: ['HANDS'] },
  { label: 'Feet', slots: ['FEET'] },
  { label: 'Legs', slots: ['LEGS'] },
  { label: 'Weapon', slots: HANDS, inv: ['WEAPON', 'TWOHWEAPON', 'WEAPONMAINHAND', 'WEAPONOFFHAND'] },
  { label: 'Shield', slots: ['OFF_HAND'], inv: ['SHIELD'] },
  { label: 'Ranged', slots: ['RANGED'], sub: ['bow', 'gun', 'crossbow'] },
]
export const enchantable = (g: Gear) => ENCHANTABLE.some((r) => fits(r, g))

export interface AuditLine {
  gear: Gear
  kind: 'empty' | 'wrongStat'
}

export interface Audit {
  /** enchantable equipped slots */
  slots: number
  /** of those, with a permanent enchant */
  enchanted: number
  lines: AuditLine[]
}

/** Weights the member plans with: saved ones if any, else the class/spec preset. */
export function memberWeights(c: Character, saved?: { weights?: Partial<Weights> } | null): Weights {
  return fullWeights({ ...(presetForCharacter(c)?.weights ?? {}), ...(saved?.weights ?? {}) })
}

/**
 * Empty enchantable slots, and permanent enchants worth nothing under the member's weights (Agility on a mage's
 * cloak). Enchants we couldn't read (procs, unparsed) are never flagged.
 */
export function enchantAudit(c: Character, w: Weights): Audit {
  const lines: AuditLine[] = []
  let slots = 0
  let enchanted = 0
  for (const g of c.gear) {
    if (!enchantable(g)) continue
    slots++
    const e = g.enchant
    if (!e) {
      lines.push({ gear: g, kind: 'empty' })
      continue
    }
    enchanted++
    const parsed = Object.keys(e.effect.stats).length > 0 && !e.effect.unparsed && !e.effect.situational
    if (parsed && statValue(e.effect.stats, w) <= 0) lines.push({ gear: g, kind: 'wrongStat' })
  }
  return { slots, enchanted, lines }
}

export const fullName = (c: Pick<Character, 'name' | 'surname'>) => `${c.name} ${c.surname}`.trim()

/** Quests at least two members have in progress (by quest id), most shared first. */
export function sharedQuests(
  members: { slug: string; activeQuests?: [number, string][] }[],
): { id: number; name: string; slugs: string[] }[] {
  const by = new Map<number, { id: number; name: string; slugs: string[] }>()
  for (const m of members)
    for (const [id, name] of m.activeQuests ?? []) {
      const q = by.get(id) ?? { id, name, slugs: [] }
      if (!q.slugs.includes(m.slug)) q.slugs.push(m.slug)
      by.set(id, q)
    }
  return [...by.values()]
    .filter((q) => q.slugs.length >= 2)
    .sort((a, b) => b.slugs.length - a.slugs.length || a.name.localeCompare(b.name))
}

/** Party-record rows: label and the statistic keys it sums (see RECORDS in bnet.rs). */
export const RECORD_ROWS: { label: string; keys: string[]; tip?: string }[] = [
  { label: 'Kills', keys: ['kills'] },
  { label: 'Killing blows', keys: ['kb'] },
  { label: 'Critters killed', keys: ['critters'] },
  { label: 'Deaths', keys: ['deaths'] },
  { label: 'Deaths from falling', keys: ['fall'] },
  { label: 'Killed by players', keys: ['pvpDeaths'] },
  { label: 'Flights taken', keys: ['flights'] },
  { label: 'Hearthstone uses', keys: ['hearths'] },
  { label: 'Potions', keys: ['hpots', 'mpots'], tip: 'Health and mana potions consumed' },
  { label: 'Elixirs', keys: ['elixirs'] },
  { label: 'Food & drink', keys: ['food', 'drinks'], tip: 'Food eaten and beverages consumed' },
  { label: 'Bandages', keys: ['bandages'] },
  { label: 'Fish caught', keys: ['fish'] },
  { label: 'Quests abandoned', keys: ['abandoned'] },
  { label: 'Times camped', keys: ['camped'] },
]

/**
 * One row per record with each member's value (`null` when Blizzard sent none) and the leading member (`null` on no
 * data or a tie at the top). Rows nobody has data for are left out.
 */
export function partyRecords(
  members: { slug: string; records?: Record<string, number> }[],
): { label: string; tip?: string; values: (number | null)[]; leader: string | null }[] {
  return RECORD_ROWS.flatMap(({ label, keys, tip }) => {
    const values = members.map((m) => {
      const got = keys.map((k) => m.records?.[k]).filter((v): v is number => typeof v === 'number')
      return got.length ? got.reduce((a, b) => a + b, 0) : null
    })
    const nums = values.filter((v): v is number => v !== null)
    if (!nums.length) return []
    const top = Math.max(...nums)
    const leaders = members.filter((_, i) => values[i] === top)
    return [
      { label, ...(tip ? { tip } : {}), values, leader: top > 0 && leaders.length === 1 ? leaders[0].slug : null },
    ]
  })
}
