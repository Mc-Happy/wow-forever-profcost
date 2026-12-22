// Party quests: every quest a member has in progress, who else has it, completed it, can pick it up or is locked out,
// and – expanded – levels, where to pick it up (waypoint command + map pin), the chain and how to catch up.
import { useMemo, useState } from 'react'
import type { QuestActor, QuestInfo } from '../../api/types'
import type { Character } from '../../domain/character'
import { WH_URL } from '../../domain/constants'
import {
  canJoin,
  catchUp,
  difficulty,
  mergeQuestInfo,
  partyQuests,
  questChain,
  questStatus,
  wayCommand,
  type MemberStatus,
  type PartyQuestRow,
  type QuestState,
} from '../../domain/quests'
import { copyText } from '../primitives'
import { classColor } from '../character/classes'

const STATE: Record<QuestState, [string, string]> = {
  active: ['✓', 'has it'],
  done: ['✔', 'completed'],
  available: ['●', 'can pick it up'],
  locked: ['🔒', 'locked'],
  low: ['↓', 'level too low'],
  na: ['–', 'not available'],
  unknown: ['?', 'unknown'],
}

type Filter = 'all' | 'join' | 'shared'
const FILTERS: [Filter, string][] = [
  ['all', 'All quests in progress'],
  ['join', 'Someone can still join'],
  ['shared', 'Everyone has it'],
]

const questUrl = (id: number) => `${WH_URL}/quest=${id}`
const MAP_URL = (zone: number) => `https://wow.zamimg.com/images/wow/classic/maps/enus/zoom/${zone}.jpg`
const ACTOR_KIND: Record<QuestActor['k'], string> = { npc: '', obj: 'object', item: 'item' }

function QuestLink({ id, name }: { id: number; name: string }) {
  return (
    <a href={questUrl(id)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
      {name}
    </a>
  )
}

function LevelBadge({ q, level }: { q?: QuestInfo; level: number }) {
  if (!q?.ql && !q?.rl) return null
  return (
    <span
      className={`pq-lvl q-${difficulty(q.ql, level)}`}
      data-tip-text={`Requires level ${q.rl ?? '?'} · recommended ${q.ql ?? '?'} (colour for the party's average level)`}
    >
      {q.ql ?? q.rl}
    </span>
  )
}

function StatusChip({ c, s }: { c: Character; s: MemberStatus }) {
  const [icon, text] = STATE[s.state]
  return (
    <span
      className={`pq-chip st-${s.state}`}
      style={{ '--cls': classColor(c.classId) } as React.CSSProperties}
      data-tip-text={`${c.name}: ${s.reason ?? text}`}
    >
      <i aria-hidden="true">{icon}</i> {c.name}
    </span>
  )
}

/** Zone map with pins (Wowhead's classic zone maps; zones without one – new Forever zones – show none). */
function QuestMap({
  zone,
  pins,
  zones,
}: {
  zone: number
  pins: { x: number; y: number; label: string }[]
  zones: Map<number, string>
}) {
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
          <span key={i} className="pq-pin" style={{ left: `${p.x}%`, top: `${p.y}%` }} data-tip-text={p.label} />
        ))}
      </div>
      <figcaption className="small muted">Map: Wowhead (classic zone art – reworked areas may differ)</figcaption>
    </figure>
  )
}

