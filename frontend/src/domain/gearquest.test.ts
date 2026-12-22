// GearQuest scoring on synthetic tables shaped like the addon's generated files (made-up ids, names and numbers).
import { describe, expect, it } from 'vitest'
import type { Character, Gear } from './character'
import {
  ahUpgrades,
  staying,
  armoryStats,
  band,
  bestLoadout,
  gearScore,
  gearScoreWord,
  GqFormatError,
  gqIndex,
  gqSpecFor,
  gsGainer,
  itemScore,
  readGqData,
  slotUpgrades,
  scoredSpan,
  span,
  statScore,
  tooltipItemStats,
  wornScore,
  type Ctx,
  type GqFiles,
} from './gearquest'

const CLASS_FILE = `local GQ = _G.Something
GQ.Data = GQ.Data or {}
-- made-up rows: {itemId, slot, minLevel, maxLevel, rank, spec, faction, score}
GQ.Data.hunterItemFacts = {
    [1001]={name="Test Vest",quality=2,ilvl=30,reqLevel=25,sourceType="vendor",instructions="Bought somewhere.",zone="Zone A",npc="Vendor A"},
    [1002]={name="Test Robe",quality=1,ilvl=28,reqLevel=23,sourceType="quest_reward",instructions="From a quest.",questName="Quest A"},
    [1003]={name="Test Mail",quality=3,ilvl=34,reqLevel=40,sourceType="boss_drop",instructions="Drops from a boss."},
    [2001]={name="Ring A",quality=2,ilvl=30,reqLevel=25,sourceType="world_drop",instructions="World drop."},
    [2002]={name="Ring B",quality=2,ilvl=30,reqLevel=25,sourceType="world_drop",instructions="World drop."},
    [5001]={name="Hood of Frost",quality=2,ilvl=30,reqLevel=25,sourceType="world_drop",instructions="World drop."},
    [2003]={name="Ring C",quality=2,ilvl=30,reqLevel=25,sourceType="world_drop",instructions="World drop."},
    [3001]={name="Big Axe",quality=3,ilvl=30,reqLevel=25,sourceType="boss_drop",instructions="Drops."},
    [3002]={name="Small Sword",quality=2,ilvl=30,reqLevel=25,sourceType="vendor",instructions="Bought."},
    [3003]={name="Small Dagger",quality=2,ilvl=30,reqLevel=25,sourceType="vendor",instructions="Bought."},
    [4001]={name="Old Pants",quality=1,ilvl=30,reqLevel=30,sourceType="vendor",instructions="Bought."},
    [4002]={name="Purple Pants",quality=4,ilvl=42,reqLevel=37,sourceType="boss_drop",instructions="Drops."},
    [4003]={name="Short Pants",quality=2,ilvl=35,reqLevel=30,sourceType="world_drop",instructions="Drops."},
    [4004]={name="Far Pants",quality=3,ilvl=50,reqLevel=45,sourceType="world_drop",instructions="Drops."},
}

GQ.Data.hunterPicks = {
    {1003,"Chest",30,40,1,"marksmanship","Alliance",20},
    {1001,"Chest",30,40,2,"marksmanship","Alliance",14.5},
    {1002,"Chest",30,40,3,"marksmanship","Alliance",4.5},
    {1001,"Chest",30,40,1,"marksmanship","Horde",14.5},
    {2001,"Finger",30,40,1,"marksmanship","Alliance",12},
    {2002,"Finger",30,40,2,"marksmanship","Alliance",10},
    {2003,"Finger",30,40,3,"marksmanship","Alliance",2,suffix="of Testing",suffixChance=5,suffixRange="+1-2 Agility"},
    {3001,"MainHand",30,40,1,"marksmanship","Alliance",24,hand="two",route="twohand"},
    {3002,"MainHand",30,40,2,"marksmanship","Alliance",6,hand="main",route="twohand"},
    {3002,"SecondaryHand",30,40,1,"marksmanship","Alliance",8,hand="one",route="twohand"},
    {3003,"SecondaryHand",30,40,2,"marksmanship","Alliance",7,hand="one",route="twohand"},
    {1001,"Chest",41,50,1,"marksmanship","Alliance",14.5},
    {5001,"Head",20,29,1,"marksmanship","Alliance",17.17,suffix="of Frozen Wrath",suffixChance=5,suffixRange="+18-20 spFrost"},
    {5002,"Head",20,29,2,"marksmanship","Alliance",10},
    {5003,"Head",20,29,3,"marksmanship","Alliance",2},
    {5004,"Head",20,29,4,"marksmanship","Alliance",2.1},
    {4003,"Legs",35,36,1,"marksmanship","Alliance",12},
    {4001,"Legs",35,36,2,"marksmanship","Alliance",5},
    {4002,"Legs",37,46,1,"marksmanship","Alliance",15},
    {4003,"Legs",37,38,2,"marksmanship","Alliance",12},
    {4001,"Legs",37,40,3,"marksmanship","Alliance",5},
    {4004,"Legs",47,50,1,"marksmanship","Alliance",16},
    {4002,"Legs",47,50,2,"marksmanship","Alliance",15},
}
`
const ITEM_STATS = `local _, GQ = ...
GQ.Data = GQ.Data or {}
GQ.Data.itemStats = {
    [1001]={agi=14,armor=100,kind="Leather",ilvl=30},
    [1004]={agi=5,armor=50,kind="Leather",ilvl=30},
    [2001]={agi=5,ap=15,sta=5,ilvl=30},
    [3002]={dps=10,spd=2,ilvl=30},
    [2004]={ilvl=30},
    [5001]={armor=40,kind="Cloth",ilvl=30},
    [5003]={armor=400,kind="Cloth",ilvl=30},
}
GQ.Data.itemRolls = {
    [1004]={{n="of the Falcon",c=10,r="+5 Agility, +5 Intellect",agi=5,int=5}},
}
`
const SCORING = `local _, GQ = ...
GQ.ScoringWeights = {
    HUNTER = {
        marksmanship = {
            label = "Marksmanship",
            dpsWeight = 0.05,
            dpsWeightRanged = 14,
            weights = { spFrost = 1, agi = 1, ap = 0.38, sta = 0.1, armor = 0.005, hit = 11.75, crit = 11.9, int = 0.4, resist = 0.02 },
        },
        levelling_1_9 = { label = "Levels 1-9", dpsWeight = 6, weights = { agi = 1 } },
    },
}
`
const STAT_WEIGHTS = `local _, GQ = ...
GQ.StatWeightsArmorClass = GQ.StatWeightsArmorClass or {}
GQ.StatWeightsArmorClass.HUNTER = {
    default = { Mail = 1, Leather = 0.95, Cloth = 0.85 },
}
`
const files = (over: Record<string, string> = {}): GqFiles =>
  new Map(
    Object.entries({
      'Data.Hunter.generated.lua': CLASS_FILE,
      'Data.ItemStats.generated.lua': ITEM_STATS,
      'ScoringWeights.generated.lua': SCORING,
      'StatWeights.generated.lua': STAT_WEIGHTS,
      ...over,
    }),
  )

