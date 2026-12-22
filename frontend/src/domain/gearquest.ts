// GearQuest Forever (CurseForge addon by weber8210, source github.com/Henrik8210/gear-quest-forever) as a gear score.
// The addon's generated tables are read live from the author's repository by the visitor's browser; this site never
// copies or republishes them. This module turns the parsed tables into a ranked list per slot / level / spec / faction
// and scores worn gear the way the addon does:
//   item score  = (Σ stat × weight + dps × dpsWeight [+ proc points]) × armor-class multiplier (armor slots)
//   slot index  = (score − worst in the slot's list) / (best − worst) × 100, clamped to 0–100; rings and trinkets
//                 are worn in pairs, so the second best already reads 100; weapons compare whole loadouts
//   gear score  = average slot index, an empty slot counting 0
import type { Character, Gear } from './character'
import { luaAssignments, luaAt, type LuaValue } from './luaTable'

export const GQ_REPO = 'Henrik8210/gear-quest-forever'
/** Pinned addon revision (release v1.4.8, 9 Dec 2026): the tables' format is checked against this one. */
export const GQ_PINNED = { ref: '294decf03163ce353506c052e29b244ddf04fe52', label: 'v1.4.8' }
export const GQ_CURSEFORGE = 'https://www.curseforge.com/wow/addons/gearquest-forever'
export const gqFileUrl = (ref: string, file: string) =>
  `https://raw.githubusercontent.com/${GQ_REPO}/${ref}/GearQuest/_generated/${file}`

/** Files a class needs: its list (levels 10–60, and 1–9 when someone is that low) and the shared tables. */
export const gqClassFile = (className: string, early = false) =>
  `Data.${className.replace(/\s+/g, '')}${early ? '.Early.1to9' : ''}.generated.lua`
export const GQ_SHARED_FILES = [
  'Data.ItemStats.generated.lua',
  'ScoringWeights.generated.lua',
  'StatWeights.generated.lua',
]
/** Optional: which items dungeon quests give (Dungeons pill); a missing / changed file just drops that group. */
export const GQ_INSTANCE_FILE = 'Data.InstanceQuests.generated.lua'
export const GQ_CLASSES = ['Druid', 'Hunter', 'Mage', 'Paladin', 'Priest', 'Rogue', 'Shaman', 'Warlock', 'Warrior']

/** The tables are not what this reader expects (the addon changed its format, or a file is missing). */
export class GqFormatError extends Error {}

export type Faction = 'Alliance' | 'Horde'

export interface GqFact {
  name: string
  quality: number
  ilvl: number
  reqLevel: number
  /** world_drop, quest_reward, vendor, boss_drop, profession, rare_npc, raid_trash, unsourced … */
  sourceType: string
  instructions: string
  zone?: string
  /** the source is in the open world (not inside an instance) */
  zoneOpen?: boolean
  npc?: string
  questName?: string
  proc?: string
  profession?: string
  /** vendor needs a reputation standing: [faction, standing] (e.g. ["The Defilers", "Honored"]) */
  reqRep?: [string, string]
  /** PvP vendor rank requirement (addon v1.4.9+) */
  pvpRank?: string
}

export interface GqPick {
  id: number
  /** Head, Neck, Shoulder, Back, Chest, Wrist, Hands, Waist, Legs, Feet, Finger, Trinket, MainHand, SecondaryHand, Ranged */
  slot: string
  minLevel: number
  maxLevel: number
  rank: number
  spec: string
  faction: Faction
  score: number
  /** random enchantment: the score is the best roll of this suffix */
  suffix?: string
  suffixChance?: number
  suffixRange?: string
  /** weapons: two / main / one / off */
  hand?: string
  /** level 60: also on the Wowhead Forever best-in-slot page (its place) */
  guidePlace?: number
}

export interface GqItemStats {
  stats: Record<string, number>
  dps: number
  spd: number
  ilvl: number
  /** armor type: Cloth, Leather, Mail, Plate … */
  kind: string | null
}

export interface GqSpec {
  id: string
  label: string
  dpsWeight: number
  dpsWeightRanged: number
  speedWeight: number
  weights: Record<string, number>
  armorClass: Record<string, number>
}

export interface GqData {
  ref: string
  /** HUNTER, MAGE … */
  cls: string
  specs: Map<string, GqSpec>
  facts: Map<number, GqFact>
  picks: GqPick[]
  itemStats: Map<number, GqItemStats>
  /** items with random enchantments (worn rolls are read from the armory) */
  rolls: Set<number>
  /** items handed out by dungeon / raid quests (`GQ.Data.instanceReward`; empty when that file is missing) */
  instanceRewards: Set<number>
}

/** Raw file texts by file name. */
export type GqFiles = Map<string, string>

// ---------------------------------------------------------------- reading the tables

type Obj = Record<string, LuaValue>
const isObj = (v: LuaValue | undefined): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const num = (v: LuaValue | undefined, d = 0) => (typeof v === 'number' ? v : d)
const str = (v: LuaValue | undefined) => (typeof v === 'string' ? v : undefined)
/** Entries of a table that maps item ids to rows (`{[id]={…}}`; an all-positional table has no ids). */
const idEntries = (t: LuaValue | undefined): [string, LuaValue][] => (isObj(t) ? Object.entries(t) : [])

function need(tables: Map<string, LuaValue>, name: string, file: string): LuaValue {
  const t = tables.get(name)
  if (t === undefined) throw new GqFormatError(`${file}: table ${name} not found`)
  return t
}

function readPick(row: LuaValue): GqPick | null {
  const id = luaAt(row, 1)
  const slot = luaAt(row, 2)
  const minLevel = luaAt(row, 3)
  const maxLevel = luaAt(row, 4)
  const rank = luaAt(row, 5)
  const spec = luaAt(row, 6)
  const faction = luaAt(row, 7)
  const score = luaAt(row, 8)
  if (
    typeof id !== 'number' ||
    typeof slot !== 'string' ||
    typeof minLevel !== 'number' ||
    typeof maxLevel !== 'number' ||
    typeof rank !== 'number' ||
    typeof spec !== 'string' ||
    (faction !== 'Alliance' && faction !== 'Horde') ||
    typeof score !== 'number'
  )
    return null
  const o = isObj(row) ? row : {}
  const p: GqPick = { id, slot, minLevel, maxLevel, rank, spec, faction, score }
  if (str(o.suffix)) {
    p.suffix = str(o.suffix)
    p.suffixChance = typeof o.suffixChance === 'number' ? o.suffixChance : undefined
    p.suffixRange = str(o.suffixRange)
  }
  if (str(o.hand)) p.hand = str(o.hand)
  if (typeof o.guidePlace === 'number') p.guidePlace = o.guidePlace
  return p
}

