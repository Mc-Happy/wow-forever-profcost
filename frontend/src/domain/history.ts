// Party character history (backend/crates/app/src/history.rs): one entry per profile change, with the events it
// brought. Pure helpers for the Roster's activity feed and progress charts.
import type { BnetEquippedItem, CharacterJson } from '../api/types'
import { parseCharacter, type Character, type Gear } from './character'

export type HistEvent =
  | { k: 'level'; from: number; to: number; milestone?: 'mount' | 'cap' }
  | { k: 'gear'; slot: string; from: [number, string] | null; to: [number, string] | null; epic?: boolean }
  | { k: 'enchant'; slot: string; item: [number, string]; to: string }
  | { k: 'skill'; prof: string; from: number; to: number }
  | { k: 'prof_new'; prof: string; skill: number }
  | { k: 'spec'; from: string; to: string }
  | { k: 'prof_max'; prof: string; from: number; to: number }
  | { k: 'prof_lost'; prof: string }
  | { k: 'rep'; faction: string; from: string; to: string }
  | { k: 'quests'; n: number; names: string[] }
  | { k: 'mount'; name: string }
  | { k: 'achievement'; name: string; at: number }
  | { k: 'return'; days: number }
  | { k: 'hk'; to: number }
  | { k: 'boss'; name: string; dungeon: string; count: number; first: boolean }
  | { k: 'dungeons'; n: number }
  | { k: 'raids'; n: number }
  | { k: 'dungeon_deaths'; n: number }
  | { k: 'pet'; name: string; creature: string; level: number }
  | { k: 'record'; stat: string; to: number }
  | { k: 'guild'; name: string; joined: boolean }

/** One reading of the fast-moving counters (added only when one of them moved). */
export interface Pulse {
  t: number
  lvl: number
  /** XP into the current level */
  xp?: number
  /** completed quests */
  q?: number
  hk?: number
  /** last login, epoch s */
  login?: number
  ev?: HistEvent[]
}

/** Feed filter groups. */
export const KIND_GROUP: Record<HistEvent['k'], 'progress' | 'gear' | 'prof' | 'dungeon' | 'world' | 'social'> = {
  level: 'progress',
  spec: 'progress',
  achievement: 'progress',
  gear: 'gear',
  enchant: 'gear',
  skill: 'prof',
  prof_new: 'prof',
  prof_max: 'prof',
  prof_lost: 'prof',
  rep: 'world',
  quests: 'world',
  mount: 'world',
  hk: 'world',
  return: 'social',
  boss: 'dungeon',
  dungeons: 'dungeon',
  raids: 'dungeon',
  dungeon_deaths: 'dungeon',
  pet: 'world',
  record: 'progress',
  guild: 'social',
}

export interface HistEntry {
  /** epoch seconds */
  t: number
  lvl: number
  spec: [string, number][]
  gear: BnetEquippedItem[]
  /** profession → [skill, max] */
  prof: Record<string, [number, number]>
  ev?: HistEvent[]
}

export interface HistLog {
  v: number
  /** last time the character was seen (epoch s) */
  seen: number
  entries: HistEntry[]
  /** XP / quests / honor / login readings (absent in logs from before they were recorded) */
  pulse?: Pulse[]
}

export interface FeedItem {
  slug: string
  /** epoch seconds */
  t: number
  ev: HistEvent
  /** index of the entry in its log (gear events: the entry with the new gear); -1 for pulse events */
  at: number
}

const DAY = 86400

const QUEST_NAMES = 8

/** Events of one day that merge into one feed line (null = never merged). First kills always stand alone. */
function mergeKey(ev: HistEvent): string | null {
  switch (ev.k) {
    case 'quests':
    case 'dungeons':
    case 'raids':
    case 'dungeon_deaths':
      return ev.k
    case 'boss':
      return ev.first ? null : `boss|${ev.name}|${ev.dungeon}`
    default:
      return null
  }
}