function Actors({ title, actors, zones }: { title: string; actors?: QuestActor[]; zones: Map<number, string> }) {
  if (!actors?.length) return null
  return (
    <div className="pq-actors">
      <h5>{title}</h5>
      <ul>
        {actors.map((a) => (
          <li key={`${a.k}${a.id}`}>
            <b>{a.name}</b>
            {ACTOR_KIND[a.k] ? <span className="muted"> ({ACTOR_KIND[a.k]})</span> : null}
            {a.at.length ? null : <span className="muted"> · no location known</span>}
            {a.at.map((at, i) => {
              const cmd = wayCommand(a, at, zones)
              return (
                <span key={i} className="pq-way">
                  <span className="muted">
                    {' '}
                    · {zones.get(at[0]) ?? `zone ${at[0]}`} {at[1].toFixed(1)}, {at[2].toFixed(1)}
                  </span>{' '}
                  <code>{cmd}</code>{' '}
                  <button
                    type="button"
                    className="linkish"
                    data-tip-text="Copy the waypoint command (TomTom addon)"
                    onClick={(e) => void copyText(cmd, null, e.currentTarget)}
                  >
                    copy
                  </button>
                </span>
              )
            })}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Details({
  row,
  list,
  info,
  zones,
}: {
  row: PartyQuestRow
  list: Character[]
  info: Map<number, QuestInfo>
  zones: Map<number, string>
}) {
  const q = row.info
  const chain = questChain(row.id, info)
  const name = (id: number) => info.get(id)?.n ?? `Quest ${id}`
  // map: the first quest giver's first spawn zone, with every giver / ender pin in it
  const first = q?.start?.find((a) => a.at.length)?.at[0]
  const pins = first
    ? [
        ...(q?.start ?? []).map((a) => [a, 'Pick up'] as const),
        ...(q?.end ?? []).map((a) => [a, 'Turn in'] as const),
      ].flatMap(([a, what]) =>
        a.at.filter((p) => p[0] === first[0]).map((p) => ({ x: p[1], y: p[2], label: `${what}: ${a.name}` })),
      )
    : []
  return (
    <div className="pq-body">
      {q ? (
        <>
          <p className="pq-meta">
            Requires level <b>{q.rl ?? '?'}</b> · recommended <b>{q.ql ?? '?'}</b>
            {q.z ? <span className="muted"> · {zones.get(q.z) ?? `zone ${q.z}`}</span> : null} ·{' '}
            <a href={questUrl(row.id)} target="_blank" rel="noreferrer">
              Wowhead ↗
            </a>
          </p>
          {q.obj ? <p className="pq-obj">{q.obj}</p> : null}
          <div className="pq-where">
            <div>
              <Actors title="Pick up from" actors={q.start} zones={zones} />
              <Actors title="Turn in to" actors={q.end} zones={zones} />
              {q.bcFor ? <p className="small muted">Optional breadcrumb leading to {name(q.bcFor)}.</p> : null}
            </div>
            {first ? <QuestMap zone={first[0]} pins={pins} zones={zones} /> : null}
          </div>
        </>
      ) : (
        <p className="muted">
          No QuestieDB details for this quest yet ·{' '}
          <a href={questUrl(row.id)} target="_blank" rel="noreferrer">
            Wowhead ↗
          </a>
        </p>
      )}
      <h5>Party</h5>
      <ul className="pq-members">
        {list.map((c, i) => {
          const s = row.status[i]
          const start = s.state === 'locked' ? catchUp(row.id, c, info) : []
          return (
            <li key={c.slug}>
              <StatusChip c={c} s={s} />{' '}
              <span className="small">
                {s.reason ?? STATE[s.state][1]}
                {s.state === 'low' && q?.rl ? ` (level ${c.level}, needs ${q.rl})` : ''}
                {s.missing?.length ? (
                  <>
                    {' '}
                    – needs{' '}
                    {s.missing.map((m, k) => (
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
                          <span key={m}>
                            {k ? ', ' : ''}
                            <b>
                              <QuestLink id={m} name={name(m)} />
                            </b>
                          </span>
                        ))}
                      </>
                    ) : null}
                  </>
                ) : null}
              </span>
            </li>
          )
        })}
      </ul>
      {chain.length > 1 ? (
        <>
          <h5>Quest chain</h5>
          <ol className="pq-chain">
            {chain.map((id) => {
              const step = info.get(id)
              return (
                <li key={id} className={id === row.id ? 'current' : ''}>
                  <span className="pq-step">
                    <QuestLink id={id} name={name(id)} />
                    {step?.ql ? <span className="muted"> ({step.ql})</span> : null}
                  </span>
                  <span className="pq-dots">
                    {list.map((c) => {
                      const s = questStatus(id, c, info)
                      return (
                        <span
                          key={c.slug}
                          className={`pq-dot st-${s.state}`}
                          data-tip-text={`${c.name}: ${s.reason ?? STATE[s.state][1]}`}
                        >
                          {STATE[s.state][0]}
                        </span>
                      )
                    })}
                  </span>
                </li>
              )
            })}
          </ol>
        </>
      ) : null}
    </div>
  )
}

export function PartyQuests({ list }: { list: Character[] }) {
  const [filter, setFilter] = useState<Filter>('all')
  const { quests: info, zones } = useMemo(() => mergeQuestInfo(list), [list])
  const rows = useMemo(() => partyQuests(list, info), [list, info])
  const source = list.find((c) => c.questInfo?.source)?.questInfo?.source
  if (!list.some((c) => c.activeQuests)) return null
  const avg = list.length ? Math.round(list.reduce((a, c) => a + c.level, 0) / list.length) : 1
  const shown = rows.filter((r) =>
    filter === 'shared' ? r.holders === list.length : filter === 'join' ? r.status.some(canJoin) : true,
  )
  return (
    <section className="block party-quests">
      <div className="ph-top">
        <h3>Party quests</h3>
        <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)} aria-label="Show quests">
          {FILTERS.map(([f, label]) => (
            <option key={f} value={f}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <p className="small muted">
        Every quest a member has in progress (as of their last logout). Open one for levels, where to get it, the chain
        and who still needs what.{' '}
        {Object.values(STATE)
          .slice(0, 5)
          .map(([i, t]) => `${i} ${t}`)
          .join(' · ')}
      </p>
      {shown.length ? (
        <div className="pq-list">
          {shown.map((r) => (
            <details key={r.id} className="pq">
              <summary>
                <LevelBadge q={r.info} level={avg} />
                <span className="pq-name">
                  <QuestLink id={r.id} name={r.name} />
                  {r.info?.z ? <span className="muted small"> · {zones.get(r.info.z) ?? ''}</span> : null}
                </span>
                <span className="pq-chips">
                  {list.map((c, i) => (
                    <StatusChip key={c.slug} c={c} s={r.status[i]} />
                  ))}
                </span>
              </summary>
              <Details row={r} list={list} info={info} zones={zones} />
            </details>
          ))}
        </div>
      ) : (
        <p className="muted">No quests match this filter.</p>
      )}
      {source ? (
        <p className="small muted pq-source">
          Quest levels, givers, coordinates and chains:{' '}
          <a href="https://github.com/Questie/QuestieDB" target="_blank" rel="noreferrer">
            {source}
          </a>{' '}
          (GPLv3) · status from Blizzard's quest log
        </p>
      ) : null}
    </section>
  )
}