function readFact(v: LuaValue): GqFact | null {
  if (!isObj(v) || typeof v.name !== 'string') return null
  return {
    name: v.name,
    quality: num(v.quality, 1),
    ilvl: num(v.ilvl),
    reqLevel: num(v.reqLevel),
    sourceType: str(v.sourceType) ?? 'unsourced',
    instructions: str(v.instructions) ?? '',
    zone: str(v.zone),
    ...(v.zoneOpen === true ? { zoneOpen: true } : {}),
    npc: str(v.npc),
    questName: str(v.questName),
    proc: str(v.proc),
    profession: str(v.profession),
    ...readReqRep(v.reqRep),
    ...(str(v.pvpRank) ? { pvpRank: str(v.pvpRank) } : {}),
  }
}

/** `reqRep={{"Timbermaw Hold","Friendly"}}`: the first faction and standing. */
function readReqRep(v: LuaValue | undefined): { reqRep?: [string, string] } {
  const first = v === undefined ? undefined : luaAt(v, 1)
  const f = first === undefined ? undefined : str(luaAt(first, 1))
  const st = first === undefined ? undefined : str(luaAt(first, 2))
  return f && st ? { reqRep: [f, st] } : {}
}

const STAT_SKIP = new Set(['dps', 'spd', 'ilvl', 'kind'])
function readItemStats(v: LuaValue): GqItemStats | null {
  if (!isObj(v)) return null
  const stats: Record<string, number> = {}
  for (const [k, x] of Object.entries(v)) if (typeof x === 'number' && !STAT_SKIP.has(k)) stats[k] = x
  return { stats, dps: num(v.dps), spd: num(v.spd), ilvl: num(v.ilvl), kind: str(v.kind) ?? null }
}

function numbers(v: LuaValue | undefined): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [k, x] of idEntries(v)) if (typeof x === 'number') out[k] = x
  return out
}

/**
 * Build one class's data from the raw files (`gqClassFile(className)`, optionally its early file, and the shared
 * files). Throws GqFormatError when a table is missing or its rows are not shaped as expected, so a changed addon
 * shows "unavailable" rather than wrong numbers.
 */
export function readGqData(className: string, files: GqFiles, ref: string): GqData {
  const cls = className.replace(/\s+/g, '').toUpperCase()
  const facts = new Map<number, GqFact>()
  const picks: GqPick[] = []
  for (const early of [false, true]) {
    const file = gqClassFile(className, early)
    const src = files.get(file)
    if (src === undefined) {
      if (early) continue
      throw new GqFormatError(`${file} was not loaded`)
    }
    // `GQ.Data.hunterPicks` / `GQ.Data.hunterItemFacts` (some classes: plain `GQ.Data.itemFacts`)
    const tables = luaAssignments(src, (n) => /(?:Picks|ItemFacts)$/i.test(n))
    const pickTables = [...tables.entries()].filter(([n]) => /Picks$/i.test(n))
    const factTables = [...tables.entries()].filter(([n]) => /ItemFacts$/i.test(n))
    if (!pickTables.length || !factTables.length) throw new GqFormatError(`${file}: no pick list or item facts`)
    let rows = 0
    let bad = 0
    for (const [, t] of pickTables) {
      if (!Array.isArray(t)) throw new GqFormatError(`${file}: the pick list is not a list`)
      for (const r of t) {
        rows++
        const p = readPick(r)
        if (p) picks.push(p)
        else bad++
      }
    }
    if (!rows || bad / rows > 0.01)
      throw new GqFormatError(`${file}: ${bad} of ${rows} pick rows have an unknown shape`)
    for (const [, t] of factTables)
      for (const [id, v] of idEntries(t)) {
        const f = readFact(v)
        if (f) facts.set(Number(id), f)
      }
  }
  if (!facts.size) throw new GqFormatError('no item facts')

  const statsFile = GQ_SHARED_FILES[0]
  const statTables = luaAssignments(files.get(statsFile) ?? '')
  const itemStats = new Map<number, GqItemStats>()
  for (const [id, v] of idEntries(need(statTables, 'GQ.Data.itemStats', statsFile))) {
    const s = readItemStats(v)
    if (s) itemStats.set(Number(id), s)
  }
  if (!itemStats.size) throw new GqFormatError(`${statsFile}: no item stats`)
  const rolls = new Set(idEntries(statTables.get('GQ.Data.itemRolls')).map(([id]) => Number(id)))

  const scoringFile = GQ_SHARED_FILES[1]
  const scoring = need(luaAssignments(files.get(scoringFile) ?? ''), 'GQ.ScoringWeights', scoringFile)
  const weightsFile = GQ_SHARED_FILES[2]
  const armorTables = luaAssignments(files.get(weightsFile) ?? '', (n) => n.startsWith('GQ.StatWeightsArmorClass.'))
  const armor = armorTables.get(`GQ.StatWeightsArmorClass.${cls}`)
  const classScoring = isObj(scoring) ? scoring[cls] : undefined
  if (!isObj(classScoring)) throw new GqFormatError(`${scoringFile}: no weights for ${cls}`)
  const specs = new Map<string, GqSpec>()
  for (const [id, row] of Object.entries(classScoring)) {
    if (!isObj(row) || !isObj(row.weights)) continue
    const ac = isObj(armor) ? (armor[id] ?? armor.default) : undefined
    specs.set(id, {
      id,
      label: str(row.label) ?? id,
      dpsWeight: num(row.dpsWeight),
      dpsWeightRanged: num(row.dpsWeightRanged, num(row.dpsWeight)),
      speedWeight: num(row.speedWeight),
      weights: numbers(row.weights),
      armorClass: numbers(ac),
    })
  }
  if (!specs.size) throw new GqFormatError(`${scoringFile}: no specs for ${cls}`)
  return {
    ref,
    cls,
    specs,
    facts,
    picks,
    itemStats,
    rolls,
    instanceRewards: readInstanceRewards(files.get(GQ_INSTANCE_FILE)),
  }
}

