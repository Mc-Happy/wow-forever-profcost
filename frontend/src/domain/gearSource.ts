// Where a GearQuest item comes from, in the Gear tab's filter terms (quest vs dungeon quest, vendor by currency …),
// and what keeps the character from getting it (honor, reputation, raid, BoP craft without the profession, quest
// already done). Inputs are the addon's item facts plus the character's reputations, professions and quest log.
import { dungeonOfQuest, instanced, RAIDS } from './dungeons'
import type { GqData, GqFact } from './gearquest'

export type SourceKind =
  | 'quest'
  | 'dungeonQuest'
  | 'dungeonDrop'
  | 'raid'
  | 'vendorGold'
  | 'vendorHonor'
  | 'vendorFavor'
  | 'vendorRep'
  | 'crafted'
  | 'worldDrop'
  | 'rare'
  | 'other'

export const SOURCE_KINDS: SourceKind[] = [
  'quest',
  'dungeonQuest',
  'dungeonDrop',
  'raid',
  'vendorGold',
  'vendorHonor',
  'vendorFavor',
  'vendorRep',
  'crafted',
  'worldDrop',
  'rare',
  'other',
]

export const KIND_LABEL: Record<SourceKind, string> = {
  quest: 'Quest',
  dungeonQuest: 'Dungeon quest',
  dungeonDrop: 'Dungeon drop',
  raid: 'Raid',
  vendorGold: 'Vendor · gold',
  vendorHonor: 'Vendor · honor',
  vendorFavor: 'Vendor · favor',
  vendorRep: 'Vendor · rep',
  crafted: 'Crafted',
  worldDrop: 'World drop',
  rare: 'Rare / elite mob',
  other: 'Other',
}

const RAID_NAMES = [...RAIDS]
const HONOR = /Honor Points|Marks? of Honor/i

/** Forever's Merchant Favor camps (Durotar Supply and Logistics / Azeroth Commerce Authority) sell recipes for favor. */
const FAVOR = /Merchant Favor|Supply and Logistics|Commerce Authority/i

export const isFavor = (f: GqFact) => f.sourceType === 'vendor' && FAVOR.test(f.instructions)

export const isHonor = (f: GqFact) => !!f.pvpRank || (f.sourceType === 'vendor' && HONOR.test(f.instructions))

/**
 * The filter group of an item (null fact: `other`). `dungeons`: instance names (boss drop zones) – a quest reward
 * filed in one counts as a dungeon quest even when the addon's instance-reward list misses it.
 */
export function sourceKind(f: GqFact | null, id: number, d: GqData, dungeons?: Set<string>): SourceKind {
  if (!f) return 'other'
  const inInstance = f.sourceType === 'quest_reward' && !f.zoneOpen && !!f.zone && !!dungeons?.has(f.zone)
  if (d.instanceRewards.has(id) || inInstance)
    return (f.zone && RAIDS.has(f.zone)) || dungeonOfQuest(f, RAID_NAMES) ? 'raid' : 'dungeonQuest'
  if (instanced(f)) return RAIDS.has(f.zone!) ? 'raid' : 'dungeonDrop'
  switch (f.sourceType) {
    case 'quest_reward':
      return 'quest'
    case 'vendor':
      return isHonor(f) ? 'vendorHonor' : isFavor(f) ? 'vendorFavor' : f.reqRep ? 'vendorRep' : 'vendorGold'
    case 'profession':
      return 'crafted'
    case 'world_drop':
      return 'worldDrop'
    case 'rare_npc':
    case 'boss_drop': // a boss outside an instance
      return 'rare'
    default:
      return 'other'
  }
}

// ---------------------------------------------------------------- what keeps the character from it

export type Blocker = 'honor' | 'rep' | 'raid' | 'bop' | 'done'

export const BLOCKERS: Blocker[] = ['honor', 'rep', 'raid', 'bop', 'done']

export const BLOCKER_LABEL: Record<Blocker, string> = {
  honor: 'Honor / PvP vendor',
  rep: 'Rep not reached',
  raid: 'Raid drops',
  bop: 'BoP craft you can’t make',
  done: 'Quest already done',
}