const gear = (slot: string, id: number, over: Partial<Gear> = {}): Gear => ({
  slot,
  slotName: slot,
  id,
  name: `#${id}`,
  quality: 'UNCOMMON',
  inv: '',
  sub: '',
  itemClass: 'Armor',
  stats: [],
  enchant: null,
  temp: null,
  ...over,
})
const char = (g: Gear[], over: Partial<Character> = {}): Character => ({
  slug: 'a-b',
  name: 'A',
  surname: 'B',
  level: 35,
  classId: 3,
  className: 'Hunter',
  race: 'Night Elf',
  faction: 'A',
  guild: null,
  specs: [{ name: 'Marksmanship', points: 20 }],
  spec: 'Marksmanship',
  stats: {},
  gear: g,
  professions: [],
  avatarUrl: null,
  renderUrl: null,
  fetchedAt: 0,
  ...over,
})

const d = readGqData('Hunter', files(), 'test')
const ctx = (c: Character): Ctx => ({ d, spec: gqSpecFor(c, d), faction: 'Alliance', level: c.level })

describe('reading the tables', () => {
  it('reads picks, facts, item stats and spec weights', () => {
    expect(d.cls).toBe('HUNTER')
    expect(d.picks).toHaveLength(23)
    expect(d.picks[6]).toMatchObject({ id: 2003, suffix: 'of Testing', suffixChance: 5 })
    expect(d.facts.get(1001)).toMatchObject({ name: 'Test Vest', sourceType: 'vendor', zone: 'Zone A' })
    expect(d.itemStats.get(1001)).toEqual({ stats: { agi: 14, armor: 100 }, dps: 0, spd: 0, ilvl: 30, kind: 'Leather' })
    expect(d.rolls.has(1004)).toBe(true)
    const mm = d.specs.get('marksmanship')!
    expect(mm).toMatchObject({ dpsWeight: 0.05, dpsWeightRanged: 14, armorClass: { Leather: 0.95 } })
  })

  it('rejects files whose format changed', () => {
    expect(() => readGqData('Hunter', files({ 'Data.Hunter.generated.lua': 'GQ.Data.x = {}' }), 't')).toThrow(
      GqFormatError,
    )
    const reshaped = CLASS_FILE.replace(/"marksmanship","Alliance",/g, '"marksmanship",')
    expect(() => readGqData('Hunter', files({ 'Data.Hunter.generated.lua': reshaped }), 't')).toThrow(/unknown shape/)
    expect(() => readGqData('Hunter', files({ 'ScoringWeights.generated.lua': 'GQ.Other = {}' }), 't')).toThrow(
      /ScoringWeights not found/,
    )
    const noClass = new Map(files())
    noClass.delete('Data.Hunter.generated.lua')
    expect(() => readGqData('Hunter', noClass, 't')).toThrow(/not loaded/)
  })
})

