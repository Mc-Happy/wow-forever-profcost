// A WoW Forever character from the Blizzard Profile API bundle (`/bnet/character/{first-surname}`), reduced to what
// the enchant planner needs: class, spec, level, stats and the equipped items with their current enchants.
import type { CharacterJson, QuestInfoBundle } from '../api/types'
import { parseDisplay, type Effect } from './enchantEffect'

export interface CurrentEnchant {
  /** Blizzard enchantment id */
  id: number
  display: string
  /** the item it came from (armor kit, scope …), if any */
  sourceItem: { id: number; name: string } | null
  effect: Effect
}

export interface Gear {
  /** Blizzard slot type: HEAD, NECK, …, MAIN_HAND, OFF_HAND, RANGED */
  slot: string
  slotName: string
  id: number
  name: string
  quality: string
  /** inventory type: TWOHWEAPON, WEAPON, SHIELD, HOLDABLE, RANGED, RANGEDRIGHT, CLOAK … */
  inv: string
  /** item subclass name: Polearm, Gun, Leather … */
  sub: string
  itemClass: string
  stats: string[]
  enchant: CurrentEnchant | null
  temp: CurrentEnchant | null
}

export interface SpecPoints {
  name: string
  points: number
}

export interface Character {
  slug: string
  name: string
  surname: string
  level: number
  classId: number
  className: string
  race: string
  faction: 'A' | 'H'
  guild: string | null
  /** trees by spent points (active talent group), highest first */
  specs: SpecPoints[]
  /** most points in the active group; null without talents */
  spec: string | null
  stats: Record<string, number>
  /** base values (without gear and buffs) where the armory gives them: attributes, armor, defense, resistances */
  statsBase?: Record<string, number>
  gear: Gear[]
  professions: { name: string; skill: number; max: number }[]
  /** portrait render (`avatar`, else `inset`) from character-media, when Blizzard has one */
  avatarUrl: string | null
  /** full-body render (transparent PNG), when Blizzard has one */
  renderUrl: string | null
  fetchedAt: number
  /** boss kills from Blizzard's statistics: [boss, dungeon, kills] (absent in older bundles) */
  bosses?: [string, string, number][]
  /** hunter pets (absent in older bundles / non-hunters) */
  pets?: { name: string; level: number; creature: string; active: boolean }[]
  /** quests in progress: [id, name] */
  activeQuests?: [number, string][]
  /** guild member count, when Blizzard served the guild */
  guildSize?: number
  /** party-record statistics, e.g. { kills: 10640, flights: 209 } */
  records?: Record<string, number>
  raceId?: number
  /** completed quest ids (absent in older bundles) */
  completedQuests?: number[]
  /** reputations: [faction, tier, standing name] (absent in older bundles) */
  reps?: [string, number, string][]
  /** QuestieDB details of the quests in progress and their chains */
  questInfo?: QuestInfoBundle
}

const RANGED_INV = new Set(['RANGED', 'RANGEDRIGHT', 'THROWN'])

/** Stats of `/statistics`: numbers kept as is, `{effective}` / `{value}` objects flattened. */
function baseStats(s: Record<string, unknown> | null | undefined): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(s ?? {}))
    if (v && typeof v === 'object' && typeof (v as { base?: unknown }).base === 'number')
      out[k] = (v as { base: number }).base
  return out
}

function flatStats(s: Record<string, unknown> | null | undefined): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(s ?? {})) {
    if (typeof v === 'number') out[k] = v
    else if (v && typeof v === 'object') {
      const o = v as { effective?: number; value?: number; rating_bonus?: number }
      const x = o.effective ?? o.value
      if (typeof x === 'number') out[k] = x
    }
  }
  return out
}

