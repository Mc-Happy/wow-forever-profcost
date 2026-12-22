// Party activity: what changed for each member (level-ups, new gear, enchants, skill milestones) from the hourly
// change logs, plus level / gear score progress with a pace and ETA line.
import { useEffect, useMemo, useState } from 'react'
import type { Character } from '../../domain/character'
import { WH_URL } from '../../domain/constants'
import { gearScore } from '../../domain/gearquest'
import {
  byDay,
  charAt,
  etaDays,
  feed,
  levelPace,
  levelSeries,
  nextMilestone,
  slotLabel,
  type FeedItem,
  type HistEntry,
  type HistEvent,
  type HistLog,
} from '../../domain/history'
import { useCharGq } from '../../state/gearquest'
import { useHistory } from '../../state/history'
import { useParty } from '../../state/party'
import { ls } from '../../state/storage'
import { classColor } from '../character/classes'

const SEEN_KEY = 'profcost.partySeen'
const QUALITY: Record<string, number> = { POOR: 0, COMMON: 1, UNCOMMON: 2, RARE: 3, EPIC: 4, LEGENDARY: 5 }

/** The party's logs, loaded alongside the members (and again after a refresh). */
export function usePartyHistory(list: Character[]) {
  const logs = useHistory((s) => s.logs)
  const version = useParty((s) => s.version)
  const key = list.map((c) => c.slug).join(',')
  useEffect(() => {
    if (key) void useHistory.getState().load(key.split(','), version > 0)
  }, [key, version])
  return useMemo(
    () => list.flatMap((c) => (logs.get(c.slug) ? [{ slug: c.slug, c, log: logs.get(c.slug) as HistLog }] : [])),
    [list, logs],
  )
}

/** When the roster was last opened (read once per page load, then moved to now): drives the "new" badges. */
export function useLastVisit(): number {
  const [since] = useState(() => Number(ls.get(SEEN_KEY) ?? 0) || 0)
  useEffect(() => {
    ls.set(SEEN_KEY, String(Math.floor(Date.now() / 1000)))
  }, [])
  return since
}

function GearName({ e, id, name }: { e: HistEntry | undefined; id: number; name: string }) {
  const q = e?.gear.find((g) => g.item?.id === id)?.quality?.type
  return (
    <a className={`q${QUALITY[q ?? ''] ?? 1}`} href={`${WH_URL}/item=${id}`} target="_blank" rel="noreferrer">
      {name}
    </a>
  )
}

/** Gear score before → after a gear change (the class's GearQuest lists at that entry's level). */
function GsChip({ c, log, at }: { c: Character; log: HistLog; at: number }) {
  const gq = useCharGq(c)
  const d = useMemo(() => {
    if (!gq.ctx || at < 1) return null
    const [a, b] = [log.entries[at - 1], log.entries[at]]
    const score = (e: HistEntry) => gearScore({ ...gq.ctx!, level: e.lvl }, charAt(c, e), gq.tips).score
    return score(b) - score(a)
  }, [gq.ctx, gq.tips, c, log, at])
  if (d == null || Math.abs(d) < 0.05) return null
  return (
    <span
      className={`tag ${d > 0 ? 'good' : 'bad'} gs-chip`}
      data-tip-text="GearQuest gear score change (0–100) from this swap, at the level it happened"
    >
      GS {d > 0 ? '+' : ''}
      {d.toFixed(1)}
    </span>
  )
}

function EventText({ it, c, log }: { it: FeedItem; c: Character; log: HistLog }) {
  const ev: HistEvent = it.ev
  const e = log.entries[it.at]
  const prev = log.entries[it.at - 1]
  switch (ev.k) {
    case 'level':
      return (
        <>
          reached <b>level {ev.to}</b>
        </>
      )
    case 'gear':
      return ev.to ? (
        <>
          new {slotLabel(ev.slot).toLowerCase()}: <GearName e={e} id={ev.to[0]} name={ev.to[1]} />
          {ev.from ? (
            <span className="muted">
              {' '}
              (was <GearName e={prev} id={ev.from[0]} name={ev.from[1]} />)
            </span>
          ) : null}{' '}
          <GsChip c={c} log={log} at={it.at} />
        </>
      ) : (
        <>unequipped {slotLabel(ev.slot).toLowerCase()}</>
      )
    case 'enchant':
      return (
        <>
          enchanted <GearName e={e} id={ev.item[0]} name={ev.item[1]} />: <span className="ench">{ev.to}</span>
        </>
      )
    case 'skill':
      return (
        <>
          {ev.prof} {ev.from} → <b>{ev.to}</b>
        </>
      )
    case 'prof_new':
      return (
        <>
          learned <b>{ev.prof}</b>
        </>
      )
    case 'spec':
      return (
        <>
          switched talents {ev.from} → <b>{ev.to}</b>
        </>
      )
  }
}

const ICON: Record<HistEvent['k'], string> = {
  level: '▲',
  gear: '⚔',
  enchant: '✦',
  skill: '⚒',
  prof_new: '⚒',
  spec: '⟲',
}

