// Party quests: every quest a member has in progress, with each member's status (has it, completed, can pick it up,
// locked behind prerequisites, level too low …) and the quest chain around it. Quest details come from QuestieDB via
// each member's character file (backend questie.rs); completed ids from Blizzard's quest log.
import type { QuestActor, QuestInfo } from '../api/types'

export interface QuestMember {
  slug: string
  level: number
  raceId?: number
  classId?: number
  activeQuests?: [number, string][]
  completedQuests?: number[]
  questInfo?: { quests: Record<string, QuestInfo>; zones: Record<string, string>; factions?: Record<string, string> }
}

export type QuestState = 'active' | 'done' | 'available' | 'locked' | 'low' | 'na' | 'unknown'

export interface MemberStatus {
  state: QuestState
  /** prerequisite quest ids still to do (locked) */
  missing?: number[]
  /** why the quest is not for this member (na) */
  reason?: string
}

/** QuestieDB's negative `zoneOrSort` values: quest categories rather than zones. */
export const QUEST_SORT: Record<string, string> = {
  '-1': 'Epic',
  '-22': 'Seasonal',
  '-24': 'Herbalism',
  '-25': 'Battlegrounds',
  '-61': 'Warlock',
  '-81': 'Warrior',
  '-82': 'Shaman',
  '-101': 'Fishing',
  '-121': 'Blacksmithing',
  '-141': 'Paladin',
  '-161': 'Mage',
  '-162': 'Rogue',
  '-181': 'Alchemy',
  '-182': 'Leatherworking',
  '-201': 'Engineering',
  '-221': 'Treasure Map',
  '-261': 'Hunter',
  '-262': 'Priest',
  '-263': 'Druid',
  '-264': 'Tailoring',
  '-284': 'Special',
  '-304': 'Cooking',
  '-324': 'First Aid',
  '-344': 'Legendary',
  '-364': 'Darkmoon Faire',
  '-365': "Ahn'Qiraj War",
  '-366': 'Lunar Festival',
  '-367': 'Reputation',
  '-368': 'Invasion',
  '-369': 'Midsummer',
  '-370': 'Brewfest',
  '-371': 'Inscription',
  '-372': 'Death Knight',
  '-373': 'Heroic',
  '-374': 'Noblegarden',
  '-375': "Pilgrim's Bounty",
  '-376': 'Love is in the Air',
}

/** Quest details, zone and faction names from every member's file. */
export function mergeQuestInfo(members: QuestMember[]): {
  quests: Map<number, QuestInfo>
  zones: Map<number, string>
  factions: Map<number, string>
} {
  const quests = new Map<number, QuestInfo>()
  const zones = new Map<number, string>(Object.entries(QUEST_SORT).map(([k, v]) => [Number(k), v]))
  const factions = new Map<number, string>()
  for (const m of members) {
    for (const [id, q] of Object.entries(m.questInfo?.quests ?? {})) quests.set(Number(id), q)
    for (const [id, z] of Object.entries(m.questInfo?.zones ?? {})) zones.set(Number(id), z)
    for (const [id, f] of Object.entries(m.questInfo?.factions ?? {})) factions.set(Number(id), f)
  }
  return { quests, zones, factions }
}

const bit = (mask: number, id: number) => Math.floor(mask / 2 ** (id - 1)) % 2 === 1

/** One member's status for one quest. */
export function questStatus(id: number, m: QuestMember, info: Map<number, QuestInfo>): MemberStatus {
  if (m.activeQuests?.some((q) => q[0] === id)) return { state: 'active' }
  const done = m.completedQuests ? new Set(m.completedQuests) : null
  if (done?.has(id)) return { state: 'done' }
  const q = info.get(id)
  if (!q || !done) return { state: 'unknown' }
  if (q.races && m.raceId && !bit(q.races, m.raceId)) return { state: 'na', reason: 'not for this race' }
  if (q.classes && m.classId && !bit(q.classes, m.classId)) return { state: 'na', reason: 'not for this class' }
  const has = (x: number) => done.has(x) || !!m.activeQuests?.some((a) => a[0] === x)
  const took = q.excl?.find(has)
  if (took !== undefined) return { state: 'na', reason: `took ${info.get(took)?.n ?? `quest ${took}`} instead` }
  if (q.bcFor && has(q.bcFor)) return { state: 'na', reason: 'already past this breadcrumb' }
  const missing = [...(q.preAll ?? []).filter((x) => !done.has(x))]
  if (q.pre?.length && !q.pre.some((x) => done.has(x))) missing.push(...q.pre)
  if (missing.length) return { state: 'locked', missing }
  if (q.rl && m.level < q.rl) return { state: 'low' }
  return { state: 'available' }
}