function mergeEv(a: HistEvent, b: HistEvent): HistEvent {
  if (a.k === 'quests' && b.k === 'quests')
    return { k: 'quests', n: a.n + b.n, names: [...a.names, ...b.names].slice(0, QUEST_NAMES) }
  if ((a.k === 'dungeons' || a.k === 'raids' || a.k === 'dungeon_deaths') && b.k === a.k)
    return { k: a.k, n: a.n + b.n }
  return b // a repeat boss kill: the latest count
}

/** Normalized dungeon name for matching statistics to the dungeon list ("The Deadmines" = "Deadmines"). */
export function dungeonKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/^the\s+/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** Who killed which bosses, per dungeon (normalized key → member slug → [{boss, kills}]). */
export function bossKills(
  members: { slug: string; bosses?: [string, string, number][] }[],
): Map<string, Map<string, { boss: string; kills: number }[]>> {
  const out = new Map<string, Map<string, { boss: string; kills: number }[]>>()
  for (const m of members)
    for (const [boss, dungeon, kills] of m.bosses ?? []) {
      if (kills <= 0) continue
      const d = dungeonKey(dungeon)
      const per = out.get(d) ?? new Map<string, { boss: string; kills: number }[]>()
      per.set(m.slug, [...(per.get(m.slug) ?? []), { boss, kills }])
      out.set(d, per)
    }
  return out
}

/**
 * Every event of the given logs, newest first (optionally only after `since`, epoch s). Achievements sit at their
 * completion time; a member's quest events of one day merge into one line.
 */
export function feed(logs: { slug: string; log: HistLog }[], since = 0): FeedItem[] {
  const out: FeedItem[] = []
  for (const { slug, log } of logs) {
    log.entries.forEach((e, at) => {
      if (e.t <= since) return
      for (const ev of e.ev ?? []) out.push({ slug, t: e.t, ev, at })
    })
    // one line per member and day for counters (quests, runs, deaths) and repeat kills of the same boss
    const daily = new Map<string, FeedItem>()
    for (const p of log.pulse ?? []) {
      if (p.t <= since) continue
      for (const ev of p.ev ?? []) {
        const key = mergeKey(ev)
        if (key) {
          const k = `${dayKey(p.t)}|${key}`
          const it = daily.get(k)
          if (it) {
            it.ev = mergeEv(it.ev, ev)
            it.t = p.t
          } else {
            const fresh: FeedItem = { slug, t: p.t, ev: { ...ev }, at: -1 }
            daily.set(k, fresh)
            out.push(fresh)
          }
        } else {
          const t = ev.k === 'achievement' && ev.at > 0 && ev.at <= p.t ? ev.at : p.t
          out.push({ slug, t, ev, at: -1 })
        }
      }
    }
  }
  // newest first; inside one snapshot keep the backend's order
  return out.sort((a, b) => b.t - a.t)
}

/** The level a log shows at time t (null before its first entry). */
export function levelAt(log: HistLog, t: number): number | null {
  let lvl: number | null = null
  for (const e of log.entries) if (e.t <= t) lvl = e.lvl
  return lvl
}

/** Race notes for a level-up: it takes the sole party lead, and/or passes members who were ahead. */
export interface Race {
  lead: boolean
  passed: string[]
}

/**
 * Party race notes per level-up feed item (keyed `slug|t`). Only members whose logs reach back to the moment count;
 * `name` maps a slug to the display name.
 */
export function partyRaces(logs: { slug: string; log: HistLog }[], name: (slug: string) => string): Map<string, Race> {
  const out = new Map<string, Race>()
  if (logs.length < 2) return out
  for (const { slug, log } of logs)
    for (const e of log.entries)
      for (const ev of e.ev ?? []) {
        if (ev.k !== 'level' || ev.to <= ev.from) continue
        const others = logs
          .filter((o) => o.slug !== slug)
          .map((o) => ({ slug: o.slug, lvl: levelAt(o.log, e.t) }))
          .filter((o): o is { slug: string; lvl: number } => o.lvl != null)
        if (!others.length) continue
        const best = Math.max(...others.map((o) => o.lvl))
        const lead = others.length === logs.length - 1 && ev.from <= best && ev.to > best
        const passed = others.filter((o) => o.lvl > ev.from && o.lvl < ev.to).map((o) => name(o.slug))
        if (lead || passed.length) out.set(`${slug}|${e.t}`, { lead, passed })
      }
  return out
}

