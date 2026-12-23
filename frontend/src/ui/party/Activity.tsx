// Party activity: what changed for each member (level-ups, new gear, enchants, skills, reputations, quests, mounts,
// achievements …) from the hourly change logs, plus level / gear score progress with an XP pace and ETA line.
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Character } from '../../domain/character'
import { WH_URL } from '../../domain/constants'
import { gearScore } from '../../domain/gearquest'
import {
  byDay,
  charAt,
  etaDays,
  feed,
  KIND_GROUP,
  levelPace,
  levelSeries,
  nextMilestone,
  partyRaces,
  playedDays,
  sessions,
  slotLabel,
  withSlot,
  xpPace,
  type FeedItem,
  type HistEntry,
  type HistEvent,
  type HistLog,
  type Race,
  type Session,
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

/** Gear score from `a` → `b` (the class's GearQuest lists at each entry's level). */
function GsChip({ c, a, b, tip }: { c: Character; a: HistEntry; b: HistEntry; tip: string }) {
  const gq = useCharGq(c)
  const d = useMemo(() => {
    if (!gq.ctx) return null
    const score = (e: HistEntry) => gearScore({ ...gq.ctx!, level: e.lvl }, charAt(c, e), gq.tips).score
    return score(b) - score(a)
  }, [gq.ctx, gq.tips, c, a, b])
  if (d == null || Math.abs(d) < 0.05) return null
  return (
    <span className={`tag ${d > 0 ? 'good' : 'bad'} gs-chip`} data-tip-text={tip}>
      GS {d > 0 ? '+' : ''}
      {d.toFixed(1)}
    </span>
  )
}

const TOTAL_TIP = 'GearQuest gear score change (0–100) from this snapshot, at the level it happened'
const SESSION_TIP =
  'GearQuest gear score change (0–100) over the whole session. The per-item numbers can differ a little from the sum: a level-up shifts the lists and weapons score as one set.'
const ITEM_TIP = 'GearQuest gear score change (0–100) from this item alone, at the level it happened'

/** The snapshot total (the entry against the one before it). */
function TotalGs({ c, log, at, tip = TOTAL_TIP }: { c: Character; log: HistLog; at: number; tip?: string }) {
  if (at < 1 || !log.entries[at]) return null
  return <GsChip c={c} a={log.entries[at - 1]} b={log.entries[at]} tip={tip} />
}

/** One slot's share: the previous gear with only this slot swapped. */
function SlotGs({ c, log, at, slot }: { c: Character; log: HistLog; at: number; slot: string }) {
  const pair = useMemo(() => {
    if (at < 1 || !log.entries[at]) return null
    const [prev, e] = [log.entries[at - 1], log.entries[at]]
    return { a: { ...prev, lvl: e.lvl }, b: withSlot(prev, e, slot) }
  }, [log, at, slot])
  if (!pair) return null
  return <GsChip c={c} a={pair.a} b={pair.b} tip={ITEM_TIP} />
}

const MILESTONE = { mount: '🐎 mount time', cap: '🏆 max level' } as const

function RaceNote({ race }: { race: Race | undefined }) {
  if (!race) return null
  return (
    <>
      {race.lead ? (
        <span className="tag good" data-tip-text="Now the highest level in the party">
          🥇 party lead
        </span>
      ) : null}
      {race.passed.length ? <span className="muted"> – passed {race.passed.join(', ')}</span> : null}
    </>
  )
}

function EventText({
  it,
  c,
  log,
  race,
  inSession = false,
}: {
  it: FeedItem
  c: Character
  log: HistLog
  race?: Race
  /** inside a multi-event session: gear lines show their own share (the header has the total) */
  inSession?: boolean
}) {
  const ev: HistEvent = it.ev
  const e = it.at >= 0 ? log.entries[it.at] : undefined
  const prev = it.at > 0 ? log.entries[it.at - 1] : undefined
  switch (ev.k) {
    case 'level':
      return (
        <>
          reached <b>level {ev.to}</b>{' '}
          {ev.milestone ? <span className="tag good">{MILESTONE[ev.milestone]}</span> : null} <RaceNote race={race} />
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
          {ev.epic ? <span className="tag good">💜 first epic</span> : null}{' '}
          {inSession ? <SlotGs c={c} log={log} at={it.at} slot={ev.slot} /> : <TotalGs c={c} log={log} at={it.at} />}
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
    case 'prof_max':
      return (
        <>
          trained {ev.prof} up to <b>{ev.to}</b>
        </>
      )
    case 'prof_lost':
      return <>unlearned {ev.prof}</>
    case 'rep':
      return (
        <>
          {ev.faction}: {ev.from} → <b>{ev.to}</b>
        </>
      )
    case 'quests':
      return (
        <span data-tip-text={ev.names.length ? ev.names.join(' · ') + (ev.n > ev.names.length ? ' …' : '') : undefined}>
          completed <b>{ev.n}</b> quest{ev.n === 1 ? '' : 's'}
          {ev.names.length ? (
            <span className="muted">
              {' '}
              ({ev.names.slice(0, 2).join(', ')}
              {ev.n > 2 ? ' …' : ''})
            </span>
          ) : null}
        </span>
      )
    case 'mount':
      return (
        <>
          new mount: <b>{ev.name}</b>
        </>
      )
    case 'achievement':
      return (
        <>
          achievement: <b>{ev.name}</b>
        </>
      )
    case 'return':
      return (
        <>
          is back after <b>{ev.days} days</b> away
        </>
      )
    case 'hk':
      return (
        <>
          reached <b>{ev.to}</b> honorable kills
        </>
      )
    case 'boss':
      return (
        <>
          killed <b>{ev.name}</b> <span className="muted">({ev.dungeon})</span>{' '}
          {ev.first ? (
            <span className="tag good">first kill</span>
          ) : (
            <span className="muted" data-tip-text="Kills in total">
              ×{ev.count}
            </span>
          )}
        </>
      )
    case 'dungeons':
      return (
        <>
          ran <b>{ev.n}</b> dungeon{ev.n === 1 ? '' : 's'}
        </>
      )
    case 'raids':
      return (
        <>
          ran <b>{ev.n}</b> raid{ev.n === 1 ? '' : 's'}
        </>
      )
    case 'dungeon_deaths':
      return <>died {ev.n}× in dungeons</>
    case 'pet':
      return (
        <>
          tamed <b>{ev.name}</b> <span className="muted">({ev.creature})</span>
        </>
      )
    case 'record':
      return (
        <>
          passed <b>{ev.to.toLocaleString('en-GB')}</b> {RECORD_LABEL[ev.stat] ?? ev.stat}
        </>
      )
    case 'guild':
      return ev.joined ? (
        <>
          joined <b>&lt;{ev.name}&gt;</b>
        </>
      ) : (
        <>left &lt;{ev.name}&gt;</>
      )
  }
}

/** What a record milestone counts (RECORD_STEPS in history.rs). */
const RECORD_LABEL: Record<string, string> = {
  kills: 'kills',
  kb: 'killing blows',
  deaths: 'deaths',
  flights: 'flights taken',
  hearths: 'hearthstone uses',
  fish: 'fish caught',
  critters: 'critters killed',
}

const ICON: Record<HistEvent['k'], string> = {
  level: '▲',
  gear: '⚔',
  enchant: '✦',
  skill: '⚒',
  prof_new: '⚒',
  spec: '⟲',
  prof_max: '⚒',
  prof_lost: '⚒',
  rep: '⚑',
  quests: '❖',
  mount: '🐎',
  achievement: '★',
  return: '👋',
  hk: '☠',
  boss: '☗',
  dungeons: '⛫',
  raids: '⛫',
  dungeon_deaths: '✝',
  pet: '🐾',
  record: '★',
  guild: '⚑',
}

const GROUPS = [
  ['progress', 'Progress'],
  ['gear', 'Gear'],
  ['prof', 'Professions'],
  ['dungeon', 'Dungeons'],
  ['world', 'World'],
  ['social', 'Comings & goings'],
] as const
type Group = (typeof GROUPS)[number][0]
/** The hidden kinds are stored (not the shown ones), so groups added later show up by default. */
const HIDDEN_KEY = 'profcost.activityHidden'

function loadGroups(): Set<Group> {
  const hidden = new Set((ls.get(HIDDEN_KEY) ?? '').split(','))
  return new Set(GROUPS.map((g) => g[0]).filter((g) => !hidden.has(g)))
}

const time = (t: number) => new Date(t * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

export function ActivityFeed({ logs, since }: { logs: { slug: string; c: Character; log: HistLog }[]; since: number }) {
  const [who, setWho] = useState('')
  const [limit, setLimit] = useState(30)
  const [groups, setGroups] = useState(loadGroups)
  const bySlug = new Map(logs.map((l) => [l.slug, l]))
  const races = useMemo(() => partyRaces(logs, (s) => logs.find((l) => l.slug === s)?.c.name ?? s), [logs])
  const all = feed(who ? logs.filter((l) => l.slug === who) : logs)
  const items = all.filter((it) => groups.has(KIND_GROUP[it.ev.k]))
  const grouped = sessions(items)
  // whole sessions, up to `limit` events (at least one session)
  const shown: Session[] = []
  let count = 0
  for (const s of grouped) {
    if (shown.length && count + s.items.length > limit) break
    shown.push(s)
    count += s.items.length
  }
  const toggle = (g: Group) => {
    const next = new Set(groups)
    if (next.has(g)) next.delete(g)
    else next.add(g)
    setGroups(next)
    ls.set(
      HIDDEN_KEY,
      GROUPS.map((x) => x[0])
        .filter((x) => !next.has(x))
        .join(','),
    )
  }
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
      <div className="act-filter" role="group" aria-label="Show event kinds">
        {GROUPS.map(([g, label]) => (
          <label key={g} className="fchip">
            <input type="checkbox" checked={groups.has(g)} onChange={() => toggle(g)} />
            {label}
          </label>
        ))}
      </div>
      {!items.length ? (
        <p className="muted small">
          {all.length
            ? 'Nothing in the selected kinds.'
            : 'Nothing yet – the hourly snapshots record level-ups, gear, enchants, skills, reputations, quests, dungeons, mounts and achievements from now on.'}
        </p>
      ) : (
        byDay(shown).map((g) => (
          <div key={g.day} className="act-day">
            <h4>{g.day}</h4>
            <ul>
              {g.items.map((s) => {
                const l = bySlug.get(s.slug)!
                const isNew = s.t > since && since ? ' new' : ''
                const who = <b style={{ color: classColor(l.c.classId) }}>{l.c.name}</b>
                const race = races.get(`${s.slug}|${s.t}`)
                if (s.items.length === 1) {
                  const it = s.items[0]
                  return (
                    <li key={`${s.slug}-${s.t}`} className={`act-${it.ev.k}${isNew}`}>
                      <span className="act-time muted">{time(it.t)}</span>
                      <span className="act-icon" aria-hidden="true">
                        {ICON[it.ev.k]}
                      </span>
                      <span className="act-text">
                        {who} <EventText it={it} c={l.c} log={l.log} race={race} />
                      </span>
                    </li>
                  )
                }
                const hasGear = s.items.some((it) => it.ev.k === 'gear')
                return (
                  <li key={`${s.slug}-${s.t}`} className={`act-session${isNew}`}>
                    <span className="act-time muted">{time(s.t)}</span>
                    <span className="act-icon" aria-hidden="true">
                      ◆
                    </span>
                    <span className="act-text">
                      {who} <span className="muted">· {s.items.length} changes</span>{' '}
                      {hasGear ? <TotalGs c={l.c} log={l.log} at={s.at} tip={SESSION_TIP} /> : null}
                    </span>
                    <ul>
                      {s.items.map((it, i) => (
                        <li key={i} className={`act-${it.ev.k}`}>
                          <span className="act-icon" aria-hidden="true">
                            {ICON[it.ev.k]}
                          </span>
                          <span className="act-text">
                            <EventText it={it} c={l.c} log={l.log} race={race} inSession />
                          </span>
                        </li>
                      ))}
                    </ul>
                  </li>
                )
              })}
            </ul>
          </div>
        ))
      )}
      {items.length > count ? (
        <button type="button" className="linkish" onClick={() => setLimit(count + 50)}>
          Show older ({items.length - count} more)
        </button>
      ) : null}
    </section>
  )
}

/** Tooltip date: the day only (the chart itself still steps at each snapshot). */
const when = (t: number) =>
  new Date(t * 1000).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
const shortDay = (t: number) => new Date(t * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

/** Gap to the party's best ("−7"), with who leads; nothing for the leader. */
function Gap({ diff, lead, unit }: { diff: number; lead: string; unit: string }) {
  if (diff <= 0) return null
  return (
    <span className="gap" data-tip-text={`${diff} ${unit} behind ${lead}`}>
      −{diff}
    </span>
  )
}

/**
 * Small step chart of one value over time (level / gear score). Hover (or touch) shows the date and the value at
 * that moment; the start date and "now" sit under the line.
 */
function Spark({
  label,
  pts,
  color,
  t0,
  t1,
  fmt,
  gap,
}: {
  label: string
  pts: { t: number; v: number }[]
  color: string
  t0: number
  t1: number
  fmt: (v: number) => string
  gap?: React.ReactNode
}) {
  const [hover, setHover] = useState<{ f: number; t: number; v: number; at: number } | null>(null)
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
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
    const t = t0 + f * (t1 - t0)
    // the value in effect at t: the last change at or before it
    let i = -1
    pts.forEach((p, k) => {
      if (p.t <= t) i = k
    })
    if (i < 0) return setHover(null)
    setHover({ f, t, v: pts[i].v, at: pts[i].t })
  }
  return (
    <div className="prog-chart">
      <div className="spark-head small">
        <span className="muted">{label}</span>
        {pts.length ? (
          <span>
            {fmt(first) !== fmt(last) ? <span className="muted">{fmt(first)} → </span> : null}
            <b>{fmt(last)}</b>
            {gap}
          </span>
        ) : (
          <span className="muted">…</span>
        )}
      </div>
      {pts.length ? (
        <div className="spark-box" onPointerMove={move} onPointerLeave={() => setHover(null)}>
          <svg
            className="spark"
            viewBox={`0 0 ${w} ${h}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={`${label}: ${fmt(first)} on ${shortDay(pts[0].t)}, ${fmt(last)} now`}
          >
            <path d={d} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
            {hover ? (
              <line
                x1={hover.f * w}
                x2={hover.f * w}
                y1={0}
                y2={h}
                className="spark-guide"
                vectorEffect="non-scaling-stroke"
              />
            ) : null}
          </svg>
          {hover ? (
            <div className={`spark-tip${hover.f > 0.6 ? ' left' : ''}`} style={{ left: `${hover.f * 100}%` }}>
              <b>{fmt(hover.v)}</b> <span className="muted">{label.toLowerCase()}</span>
              <div className="muted">{when(hover.t)}</div>
              {when(hover.at) !== when(hover.t) ? <div className="muted">since {when(hover.at)}</div> : null}
            </div>
          ) : null}
          <div className="spark-axis muted">
            <span>{shortDay(t0)}</span>
            <span>now</span>
          </div>
        </div>
      ) : null}
    </div>
  )
}

interface Standing {
  gs: number | null
  lvl: number
}

function ProgressRow({
  c,
  log,
  t0,
  now,
  rank,
  lead,
  onGs,
}: {
  c: Character
  log: HistLog
  t0: number
  now: number
  rank: number
  lead: { gs: number | null; gsWho: string; lvl: number; lvlWho: string }
  onGs: (slug: string, gs: number | null) => void
}) {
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
  const current = gq.score?.score ?? null
  useEffect(() => onGs(c.slug, current), [c.slug, current, onGs])
  // end on today's score (the one the roster card and the gaps use)
  const gsPts = useMemo(() => (current == null ? gs : [...gs, { t: now, v: current }]), [gs, current, now])
  const pace = levelPace(log, now)
  const xp = xpPace(log, now)
  const played = log.pulse?.length ? playedDays(log, now) : null
  const target = nextMilestone(c.level)
  const eta = target ? etaDays(log, target, now) : null
  const color = classColor(c.classId)
  return (
    <div className="prog-row">
      <div className="prog-who">
        <span className={`prog-rank${rank === 1 ? ' top' : ''}`} aria-label={`rank ${rank}`}>
          {rank}
        </span>
        <div>
          <b style={{ color }}>{c.name}</b>
          <div className="small muted">
            {xp
              ? `${Math.round(xp.perDay / 1000)}k XP / played day`
              : pace
                ? `${pace.perDay.toFixed(1)} levels / played day`
                : 'no level-ups lately'}
            {eta ? ` · ≈ ${target} in ${eta} play day${eta === 1 ? '' : 's'}` : ''}
            {played != null ? ` · played ${played} of the last 14 days` : ''}
          </div>
        </div>
      </div>
      <Spark
        label="Level"
        pts={levelSeries(log)}
        color={color}
        t0={t0}
        t1={now}
        fmt={(v) => String(v)}
        gap={<Gap diff={lead.lvl - c.level} lead={lead.lvlWho} unit="levels" />}
      />
      <Spark
        label="Gear score"
        pts={gsPts}
        color="var(--sand)"
        t0={t0}
        t1={now}
        fmt={(v) => v.toFixed(0)}
        gap={
          current != null && lead.gs != null ? (
            <Gap diff={Math.round(lead.gs) - Math.round(current)} lead={lead.gsWho} unit="GS" />
          ) : null
        }
      />
    </div>
  )
}

const SORT_KEY = 'profcost.progressSort'

export function PartyProgress({ logs }: { logs: { slug: string; c: Character; log: HistLog }[] }) {
  const [now] = useState(() => Date.now() / 1000)
  const [by, setBy] = useState<'gs' | 'lvl'>(() => (ls.get(SORT_KEY) === 'lvl' ? 'lvl' : 'gs'))
  const [scores, setScores] = useState(new Map<string, number | null>())
  const onGs = useCallback(
    (slug: string, v: number | null) => setScores((m) => (m.get(slug) === v ? m : new Map(m).set(slug, v))),
    [],
  )
  const first = Math.min(...logs.map((l) => l.log.entries[0]?.t ?? now))
  const t0 = Math.max(first, now - 30 * 86400)
  const st = new Map<string, Standing>(logs.map((l) => [l.slug, { gs: scores.get(l.slug) ?? null, lvl: l.c.level }]))
  const gsOf = (slug: string) => st.get(slug)?.gs ?? -1
  const lvlOf = (slug: string) => st.get(slug)?.lvl ?? 0
  const sorted = [...logs].sort((a, b) =>
    by === 'gs'
      ? gsOf(b.slug) - gsOf(a.slug) || lvlOf(b.slug) - lvlOf(a.slug)
      : lvlOf(b.slug) - lvlOf(a.slug) || gsOf(b.slug) - gsOf(a.slug),
  )
  const gsLead = [...logs].sort((a, b) => gsOf(b.slug) - gsOf(a.slug))[0]
  const lvlLead = [...logs].sort((a, b) => lvlOf(b.slug) - lvlOf(a.slug))[0]
  const lead = {
    gs: gsLead && gsOf(gsLead.slug) >= 0 ? gsOf(gsLead.slug) : null,
    gsWho: gsLead?.c.name ?? '',
    lvl: lvlLead ? lvlOf(lvlLead.slug) : 0,
    lvlWho: lvlLead?.c.name ?? '',
  }
  return (
    <section className="block progress">
      <div className="ph-top">
        <h3>Progress</h3>
        <div className="seg small" role="group" aria-label="Rank by">
          {(
            [
              ['gs', 'Gear score'],
              ['lvl', 'Level'],
            ] as const
          ).map(([k, t]) => (
            <button
              key={k}
              type="button"
              aria-pressed={by === k}
              className={by === k ? 'on' : ''}
              onClick={() => {
                setBy(k)
                ls.set(SORT_KEY, k)
              }}
            >
              {t}
            </button>
          ))}
        </div>
      </div>
      <p className="small muted">
        Ranked by {by === 'gs' ? 'gear score' : 'level'}; red numbers are the gap to the party&apos;s best. Hover a
        chart for the date and value. Pace uses XP gained per day with XP (levels per changed day for older logs).
      </p>
      {sorted.map((l, i) => (
        <ProgressRow key={l.slug} c={l.c} log={l.log} t0={t0} now={now} rank={i + 1} lead={lead} onGs={onGs} />
      ))}
    </section>
  )
}