/** `fill(GQ.Data.instanceReward, { 918, 1264, … })` – a function call, not a table literal, so read the id list. */
export function readInstanceRewards(src: string | undefined): Set<number> {
  const m = src?.match(/fill\(\s*GQ\.Data\.instanceReward\s*,\s*\{([\d\s,]*)\}\s*\)/)
  return new Set(m ? (m[1].match(/\d+/g) ?? []).map(Number) : [])
}

// ---------------------------------------------------------------- specs and slots

/** The addon's spec id for a character: its top talent tree, else the first spec (levelling_1_9 below 10). */
export function gqSpecFor(char: Character, d: GqData, override?: string | null): GqSpec {
  if (override && d.specs.has(override)) return d.specs.get(override)!
  if (char.level < 10 && d.specs.has('levelling_1_9') && !char.spec) return d.specs.get('levelling_1_9')!
  const want = (char.spec ?? '')
    .toLowerCase()
    .replace(/ combat$/, '') // Feral Combat → feral
    .replace(/\s+/g, '_')
  return d.specs.get(want) ?? [...d.specs.values()].find((s) => s.id !== 'levelling_1_9')!
}

/** Specs a member can be scored as (levelling_1_9 is the addon's no-spec fallback). */
export const gqSpecChoices = (d: GqData) => [...d.specs.values()].filter((s) => s.id !== 'levelling_1_9')

/** Blizzard equipment slot → the addon's slot. */
export const GQ_SLOT: Record<string, string> = {
  HEAD: 'Head',
  NECK: 'Neck',
  SHOULDER: 'Shoulder',
  BACK: 'Back',
  CHEST: 'Chest',
  WRIST: 'Wrist',
  HANDS: 'Hands',
  WAIST: 'Waist',
  LEGS: 'Legs',
  FEET: 'Feet',
  FINGER_1: 'Finger',
  FINGER_2: 'Finger',
  TRINKET_1: 'Trinket',
  TRINKET_2: 'Trinket',
  MAIN_HAND: 'MainHand',
  OFF_HAND: 'SecondaryHand',
  RANGED: 'Ranged',
}
/** Bar order: one row per worn slot (rings and trinkets twice). */
export const GQ_BAR_SLOTS = Object.keys(GQ_SLOT)
export const GQ_SLOT_LABEL: Record<string, string> = {
  MainHand: 'Main hand',
  SecondaryHand: 'Off hand',
}
const ARMOR_SLOTS = new Set(['Head', 'Shoulder', 'Chest', 'Wrist', 'Hands', 'Waist', 'Legs', 'Feet'])

// ---------------------------------------------------------------- scoring

const FOLD: Record<string, string> = {
  spellHit: 'hit',
  hitRanged: 'hit',
  spellCrit: 'crit',
  critRanged: 'crit',
  spellHaste: 'haste',
}
const DEAD = new Set(['armorPen', 'resilience'])

/** Σ stat × weight, with the addon's folding (spell hit/crit/haste count as hit/crit/haste, healing → spell power). */
export function statScore(stats: Record<string, number>, spec: GqSpec): number {
  const s: Record<string, number> = {}
  for (const [k, v] of Object.entries(stats)) if (!DEAD.has(k) && !STAT_SKIP.has(k)) s[k] = v
  for (const [from, to] of Object.entries(FOLD))
    if (s[from]) {
      s[to] = (s[to] ?? 0) + s[from]
      delete s[from]
    }
  if (s.damageDone) s.sp = (s.sp ?? 0) + s.damageDone
  delete s.damageDone
  if (s.heal && !s.sp) s.sp_from_heal = Math.max(s.sp_from_heal ?? 0, s.heal / 3)
  let total = 0
  for (const [k, v] of Object.entries(s)) total += v * (spec.weights[k] ?? 0)
  return total
}

/** Score of an item with these stats in this slot (no proc value: the list's own score carries that). */
export function itemScore(it: GqItemStats, slot: string, spec: GqSpec): number {
  let score = statScore(it.stats, spec)
  if (ARMOR_SLOTS.has(slot) && it.kind) score *= spec.armorClass[it.kind] ?? 1
  if (it.dps > 0) {
    score += it.dps * (slot === 'Ranged' ? spec.dpsWeightRanged : spec.dpsWeight)
    if (spec.speedWeight && slot !== 'Ranged' && slot !== 'SecondaryHand') score += spec.speedWeight * it.spd
  }
  return score
}

const PRIMARY: Record<string, string> = {
  agility: 'agi',
  strength: 'str',
  stamina: 'sta',
  intellect: 'int',
  spirit: 'spi',
}
const SCHOOL: Record<string, string> = {
  fire: 'spFire',
  frost: 'spFrost',
  shadow: 'spShadow',
  nature: 'spNature',
  arcane: 'spArcane',
  holy: 'spHoly',
}

/** Stats a random enchantment can roll, as the addon names them. */
const ROLLABLE = new Set([
  ...Object.values(PRIMARY),
  ...Object.values(SCHOOL),
  'ap',
  'rap',
  'damageDone',
  'heal',
  'mp5',
  'hp5',
  'defense',
  'resist',
])

/**
 * Stats of armory display strings ("+7 Agility", "+11 Spell Damage", "+27 Frost Damage", "+33 Spell Healing") – how a random-enchantment
 * item's roll is known. Hit and crit lines are left out: the armory scales them differently from the game.
 */