describe('scoring', () => {
  const mm = d.specs.get('marksmanship')!
  it("follows the addon's formula", () => {
    // (14 agi + 100 armor × 0.005) × 0.95 leather
    expect(itemScore(d.itemStats.get(1001)!, 'Chest', mm)).toBeCloseTo(13.775)
    // armor class only applies to armor slots; weapon dps by the hand's weight
    expect(itemScore({ stats: { agi: 1 }, dps: 10, spd: 2, ilvl: 0, kind: 'Cloth' }, 'Back', mm)).toBeCloseTo(1.5)
    expect(itemScore({ stats: {}, dps: 10, spd: 2, ilvl: 0, kind: null }, 'Ranged', mm)).toBeCloseTo(140)
    // spell crit folds into crit
    expect(statScore({ spellCrit: 1 }, mm)).toBeCloseTo(11.9)
  })

  it('reads Wowhead tooltips', () => {
    const t = tooltipItemStats(
      'Gloves\nItem Level 42\nHands\nLeather\n86 Armor\n+7 Agility\n+5 Nature Resistance\nEquip: Improves your chance to get a critical strike by 1.0%.\nEquip: + 10 Attack Power.\nEquip: Restores 3 mana per 5 sec.',
    )
    expect(t).toEqual({
      stats: { armor: 86, agi: 7, resist: 5, crit: 1, ap: 10, mp5: 3 },
      dps: 0,
      spd: 0,
      ilvl: 42,
      kind: 'Leather',
    })
    const w = tooltipItemStats('Bow\nRanged Bow\n47 - 88 Damage Speed 2.70\n(25.0 damage per second)')
    expect(w).toMatchObject({ dps: 25, spd: 2.7 })
  })

  it('scores worn items: list score, item stats with the worn roll, tooltip, nothing', () => {
    const c = ctx(char([]))
    expect(wornScore(c, gear('CHEST', 1001), new Map())).toMatchObject({ score: 14.5, source: 'list', rank: 2 })
    // random enchantment: the armory's primaries (base 5 agi + the roll) replace the base primaries
    const rolled = wornScore(c, gear('CHEST', 1004, { stats: ['+10 Agility', '+5 Intellect'] }), new Map())
    expect(rolled.source).toBe('stats')
    expect(rolled.score).toBeCloseTo((10 + 50 * 0.005 + 5 * 0.4) * 0.95)
    // a suffix without a roll table: the armory fills what the base row lacks (caster rolls included)
    const owl = wornScore(c, gear('FINGER_1', 2004, { stats: ['+5 Intellect', '+11 Spell Damage'] }), new Map())
    expect(owl.score).toBeCloseTo(5 * 0.4)
    const tip = wornScore(c, gear('CHEST', 9999), new Map([[9999, 'X\nLeather\n+10 Agility']]))
    expect(tip).toEqual({ score: 9.5, source: 'tooltip', rank: null })
    expect(wornScore(c, gear('CHEST', 9998), new Map()).source).toBe('none')
  })

  it("uses the worn suffix's list row, capped at the actual roll", () => {
    const c = ctx(char([], { level: 25 }))
    const hood = (n: number, name = 'Hood of Frost of Frozen Wrath') =>
      wornScore(c, gear('HEAD', 5001, { name, stats: [`+${n} Frost Damage`] }), new Map())
    // the top of the range is the list score: (20 frost + 40 armor × 0.005) × 0.85 cloth
    expect(hood(20)).toMatchObject({ source: 'list', rank: 1 })
    expect(hood(20).score).toBeCloseTo(17.17)
    // a lower roll scores what it is: 18 frost + 40 armor × 0.005, cloth 0.85
    expect(hood(18).score).toBeCloseTo((18 + 0.2) * 0.85)
    // another suffix of the same item is not this row: scored from its stats
    expect(hood(18, 'Hood of Frost of the Owl')).toMatchObject({ source: 'stats' })
  })

  it('an item whose list score indexes 0 falls back to its stats score (as the addon does)', () => {
    const who = char([gear('HEAD', 5003)], { level: 25 })
    const c = ctx(who)
    expect(scoredSpan(c, 'Head')).toEqual({ min: 2, max: 17.17 })
    // listed at 2 (index 0); its stats: (400 armor × 0.005) × 0.85 cloth = 1.7 → also 0
    expect(gearScore(c, who, new Map()).rows.find((r) => r.slot === 'HEAD')!.index).toBe(0)
    // with a better worn roll the stats score lifts it: (9 frost + 2) × 0.85 = 9.35 → (9.35 − 2) / 15.17 = 48
    const rolled = char([gear('HEAD', 5003, { stats: ['+9 Frost Damage'] })], { level: 25 })
    const w = wornScore(c, rolled.gear[0], new Map())
    expect(w).toMatchObject({ score: 2, source: 'list' })
    expect(w.alt).toBeCloseTo(9.35)
    expect(gearScore(c, rolled, new Map()).rows.find((r) => r.slot === 'HEAD')!.index).toBe(48)
  })
})

