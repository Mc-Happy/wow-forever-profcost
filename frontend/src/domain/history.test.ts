import { describe, expect, it } from 'vitest'
import {
  agoText,
  bossKills,
  byDay,
  dungeonKey,
  lastOnline,
  partyRaces,
  playedDays,
  totalXp,
  xpPace,
  charAt,
  etaDays,
  feed,
  gearAt,
  levelPace,
  levelSeries,
  newSince,
  nextMilestone,
  sessions,
  withSlot,
  type FeedItem,
  type HistLog,
} from './history'
import type { Character } from './character'

const D = 86400
const T0 = Date.UTC(2026, 11, 1, 12) / 1000
const gear = (id: number, name: string) => ({
  slot: { type: 'HEAD', name: 'Head' },
  item: { id },
  name,
  quality: { type: 'RARE', name: 'Rare' },
  inventory_type: { type: 'HEAD', name: 'Head' },
})

const log: HistLog = {
  v: 1,
  seen: T0 + 6 * D,
  entries: [
    { t: T0, lvl: 30, spec: [['Frost', 20]], gear: [gear(1, 'Cap')], prof: { Alchemy: [100, 150] } },
    {
      t: T0 + D,
      lvl: 31,
      spec: [['Frost', 21]],
      gear: [gear(1, 'Cap')],
      prof: { Alchemy: [100, 150] },
      ev: [{ k: 'level', from: 30, to: 31 }],
    },
    {
      t: T0 + 3 * D,
      lvl: 33,
      spec: [['Frost', 23]],
      gear: [gear(2, 'Helm')],
      prof: { Alchemy: [125, 150] },
      ev: [
        { k: 'level', from: 31, to: 33 },
        { k: 'gear', slot: 'HEAD', from: [1, 'Cap'], to: [2, 'Helm'] },
        { k: 'skill', prof: 'Alchemy', from: 100, to: 125 },
      ],
    },
  ],
}