export function armoryStats(lines: string[]): Record<string, number> {
  const out: Record<string, number> = {}
  const add = (k: string, v: number) => (out[k] = (out[k] ?? 0) + v)
  for (const raw of lines) {
    const m = /^\+(\d+) (.+)$/.exec(raw.trim())
    if (!m) continue
    const v = Number(m[1])
    const what = m[2].toLowerCase()
    let x: RegExpExecArray | null
    if (PRIMARY[what]) add(PRIMARY[what], v)
    else if (what === 'spell power') {
      add('damageDone', v)
      add('heal', v)
    } else if (what === 'spell damage') add('damageDone', v)
    else if (what === 'spell healing' || what === 'healing') add('heal', v)
    else if ((x = /^(fire|frost|shadow|nature|arcane|holy) (?:spell )?(?:damage|power)$/.exec(what)))
      add(SCHOOL[x[1]], v)
    else if (what === 'attack power') add('ap', v)
    else if (what === 'ranged attack power') add('rap', v)
    else if (/^(fire|frost|shadow|nature|arcane) resistance$/.test(what)) add('resist', v)
    else if (/^mana (?:regeneration )?per 5/.test(what)) add('mp5', v)
    else if (/^health (?:regeneration )?per 5/.test(what)) add('hp5', v)
    else if (what === 'defense') add('defense', v)
  }
  return out
}

/** Item stats read from a Wowhead Forever tooltip (for worn items the addon does not list). */
export function tooltipItemStats(text: string): GqItemStats {
  const stats: Record<string, number> = {}
  const add = (k: string, v: number) => (stats[k] = (stats[k] ?? 0) + v)
  let dps = 0
  let spd = 0
  let kind: string | null = null
  let ilvl = 0
  for (const raw of text.split('\n')) {
    const l = raw.trim()
    let m: RegExpExecArray | null
    if ((m = /^(\d+) Armor$/.exec(l))) add('armor', Number(m[1]))
    else if ((m = /^\+(\d+) (Agility|Strength|Stamina|Intellect|Spirit)$/i.exec(l)))
      add(PRIMARY[m[2].toLowerCase()], Number(m[1]))
    else if ((m = /^\+(\d+) (?:Fire|Frost|Shadow|Nature|Arcane) Resistance$/i.exec(l))) add('resist', Number(m[1]))
    else if (/^(Cloth|Leather|Mail|Plate)$/.test(l)) kind = l
    else if ((m = /^Item Level (\d+)$/.exec(l))) ilvl = Number(m[1])
    else if ((m = /\(([\d.]+) damage per second\)/.exec(l))) dps = Number(m[1])
    else if ((m = /\bSpeed ([\d.]+)/.exec(l))) spd = Number(m[1])
    if (!l.startsWith('Equip:')) continue
    const e = l.slice(6).trim()
    if ((m = /critical strike with spells by ([\d.]+)%/i.exec(e))) add('spellCrit', Number(m[1]))
    else if ((m = /chance to get a critical strike by ([\d.]+)%/i.exec(e))) add('crit', Number(m[1]))
    else if ((m = /chance to hit with spells by ([\d.]+)%/i.exec(e))) add('spellHit', Number(m[1]))
    else if ((m = /chance to hit by ([\d.]+)%/i.exec(e))) add('hit', Number(m[1]))
    else if ((m = /^\+ ?(\d+) ranged Attack Power/i.exec(e)) || (m = /ranged attack power by (\d+)/i.exec(e)))
      add('rap', Number(m[1]))
    else if ((m = /^\+ ?(\d+) Attack Power/i.exec(e)) || (m = /attack power by (\d+)/i.exec(e))) add('ap', Number(m[1]))
    else if ((m = /damage and healing done by magical spells and effects by up to (\d+)/i.exec(e))) {
      add('sp', Number(m[1]))
      add('heal', Number(m[1]))
    } else if ((m = /healing done by spells and effects by up to (\d+)/i.exec(e))) add('heal', Number(m[1]))
    else if ((m = /damage done by (\w+) spells and effects by up to (\d+)/i.exec(e)) && SCHOOL[m[1].toLowerCase()])
      add(SCHOOL[m[1].toLowerCase()], Number(m[2]))
    else if ((m = /restores (\d+) mana per 5 sec/i.exec(e))) add('mp5', Number(m[1]))
    else if ((m = /restores (\d+) health per 5 sec/i.exec(e))) add('hp5', Number(m[1]))
    else if ((m = /Defense \+(\d+)/i.exec(e))) add('defense', Number(m[1]))
    else if ((m = /chance to dodge an attack by ([\d.]+)%/i.exec(e))) add('dodge', Number(m[1]))
    else if ((m = /chance to parry an attack by ([\d.]+)%/i.exec(e))) add('parry', Number(m[1]))
    else if ((m = /chance to block attacks with a shield by ([\d.]+)%/i.exec(e))) add('blockRating', Number(m[1]))
    else if ((m = /block value of your shield by (\d+)/i.exec(e))) add('blockValue', Number(m[1]))
  }
  return { stats, dps, spd, ilvl, kind }
}

// ---------------------------------------------------------------- the ranked lists

export interface Ctx {
  d: GqData
  spec: GqSpec
  faction: Faction
  level: number
}

export const gqFaction = (f: 'A' | 'H'): Faction => (f === 'H' ? 'Horde' : 'Alliance')

const bySlotCache = new WeakMap<GqData, Map<string, GqPick[]>>()
/** All rows of a spec / faction / slot (every level), from an index built once per data set. */
function rowsOf(d: GqData, spec: string, faction: Faction, slot: string): GqPick[] {
  let idx = bySlotCache.get(d)
  if (!idx) {
    idx = new Map()
    for (const p of d.picks) {
      const k = `${p.spec}|${p.faction}|${p.slot}`
      const a = idx.get(k)
      if (a) a.push(p)
      else idx.set(k, [p])
    }
    bySlotCache.set(d, idx)
  }
  return idx.get(`${spec}|${faction}|${slot}`) ?? []
}

/** The slot's ranked list at a level (rank 1 first). */
export function band(c: Ctx, slot: string, level = c.level): GqPick[] {
  return rowsOf(c.d, c.spec.id, c.faction, slot)
    .filter((p) => p.minLevel <= level && level <= p.maxLevel)
    .sort((a, b) => a.rank - b.rank)
}