export function parseCharacter(j: CharacterJson): Character {
  const p = j.profile
  const group = j.specializations?.specialization_groups?.find((g) => g.is_active) ??
    j.specializations?.specialization_groups?.[0] ?? { specializations: [] }
  const specs: SpecPoints[] = (group.specializations ?? [])
    .map((s) => ({
      name: s.specialization?.name ?? '?',
      points: s.spent_points ?? (s.talents ?? []).reduce((a, t) => a + (t.talent_rank ?? 0), 0),
    }))
    .sort((a, b) => b.points - a.points)
  const gear: Gear[] = (j.equipment?.equipped_items ?? []).map((it) => {
    const ranged = RANGED_INV.has(it.inventory_type?.type ?? '')
    const ench = (slotType: string) => {
      const e = (it.enchantments ?? []).find((x) => (x.enchantment_slot?.type ?? 'PERMANENT') === slotType)
      if (!e) return null
      const display = e.display_string ?? ''
      return {
        id: e.enchantment_id ?? 0,
        display,
        sourceItem: e.source_item ? { id: e.source_item.id, name: e.source_item.name } : null,
        effect: parseDisplay(display, ranged),
      }
    }
    return {
      slot: it.slot?.type ?? '?',
      slotName: it.slot?.name ?? it.slot?.type ?? '?',
      id: it.item?.id ?? 0,
      name: it.name ?? `#${it.item?.id}`,
      quality: it.quality?.type ?? 'COMMON',
      inv: it.inventory_type?.type ?? '',
      sub: it.item_subclass?.name ?? '',
      itemClass: it.item_class?.name ?? '',
      stats: (it.stats ?? []).map((s) => s.display?.display_string ?? '').filter(Boolean),
      enchant: ench('PERMANENT'),
      temp: ench('TEMPORARY'),
    }
  })
  const professions = [...(j.professions?.primaries ?? []), ...(j.professions?.secondaries ?? [])].map((x) => {
    const tier = x.tiers?.[0]
    return {
      name: x.profession?.name ?? '?',
      skill: tier?.skill_points ?? x.skill_points ?? 0,
      max: tier?.max_skill_points ?? x.max_skill_points ?? 0,
    }
  })
  return {
    slug: j.slug,
    name: p.name,
    surname: p.surname ?? '',
    level: p.level ?? 1,
    classId: p.character_class?.id ?? 0,
    className: p.character_class?.name ?? '?',
    race: p.race?.name ?? '',
    faction: p.faction?.type === 'HORDE' ? 'H' : 'A',
    guild: p.guild?.name ?? null,
    specs,
    spec: specs.length && specs[0].points > 0 ? specs[0].name : null,
    stats: flatStats(j.statistics as Record<string, unknown> | null),
    statsBase: baseStats(j.statistics as Record<string, unknown> | null),
    gear,
    professions,
    avatarUrl: media(j, 'avatar') ?? media(j, 'inset'),
    renderUrl: media(j, 'main-raw') ?? media(j, 'main'),
    fetchedAt: j.fetchedAt,
    ...(j.extra?.dungeon?.bosses ? { bosses: j.extra.dungeon.bosses } : {}),
    ...(j.extra?.pets
      ? { pets: j.extra.pets.map(([name, level, creature, active]) => ({ name, level, creature, active })) }
      : {}),
    ...(j.extra?.active ? { activeQuests: j.extra.active } : {}),
    ...(j.extra?.guild?.members != null ? { guildSize: j.extra.guild.members } : {}),
    ...(j.extra?.records ? { records: j.extra.records } : {}),
    ...(p.race?.id ? { raceId: p.race.id } : {}),
    ...(j.extra?.done ? { completedQuests: j.extra.done } : {}),
    ...(j.extra?.rep ? { reps: j.extra.rep } : {}),
    ...(j.questInfo ? { questInfo: j.questInfo } : {}),
  }
}

const media = (j: CharacterJson, key: string) => j.media?.assets?.find((a) => a.key === key)?.value ?? null

/** "Mirelle Hartwood" / "mirelle-hartwood" → slug; null unless it is two words of letters (backend rule). */
export function characterSlug(input: string): string | null {
  const parts = input
    .trim()
    .toLowerCase()
    .split(/[\s-]+/)
    .filter(Boolean)
  return parts.length === 2 && parts.every((x) => /^\p{L}{1,24}$/u.test(x)) ? parts.join('-') : null
}

export const isRanged = (g: Gear) => RANGED_INV.has(g.inv)
