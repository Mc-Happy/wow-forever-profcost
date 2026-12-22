// Party quest building blocks: level pills, member status, pick-up / turn-in cards, the zone map, next actions, the
// chain stepper, and the Roster's short summary. The page is QuestsPage.tsx (grid QuestGrid, details QuestPanel).
import { useEffect, useMemo, useState } from 'react'
import type { QuestActor, QuestInfo } from '../../api/types'
import type { Character } from '../../domain/character'
import { WH_URL } from '../../domain/constants'
import {
  catchUp,
  difficulty,
  mergeQuestInfo,
  partyQuests,
  perspectiveLevel,
  questChain,
  questStatus,
  questSummary,
  reqTone,
  wayCommand,
  zonePlan,
  type MemberStatus,
  type QuestState,
} from '../../domain/quests'
import { useApp } from '../../state/app'
import { copyText } from '../primitives'
import { classColor } from '../character/classes'

/** Member state glyph and words (grid cells, chain dots, chips). */
export const STATE: Record<QuestState, [string, string]> = {
  active: ['●', 'has it'],
  done: ['✓', 'completed'],
  available: ['!', 'can pick it up'],
  locked: ['🔒', 'locked behind earlier quests'],
  low: ['⬇', 'level too low'],
  na: ['–', 'not available'],
  unknown: ['?', 'no quest log data'],
}

export const questUrl = (id: number) => `${WH_URL}/quest=${id}`
const MAP_URL = (zone: number) => `https://wow.zamimg.com/images/wow/classic/maps/enus/zoom/${zone}.jpg`
const ACTOR_KIND: Record<QuestActor['k'], string> = { npc: 'NPC', obj: 'object', item: 'item' }
export const DIFF_WORD = { red: 'very hard', orange: 'hard', yellow: 'fair', green: 'easy', grey: 'trivial' }

/** Quest details, zone / faction names and the party's quest rows, shared by the page and the Roster summary. */
export function usePartyQuests(list: Character[]) {
  const { quests: info, zones, factions } = useMemo(() => mergeQuestInfo(list), [list])
  const rows = useMemo(() => partyQuests(list, info), [list, info])
  return { info, zones, factions, rows }
}

/** Keeps `--site-head-h` at the sticky site header's height while `on` (for things sticking just below it). */
export function useSiteHeadHeight(on = true) {
  useEffect(() => {
    const head = document.querySelector('.site-header')
    if (!on || !head) return
    const set = () =>
      document.documentElement.style.setProperty('--site-head-h', `${head.getBoundingClientRect().height}px`)
    set()
    const ro = new ResizeObserver(set)
    ro.observe(head)
    return () => ro.disconnect()
  }, [on])
}

export function QuestLink({ id, name }: { id: number; name: string }) {
  return (
    <a href={questUrl(id)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
      {name}
    </a>
  )
}

/** Recommended (quest) level, coloured like the in-game quest log for `level`. */
export function LevelPill({ ql, level, who }: { ql?: number; level: number; who?: string }) {
  if (!ql) return null
  const d = difficulty(ql, level)
  return (
    <span
      className={`lvl-pill q-${d}`}
      data-tip-text={`Recommended level ${ql} – ${DIFF_WORD[d]} for ${who ?? `level ${level}`}`}
    >
      {ql}
    </span>
  )
}

/** Required level: green when `level` meets it, red when not. */
export function ReqPill({ rl, level, who }: { rl?: number; level: number; who?: string }) {
  if (!rl) return null
  const tone = reqTone(rl, level)
  const short = rl - level
  return (
    <span
      className={`lvl-pill req ${tone}`}
      data-tip-text={`Required level ${rl} – ${tone === 'req-ok' ? 'met' : `${short} more level${short === 1 ? '' : 's'}`} for ${who ?? `level ${level}`}`}
    >
      req {rl}
    </span>
  )
}

/** A member's state for a quest: their name with the state glyph, or (`words`) the glyph with the state in words. */
export function StatusChip({
  c,
  s,
  focus,
  words,
}: {
  c: Character
  s: MemberStatus
  focus?: boolean
  words?: boolean
}) {
  const [icon, text] = STATE[s.state]
  return (
    <span
      className={`pq-chip st-${s.state}${focus ? ' focus' : ''}`}
      style={{ '--cls': classColor(c.classId) } as React.CSSProperties}
      data-tip-text={`${c.name}: ${s.reason ?? text}`}
    >
      <i aria-hidden="true">{icon}</i> {words ? text : c.name}
    </span>
  )
}

export function CopyWay({ cmd, label = 'copy /way' }: { cmd: string; label?: string }) {
  return (
    <button
      type="button"
      className="secondary pq-copy"
      data-tip-text={`${cmd} – paste in game chat (TomTom addon)`}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        void copyText(cmd, null, e.currentTarget)
      }}
    >
      {label}
    </button>
  )
}

