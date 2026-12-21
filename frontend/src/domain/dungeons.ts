// Party dungeon picker: GearQuest upgrades of every member grouped by where they drop (dungeon → boss), so the party
// can see which dungeon is worth running and who each drop is for. Inputs are GearQuest's per-slot upgrade lists
// (gearquest.ts `slotUpgrades`); the dungeon list and its level band come from the addon's item facts.
import type { GqData, GqFact, Upgrade } from './gearquest'

export interface DungeonInfo {
  name: string
  /** typical required level of its drops (10th–90th percentile) */
  lo: number
  hi: number
  raid: boolean
}

/** Raids (40 / 20 players) – hidden unless asked for. Forever's Hyjal Summit drops level-60 epics like a raid. */
export const RAIDS = new Set([
  "Onyxia's Lair",
  'Molten Core',
  'Blackwing Lair',
  "Zul'Gurub",
  "Ruins of Ahn'Qiraj",
  "Temple of Ahn'Qiraj",
  'Naxxramas',
  'Hyjal Summit',
])

/** Bucket for dungeon-quest rewards whose dungeon the quest text doesn't name. */
export const QUEST_BUCKET = 'Dungeon quests'

const instanced = (f: GqFact) =>
  !!f.zone &&
  !f.zoneOpen &&
  ((f.sourceType === 'boss_drop' && !/^world drop/i.test(f.instructions)) || f.sourceType === 'raid_trash')

function pct(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)))]
}

const catMemo = new WeakMap<GqData, Map<string, number[]>>()
function levelsOf(d: GqData): Map<string, number[]> {
  let m = catMemo.get(d)
  if (!m) {
    m = new Map()
    for (const f of d.facts.values()) {
      if (!instanced(f)) continue
      const l = m.get(f.zone!) ?? []
      if (f.reqLevel > 0) l.push(f.reqLevel)
      m.set(f.zone!, l)
    }
    catMemo.set(d, m)
  }
  return m
}

/** Dungeons (and raids) named by the loaded classes' boss drops, with their level band. */
export function dungeonCatalogue(datas: GqData[]): Map<string, DungeonInfo> {
  const all = new Map<string, number[]>()
  for (const d of datas) for (const [z, ls] of levelsOf(d)) all.set(z, [...(all.get(z) ?? []), ...ls])
  const out = new Map<string, DungeonInfo>()
  for (const [name, ls] of all) {
    const s = [...ls].sort((a, b) => a - b)
    out.set(name, { name, lo: s.length ? pct(s, 0.1) : 0, hi: s.length ? pct(s, 0.9) : 0, raid: RAIDS.has(name) })
  }
  return out
}

/** The dungeon a quest reward belongs to, when its quest text names one (longest name first). */
export function dungeonOfQuest(f: GqFact | null, names: string[]): string | null {
  if (!f) return null
  const text = `${f.questName ?? ''} ${f.instructions} ${f.zone ?? ''}`
  return [...names].sort((a, b) => b.length - a.length).find((n) => text.includes(n)) ?? null
}

export interface Drop {
  slug: string
  up: Upgrade
  dungeon: string
  /** boss name, "Trash", or "Quest: …" */
  boss: string
  quest: boolean
  /** needs a few more levels (wearable within the reach) */
  soon: boolean
  /** gear score points it adds (0–100 scale); 0 when unknown */
  gs: number
}

