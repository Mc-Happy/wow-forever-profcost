import { describe, expect, it } from 'vitest'
import type { QuestInfo } from '../api/types'
import {
  behindOn,
  catchUp,
  difficulty,
  mergeQuestInfo,
  partyQuests,
  perspectiveLevel,
  giverPickups,
  questChain,
  questStatus,
  questSummary,
  reqTone,
  showReq,
  wayCommand,
  zonePlan,
  type QuestMember,
} from './quests'

// 1 -> 2 -> 3 (chain), 4 needs 2 and 5 (all of), 6 is exclusive with 7, 8 is Alliance-only (races bit 1 = Human)
const quests: Record<string, QuestInfo> = {
  '1': { n: 'One', rl: 10, ql: 12, next: 2 },
  '2': { n: 'Two', rl: 10, ql: 13, pre: [1], next: 3 },
  '3': { n: 'Three', rl: 30, ql: 33, pre: [2] },
  '4': { n: 'Four', preAll: [2, 5] },
  '5': { n: 'Five', rl: 5 },
  '6': { n: 'Six', excl: [7] },
  '7': { n: 'Seven' },
  '8': { n: 'Eight', races: 1 },
}
const a: QuestMember = {
  slug: 'a',
  level: 20,
  raceId: 1,
  activeQuests: [
    [3, 'Three'],
    [2, 'Two'],
  ],
  completedQuests: [1],
  questInfo: { quests, zones: { '40': 'Westfall' }, factions: { '72': 'Stormwind' } },
}
const b: QuestMember = { slug: 'b', level: 20, raceId: 4, activeQuests: [[2, 'Two']], completedQuests: [7] }
const info = mergeQuestInfo([a, b])

describe('mergeQuestInfo', () => {
  it('merges faction names and names quest categories', () => {
    expect(info.factions.get(72)).toBe('Stormwind')
    expect(info.zones.get(-22)).toBe('Seasonal')
  })
})

describe('questStatus', () => {
  it('covers every state', () => {
    expect(questStatus(2, a, info.quests).state).toBe('active')
    expect(questStatus(1, a, info.quests).state).toBe('done')
    expect(questStatus(1, b, info.quests).state).toBe('available')
    expect(questStatus(3, b, info.quests)).toEqual({ state: 'locked', missing: [2] })
    expect(questStatus(4, a, info.quests)).toEqual({ state: 'locked', missing: [2, 5] })
    expect(questStatus(6, b, info.quests)).toMatchObject({ state: 'na', reason: 'took Seven instead' })
    expect(questStatus(8, b, info.quests)).toMatchObject({ state: 'na', reason: 'not for this race' })
    expect(questStatus(8, a, info.quests).state).toBe('available')
    expect(questStatus(5, { ...b, level: 3 }, info.quests).state).toBe('low')
    expect(questStatus(1, { slug: 'c', level: 20 }, info.quests).state).toBe('unknown')
  })
})

describe('chains', () => {
  it('lists prerequisites first, then follow-ups', () => {
    expect(questChain(2, info.quests)).toEqual([1, 2, 3])
    expect(questChain(4, info.quests)).toEqual([1, 2, 5, 4])
  })
  it('points a locked member at the first step they can take', () => {
    expect(catchUp(3, { ...b, activeQuests: [] }, info.quests)).toEqual([1])
  })
})

describe('partyQuests', () => {
  it('lists every quest in progress, most held first', () => {
    const rows = partyQuests([a, b], info.quests)
    expect(rows.map((r) => [r.id, r.holders])).toEqual([
      [2, 2],
      [3, 1],
    ])
    expect(rows[1].status.map((s) => s.state)).toEqual(['active', 'locked'])
  })
})

describe('helpers', () => {
  it('builds waypoint commands and difficulty colours', () => {
    const giver = { k: 'npc' as const, id: 1, name: 'Gryan', at: [[40, 56.33, 47.52]] as [number, number, number][] }
    expect(wayCommand(giver, giver.at[0], info.zones)).toBe('/way Westfall 56.33 47.52 Gryan')
    expect(wayCommand(giver, [99, 1, 2], info.zones)).toBe('/way 1 2 Gryan')
    expect([
      difficulty(46, 40),
      difficulty(43, 40),
      difficulty(41, 40),
      difficulty(35, 40),
      difficulty(20, 40),
    ]).toEqual(['red', 'orange', 'yellow', 'green', 'grey'])
  })
})

describe('co-op helpers', () => {
  const c: QuestMember = { slug: 'c', level: 12, activeQuests: [[2, 'Two']], completedQuests: [1] }
  const rows = partyQuests([a, b, c], info.quests)
  it('summarises the party quests', () => {
    // quest 2: everyone; quest 3: a only, b and c locked behind 2
    expect(questSummary(rows, 3)).toEqual({ together: 1, shared: 1, joinable: 0, catchUp: 1, solo: 0 })
  })
  it('groups by zone, most to do together first', () => {
    const z = zonePlan(rows, info.zones, 3)
    expect(z.map((g) => [g.name, g.rows.length, g.together, g.levels])).toEqual([['Unknown zone', 2, 1, [13, 33]]])
  })
  it('lists pick-ups by quest giver, with who should pick each one up', () => {
    const giver = { k: 'npc' as const, id: 7, name: 'Gryan', at: [[40, 1, 2]] as [number, number, number][] }
    const withGiver = new Map(info.quests).set(5, { n: 'Five', start: [giver] })
    const d: QuestMember = { slug: 'd', level: 20, activeQuests: [[5, 'Five']], completedQuests: [] }
    const e: QuestMember = { slug: 'e', level: 20, activeQuests: [], completedQuests: [] }
    const rows = partyQuests([a, d, e], withGiver)
    const p = giverPickups(rows, info.zones)
    expect(p.map((z) => [z.name, z.picks])).toEqual([['Westfall', 2]])
    expect(p[0].givers[0].quests.map((q) => [q.row.id, q.who])).toEqual([[5, [0, 2]]])
    expect(giverPickups(rows, info.zones, 2)[0].givers[0].quests[0].who).toEqual([2])
    expect(giverPickups(rows, info.zones, 1)).toEqual([])
  })
  it('lists what a member is behind on, pick-ups first', () => {
    // b has quest 2 (shared), is locked on 3 (a has it); c is level 12 and has 2
    const bb = behindOn(rows, 1)
    expect([bb.rows.map((r) => r.id), bb.pickUp, bb.locked, bb.low]).toEqual([[3], 0, 1, 0])
    expect(behindOn(rows, 0).rows).toEqual([])
  })
  it('colours required levels and picks the perspective level', () => {
    expect([reqTone(38, 40), reqTone(38, 36), reqTone(undefined, 1)]).toEqual(['req-ok', 'req-no', 'req-ok'])
    expect([showReq(38, 40), showReq(38, 36), showReq(undefined, 1)]).toEqual([false, true, false])
    expect([perspectiveLevel([a, c], ''), perspectiveLevel([a, c], 'a')]).toEqual([12, 20])
  })
})