describe('armory stats', () => {
  it('reads rolled stats, not hit or crit', () => {
    expect(
      armoryStats([
        '+11 Spell Damage',
        '+33 Spell Healing',
        '+8 Spell Power',
        '+4 Frost Spell Damage',
        '+7 Agility',
        '+2 Mana Regeneration per 5 sec',
        '+9 Nature Resistance',
        '+10 Hit',
        '+14 Critical Strike',
      ]),
    ).toEqual({ damageDone: 19, heal: 41, spFrost: 4, agi: 7, mp5: 2, resist: 9 })
    // the Forever armory writes a school suffix without "Spell"
    expect(armoryStats(['+27 Frost Damage', '+9 Shadow Damage'])).toEqual({ spFrost: 27, spShadow: 9 })
  })
})

describe('lists and index', () => {
  it('bands by level, spec and faction, rank first', () => {
    const c = ctx(char([]))
    expect(band(c, 'Chest').map((p) => p.id)).toEqual([1003, 1001, 1002])
    expect(band(c, 'Chest', 45).map((p) => p.id)).toEqual([1001])
    expect(band({ ...c, faction: 'Horde' }, 'Chest').map((p) => p.id)).toEqual([1001])
  })

  it('maps scores onto 0–100; a pair slot tops out at the second best', () => {
    const c = ctx(char([]))
    expect(span(band(c, 'Chest'), 'Chest')).toEqual({ min: 4.5, max: 20 })
    expect(gqIndex(14.5, { min: 4.5, max: 20 })).toBe(65)
    expect(gqIndex(30, { min: 4.5, max: 20 })).toBe(100)
    expect(gqIndex(1, { min: 4.5, max: 20 })).toBe(0)
    expect(gqIndex(5, { min: 5, max: 5 })).toBe(100)
    expect(span(band(c, 'Finger'), 'Finger')).toEqual({ min: 2, max: 10 })
  })

  it("the index span leaves out items above the character's level (the addon's scored list)", () => {
    // 1003 needs level 40: listed in the band, not in the span at 35
    const c = ctx(char([]))
    expect(scoredSpan(c, 'Chest')).toEqual({ min: 4.5, max: 14.5 })
    expect(scoredSpan({ ...c, level: 40 }, 'Chest')).toEqual({ min: 4.5, max: 20 })
  })

  it('weapons: a two-hander against the best pair (hunters pair two one-handers)', () => {
    const c = ctx(char([]))
    expect(bestLoadout(c)).toBe(24) // 24 two-hander vs 8 + 7
    expect(bestLoadout({ ...c, level: 15 })).toBe(0) // no list below 30 in the fixture
  })
})