/** One member's upgrades that come from a dungeon (drops within `reach` levels above theirs count as "soon"). */
export function memberDrops(
  slug: string,
  level: number,
  d: GqData,
  slots: { rows: Upgrade[] }[],
  cat: Map<string, DungeonInfo>,
  reach: number,
): Drop[] {
  const names = [...cat.keys()]
  const best = new Map<number, Drop>()
  for (const s of slots)
    for (const up of s.rows) {
      if (up.delta <= 0) continue
      const f = up.fact
      const req = f?.reqLevel || up.pick.minLevel
      if (req > level + reach) continue
      let dungeon: string | null = null
      let boss = ''
      let quest = false
      if (f && instanced(f) && cat.has(f.zone!)) {
        dungeon = f.zone!
        boss = f.sourceType === 'raid_trash' ? 'Trash' : (f.npc ?? 'Boss')
      } else if (d.instanceRewards.has(up.pick.id)) {
        dungeon = dungeonOfQuest(f, names) ?? QUEST_BUCKET
        boss = `Quest: ${f?.questName ?? 'dungeon quest'}`
        quest = true
      }
      if (!dungeon) continue
      const drop: Drop = { slug, up, dungeon, boss, quest, soon: req > level, gs: up.gs?.gain ?? 0 }
      const prev = best.get(up.pick.id)
      if (!prev || drop.gs > prev.gs || (drop.gs === prev.gs && up.delta > prev.up.delta)) best.set(up.pick.id, drop)
    }
  return [...best.values()]
}

export interface MemberGain {
  slug: string
  /** gear score gained: the best drop per slot, summed */
  gs: number
  /** slots it upgrades */
  slots: number
  drops: Drop[]
}

export interface DungeonRank {
  name: string
  info: DungeonInfo | null
  gs: number
  slots: number
  members: MemberGain[]
  bosses: { boss: string; drops: Drop[] }[]
  /** members whose level is at least the band's low end − 2 */
  fit: 'all' | 'some' | 'none'
}

/** Dungeons ranked by the party's summed gear score gain (raids only with `raids`). */
export function rankDungeons(
  members: { slug: string; level: number }[],
  drops: Drop[],
  cat: Map<string, DungeonInfo>,
  opts: { raids: boolean },
): DungeonRank[] {
  const byDungeon = new Map<string, Drop[]>()
  for (const x of drops) byDungeon.set(x.dungeon, [...(byDungeon.get(x.dungeon) ?? []), x])
  const out: DungeonRank[] = []
  for (const [name, list] of byDungeon) {
    const info = cat.get(name) ?? null
    if (info?.raid && !opts.raids) continue
    const ms: MemberGain[] = members.map((m) => {
      const mine = list.filter((x) => x.slug === m.slug)
      const perSlot = new Map<string, number>()
      for (const x of mine) perSlot.set(x.up.pick.slot, Math.max(perSlot.get(x.up.pick.slot) ?? 0, x.gs))
      return {
        slug: m.slug,
        gs: [...perSlot.values()].reduce((a, b) => a + b, 0),
        slots: perSlot.size,
        drops: [...mine].sort((a, b) => b.gs - a.gs),
      }
    })
    const bosses = new Map<string, Drop[]>()
    for (const x of list) bosses.set(x.boss, [...(bosses.get(x.boss) ?? []), x])
    const fits = info ? members.filter((m) => m.level >= info.lo - 2).length : members.length
    out.push({
      name,
      info,
      gs: ms.reduce((a, m) => a + m.gs, 0),
      slots: ms.reduce((a, m) => a + m.slots, 0),
      members: ms,
      bosses: [...bosses]
        .map(([boss, ds]) => ({ boss, drops: [...ds].sort((a, b) => b.gs - a.gs) }))
        .sort((a, b) => b.drops[0].gs - a.drops[0].gs),
      fit: fits === members.length ? 'all' : fits ? 'some' : 'none',
    })
  }
  return out.sort((a, b) => b.gs - a.gs || b.slots - a.slots)
}

/** Loot check: every member a named item upgrades (case-insensitive substring of the item name). */
export function lootCheck(drops: Drop[], query: string): Drop[] {
  const q = query.trim().toLowerCase()
  if (q.length < 3) return []
  return drops.filter((x) => (x.up.fact?.name ?? '').toLowerCase().includes(q)).sort((a, b) => b.gs - a.gs)
}
