import { describe, expect, it } from 'vitest'
import {
  byDay,
  charAt,
  etaDays,
  feed,
  gearAt,
  levelPace,
  levelSeries,
  newSince,
  nextMilestone,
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
})