describe('history', () => {
  it('feeds events newest first, keeping snapshot order', () => {
    const f = feed([{ slug: 'mirelle-hartwood', log }])
    expect(f.map((x) => x.ev.k)).toEqual(['level', 'gear', 'skill', 'level'])
    expect(f[1].at).toBe(2)
    expect(feed([{ slug: 'a', log }], T0 + 2 * D)).toHaveLength(3)
    expect(newSince([{ slug: 'a', log }], T0 + 2 * D).get('a')).toBe(3)
    expect(byDay(f)).toHaveLength(2)
  })

  it("groups a member's snapshot into one session", () => {
    const f = feed([{ slug: 'a', log }])
    const s = sessions(f)
    expect(s.map((x) => [x.t, x.at, x.items.length])).toEqual([
      [T0 + 3 * D, 2, 3],
      [T0 + D, 1, 1],
    ])
    expect(byDay(s)).toHaveLength(2)
    // two members recorded in the same run stay apart; pulse-only items keep at = -1 until an entry item joins
    const it = (slug: string, t: number, at: number): FeedItem => ({
      slug,
      t,
      at,
      ev: { k: 'quests', n: 1, names: [] },
    })
    const mixed = sessions([it('a', 9, -1), it('b', 9, 4), it('a', 9, 3), it('a', 5, -1)])
    expect(mixed.map((x) => [x.slug, x.t, x.at, x.items.length])).toEqual([
      ['a', 9, 3, 2],
      ['b', 9, 4, 1],
      ['a', 5, -1, 1],
    ])
  })

  it('swaps a single slot between two entries', () => {
    const chest = { ...gear(7, 'Vest'), slot: { type: 'CHEST', name: 'Chest' } }
    const prev = { t: 1, lvl: 30, spec: [], gear: [gear(1, 'Cap')], prof: {} }
    const next = { t: 2, lvl: 31, spec: [], gear: [gear(2, 'Helm'), chest], prof: {} }
    const one = withSlot(prev, next, 'CHEST')
    expect([one.lvl, one.gear.map((g) => g.item?.id)]).toEqual([31, [1, 7]])
    expect(withSlot(prev, next, 'HEAD').gear.map((g) => g.item?.id)).toEqual([2])
    expect(withSlot(prev, { ...next, gear: [] }, 'HEAD').gear).toEqual([])
  })

  it('rebuilds the gear and the character at an entry', () => {
    expect(gearAt(log.entries[2]).map((g) => [g.slot, g.id, g.name])).toEqual([['HEAD', 2, 'Helm']])
    const c = { level: 40, gear: [], name: 'Mirelle' } as unknown as Character
    const then = charAt(c, log.entries[0])
    expect([then.level, then.gear[0].id, then.name]).toEqual([30, 1, 'Mirelle'])
  })

  it('level series, pace and ETA', () => {
    expect(levelSeries(log)).toEqual([
      { t: T0, v: 30 },
      { t: T0 + D, v: 31 },
      { t: T0 + 3 * D, v: 33 },
      { t: T0 + 6 * D, v: 33 },
    ])
    const now = T0 + 6 * D
    // window covers all: 30 → 33 over 3 played days
    expect(levelPace(log, now)).toEqual({ perDay: 1, days: 3, gained: 3 })
    expect(etaDays(log, 40, now)).toBe(7)
    expect(etaDays(log, 30, now)).toBeNull()
    // nothing in the window
    expect(levelPace(log, now + 30 * D)).toBeNull()
    expect([nextMilestone(33), nextMilestone(45), nextMilestone(60)]).toEqual([40, 60, null])
  })

  it('pulse events: quests merge per day, achievements at their time', () => {
    const pl: HistLog = {
      ...log,
      pulse: [
        { t: T0 + 3600, lvl: 30, ev: [{ k: 'quests', n: 2, names: ['A', 'B'] }] },
        {
          t: T0 + 7200,
          lvl: 30,
          ev: [
            { k: 'quests', n: 1, names: ['C'] },
            { k: 'achievement', name: 'Explore Duskwood', at: T0 + 5000 },
          ],
        },
        { t: T0 + 2 * D, lvl: 31, ev: [{ k: 'return', days: 4 }] },
      ],
    }
    const f = feed([{ slug: 'a', log: pl }]).filter((x) => x.at === -1)
    expect(f.map((x) => [x.ev.k, x.t])).toEqual([
      ['return', T0 + 2 * D],
      ['quests', T0 + 7200],
      ['achievement', T0 + 5000],
    ])
    expect(f[1].ev).toEqual({ k: 'quests', n: 3, names: ['A', 'B', 'C'] })
  })

  it('XP pace, played days and last online', () => {
    expect(totalXp(2, 100)).toBe(500)
    const now = T0 + 3 * D
    const pl: HistLog = {
      ...log,
      entries: [{ ...log.entries[0], lvl: 30 }],
      pulse: [
        { t: T0, lvl: 30, xp: 0, login: T0 - 100 },
        { t: T0 + 3600, lvl: 30, xp: 20000, login: T0 - 100 },
        { t: T0 + D, lvl: 30, xp: 40000, login: T0 + D - 50 },
      ],
    }
    // 40k XP over 2 days with XP movement
    expect(xpPace(pl, now)).toEqual({ perDay: 20000, days: 2 })
    expect(playedDays(pl, now)).toBe(2)
    expect(lastOnline(pl)).toBe(T0 + D - 50)
    // 30 → 31 needs 47,400: 7,400 left at 20k/day = 1 day
    expect(etaDays(pl, 31, now)).toBe(1)
    expect([agoText(now - 60, now), agoText(now - 5 * 3600, now), agoText(now - 3 * D, now)]).toEqual([
      'within the hour',
      '5 h ago',
      '3 d ago',
    ])
  })

  it('party races: taking the lead and passing members', () => {
    const mk = (lvls: [number, number][]): HistLog => ({
      v: 1,
      seen: T0 + 9 * D,
      entries: lvls.map(([t, lvl], i) => ({
        t: T0 + t * D,
        lvl,
        spec: [],
        gear: [],
        prof: {},
        ev: i ? [{ k: 'level' as const, from: lvls[i - 1][1], to: lvl }] : [],
      })),
    })
    const logs = [
      {
        slug: 'a',
        log: mk([
          [0, 40],
          [2, 41],
          [4, 42],
        ]),
      },
      {
        slug: 'b',
        log: mk([
          [0, 41],
          [3, 42],
        ]),
      },
      {
        slug: 'c',
        log: mk([
          [0, 38],
          [5, 40],
        ]),
      },
    ]
    const r = partyRaces(logs, (s) => s.toUpperCase())
    // a ties b at 41 (no lead), b leads at 42, a reaching 42 ties again; c 38 -> 40 passes nobody (a is 42)
    expect(r.get(`a|${T0 + 2 * D}`)).toBeUndefined()
    expect(r.get(`b|${T0 + 3 * D}`)).toEqual({ lead: true, passed: [] })
    expect(r.get(`a|${T0 + 4 * D}`)).toBeUndefined()
    const r2 = partyRaces(
      [
        {
          slug: 'a',
          log: mk([
            [0, 40],
            [2, 43],
          ]),
        },
        { slug: 'b', log: mk([[0, 41]]) },
      ],
      (s) => s.toUpperCase(),
    )
    expect(r2.get(`a|${T0 + 2 * D}`)).toEqual({ lead: true, passed: ['B'] })
  })

  it('dungeon events merge per day; first kills stand alone', () => {
    const pl: HistLog = {
      ...log,
      pulse: [
        {
          t: T0 + 3600,
          lvl: 30,
          ev: [
            { k: 'dungeons', n: 1 },
            { k: 'boss', name: 'Edwin VanCleef', dungeon: 'Deadmines', count: 1, first: true },
          ],
        },
        {
          t: T0 + 7200,
          lvl: 30,
          ev: [
            { k: 'dungeons', n: 1 },
            { k: 'boss', name: 'Edwin VanCleef', dungeon: 'Deadmines', count: 2, first: false },
            { k: 'dungeon_deaths', n: 2 },
          ],
        },
        {
          t: T0 + 9000,
          lvl: 30,
          ev: [
            { k: 'boss', name: 'Edwin VanCleef', dungeon: 'Deadmines', count: 3, first: false },
            { k: 'dungeon_deaths', n: 1 },
          ],
        },
      ],
    }
    const f = feed([{ slug: 'a', log: pl }]).filter((x) => x.at === -1)
    expect(f.map((x) => x.ev)).toEqual([
      { k: 'boss', name: 'Edwin VanCleef', dungeon: 'Deadmines', count: 3, first: false },
      { k: 'dungeon_deaths', n: 3 },
      { k: 'dungeons', n: 2 },
      { k: 'boss', name: 'Edwin VanCleef', dungeon: 'Deadmines', count: 1, first: true },
    ])
  })

  it('boss kills per dungeon, names matched loosely', () => {
    expect(dungeonKey('The Deadmines')).toBe(dungeonKey('Deadmines'))
    expect(dungeonKey("Zul'Farrak")).toBe('zul farrak')
    const k = bossKills([
      {
        slug: 'a',
        bosses: [
          ['Edwin VanCleef', 'Deadmines', 2],
          ['Bazil Thredd', 'Stormwind Stockade', 0],
        ],
      },
      { slug: 'b', bosses: [['Edwin VanCleef', 'Deadmines', 1]] },
      { slug: 'c' },
    ])
    expect([...k.keys()]).toEqual(['deadmines'])
    expect(k.get('deadmines')?.get('a')).toEqual([{ boss: 'Edwin VanCleef', kills: 2 }])
    expect(k.get('deadmines')?.size).toBe(2)
  })
})