/** A member's events from one snapshot (one play session, usually seen after logout). */
export interface Session {
  slug: string
  /** epoch seconds */
  t: number
  /** the log entry the snapshot added (-1 when only pulse events came with it) */
  at: number
  items: FeedItem[]
}

/**
 * Feed items grouped per member and snapshot time, in order of first appearance (so newest first). Keyed, not by
 * adjacency: members recorded in the same hourly run share a time.
 */
export function sessions(items: FeedItem[]): Session[] {
  const m = new Map<string, Session>()
  for (const it of items) {
    const k = `${it.slug}|${it.t}`
    const s = m.get(k)
    if (s) {
      s.items.push(it)
      if (s.at < 0) s.at = it.at
    } else m.set(k, { slug: it.slug, t: it.t, at: it.at, items: [it] })
  }
  return [...m.values()]
}

/** `prev` with only `slot` swapped for what `next` wears there (removed when `next` has none), at `next`'s level. */
export function withSlot(prev: HistEntry, next: HistEntry, slot: string): HistEntry {
  const put = next.gear.find((g) => g.slot?.type === slot)
  const gear = prev.gear.filter((g) => g.slot?.type !== slot)
  return { ...prev, lvl: next.lvl, gear: put ? [...gear, put] : gear }
}

/** Feed items (or sessions) grouped by local calendar day (newest day first). */
export function byDay<T extends { t: number }>(items: T[]): { day: string; items: T[] }[] {
  const groups = new Map<string, T[]>()
  for (const it of items) {
    const day = new Date(it.t * 1000).toLocaleDateString(undefined, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    })
    const g = groups.get(day)
    if (g) g.push(it)
    else groups.set(day, [it])
  }
  return [...groups].map(([day, items]) => ({ day, items }))
}

/** The gear worn at an entry, parsed like the live armory. */
export function gearAt(e: HistEntry): Gear[] {
  const j = {
    slug: '',
    fetchedAt: e.t,
    profile: { name: '', level: e.lvl },
    equipment: { equipped_items: e.gear },
    statistics: null,
    specializations: null,
    professions: null,
  } satisfies CharacterJson
  return parseCharacter(j).gear
}

/** The character as it was at an entry (level and gear; the rest is today's). */
export function charAt(c: Character, e: HistEntry): Character {
  return { ...c, level: e.lvl, gear: gearAt(e) }
}

/** Level over time: one point per level change, plus the last sighting. */
export function levelSeries(log: HistLog): { t: number; v: number }[] {
  const pts: { t: number; v: number }[] = []
  for (const e of log.entries) if (!pts.length || pts[pts.length - 1].v !== e.lvl) pts.push({ t: e.t, v: e.lvl })
  const last = log.entries[log.entries.length - 1]
  if (last && log.seen > pts[pts.length - 1].t) pts.push({ t: log.seen, v: last.lvl })
  return pts
}

/** Local day key of an epoch-seconds time. */
function dayKey(t: number) {
  return new Date(t * 1000).toDateString()
}

/** XP needed to go from level N to N+1 (index N), classic 1–59. */
export const XP_TO_LEVEL = [
  0, 400, 900, 1400, 2100, 2800, 3600, 4500, 5400, 6500, 7600, 8800, 10100, 11400, 12900, 14400, 16000, 17700, 19400,
  21300, 23200, 25200, 27300, 29400, 31700, 34000, 36400, 38900, 41400, 44300, 47400, 50800, 54500, 58600, 62800, 67100,
  71600, 76100, 80800, 85700, 90700, 95800, 101000, 106300, 111800, 117500, 123200, 129100, 135100, 141200, 147500,
  153900, 160400, 167100, 173900, 180800, 187900, 195000, 202300, 209800,
]

/** Total XP earned at a level plus XP into it. */
export function totalXp(lvl: number, xp = 0): number {
  let s = xp
  for (let l = 1; l < Math.min(lvl, XP_TO_LEVEL.length); l++) s += XP_TO_LEVEL[l]
  return s
}

