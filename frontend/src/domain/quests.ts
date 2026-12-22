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
  questInfo?: { quests: Record<string, QuestInfo>; zones: Record<string, string> }
}

export type QuestState = 'active' | 'done' | 'available' | 'locked' | 'low' | 'na' | 'unknown'

export interface MemberStatus {
  state: QuestState
  /** prerequisite quest ids still to do (locked) */
  missing?: number[]
  /** why the quest is not for this member (na) */
  reason?: string
}

/** Quest details and zone names from every member's file. */
export function mergeQuestInfo(members: QuestMember[]): {
  quests: Map<number, QuestInfo>
  zones: Map<number, string>
} {
  const quests = new Map<number, QuestInfo>()
  const zones = new Map<number, string>()
  for (const m of members) {
    for (const [id, q] of Object.entries(m.questInfo?.quests ?? {})) quests.set(Number(id), q)
    for (const [id, z] of Object.entries(m.questInfo?.zones ?? {})) zones.set(Number(id), z)
  }
  return { quests, zones }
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