const time = (t: number) => new Date(t * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

export function ActivityFeed({ logs, since }: { logs: { slug: string; c: Character; log: HistLog }[]; since: number }) {
  const [who, setWho] = useState('')
  const [limit, setLimit] = useState(30)
  const bySlug = new Map(logs.map((l) => [l.slug, l]))
  const items = feed(who ? logs.filter((l) => l.slug === who) : logs)
  const shown = items.slice(0, limit)
  return (
    <section className="block activity">
      <div className="ph-top">
        <h3>Activity</h3>
        <select value={who} onChange={(e) => setWho(e.target.value)} aria-label="Show activity of">
          <option value="">Everyone</option>
          {logs.map((l) => (
            <option key={l.slug} value={l.slug}>
              {l.c.name}
            </option>
          ))}
        </select>
      </div>
      {!items.length ? (
        <p className="muted small">
          Nothing yet – the hourly snapshots record level-ups, new gear, enchants and skill milestones from now on.
        </p>
      ) : (
        byDay(shown).map((g) => (
          <div key={g.day} className="act-day">
            <h4>{g.day}</h4>
            <ul>
              {g.items.map((it, i) => {
                const l = bySlug.get(it.slug)!
                return (
                  <li
                    key={`${it.slug}-${it.t}-${i}`}
                    className={`act-${it.ev.k}${it.t > since && since ? ' new' : ''}`}
                  >
                    <span className="act-time muted">{time(it.t)}</span>
                    <span className="act-icon" aria-hidden="true">
                      {ICON[it.ev.k]}
                    </span>
                    <span className="act-text">
                      <b style={{ color: classColor(l.c.classId) }}>{l.c.name}</b>{' '}
                      <EventText it={it} c={l.c} log={l.log} />
                    </span>
                  </li>
                )
              })}
            </ul>
          </div>
        ))
      )}
      {items.length > limit ? (
        <button type="button" className="linkish" onClick={() => setLimit(limit + 50)}>
          Show older ({items.length - limit} more)
        </button>
      ) : null}
    </section>
  )
}

/** Small step chart of one value over time (level / gear score). */
function Spark({
  label,
  pts,
  color,
  t0,
  t1,
  fmt,
}: {
  label: string
  pts: { t: number; v: number }[]
  color: string
  t0: number
  t1: number
  fmt: (v: number) => string
}) {
  // drawn in a fixed box and stretched to the column (labels stay HTML, so text never distorts)
  const [w, h] = [200, 32]
  const vs = pts.map((p) => p.v)
  const [lo, hi] = vs.length ? [Math.min(...vs), Math.max(...vs)] : [0, 0]
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * (w - 4) + 2
  const y = (v: number) => (hi === lo ? h / 2 : h - 3 - ((v - lo) / (hi - lo)) * (h - 6))
  let d = ''
  pts.forEach((p, i) => {
    d += i ? ` H${x(p.t).toFixed(1)} V${y(p.v).toFixed(1)}` : `M${x(Math.max(t0, p.t)).toFixed(1)} ${y(p.v).toFixed(1)}`
  })
  if (pts.length) d += ` H${x(t1).toFixed(1)}`
  const [first, last] = [vs[0], vs[vs.length - 1]]
  return (
    <div className="prog-chart">
      <div className="spark-head small">
        <span className="muted">{label}</span>
        {pts.length ? (
          <span>
            {fmt(first) !== fmt(last) ? <span className="muted">{fmt(first)} → </span> : null}
            <b>{fmt(last)}</b>
          </span>
        ) : (
          <span className="muted">…</span>
        )}
      </div>
      {pts.length ? (
        <svg
          className="spark"
          viewBox={`0 0 ${w} ${h}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`${label}: ${fmt(first)} → ${fmt(last)}`}
        >
          <path d={d} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
        </svg>
      ) : null}
    </div>
  )
}

function ProgressRow({ c, log, t0, now }: { c: Character; log: HistLog; t0: number; now: number }) {
  const gq = useCharGq(c)
  const gs = useMemo(() => {
    if (!gq.ctx) return []
    const out: { t: number; v: number }[] = []
    let last = ''
    for (const e of log.entries) {
      const sig = `${e.lvl}|${e.gear.map((g) => g.item?.id).join(',')}`
      if (sig === last) continue
      last = sig
      out.push({ t: e.t, v: gearScore({ ...gq.ctx, level: e.lvl }, charAt(c, e), gq.tips).score })
    }
    return out
  }, [gq.ctx, gq.tips, c, log])
  const pace = levelPace(log, now)
  const target = nextMilestone(c.level)
  const eta = target ? etaDays(log, target, now) : null
  const color = classColor(c.classId)
  return (
    <div className="prog-row">
      <div className="prog-who">
        <b style={{ color }}>{c.name}</b>
        <div className="small muted">
          {pace ? `${pace.perDay.toFixed(1)} levels / played day` : 'no level-ups lately'}
          {eta ? ` · ≈ ${target} in ${eta} play day${eta === 1 ? '' : 's'}` : ''}
        </div>
      </div>
      <Spark label="Level" pts={levelSeries(log)} color={color} t0={t0} t1={now} fmt={(v) => String(v)} />
      <Spark label="Gear score" pts={gs} color="var(--sand)" t0={t0} t1={now} fmt={(v) => v.toFixed(0)} />
    </div>
  )
}

export function PartyProgress({ logs }: { logs: { slug: string; c: Character; log: HistLog }[] }) {
  const [now] = useState(() => Date.now() / 1000)
  const first = Math.min(...logs.map((l) => l.log.entries[0]?.t ?? now))
  const t0 = Math.max(first, now - 30 * 86400)
  return (
    <section className="block progress">
      <h3>Progress</h3>
      <p className="small muted">
        Since {new Date(t0 * 1000).toLocaleDateString()} (last 30 days at most). Pace counts days with any recorded
        change as played.
      </p>
      {logs.map((l) => (
        <ProgressRow key={l.slug} c={l.c} log={l.log} t0={t0} now={now} />
      ))}
    </section>
  )
}
