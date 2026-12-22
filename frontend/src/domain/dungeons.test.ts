import { describe, expect, it } from 'vitest'
import {
  dungeonCatalogue,
  dungeonOfQuest,
  lootCheck,
  memberDrops,
  QUEST_BUCKET,
  rankDungeons,
  statChips,
} from './dungeons'
import { readInstanceRewards, type GqData, type GqFact, type Upgrade } from './gearquest'

const fact = (o: Partial<GqFact>): GqFact => ({
  name: 'Item',
  quality: 3,
  ilvl: 30,
  reqLevel: 30,
  sourceType: 'boss_drop',
  instructions: 'Drops from a boss.',
  ...o,
})
const facts = new Map<number, GqFact>([
  [1, fact({ name: 'Crypt Helm', zone: 'Dark Crypt', npc: 'Bone Lord', reqLevel: 30 })],
  [2, fact({ name: 'Crypt Ring', zone: 'Dark Crypt', npc: 'Bone Lord', reqLevel: 32 })],
  [3, fact({ name: 'Keep Boots', zone: 'Old Keep', npc: 'Warden', reqLevel: 34 })],
  [4, fact({ name: 'Open Gloves', zone: 'Plains', zoneOpen: true, reqLevel: 30 })],
  [5, fact({ name: 'Wide Axe', zone: 'Plains', instructions: 'World drop around level 30-40.' })],
  [6, fact({ name: 'Quest Cloak', sourceType: 'quest_reward', zone: 'Town', questName: 'Into the Dark Crypt' })],
  [7, fact({ name: 'Mystery Belt', sourceType: 'quest_reward', zone: 'Town', questName: 'A favour' })],
  [8, fact({ name: 'Raid Crown', zone: 'Molten Core', npc: 'Firelord', reqLevel: 60 })],
  [9, fact({ name: 'Crypt Robe', zone: 'Dark Crypt', sourceType: 'raid_trash', reqLevel: 31 })],
])
const d = { facts, instanceRewards: new Set([6, 7]), itemStats: new Map() } as unknown as GqData

const up = (id: number, slot: string, delta: number, gain: number | null): Upgrade =>
  ({
    pick: { id, slot, minLevel: 30 },
    fact: facts.get(id) ?? null,
    delta,
    index: 0,
    life: { from: 30, to: 40, levels: 10, top: null },
    gs: gain == null ? null : { gain },
  }) as unknown as Upgrade

describe('dungeons', () => {
  const cat = dungeonCatalogue([d])

  it('catalogues instanced boss drops with a level band and raid flag', () => {
    expect([...cat.keys()].sort()).toEqual(['Dark Crypt', 'Molten Core', 'Old Keep'])
    expect(cat.get('Dark Crypt')).toMatchObject({ lo: 30, hi: 32, raid: false })
    expect(cat.get('Molten Core')?.raid).toBe(true)
  })

  it('finds a quest reward dungeon by name', () => {
    expect(dungeonOfQuest(facts.get(6)!, [...cat.keys()])).toBe('Dark Crypt')
    expect(dungeonOfQuest(facts.get(7)!, [...cat.keys()])).toBeNull()
  })

  it('keeps upgrades from dungeons within reach, best entry per item', () => {
    const slots = [
      { rows: [up(1, 'Head', 5, 2), up(4, 'Hands', 9, 3), up(5, 'MainHand', 9, 3)] },
      { rows: [up(2, 'Finger', 3, 1), up(2, 'Finger', 3, 1.5), up(3, 'Feet', 4, 2.5), up(9, 'Chest', 0, 0)] },
      { rows: [up(6, 'Back', 2, 0.5), up(7, 'Waist', 2, null)] },
    ]
    const drops = memberDrops('mirelle-hartwood', 31, d, slots, cat, 2)
    const by = new Map(drops.map((x) => [x.up.pick.id, x]))
    expect([...by.keys()].sort()).toEqual([1, 2, 6, 7]) // 3 needs 34 > 31+2; 4/5 open world; 9 no gain
    expect(by.get(2)).toMatchObject({ gs: 1.5, soon: true, boss: 'Bone Lord', dungeon: 'Dark Crypt' })
    expect(by.get(6)).toMatchObject({ dungeon: 'Dark Crypt', quest: true, boss: 'Quest: Into the Dark Crypt' })
    expect(by.get(7)).toMatchObject({ dungeon: QUEST_BUCKET, gs: 0 })
    expect(memberDrops('x', 31, d, slots, cat, 3).some((x) => x.up.pick.id === 3)).toBe(true)
  })

  it('ranks dungeons by summed best-per-slot gain and flags fit', () => {
    const a = memberDrops('a', 31, d, [{ rows: [up(1, 'Head', 5, 2), up(2, 'Finger', 3, 1)] }], cat, 2)
    const b = memberDrops(
      'b',
      26,
      d,
      [{ rows: [up(1, 'Head', 5, 4), up(8, 'Head', 9, 9), up(3, 'Feet', 1, 0.5)] }],
      cat,
      40,
    )
    const members = [
      { slug: 'a', level: 31 },
      { slug: 'b', level: 26 },
    ]
    const r = rankDungeons(members, [...a, ...b], cat, { raids: false })
    expect(r.map((x) => x.name)).toEqual(['Dark Crypt', 'Old Keep'])
    expect(r[0]).toMatchObject({ gs: 7, slots: 3, fit: 'some' })
    expect(r[0].members.map((m) => [m.slug, m.gs, m.slots])).toEqual([
      ['a', 3, 2],
      ['b', 4, 1],
    ])
    expect(r[0].bosses[0].boss).toBe('Bone Lord')
    expect(rankDungeons(members, [...a, ...b], cat, { raids: true })[0].name).toBe('Molten Core')
    expect(lootCheck([...a, ...b], 'crypt h').map((x) => [x.slug, x.gs])).toEqual([
      ['b', 4],
      ['a', 2],
    ])
    expect(lootCheck(a, 'cr')).toEqual([])
  })

  it('notes what a drop replaces (empty pair slot = nothing)', () => {
    const worn = (name: string, score: number) => ({ gear: { name }, score: { score } })
    const slots = [
      { rows: [up(1, 'Head', 5, 2)], worn: [worn('Old Cap', 3)] },
      { rows: [up(2, 'Finger', 3, 1)], worn: [worn('Band', 2)] },
    ]
    const by = new Map(memberDrops('a', 31, d, slots, cat, 2).map((x) => [x.up.pick.id, x.replaces]))
    expect([by.get(1), by.get(2)]).toEqual(['Old Cap', null])
  })

  it('stat chips: DPS first, percent stats before flat ones, capped', () => {
    expect(
      statChips({
        stats: { agi: 12, sta: 8, crit: 1, armor: 300, int: 2 },
        dps: 33.24,
        spd: 1.7,
        ilvl: 50,
        kind: null,
      }),
    ).toEqual(['33.2 DPS (1.7)', '+1 Crit %', '+12 Agi', '+8 Sta'])
    expect(statChips(undefined)).toEqual([])
  })

  it('reads the dungeon quest reward ids', () => {
    const src = 'GQ.Data.instanceReward = {}\nfill(GQ.Data.instanceReward, {\n    918, 1264,\n    1317,\n})\n'
    expect([...readInstanceRewards(src)]).toEqual([918, 1264, 1317])
    expect(readInstanceRewards(undefined).size).toBe(0)
  })
})