export const BLOCKER_TIP: Record<Blocker, string> = {
  honor: 'Bought with Honor Points and Marks of Honor (battlegrounds), or needs a PvP rank',
  rep: 'The vendor needs a reputation standing this character doesn’t have yet',
  raid: 'Drops in (or is a quest reward of) a 20 / 40-player raid',
  bop: 'Crafted (or made from a Merchant Favor recipe), binds on pickup, and needs a profession this character doesn’t have',
  done: 'A reward of a quest this character has already turned in',
}

export const STANDINGS = ['Hated', 'Hostile', 'Unfriendly', 'Neutral', 'Friendly', 'Honored', 'Revered', 'Exalted']
const NEUTRAL = 3

export interface Reach {
  /** reputation tier by faction name (Blizzard tiers: Hated 0 … Exalted 7) */
  reps: Map<string, number>
  /** primary / secondary profession names */
  professions: Set<string>
  /** completed quest ids */
  done: Set<number>
  /** true / false when the item's binding is known (Wowhead), undefined while unknown */
  bop: (id: number) => boolean | undefined
  /** QuestieDB ids of a quest name for the character's faction (null: not known) */
  questIds: (name: string) => number[] | null
}

export function reachOf(
  char: { reps?: [string, number, string][]; professions: { name: string }[]; completedQuests?: number[] },
  bop: Reach['bop'],
  questIds: Reach['questIds'],
): Reach {
  return {
    reps: new Map((char.reps ?? []).map(([f, t]) => [f, t])),
    professions: new Set(char.professions.map((p) => p.name)),
    done: new Set(char.completedQuests ?? []),
    bop,
    questIds,
  }
}

export interface BlockerHit {
  kind: Blocker
  /** short reason for the item's line, e.g. "needs Honored · The Defilers (you: Neutral)" */
  why: string
}

/** Everything that keeps the character from the item (empty: reachable). */
export function blockersOf(f: GqFact | null, id: number, kind: SourceKind, r: Reach): BlockerHit[] {
  if (!f) return []
  const out: BlockerHit[] = []
  if (kind === 'vendorHonor') out.push({ kind: 'honor', why: f.pvpRank ? `PvP rank: ${f.pvpRank}` : 'costs honor' })
  if (f.reqRep) {
    const [faction, standing] = f.reqRep
    const need = STANDINGS.indexOf(standing)
    const have = r.reps.get(faction) ?? NEUTRAL
    if (need >= 0 && have < need)
      out.push({ kind: 'rep', why: `needs ${standing} · ${faction} (you: ${STANDINGS[have] ?? 'Neutral'})` })
  }
  if (kind === 'raid') out.push({ kind: 'raid', why: 'raid' })
  // favor vendors sell the recipe: the item is crafted too
  if (
    (kind === 'crafted' || kind === 'vendorFavor') &&
    f.profession &&
    !r.professions.has(f.profession) &&
    r.bop(id) === true
  )
    out.push({ kind: 'bop', why: `BoP · needs ${f.profession}` })
  if (f.questName && (kind === 'quest' || kind === 'dungeonQuest' || kind === 'raid')) {
    const ids = r.questIds(f.questName)
    if (ids?.length && ids.every((q) => r.done.has(q))) out.push({ kind: 'done', why: 'quest already done' })
  }
  return out
}

// ---------------------------------------------------------------- the filter

export interface GearFilter {
  /** source kinds switched off */
  off: SourceKind[]
  /** blockers that hide an item */
  hide: Blocker[]
}

export const DEFAULT_FILTER: GearFilter = { off: [], hide: [...BLOCKERS] }

/** A stored filter, tolerant of junk / older shapes. */
export function readFilter(raw: string | null | undefined): GearFilter {
  try {
    const v = JSON.parse(raw ?? '') as Partial<GearFilter>
    return {
      off: (Array.isArray(v.off) ? v.off : []).filter((k): k is SourceKind => SOURCE_KINDS.includes(k)),
      hide: Array.isArray(v.hide) ? v.hide.filter((k): k is Blocker => BLOCKERS.includes(k)) : [...BLOCKERS],
    }
  } catch {
    return { off: [], hide: [...BLOCKERS] }
  }
}

export const isDefaultFilter = (g: GearFilter) => !g.off.length && BLOCKERS.every((b) => g.hide.includes(b))