/** Score span of a list: the worst and the best (for rings and trinkets the second best, worn as a pair). */
export function span(rows: GqPick[], slot: string): { min: number; max: number } | null {
  if (!rows.length) return null
  const scores = rows.map((r) => r.score).sort((a, b) => b - a)
  const min = scores[scores.length - 1]
  let max = scores[0]
  if (slot === 'Finger' || slot === 'Trinket') {
    const second = scores.find((s) => s < max)
    if (second !== undefined && second > min) max = second
  }
  return { min, max }
}

/**
 * Span of the slot's list as the addon's index uses it (`GQ.Log:GetSlotRankList(…, scoredOnly)`): rows whose item
 * needs a higher level than the character's are left out.
 */
export function scoredSpan(c: Ctx, slot: string, level = c.level): { min: number; max: number } | null {
  const rows = band(c, slot, level).filter((p) => {
    const req = c.d.facts.get(p.id)?.reqLevel ?? 0
    return !(req > 1 && req > level)
  })
  return span(rows, slot)
}

/** 0–100: where a score sits between the worst and the best of the list. */
export function gqIndex(score: number, s: { min: number; max: number } | null): number {
  return Math.round(gqIndexRaw(score, s))
}

/** The index unrounded (for gear score changes, so small upgrades do not round away). */
export function gqIndexRaw(score: number, s: { min: number; max: number } | null): number {
  if (!s || s.max <= s.min) return 100
  return Math.min(100, Math.max(0, ((score - s.min) / (s.max - s.min)) * 100))
}

// ---------------------------------------------------------------- worn gear

export type ScoreSource = 'list' | 'stats' | 'tooltip' | 'none'

export interface WornScore {
  score: number
  /** list: the addon's own score; stats: its item stats with the worn roll; tooltip: Wowhead, estimated */
  source: ScoreSource
  /** rank in the slot's list at the character's level, when it is there */
  rank: number | null
  /** list scores: the item's own stats score (the addon's fallback when the list score indexes 0) */
  alt?: number
}

/** Item ids worn that the addon has no stats for (their score needs the Wowhead tooltip). */
export function needsTooltip(char: Character, d: GqData): number[] {
  return char.gear.filter((g) => GQ_SLOT[g.slot] && !d.itemStats.has(g.id)).map((g) => g.id)
}

/** Score of a worn item from its stats (with the worn roll), else its Wowhead tooltip; null when neither is known. */
function statsScore(c: Ctx, g: Gear, slot: string, tips: Map<number, string>): WornScore | null {
  const base = c.d.itemStats.get(g.id)
  if (base) {
    let stats = base.stats
    const worn = armoryStats(g.stats)
    if (Object.keys(worn).length) {
      stats = { ...base.stats }
      if (c.d.rolls.has(g.id)) {
        // random enchantment: the armory shows the rollable stats with the roll included
        for (const k of ROLLABLE) delete stats[k]
        Object.assign(stats, worn)
      } else {
        // a suffix the addon has no roll table for: take what its base row lacks
        for (const [k, v] of Object.entries(worn)) if (!(k in base.stats)) stats[k] = v
      }
    }
    return { score: itemScore({ ...base, stats }, slot, c.spec), source: 'stats', rank: null }
  }
  const tip = tips.get(g.id)
  if (tip) return { score: itemScore(tooltipItemStats(tip), slot, c.spec), source: 'tooltip', rank: null }
  return null
}

/**
 * Score of a worn item in its slot, in the addon's order (`GQ.Data:WornSlotIndex`): the list row of the worn suffix
 * (a ranged suffix is stored at the top of its range, so a lower roll scores what it is), else the item's plain list
 * row, else its stats. `alt`: the stats score next to a list score – the addon falls back to it when the list score
 * indexes 0. `tips`: Wowhead tooltip texts of items the addon lacks.
 */
export function wornScore(c: Ctx, g: Gear, tips: Map<number, string>): WornScore {
  const slot = GQ_SLOT[g.slot]
  const now = band(c, slot)
  const rank = now.find((p) => p.id === g.id)?.rank ?? null
  const own = statsScore(c, g, slot, tips)
  const alt = own && own.score > 0 ? own.score : undefined
  const suffixed = now
    .filter((p) => p.id === g.id && p.suffix && g.name.toLowerCase().endsWith(' ' + p.suffix.toLowerCase()))
    .sort((a, b) => a.rank - b.rank || b.score - a.score)[0]
  if (suffixed) {
    let score = suffixed.score
    if (suffixed.suffixRange && /\d+-\d+/.test(suffixed.suffixRange) && alt !== undefined && alt < score) score = alt
    return { score, source: 'list', rank: suffixed.rank, alt }
  }
  // same item in another level band (a fixed item scores the same at every level)
  const plain =
    now.find((p) => p.id === g.id && !p.suffix) ??
    rowsOf(c.d, c.spec.id, c.faction, slot).find((p) => p.id === g.id && !p.suffix)
  if (plain) return { score: plain.score, source: 'list', rank, alt }
  if (own) return { ...own, rank }
  return { score: 0, source: 'none', rank }
}

/** A worn item's index: its score's, or – when that rounds to 0 – its stats score's (as the addon does). */
function wornIndexRaw(w: WornScore, s: { min: number; max: number } | null): number {
  const raw = w.score > 0 ? gqIndexRaw(w.score, s) : 0
  if (Math.round(raw) > 0 || w.alt === undefined) return raw
  return gqIndexRaw(w.alt, s)
}

/** Two-handers compete with a one-hand + off-hand pair for these classes (the addon's rule). */
function twoHandCompetes(cls: string, spec: string): boolean {
  if (cls === 'ROGUE') return false
  if (cls === 'DRUID') return spec !== 'feral' && spec !== 'bear'
  if (cls === 'SHAMAN') return spec === 'elemental' || spec === 'restoration' || spec === 'enhancement_tank'
  return true
}
const isTwoHand = (g: Gear | undefined) => g?.inv === 'TWOHWEAPON'

/** Best weapon loadout score: a two-hander, or a one-hander with the best off-hand (hunters: two one-handers). */
export function bestLoadout(c: Ctx, level = c.level): number {
  const main = band(c, 'MainHand', level)
  const off = band(c, 'SecondaryHand', level)
  const best2h = Math.max(0, ...main.filter((p) => p.hand === 'two').map((p) => p.score))
  const best1h = Math.max(0, ...main.filter((p) => p.hand !== 'two').map((p) => p.score))
  const offScores = off.filter((p) => p.hand !== 'two').map((p) => p.score)
  offScores.sort((a, b) => b - a)
  const pair =
    c.d.cls === 'HUNTER' && level >= 20 ? (offScores[0] ?? 0) + (offScores[1] ?? 0) : best1h + (offScores[0] ?? 0)
  return Math.max(best2h, pair)
}