describe('gear score', () => {
  it('averages the slot indices; empty slots count 0; a two-hander fills both hands', () => {
    const c = char([
      gear('CHEST', 1001),
      gear('FINGER_1', 2001),
      gear('FINGER_2', 2002),
      gear('MAIN_HAND', 3001, { inv: 'TWOHWEAPON' }),
    ])
    const s = gearScore(ctx(c), c, new Map())
    expect(s.rows.map((r) => [r.slot, r.index])).toEqual([
      ['CHEST', 100], // 1003 (20) needs level 40: out of the span at 35, so 14.5 tops it
      ['LEGS', 0], // empty
      ['FINGER_1', 100],
      ['FINGER_2', 100],
      ['MAIN_HAND', 100],
      ['OFF_HAND', 100],
    ])
    expect(s.score).toBeCloseTo(500 / 6)
    expect(s.rows[5]).toMatchObject({ loadout: true, gear: { id: 3001 } })
    expect(s.estimated).toBe(0)
  })

  it('counts an empty slot as 0 and words the score like the addon', () => {
    const c = char([gear('CHEST', 1002)])
    const s = gearScore(ctx(c), c, new Map())
    expect(s.rows.find((r) => r.slot === 'FINGER_1')).toMatchObject({ gear: null, index: 0 })
    expect(s.rows.find((r) => r.slot === 'CHEST')!.index).toBe(0)
    expect(gearScoreWord(80)).toBe('Legend')
    expect(gearScoreWord(51)).toBe('Great')
    expect(gearScoreWord(26)).toBe('Fair')
    expect(gearScoreWord(25)).toBe('Below average')
  })
})