/**
 * The chain around a quest, oldest first: every prerequisite (recursively, prerequisites before what they unlock),
 * the quest, then its follow-ups. Capped so a broken loop cannot run away.
 */
export function questChain(id: number, info: Map<number, QuestInfo>, max = 30): number[] {
  const back: number[] = []
  const seen = new Set<number>()
  const visit = (x: number, depth: number) => {
    if (seen.has(x) || depth > max) return
    seen.add(x)
    const q = info.get(x)
    for (const p of [...(q?.preAll ?? []), ...(q?.pre ?? [])]) visit(p, depth + 1)
    back.push(x)
  }
  visit(id, 0)
  const out = back
  let next = info.get(id)?.next
  while (next !== undefined && !seen.has(next) && out.length < max * 2) {
    seen.add(next)
    out.push(next)
    next = info.get(next)?.next
  }
  return out
}

/** The chain steps a locked member can pick up right now (where to start catching up). */
export function catchUp(id: number, m: QuestMember, info: Map<number, QuestInfo>): number[] {
  return questChain(id, info).filter((x) => x !== id && questStatus(x, m, info).state === 'available')
}

export interface PartyQuestRow {
  id: number
  name: string
  info?: QuestInfo
  /** status per member, in member order */
  status: MemberStatus[]
  holders: number
}

/** Every quest any member has in progress: held by most first, then by level and name. */
export function partyQuests(members: QuestMember[], info: Map<number, QuestInfo>): PartyQuestRow[] {
  const names = new Map<number, string>()
  for (const m of members) for (const [id, name] of m.activeQuests ?? []) names.set(id, name)
  return [...names]
    .map(([id, name]) => {
      const status = members.map((m) => questStatus(id, m, info))
      const q = info.get(id)
      return { id, name, ...(q ? { info: q } : {}), status, holders: status.filter((s) => s.state === 'active').length }
    })
    .sort((a, b) => b.holders - a.holders || (a.info?.ql ?? 99) - (b.info?.ql ?? 99) || a.name.localeCompare(b.name))
}

/** A member who could still join: can pick it up now, or after catching up on the chain. */
export const canJoin = (s: MemberStatus) => s.state === 'available' || s.state === 'locked' || s.state === 'low'

/** TomTom-style waypoint command for an actor's spawn ("/way Riverglades 79.45 52.71 Wharfmaster Whizzbuzz"). */
export function wayCommand(a: QuestActor, at: [number, number, number], zones: Map<number, string>): string {
  const zone = zones.get(at[0])
  return `/way ${zone ? `${zone} ` : ''}${at[1]} ${at[2]} ${a.name}`
}

/** Quest difficulty for a level, like the in-game quest log colours. */
export function difficulty(
  questLevel: number | undefined,
  level: number,
): 'red' | 'orange' | 'yellow' | 'green' | 'grey' {
  if (questLevel === undefined) return 'yellow'
  const d = questLevel - level
  if (d >= 5) return 'red'
  if (d >= 3) return 'orange'
  if (d >= -2) return 'yellow'
  // classic grey threshold: about level/10 + 5 below
  return -d <= Math.floor(level / 10) + 5 ? 'green' : 'grey'
}

/** Whether a member's level meets a quest's required level. */
export const reqTone = (rl: number | undefined, level: number): 'req-ok' | 'req-no' =>
  !rl || level >= rl ? 'req-ok' : 'req-no'

/** Lists show the required level only when it still blocks `level` (a met requirement is noise there). */
export const showReq = (rl: number | undefined, level: number): boolean => !!rl && level < rl

export interface QuestSummary {
  /** every member has it */
  together: number
  /** two or more members have it */
  shared: number
  /** someone could still pick it up (now, or once levelled) */
  joinable: number
  /** someone is locked behind prerequisites */
  catchUp: number
  /** one member has it and nobody else can join */
  solo: number
}

export function questSummary(rows: PartyQuestRow[], members: number): QuestSummary {
  const s: QuestSummary = { together: 0, shared: 0, joinable: 0, catchUp: 0, solo: 0 }
  for (const r of rows) {
    if (members > 1 && r.holders === members) s.together++
    if (r.holders >= 2) s.shared++
    if (r.status.some((x) => x.state === 'available' || x.state === 'low')) s.joinable++
    if (r.status.some((x) => x.state === 'locked')) s.catchUp++
    if (r.holders === 1 && !r.status.some(canJoin)) s.solo++
  }
  return s
}

export interface ZoneGroup {
  zone: number
  name: string
  rows: PartyQuestRow[]
  together: number
  joinable: number
  /** recommended levels: [lowest, highest] */
  levels: [number, number] | null
}