/** Days with a login (each distinct last-login reading is a session) in the last `windowDays`. */
export function playedDays(log: HistLog, now: number, windowDays = 14): number {
  const from = now - windowDays * DAY
  const days = new Set<string>()
  for (const p of log.pulse ?? []) if (p.login && p.login >= from) days.add(dayKey(p.login))
  return days.size
}

/** The latest last-login reading (epoch s), if any. */
export function lastOnline(log: HistLog): number | null {
  const ps = log.pulse ?? []
  for (let i = ps.length - 1; i >= 0; i--) if (ps[i].login) return ps[i].login!
  return null
}

/** "just now" / "5 h ago" / "3 d ago" for a past epoch-seconds time. */
export function agoText(t: number, now: number): string {
  const s = Math.max(0, now - t)
  if (s < 3600) return 'within the hour'
  if (s < 2 * DAY) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / DAY)} d ago`
}

/**
 * XP pace over the last `windowDays`: XP gained per day that saw XP move. Null with fewer than two XP readings or
 * no gain.
 */
export function xpPace(log: HistLog, now: number, windowDays = 14): { perDay: number; days: number } | null {
  const from = now - windowDays * DAY
  const pts = (log.pulse ?? []).filter((p) => p.t >= from && p.xp != null)
  if (pts.length < 2) return null
  const gained = totalXp(pts[pts.length - 1].lvl, pts[pts.length - 1].xp) - totalXp(pts[0].lvl, pts[0].xp)
  const days = new Set<string>()
  for (let i = 1; i < pts.length; i++)
    if (totalXp(pts[i].lvl, pts[i].xp) !== totalXp(pts[i - 1].lvl, pts[i - 1].xp)) days.add(dayKey(pts[i].t))
  if (gained <= 0 || !days.size) return null
  return { perDay: gained / days.size, days: days.size }
}

/**
 * Leveling pace over the last `windowDays`: levels gained per played day (a day with any recorded change counts as
 * played). Null without at least one level gained in the window.
 */
export function levelPace(
  log: HistLog,
  now: number,
  windowDays = 14,
): { perDay: number; days: number; gained: number } | null {
  const from = now - windowDays * DAY
  const inWin = log.entries.filter((e) => e.t >= from)
  if (!inWin.length) return null
  const before = [...log.entries].reverse().find((e) => e.t < from)
  const start = before?.lvl ?? inWin[0].lvl
  const gained = inWin[inWin.length - 1].lvl - start
  const days = new Set(inWin.map((e) => dayKey(e.t))).size
  if (gained <= 0 || !days) return null
  return { perDay: gained / days, days, gained }
}

/** Played days until `target` at the recent pace: XP-based when XP readings exist, else levels per day. */
export function etaDays(log: HistLog, target: number, now: number): number | null {
  const last = log.entries[log.entries.length - 1]
  if (!last || last.lvl >= target) return null
  const xp = xpPace(log, now)
  const lastP = log.pulse?.length ? log.pulse[log.pulse.length - 1] : null
  if (xp && lastP?.xp != null) {
    const left = totalXp(target) - totalXp(lastP.lvl, lastP.xp)
    return left > 0 ? Math.ceil(left / xp.perDay) : null
  }
  const p = levelPace(log, now)
  return p ? Math.ceil((target - last.lvl) / p.perDay) : null
}

/** The next milestone worth a heads-up: 40 (mount), then 60 (cap); null at 60. */
export function nextMilestone(level: number): number | null {
  return level < 40 ? 40 : level < 60 ? 60 : null
}

/** Display name of a Blizzard slot type: MAIN_HAND → Main hand. */
export function slotLabel(s: string): string {
  const t = s.replace(/_/g, ' ').toLowerCase()
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/** Count of events since `since` per member (the "since your last visit" badges). */
export function newSince(logs: { slug: string; log: HistLog }[], since: number): Map<string, number> {
  const m = new Map<string, number>()
  for (const it of feed(logs, since)) m.set(it.slug, (m.get(it.slug) ?? 0) + 1)
  return m
}