export interface BarRow {
  /** Blizzard slot (FINGER_1 …) */
  slot: string
  /** the addon's slot */
  gqSlot: string
  gear: Gear | null
  index: number
  /** the index unrounded */
  raw: number
  worn: WornScore | null
  /** weapons scored as one loadout (a two-hander against the best pair) */
  loadout: boolean
}

export interface GearScore {
  spec: GqSpec
  rows: BarRow[]
  /** average index, 0–100 */
  score: number
  /** rows scored from Wowhead tooltips or not at all */
  estimated: number
  /** weapons scored as one loadout: the worn pair's points and the best loadout's */
  loadout: { worn: number; best: number } | null
}

/** The addon's words for a gear score. */
export function gearScoreWord(n: number): string {
  return n >= 76 ? 'Legend' : n >= 51 ? 'Great' : n >= 26 ? 'Fair' : 'Below average'
}

/** Gear score of a character: one row per slot the class has a list for, empty slots counting 0. */
export function gearScore(c: Ctx, char: Character, tips: Map<number, string>): GearScore {
  const bySlot = new Map(char.gear.map((g) => [g.slot, g]))
  const main = bySlot.get('MAIN_HAND')
  const offG = bySlot.get('OFF_HAND')
  const wornOf = (g: Gear | undefined) => (g ? wornScore(c, g, tips) : null)
  // one index for the weapon set when a two-hander and a pair compete (the addon's loadout index)
  let loadoutIndex: number | null = null
  let loadout: GearScore['loadout'] = null
  if (twoHandCompetes(c.d.cls, c.spec.id) && (isTwoHand(main) || (main && offG))) {
    const best = bestLoadout(c)
    const m = wornOf(main)?.score ?? 0
    const o = isTwoHand(main) ? 0 : (wornOf(offG)?.score ?? 0)
    if (best > 0) {
      loadoutIndex = gqIndex(m + o, { min: 0, max: best })
      loadout = { worn: m + o, best }
    }
  }
  const rows: BarRow[] = []
  for (const slot of GQ_BAR_SLOTS) {
    const gqSlot = GQ_SLOT[slot]
    const list = band(c, gqSlot)
    if (!list.length) continue // the class has no list for this slot at this level
    const g = bySlot.get(slot) ?? null
    const worn = g ? wornScore(c, g, tips) : null
    const weapon = slot === 'MAIN_HAND' || slot === 'OFF_HAND'
    if (slot === 'OFF_HAND' && isTwoHand(main) && loadoutIndex === null) continue // the two-hander fills it
    if (weapon && loadoutIndex !== null) {
      const shown = slot === 'OFF_HAND' && isTwoHand(main) ? main! : g
      const raw = gqIndexRaw(loadout!.worn, { min: 0, max: loadout!.best })
      rows.push({ slot, gqSlot, gear: shown, index: loadoutIndex, raw, worn, loadout: true })
      continue
    }
    const raw = g && worn && worn.source !== 'none' ? wornIndexRaw(worn, scoredSpan(c, gqSlot)) : 0
    rows.push({ slot, gqSlot, gear: g, index: Math.round(raw), raw, worn, loadout: false })
  }
  const score = rows.length ? rows.reduce((a, r) => a + Math.max(0, r.index), 0) / rows.length : 0
  const estimated = rows.filter((r) => r.gear && r.worn && (r.worn.source === 'tooltip' || r.worn.source === 'none'))
  return { spec: c.spec, rows, score: Math.min(100, score), estimated: estimated.length, loadout }
}

/** How one upgrade moves the character's gear score (0–100). */
export interface GsGain {
  /** gear score points added */
  gain: number
  before: number
  after: number
  /** the slot's index before and after (weapons: the loadout's) */
  from: number
  to: number
  /** the level it is measured at */
  at: number
  /** weapons scored as one set: from / to are the set's index */
  loadout: boolean
}

/**
 * Gear score change of an item replacing what is worn at `level`: its slot index change over the number of scored
 * slots (rings / trinkets replace the weaker one; weapons scored as one loadout move every loadout row).
 */
export function gsGainer(
  c: Ctx,
  char: Character,
  tips: Map<number, string>,
  level = c.level,
): (gqSlot: string, delta: number, score: number) => GsGain | null {
  const at: Ctx = { ...c, level }
  const gs = gearScore(at, char, tips)
  const n = gs.rows.length
  const spans = new Map<string, { min: number; max: number } | null>()
  return (gqSlot, delta, score) => {
    if (!n) return null
    const weapon = gqSlot === 'MainHand' || gqSlot === 'SecondaryHand'
    const lrows = weapon && gs.loadout ? gs.rows.filter((r) => r.loadout) : []
    let from: number, to: number, k: number
    if (lrows.length && gs.loadout) {
      from = lrows[0].raw
      to = gqIndexRaw(gs.loadout.worn + delta, { min: 0, max: gs.loadout.best })
      k = lrows.length
    } else {
      const rows = gs.rows.filter((r) => r.gqSlot === gqSlot)
      if (!rows.length) return null
      if (!spans.has(gqSlot)) spans.set(gqSlot, scoredSpan(at, gqSlot))
      from = Math.min(...rows.map((r) => r.raw))
      to = gqIndexRaw(score, spans.get(gqSlot)!)
      k = 1
    }
    const gain = (k * (to - from)) / n
    const loadout = lrows.length > 0
    return { gain, before: gs.score, after: Math.min(100, gs.score + gain), from, to, at: level, loadout }
  }
}

// ---------------------------------------------------------------- upgrades

