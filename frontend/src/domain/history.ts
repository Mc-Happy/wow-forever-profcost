// Party character history (backend/crates/app/src/history.rs): one entry per profile change, with the events it
// brought. Pure helpers for the Roster's activity feed and progress charts.
import type { BnetEquippedItem, CharacterJson } from '../api/types'
import { parseCharacter, type Character, type Gear } from './character'

export type HistEvent =
  | { k: 'level'; from: number; to: number }
  | { k: 'gear'; slot: string; from: [number, string] | null; to: [number, string] | null }
  | { k: 'enchant'; slot: string; item: [number, string]; to: string }
  | { k: 'skill'; prof: string; from: number; to: number }
  | { k: 'prof_new'; prof: string; skill: number }
  | { k: 'spec'; from: string; to: string }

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
}

export interface FeedItem {
  slug: string
  /** epoch seconds */
  t: number
  ev: HistEvent
  /** index of the entry in its log (gear events: the entry with the new gear) */
  at: number
}

const DAY = 86400

/** Every event of the given logs, newest first (optionally only after `since`, epoch s). */
export function feed(logs: { slug: string; log: HistLog }[], since = 0): FeedItem[] {
  const out: FeedItem[] = []
  for (const { slug, log } of logs)
    log.entries.forEach((e, at) => {
      if (e.t <= since) return
      for (const ev of e.ev ?? []) out.push({ slug, t: e.t, ev, at })
    })
  // newest first; inside one snapshot keep the backend's order
  return out.sort((a, b) => b.t - a.t)
}

/** Feed items grouped by local calendar day (newest day first). */
export function byDay(items: FeedItem[]): { day: string; items: FeedItem[] }[] {
  const groups = new Map<string, FeedItem[]>()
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
const dayKey = (t: number) => new Date(t * 1000).toDateString()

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

/** Played days until `target` at the recent pace (null when unknown or already there). */
export function etaDays(log: HistLog, target: number, now: number): number | null {
  const last = log.entries[log.entries.length - 1]
  if (!last || last.lvl >= target) return null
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