describe('upgrades', () => {
  const c = char([gear('CHEST', 1002), gear('FINGER_1', 2002)])
  const slots = slotUpgrades(ctx(c), c, new Map())

  it("lists each slot's rows with the gain over what is worn", () => {
    const chest = slots.find((s) => s.gqSlot === 'Chest')!
    expect(chest.baseline).toBe(4.5)
    expect(chest.rows.map((u) => [u.pick.id, u.delta])).toEqual([
      [1003, 15.5],
      [1001, 10],
      [1002, 0],
    ])
    // one ring worn: the empty second ring is the one to fill
    expect(slots.find((s) => s.gqSlot === 'Finger')!.baseline).toBe(0)
  })

  it('a keep filter drops rows, re-picks the best and counts what it hid (gear score unchanged)', () => {
    const before = gearScore(ctx(c), c, new Map()).score
    const up = slotUpgrades(ctx(c), c, new Map(), 35, (_p, f) => f?.sourceType !== 'boss_drop')
    const chest = up.find((s) => s.gqSlot === 'Chest')!
    expect(chest.rows.map((u) => u.pick.id)).toEqual([1001, 1002])
    expect(chest.hidden).toBe(1)
    expect(up.find((s) => s.gqSlot === 'Finger')!.hidden).toBe(0)
    expect(slots.find((s) => s.gqSlot === 'Chest')!.hidden).toBe(0)
    expect(gearScore(ctx(c), c, new Map()).score).toBe(before)
  })

  it('reads reqRep and pvpRank from the item facts', () => {
    const d = readGqData(
      'Hunter',
      files({
        'Data.Hunter.generated.lua': CLASS_FILE.replace(
          'npc="Vendor A"}',
          'npc="Vendor A",reqRep={{"Timbermaw Hold","Honored"}},pvpRank="Sergeant (Rank 3)"}',
        ),
      }),
      'x',
    )
    expect(d.facts.get(1001)).toMatchObject({ reqRep: ['Timbermaw Hold', 'Honored'], pvpRank: 'Sergeant (Rank 3)' })
    expect(d.facts.get(1002)!.reqRep).toBeUndefined()
  })

  it('weapons with a two-hander worn: a one-hander comes with its best partner', () => {
    const w = char([gear('MAIN_HAND', 3001, { inv: 'TWOHWEAPON' })])
    const up = slotUpgrades(ctx(w), w, new Map())
    const deltas = (slot: string) => up.find((s) => s.gqSlot === slot)!.rows.map((u) => [u.pick.id, u.delta])
    // hunter: an off-hand pairs with the best other one-hander of the off-hand list
    expect(deltas('SecondaryHand')).toEqual([
      [3002, 8 + 7 - 24],
      [3003, 7 + 8 - 24],
    ])
    expect(deltas('MainHand')).toEqual([
      [3001, 0],
      [3002, 6 + 7 - 24],
    ])
    expect(up.find((s) => s.gqSlot === 'SecondaryHand')!.rows[0].partner?.id).toBe(3003)
  })

  it('finds the ones on sale now, within the level', () => {
    // (staying power is covered below)
    const prices = { '1003': { price: 50000, quantity: 1 }, '1001': { price: 20000, quantity: 3 } }
    const ah = ahUpgrades(slots, prices, 35)
    // 1003 needs level 40
    expect(ah.map((u) => [u.pick.id, u.perGold])).toEqual([[1001, 5]])
    expect(ahUpgrades(slots, prices, 40).map((u) => u.pick.id)).toEqual([1003, 1001])
    expect(ahUpgrades(slots, null, 40)).toEqual([])
  })
})

describe('gear score gain', () => {
  // the unrounded average the gain is measured against
  const rawScore = (c: Character, level = c.level) => {
    const rows = gearScore({ ...ctx(c), level }, c, new Map()).rows
    return rows.reduce((a, r) => a + r.raw, 0) / rows.length
  }
  const swap = (c: Character, slot: string, id: number) =>
    ({ ...c, gear: [...c.gear.filter((g) => g.slot !== slot), gear(slot, id)] }) as Character
  const gainOf = (c: Character, gqSlot: string, id: number) =>
    slotUpgrades(ctx(c), c, new Map())
      .find((s) => s.gqSlot === gqSlot)!
      .rows.find((u) => u.pick.id === id)!.gs!

  it('equals the gear score with the item worn minus the score now', () => {
    const c = char([gear('CHEST', 1002), gear('FINGER_1', 2002)])
    // a normal slot, the empty ring of a pair, an empty slot
    for (const [slot, gqSlot, id] of [
      ['CHEST', 'Chest', 1003],
      ['FINGER_2', 'Finger', 2001],
      ['LEGS', 'Legs', 4003],
    ] as const) {
      const g = gainOf(c, gqSlot, id)
      expect(g.gain).toBeCloseTo(rawScore(swap(c, slot, id)) - rawScore(c))
      expect(g.after - g.before).toBeCloseTo(g.gain)
    }
    // a full pair: the weaker ring is the one replaced
    const two = char([gear('FINGER_1', 2003), gear('FINGER_2', 2002)])
    expect(gainOf(two, 'Finger', 2001).gain).toBeCloseTo(rawScore(swap(two, 'FINGER_1', 2001)) - rawScore(two))
  })

  it('weapons in one loadout move both hand rows', () => {
    const w = char([gear('MAIN_HAND', 3001, { inv: 'TWOHWEAPON' })])
    // 8 + 7 against the 24-point two-hander: the loadout index drops from 100 to 62.5 on both of 6 rows
    const g = gainOf(w, 'SecondaryHand', 3002)
    expect(g).toMatchObject({ from: 100, to: 62.5 })
    expect(g.gain).toBeCloseTo((2 * (62.5 - 100)) / 6)
  })

  it('a long-term pick arriving later is measured at the level it can be worn', () => {
    const c = char([gear('LEGS', 4001)])
    const s = slotUpgrades(ctx(c), c, new Map()).find((x) => x.gqSlot === 'Legs')!
    expect(s.longTerm?.gs).toMatchObject({ at: 37, from: 0, to: 100 })
    expect(s.longTerm!.gs!.gain).toBeCloseTo(rawScore(swap(c, 'LEGS', 4002), 37) - rawScore(c, 37))
    expect(gsGainer(ctx(c), c, new Map(), 37)('Legs', 10, 15)!.gain).toBeCloseTo(100 / 6)
  })
})