export interface Upgrade {
  pick: GqPick
  fact: GqFact | null
  /** points over what is worn in the slot (rings / trinkets: the weaker of the pair) */
  delta: number
  /** 0–100 in the slot's list */
  index: number
  /** weapons replacing a two-hander: the best piece for the other hand, counted in `delta` */
  partner?: GqPick
  /** how long it stays near the top from when it can be worn */
  life: Staying
  /** how it moves the character's gear score (long-term picks: at the level they can be worn from) */
  gs: GsGain | null
}

export interface SlotUpgrades {
  gqSlot: string
  worn: { gear: Gear; score: WornScore }[]
  /** the worn score upgrades are measured against */
  baseline: number
  /** the list at the level, best first, with each row's gain */
  rows: Upgrade[]
  /** the upgrade that stays near the top for the most levels (wearable within LONG_REACH levels) */
  longTerm: Upgrade | null
  /** list rows left out by the `keep` filter */
  hidden: number
}

/** Which list rows to consider (source filters); rows it rejects are left out of `rows`, long-term picks and partners. */
export type KeepRow = (p: GqPick, f: GqFact | null) => boolean

/** Ranked lists per slot at `level`, each row with its gain over what is worn now. */
export function slotUpgrades(
  c: Ctx,
  char: Character,
  tips: Map<number, string>,
  level = c.level,
  keep?: KeepRow,
): SlotUpgrades[] {
  const ok = keep ? (p: GqPick) => keep(p, c.d.facts.get(p.id) ?? null) : null
  const at: Ctx = { ...c, level }
  const out: SlotUpgrades[] = []
  const seen = new Set<string>()
  const gainers = new Map<number, ReturnType<typeof gsGainer>>()
  const gainAt = (l: number) => {
    let g = gainers.get(l)
    if (!g) gainers.set(l, (g = gsGainer(c, char, tips, l)))
    return g
  }
  for (const slot of GQ_BAR_SLOTS) {
    const gqSlot = GQ_SLOT[slot]
    if (seen.has(gqSlot)) continue
    seen.add(gqSlot)
    const full = band(at, gqSlot)
    if (!full.length) continue
    const list = ok ? full.filter(ok) : full
    const worn = char.gear
      .filter((g) => GQ_SLOT[g.slot] === gqSlot)
      .map((g) => ({ gear: g, score: wornScore(at, g, tips) }))
    const pairSlot = gqSlot === 'Finger' || gqSlot === 'Trinket'
    const scores = worn.map((w) => w.score.score)
    // a pair slot with one piece missing: the empty one is the one to fill
    const baseline = !scores.length || (pairSlot && scores.length < 2) ? 0 : Math.min(...scores)
    const s = scoredSpan(at, gqSlot)
    const weapons = gqSlot === 'MainHand' || gqSlot === 'SecondaryHand' ? weaponDeltas(at, char, tips, ok) : null
    const upgrade = (p: GqPick): Upgrade => {
      const w = weapons?.(p)
      const fact = c.d.facts.get(p.id) ?? null
      const delta = w ? w.delta : p.score - baseline
      return {
        pick: p,
        fact,
        delta,
        index: gqIndex(p.score, s),
        ...(w?.partner ? { partner: w.partner } : {}),
        life: staying(at, gqSlot, p, fact?.reqLevel ?? p.minLevel),
        gs: gainAt(level)(gqSlot, delta, p.score),
      }
    }
    const rows = list.map(upgrade)
    let longTerm = longTermPick(at, gqSlot, worn, upgrade, ok)
    // a pick that arrives later is measured where it can be worn (today it would only hit the list's top)
    if (longTerm && longTerm.life.from > level)
      longTerm = { ...longTerm, gs: gainAt(longTerm.life.from)(gqSlot, longTerm.delta, longTerm.pick.score) }
    out.push({ gqSlot, worn, baseline, rows, longTerm, hidden: full.length - list.length })
  }
  return out
}

/**
 * Gains of weapon rows when the hands are one loadout (the addon's rule): with a two-hander worn, a one-hander or an
 * off-hand piece comes with the best partner for the other hand; a two-hander replaces both hands. Null = judge the
 * row on its own slot.
 */
function weaponDeltas(
  c: Ctx,
  char: Character,
  tips: Map<number, string>,
  ok: ((p: GqPick) => boolean) | null = null,
): ((p: GqPick) => { delta: number; partner?: GqPick } | null) | null {
  if (!twoHandCompetes(c.d.cls, c.spec.id)) return null
  const main = char.gear.find((g) => g.slot === 'MAIN_HAND')
  const off = char.gear.find((g) => g.slot === 'OFF_HAND')
  if (!main && !off) return null
  const mainIsTwo = isTwoHand(main)
  const mainScore = main ? wornScore(c, main, tips).score : 0
  const offScore = off && !mainIsTwo ? wornScore(c, off, tips).score : 0
  const worn = mainScore + offScore
  const mains = band(c, 'MainHand').filter((p) => p.hand !== 'two' && (!ok || ok(p)))
  const offs = band(c, 'SecondaryHand').filter((p) => p.hand !== 'two' && (!ok || ok(p)))
  const hunterPair = c.d.cls === 'HUNTER' && c.level >= 20
  const bestOther = (list: GqPick[], not: number) =>
    list.filter((x) => x.id !== not).reduce<GqPick | undefined>((a, x) => (!a || x.score > a.score ? x : a), undefined)
  return (p) => {
    if (p.hand === 'two') return { delta: p.score - worn }
    if (!mainIsTwo) return null // the other hand stays: judged on its own list
    const partner = p.slot === 'SecondaryHand' ? bestOther(hunterPair ? offs : mains, p.id) : bestOther(offs, p.id)
    return { delta: p.score + (partner?.score ?? 0) - worn, partner }
  }
}

// ---------------------------------------------------------------- staying power (long-term picks)

/** Within this share of a level's best score an item counts as "near the top". */
export const LONG_NEAR = 0.9
/** Long-term candidates must be wearable within this many levels. */
export const LONG_REACH = 5
/** A long-term pick must stay near the top for at least this many levels. */
export const LONG_MIN = 4
/** Levels shown in a staying-power strip (the level itself and the next 15). */
export const STRIP_LEVELS = 16

export type StripCell = 'top' | 'near' | 'off' | 'locked'

