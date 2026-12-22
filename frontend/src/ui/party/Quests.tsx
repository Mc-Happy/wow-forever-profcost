// Party quest building blocks: level pills, member status chips, a quest row with its expanded details (where to pick
// it up, the party's next actions, the chain), and the Roster's short summary. The page is QuestsPage.tsx.
import { useMemo, useState } from 'react'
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
  type PartyQuestRow,
  type QuestState,
} from '../../domain/quests'
import { useApp } from '../../state/app'
import { copyText } from '../primitives'
import { classColor } from '../character/classes'
import { MemberAvatar } from './shared'

export const STATE: Record<QuestState, [string, string]> = {
  active: ['✓', 'has it'],
  done: ['✔', 'completed'],
  available: ['●', 'can pick it up'],
  locked: ['🔒', 'locked'],
  low: ['↓', 'level too low'],
  na: ['–', 'not available'],
  unknown: ['?', 'unknown'],
}

export const questUrl = (id: number) => `${WH_URL}/quest=${id}`
const MAP_URL = (zone: number) => `https://wow.zamimg.com/images/wow/classic/maps/enus/zoom/${zone}.jpg`
const ACTOR_KIND: Record<QuestActor['k'], string> = { npc: 'NPC', obj: 'object', item: 'item' }
const DIFF_WORD = { red: 'very hard', orange: 'hard', yellow: 'fair', green: 'easy', grey: 'trivial' }

/** Quest details, zone names and the party's quest rows, shared by the page and the Roster summary. */
export function usePartyQuests(list: Character[]) {
  const { quests: info, zones } = useMemo(() => mergeQuestInfo(list), [list])
  const rows = useMemo(() => partyQuests(list, info), [list, info])
  return { info, zones, rows }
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

export function StatusChip({ c, s, focus }: { c: Character; s: MemberStatus; focus?: boolean }) {
  const [icon, text] = STATE[s.state]
  return (
    <span
      className={`pq-chip st-${s.state}${focus ? ' focus' : ''}`}
      style={{ '--cls': classColor(c.classId) } as React.CSSProperties}
      data-tip-text={`${c.name}: ${s.reason ?? text}`}
    >
      <i aria-hidden="true">{icon}</i> {c.name}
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

interface Pin {
  x: number
  y: number
  label: string
  end: boolean
}

/** Zone map with pick-up (!) and turn-in (?) pins; Wowhead has classic zone art only, so new zones show none. */
function QuestMap({ zone, pins, zones }: { zone: number; pins: Pin[]; zones: Map<number, string> }) {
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

function ActorCard({ title, a, zones }: { title: string; a: QuestActor; zones: Map<number, string> }) {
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

interface Ctx {
  list: Character[]
  info: Map<number, QuestInfo>
  zones: Map<number, string>
  /** level the colours are judged against */
  level: number
}

/** What a member should do about this quest. */
function NextAction({ c, s, id, q, ctx }: { c: Character; s: MemberStatus; id: number; q?: QuestInfo; ctx: Ctx }) {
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

function Chain({ id, ctx }: { id: number; ctx: Ctx }) {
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

function Details({ row, ctx }: { row: PartyQuestRow; ctx: Ctx }) {
  const q = row.info
  const { zones, level } = ctx
  const first = q?.start?.find((a) => a.at.length)?.at[0]
  const pins: Pin[] = first
    ? [...(q?.start ?? []).map((a) => [a, false] as const), ...(q?.end ?? []).map((a) => [a, true] as const)].flatMap(
        ([a, end]) =>
          a.at
            .filter((p) => p[0] === first[0])
            .map((p) => ({ x: p[1], y: p[2], end, label: `${end ? 'Turn in' : 'Pick up'}: ${a.name}` })),
      )
    : []
  return (
    <div className="pq-body">
      <div className="pq-facts">
        {q?.ql ? (
          <span className="pq-fact">
            <span className="kicker">Recommended</span> <LevelPill ql={q.ql} level={level} />
          </span>
        ) : null}
        {q?.rl ? (
          <span className="pq-fact">
            <span className="kicker">Required</span> <ReqPill rl={q.rl} level={level} />
          </span>
        ) : null}
        {q?.z ? (
          <span className="pq-fact">
            <span className="kicker">Zone</span> {zones.get(q.z) ?? `Zone ${q.z}`}
          </span>
        ) : null}
        {q?.bcFor ? (
          <span className="pq-fact small muted">
            Optional breadcrumb to {ctx.info.get(q.bcFor)?.n ?? `quest ${q.bcFor}`}
          </span>
        ) : null}
        <a className="pq-wh" href={questUrl(row.id)} target="_blank" rel="noreferrer">
          Wowhead ↗
        </a>
      </div>
      {q?.obj ? <blockquote className="pq-obj">{q.obj}</blockquote> : null}
      {!q ? <p className="muted">No QuestieDB details for this quest yet.</p> : null}

      {q?.start?.length || q?.end?.length ? (
        <section className="pq-sec pq-where">
          <div className="pq-actors">
            {(q.start ?? []).map((a) => (
              <ActorCard key={`s${a.k}${a.id}`} title="Pick up" a={a} zones={zones} />
            ))}
            {(q.end ?? []).map((a) => (
              <ActorCard key={`e${a.k}${a.id}`} title="Turn in" a={a} zones={zones} />
            ))}
          </div>
          {first ? <QuestMap zone={first[0]} pins={pins} zones={zones} /> : null}
        </section>
      ) : null}

      <section className="pq-sec">
        <h5>Party</h5>
        <table className="pq-party nosort">
          <tbody>
            {ctx.list.map((c, i) => {
              const s = row.status[i]
              const d = difficulty(q?.ql, c.level)
              return (
                <tr key={c.slug}>
                  <td className="pq-who">
                    <MemberAvatar c={c} size={22} /> <span style={{ color: classColor(c.classId) }}>{c.name}</span>
                  </td>
                  <td>
                    <span
                      className={`lvl-pill q-${d}`}
                      data-tip-text={`${c.name} is level ${c.level}${q?.ql ? ` – this quest is ${DIFF_WORD[d]} for them` : ''}`}
                    >
                      {c.level}
                    </span>
                  </td>
                  <td>
                    <StatusChip c={c} s={s} />
                  </td>
                  <td className="pq-next">
                    <NextAction c={c} s={s} id={row.id} q={q} ctx={ctx} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </section>

      <Chain id={row.id} ctx={ctx} />
    </div>
  )
}

export function QuestRow({ row, list, info, zones, level, focus }: Ctx & { row: PartyQuestRow; focus: string }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="pq" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="pq-pills">
          <LevelPill ql={row.info?.ql} level={level} />
          <ReqPill rl={row.info?.rl} level={level} />
        </span>
        <span className="pq-name">
          <QuestLink id={row.id} name={row.name} />
          {row.holders >= 2 ? (
            <span className="pq-tag" data-tip-text={`${row.holders} members have it`}>
              ×{row.holders}
            </span>
          ) : null}
        </span>
        <span className="pq-chips">
          {list.map((c, i) => (
            <StatusChip key={c.slug} c={c} s={row.status[i]} focus={c.slug === focus} />
          ))}
        </span>
      </summary>
      {open ? <Details row={row} ctx={{ list, info, zones, level }} /> : null}
    </details>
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