describe('staying power', () => {
  const legs = (level: number) => {
    const c = char([gear('LEGS', 4001)], { level })
    return slotUpgrades(ctx(c), c, new Map()).find((s) => s.gqSlot === 'Legs')!
  }

  it('counts consecutive levels within 90% of the best, from when it can be worn', () => {
    const s = legs(35)
    const short = s.rows.find((u) => u.pick.id === 4003)!.life
    // 35–36 at the top; at 37 the 15-point pants arrive and 12 < 90% of 15
    expect(short).toMatchObject({ from: 35, to: 36, levels: 2, top: { from: 35, to: 36 } })
    const c = ctx(char([], { level: 35 }))
    const purple = staying(
      c,
      'Legs',
      d.picks.find((p) => p.id === 4002)!,
      37,
    )
    // wearable at 37: #1 to 46, then within 90% of the 16-point pants to 50, then off the list
    expect(purple).toMatchObject({ from: 37, to: 50, levels: 14, top: { from: 37, to: 46 } })
    expect(purple.strip).toEqual(['locked', 'locked', ...Array(10).fill('top'), ...Array(4).fill('near')])
  })

  it('picks the upgrade that lasts longest, wearable within 5 levels', () => {
    const s = legs(35)
    // the best upgrade now is the short one; the long-term pick is the purple one two levels away
    expect(s.rows[0].pick.id).toBe(4003)
    expect(s.longTerm?.pick.id).toBe(4002)
    expect(s.longTerm?.delta).toBe(10)
    // the far pants (level 45) are out of reach at 35, and in reach at 45 – but the purple ones still last longer
    expect(legs(45).longTerm).toMatchObject({ pick: { id: 4002 }, life: { from: 45, levels: 6 } })
  })

  it('a stretch near the top may start later, once the current best drops off', () => {
    const c = ctx(char([], { level: 45 }))
    const far = staying(
      c,
      'Legs',
      d.picks.find((p) => p.id === 4004)!,
      45,
    )
    expect(far).toMatchObject({ from: 47, to: 50, levels: 4, top: { from: 47, to: 50 } })
  })

  it('an item first seen in an earlier level band still counts', () => {
    // 1001's first row is the 30–40 band; at 41 only its 41–50 row is current
    const c = char([gear('CHEST', 1002)], { level: 41 })
    const s = slotUpgrades(ctx(c), c, new Map()).find((x) => x.gqSlot === 'Chest')!
    expect(s.longTerm).toMatchObject({ pick: { id: 1001 }, life: { from: 41, to: 50, levels: 10 } })
  })

  it('no long-term pick when nothing lasts 4 levels or beats what is worn', () => {
    const c = char([gear('LEGS', 4002)], { level: 47 })
    const s = slotUpgrades(ctx(c), c, new Map()).find((x) => x.gqSlot === 'Legs')!
    // only the 16-point pants beat 15, and they last 4 levels (47–50): exactly the minimum
    expect(s.longTerm?.pick.id).toBe(4004)
    const c2 = char([gear('LEGS', 4004)], { level: 47 })
    expect(slotUpgrades(ctx(c2), c2, new Map()).find((x) => x.gqSlot === 'Legs')!.longTerm).toBeNull()
  })
})