export interface Staying {
  /** first level of its stretch near the top (it can be worn by then); starts within LONG_REACH levels */
  from: number
  /** last level of the run near the top (from − 1 when there is none) */
  to: number
  /** consecutive levels near the top from `from` */
  levels: number
  /** first run as the list's #1 inside that stretch, if any */
  top: { from: number; to: number } | null
  /** one cell per level from the level looked at */
  strip: StripCell[]
}

interface SlotLevels {
  /** level → best score */
  best: number[]
  /** level → key of the rank-1 row */
  first: string[]
  /** item key → levels it is in the list */
  present: Map<string, Set<number>>
}

const pickKey = (p: GqPick) => `${p.id}|${p.suffix ?? ''}`
const levelsCache = new WeakMap<GqData, Map<string, SlotLevels>>()

/** Best score, rank-1 item and presence per level for a spec / faction / slot (built once per data set). */
function slotLevels(c: Ctx, slot: string): SlotLevels {
  let m = levelsCache.get(c.d)
  if (!m) levelsCache.set(c.d, (m = new Map()))
  const k = `${c.spec.id}|${c.faction}|${slot}`
  let v = m.get(k)
  if (!v) {
    const best: number[] = []
    const firstRank: number[] = []
    const first: string[] = []
    const present = new Map<string, Set<number>>()
    for (const p of rowsOf(c.d, c.spec.id, c.faction, slot)) {
      const key = pickKey(p)
      let set = present.get(key)
      if (!set) present.set(key, (set = new Set()))
      for (let lv = Math.max(1, p.minLevel); lv <= Math.min(60, p.maxLevel); lv++) {
        set.add(lv)
        if (!(best[lv] >= p.score)) best[lv] = p.score
        if (firstRank[lv] === undefined || p.rank < firstRank[lv]) {
          firstRank[lv] = p.rank
          first[lv] = key
        }
      }
    }
    v = { best, first, present }
    m.set(k, v)
  }
  return v
}

/**
 * How long a list row stays near the top, looking from `c.level`: its first stretch near the top that starts once it
 * can be worn (`reqLevel`) and within LONG_REACH levels – an item wearable now may only reach the top when today's
 * best drops off the list.
 */
export function staying(c: Ctx, slot: string, p: GqPick, reqLevel: number): Staying {
  const { best, first, present } = slotLevels(c, slot)
  const key = pickKey(p)
  const there = present.get(key) ?? new Set<number>()
  const near = (lv: number) => there.has(lv) && best[lv] > 0 && p.score >= LONG_NEAR * best[lv]
  const start = Math.max(c.level, reqLevel)
  const last = Math.min(60, c.level + LONG_REACH)
  let from = start
  while (from <= last && !near(from)) from++
  if (from > last) from = start
  let to = from - 1
  while (to + 1 <= 60 && near(to + 1)) to++
  let top: Staying['top'] = null
  for (let lv = from; lv <= to; lv++)
    if (first[lv] === key) {
      if (top && top.to === lv - 1) top.to = lv
      else if (!top) top = { from: lv, to: lv }
    }
  const strip: StripCell[] = []
  for (let lv = c.level; lv < c.level + STRIP_LEVELS && lv <= 60; lv++)
    strip.push(lv < reqLevel ? 'locked' : first[lv] === key ? 'top' : near(lv) ? 'near' : 'off')
  return { from, to, levels: to - from + 1, top, strip }
}

/**
 * The upgrade with the most staying power: wearable within LONG_REACH levels, better than what is worn, and near the
 * top for the most consecutive levels (ties: higher score, then sooner). Null when nothing lasts LONG_MIN levels.
 */
function longTermPick(
  c: Ctx,
  slot: string,
  worn: { gear: Gear }[],
  upgrade: (p: GqPick) => Upgrade,
  ok: ((p: GqPick) => boolean) | null = null,
): Upgrade | null {
  const wornIds = new Set(worn.map((w) => w.gear.id))
  const seen = new Set<string>()
  let best: Upgrade | null = null
  for (const p of rowsOf(c.d, c.spec.id, c.faction, slot)) {
    const key = pickKey(p)
    // a row of an earlier level band says nothing about now: wait for one that is still current
    if (p.maxLevel < c.level || seen.has(key) || wornIds.has(p.id) || (ok && !ok(p))) continue
    seen.add(key)
    const req = c.d.facts.get(p.id)?.reqLevel ?? p.minLevel
    if (req > c.level + LONG_REACH) continue
    const u = upgrade(p)
    if (u.delta <= 0.005 || u.life.levels < LONG_MIN) continue
    if (
      !best ||
      u.life.levels > best.life.levels ||
      (u.life.levels === best.life.levels &&
        (p.score > best.pick.score || (p.score === best.pick.score && u.life.from < best.life.from)))
    )
      best = u
  }
  return best
}

export interface AhUpgrade extends Upgrade {
  gqSlot: string
  /** copper, lowest listing */
  price: number
  quantity: number
  /** gain per gold */
  perGold: number
}

/** Upgrades on sale now: rows better than what is worn whose item is listed on the auction house. */
export function ahUpgrades(
  slots: SlotUpgrades[],
  prices: Record<string, { price: number; quantity: number }> | null | undefined,
  level: number,
): AhUpgrade[] {
  if (!prices) return []
  const out: AhUpgrade[] = []
  for (const s of slots) {
    const wornIds = new Set(s.worn.map((w) => w.gear.id))
    for (const u of s.rows) {
      if (u.delta <= 0 || wornIds.has(u.pick.id)) continue
      if (u.fact && u.fact.reqLevel > level) continue
      const p = prices[String(u.pick.id)]
      if (!p || !(p.price > 0)) continue
      out.push({ ...u, gqSlot: s.gqSlot, price: p.price, quantity: p.quantity, perGold: u.delta / (p.price / 10000) })
    }
  }
  return out
}

export const SOURCE_LABEL: Record<string, string> = {
  world_drop: 'World drop',
  quest_reward: 'Quest',
  vendor: 'Vendor',
  boss_drop: 'Boss drop',
  profession: 'Crafted',
  rare_npc: 'Rare mob',
  raid_trash: 'Dungeon trash',
  object_drop: 'Object',
  container: 'Container',
  fishing: 'Fishing',
  unsourced: 'Unknown source',
}