/** Quests grouped by zone; zones with the most quests to do together first ("where to go next"). */
export function zonePlan(rows: PartyQuestRow[], zones: Map<number, string>, members: number): ZoneGroup[] {
  const by = new Map<number, PartyQuestRow[]>()
  for (const r of rows) {
    const z = r.info?.z ?? 0
    by.set(z, [...(by.get(z) ?? []), r])
  }
  return [...by]
    .map(([zone, rs]) => {
      const lv = rs.map((r) => r.info?.ql).filter((x): x is number => typeof x === 'number')
      return {
        zone,
        name: zone ? (zones.get(zone) ?? `Zone ${zone}`) : 'Unknown zone',
        rows: rs,
        together: rs.filter((r) => members > 1 && r.holders === members).length,
        joinable: rs.filter((r) => r.status.some((x) => x.state === 'available')).length,
        levels: lv.length ? ([Math.min(...lv), Math.max(...lv)] as [number, number]) : null,
      }
    })
    .sort(
      (a, b) =>
        b.together - a.together ||
        b.rows.filter((r) => r.holders >= 2).length - a.rows.filter((r) => r.holders >= 2).length ||
        b.joinable - a.joinable ||
        b.rows.length - a.rows.length,
    )
}

export interface GiverPickup {
  /** the quest giver (null when QuestieDB has none) */
  actor: QuestActor | null
  /** quests to pick up here, with the member indices who can pick each one up now */
  quests: { row: PartyQuestRow; who: number[] }[]
  /** pick-ups in total (quests × members) */
  picks: number
}

export interface PickupZone {
  /** the givers' zone (0 = unknown) */
  zone: number
  name: string
  givers: GiverPickup[]
  picks: number
}

/**
 * Quests members can pick up right now that someone else already has, one card per quest giver (not per member), by
 * the giver's zone – a pick-up run before heading out together. Busiest zones and givers first.
 */
export function giverPickups(rows: PartyQuestRow[], zones: Map<number, string>, only = -1): PickupZone[] {
  const givers = new Map<string, GiverPickup>()
  for (const r of rows) {
    if (r.holders < 1) continue
    const who = r.status.flatMap((s, i) => (s.state === 'available' && (only < 0 || i === only) ? [i] : []))
    if (!who.length) continue
    const actor = r.info?.start?.[0] ?? null
    const key = actor ? `${actor.k}${actor.id}` : '?'
    const g = givers.get(key) ?? { actor, quests: [], picks: 0 }
    g.quests.push({ row: r, who })
    g.picks += who.length
    givers.set(key, g)
  }
  const by = new Map<number, GiverPickup[]>()
  for (const g of givers.values()) {
    const z = g.actor?.at[0]?.[0] ?? 0
    by.set(z, [...(by.get(z) ?? []), g])
  }
  return [...by]
    .map(([zone, gs]) => ({
      zone,
      name: zone ? (zones.get(zone) ?? `Zone ${zone}`) : 'Unknown location',
      givers: gs.sort((a, b) => b.picks - a.picks || b.quests.length - a.quests.length),
      picks: gs.reduce((n, g) => n + g.picks, 0),
    }))
    .sort((a, b) => (a.zone ? 0 : 1) - (b.zone ? 0 : 1) || b.picks - a.picks || a.name.localeCompare(b.name))
}

/** The level colours are judged against: the chosen member's, else the lowest in the party (the practical limit). */
export const perspectiveLevel = (members: QuestMember[], slug: string): number =>
  members.find((m) => m.slug === slug)?.level ?? Math.min(...members.map((m) => m.level), 99)

export interface Behind {
  /** quests another member has that this member could still take: pick up now, then locked, then level too low */
  rows: PartyQuestRow[]
  pickUp: number
  locked: number
  low: number
}

const BEHIND_ORDER: Partial<Record<QuestState, number>> = { available: 0, locked: 1, low: 2 }

/** What member `i` is behind on compared to the rest of the party (quests in progress for someone else). */
export function behindOn(rows: PartyQuestRow[], i: number): Behind {
  const mine = rows.filter((r) => r.holders >= 1 && canJoin(r.status[i]))
  const n = (s: QuestState) => mine.filter((r) => r.status[i].state === s).length
  return {
    rows: [...mine].sort(
      (a, b) =>
        (BEHIND_ORDER[a.status[i].state] ?? 9) - (BEHIND_ORDER[b.status[i].state] ?? 9) ||
        b.holders - a.holders ||
        (a.info?.ql ?? 99) - (b.info?.ql ?? 99),
    ),
    pickUp: n('available'),
    locked: n('locked'),
    low: n('low'),
  }
}