export interface Pin {
  x: number
  y: number
  label: string
  end: boolean
}

/** Zone map with pick-up (!) and turn-in (?) pins; Wowhead has classic zone art only, so new zones show none. */
export function QuestMap({ zone, pins, zones }: { zone: number; pins: Pin[]; zones: Map<number, string> }) {
  const [failed, setFailed] = useState(false)
  if (failed) return null
  return (
    <figure className="pq-map">
      <div className="pq-map-img">
        <img
          src={MAP_URL(zone)}
          alt={`Map of ${zones.get(zone) ?? 'the zone'}`}
          loading="lazy"
          onError={() => setFailed(true)}
        />
        {pins.map((p, i) => (
          <span
            key={i}
            className={`pq-pin${p.end ? ' end' : ''}`}
            style={{ left: `${p.x}%`, top: `${p.y}%` }}
            data-tip-text={p.label}
          >
            {p.end ? '?' : '!'}
          </span>
        ))}
      </div>
      <figcaption className="small muted">
        <span className="pq-pin-key">!</span> pick up <span className="pq-pin-key end">?</span> turn in · map: Wowhead
        classic zone art (reworked areas may differ)
      </figcaption>
    </figure>
  )
}

export function ActorCard({ title, a, zones }: { title: string; a: QuestActor; zones: Map<number, string> }) {
  return (
    <div className="pq-actor">
      <div className="pq-actor-head">
        <span className="kicker">{title}</span>
        <b>{a.name}</b> <span className="muted small">{ACTOR_KIND[a.k]}</span>
      </div>
      {a.at.length ? (
        <ul>
          {a.at.map((at, i) => (
            <li key={i}>
              <span>
                {zones.get(at[0]) ?? `Zone ${at[0]}`}{' '}
                <span className="muted">
                  {at[1].toFixed(1)}, {at[2].toFixed(1)}
                </span>
              </span>
              <CopyWay cmd={wayCommand(a, at, zones)} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="small muted">
          {a.k === 'item' ? 'Starts from an item (a drop or a found object).' : 'No location known.'}
        </p>
      )}
    </div>
  )
}

export interface Ctx {
  list: Character[]
  info: Map<number, QuestInfo>
  zones: Map<number, string>
  factions: Map<number, string>
  /** level the colours are judged against */
  level: number
}

/** The next action as plain text (grid cell tooltips). */
export function nextText(c: Character, s: MemberStatus, id: number, q: QuestInfo | undefined, ctx: Ctx): string {
  const name = (x: number) => ctx.info.get(x)?.n ?? `quest ${x}`
  switch (s.state) {
    case 'active':
      return `${c.name} has it – quest together`
    case 'done':
      return `${c.name} completed it`
    case 'available': {
      const a = q?.start?.[0]
      const at = a?.at[0]
      return `${c.name} can pick it up${a ? ` at ${a.name}` : ''}${at ? ` (${ctx.zones.get(at[0]) ?? `zone ${at[0]}`} ${at[1].toFixed(0)}, ${at[2].toFixed(0)})` : ''}`
    }
    case 'low':
      return `${c.name} needs level ${q?.rl} (${(q?.rl ?? c.level) - c.level} to go)`
    case 'locked': {
      const start = catchUp(id, c, ctx.info)
      return `${c.name}: first do ${(s.missing ?? []).map(name).join(', ')}${start.length ? ` – start with ${start.map(name).join(', ')}` : ''}`
    }
    case 'na':
      return `${c.name}: not available – ${s.reason}`
    default:
      return `${c.name}: no quest log data yet`
  }
}

/** What a member should do about this quest. */
export function NextAction({
  c,
  s,
  id,
  q,
  ctx,
}: {
  c: Character
  s: MemberStatus
  id: number
  q?: QuestInfo
  ctx: Ctx
}) {
  const name = (x: number) => ctx.info.get(x)?.n ?? `Quest ${x}`
  switch (s.state) {
    case 'active':
      return <span className="pq-go">Has it – quest together</span>
    case 'done':
      return <span className="muted">Completed</span>
    case 'available': {
      const a = q?.start?.[0]
      const at = a?.at[0]
      return (
        <span>
          Pick it up
          {a ? (
            <>
              {' '}
              at <b>{a.name}</b>
            </>
          ) : null}
          {a && at ? (
            <>
              {' '}
              <span className="muted">
                ({ctx.zones.get(at[0]) ?? `zone ${at[0]}`} {at[1].toFixed(0)}, {at[2].toFixed(0)})
              </span>{' '}
              <CopyWay cmd={wayCommand(a, at, ctx.zones)} label="/way" />
            </>
          ) : null}
        </span>
      )
    }
    case 'low':
      return (
        <span className="pq-warn">
          Reach level {q?.rl} ({(q?.rl ?? c.level) - c.level} to go)
        </span>
      )
    case 'locked': {
      const start = catchUp(id, c, ctx.info)
      return (
        <span>
          First do{' '}
          {s.missing?.map((m, k) => (
            <span key={m}>
              {k ? ', ' : ''}
              <QuestLink id={m} name={name(m)} />
              {c.activeQuests?.some((x) => x[0] === m) ? <span className="muted"> (in progress)</span> : null}
            </span>
          ))}
          {start.length ? (
            <>
              {' '}
              · start with{' '}
              {start.map((m, k) => (
                <b key={m}>
                  {k ? ', ' : ''}
                  <QuestLink id={m} name={name(m)} />
                </b>
              ))}
            </>
          ) : null}
        </span>
      )
    }
    case 'na':
      return <span className="muted">Not available: {s.reason}</span>
    default:
      return <span className="muted">No quest log data yet</span>
  }
}

export function Chain({ id, ctx }: { id: number; ctx: Ctx }) {
  const chain = questChain(id, ctx.info)
  if (chain.length < 2) return null
  return (
    <section className="pq-sec">
      <h5>Quest chain · {chain.length} steps</h5>
      <ol className="pq-stepper">
        {chain.map((x) => {
          const step = ctx.info.get(x)
          return (
            <li key={x} className={x === id ? 'current' : ''}>
              <div className="pq-step-top">
                <LevelPill ql={step?.ql} level={ctx.level} />
                <QuestLink id={x} name={step?.n ?? `Quest ${x}`} />
              </div>
              <div className="pq-dots">
                {ctx.list.map((c) => {
                  const s = questStatus(x, c, ctx.info)
                  return (
                    <span
                      key={c.slug}
                      className={`pq-dot st-${s.state}`}
                      style={{ '--cls': classColor(c.classId) } as React.CSSProperties}
                      data-tip-text={`${c.name}: ${s.reason ?? STATE[s.state][1]}`}
                    >
                      {STATE[s.state][0]}
                    </span>
                  )
                })}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

/** Roster panel: the party-quest counts, best zones and quests to do together, linking to the Quests page. */
export function QuestsSummary({ list }: { list: Character[] }) {
  const { zones, rows } = usePartyQuests(list)
  if (!list.some((c) => c.activeQuests)) return null
  const s = questSummary(rows, list.length)
  const level = perspectiveLevel(list, '')
  const top = zonePlan(rows, zones, list.length)
    .filter((z) => z.zone)
    .slice(0, 2)
  const together = rows.filter((r) => list.length > 1 && r.holders === list.length).slice(0, 3)
  return (
    <section className="block quests-summary">
      <div className="ph-top">
        <h3>Party quests</h3>
        <button type="button" className="secondary" onClick={() => useApp.getState().set({ tab: 'partyQuests' })}>
          Open Party quests →
        </button>
      </div>
      <p className="qs-counts">
        <b>{s.together}</b> together · <b>{s.shared}</b> shared · <b>{s.joinable}</b> can join · <b>{s.catchUp}</b> need
        catch-up
        {top.length ? (
          <span className="muted">
            {' '}
            · best zones: {top.map((z) => `${z.name} (${z.rows.filter((r) => r.holders >= 2).length})`).join(', ')}
          </span>
        ) : null}
      </p>
      {together.length ? (
        <ul className="qs-top">
          {together.map((r) => (
            <li key={r.id}>
              <LevelPill ql={r.info?.ql} level={level} /> <QuestLink id={r.id} name={r.name} />
              {r.info?.z ? <span className="muted small"> · {zones.get(r.info.z) ?? ''}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
