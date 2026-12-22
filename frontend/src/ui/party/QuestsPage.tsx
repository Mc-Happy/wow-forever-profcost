// Party quests page: what to quest together, where to go, what each member should pick up first and who needs to
// catch up – built from every member's quest log (Blizzard) and QuestieDB's quest details.
import { useState } from 'react'
import type { Character } from '../../domain/character'
import {
  canJoin,
  perspectiveLevel,
  pickups,
  questSummary,
  wayCommand,
  zonePlan,
  type PartyQuestRow,
} from '../../domain/quests'
import { Empty } from '../blocks'
import { classColor } from '../character/classes'
import { CopyWay, LevelPill, QuestLink, QuestRow, ReqPill, usePartyQuests } from './Quests'
import { MemberAvatar, usePartyChars } from './shared'

type Show = 'all' | 'join' | 'together' | 'catchup'
const SHOWS: [Show, string][] = [
  ['all', 'All quests in progress'],
  ['together', 'Everyone has it'],
  ['join', 'Someone can join'],
  ['catchup', 'Needs catch-up'],
]
type Group = 'zone' | 'level'

function matches(r: PartyQuestRow, show: Show, members: number, who: number): boolean {
  const st = who >= 0 ? [r.status[who]] : r.status
  switch (show) {
    case 'together':
      return r.holders === members
    case 'join':
      return st.some(canJoin) && r.holders >= 1
    case 'catchup':
      return st.some((s) => s.state === 'locked')
    default:
      return true
  }
}

function PickupRun({ list, rows, zones }: { list: Character[]; rows: PartyQuestRow[]; zones: Map<number, string> }) {
  const runs = pickups(list, rows)
  return (
    <section className="block pq-run">
      <h3>Pick-up run</h3>
      <p className="small muted">Quests each member can pick up right now to join the others, by quest giver.</p>
      <div className="pq-run-grid">
        {list.map((c, i) => (
          <div key={c.slug} className="pq-run-col" style={{ '--cls': classColor(c.classId) } as React.CSSProperties}>
            <h4>
              <MemberAvatar c={c} size={24} /> {c.name} <span className="muted small">lvl {c.level}</span>
            </h4>
            {runs[i].length ? (
              <ul>
                {runs[i].map((p, k) => {
                  const at = p.actor?.at[0]
                  return (
                    <li key={k}>
                      <div className="pq-run-giver">
                        <b>{p.actor?.name ?? 'Unknown quest giver'}</b>
                        {at ? (
                          <span className="muted small">
                            {' '}
                            {zones.get(at[0]) ?? `zone ${at[0]}`} {at[1].toFixed(0)}, {at[2].toFixed(0)}
                          </span>
                        ) : null}
                        {at && p.actor ? <CopyWay cmd={wayCommand(p.actor, at, zones)} label="/way" /> : null}
                      </div>
                      <ul className="pq-run-quests">
                        {p.quests.map((q) => (
                          <li key={q.id}>
                            <LevelPill ql={q.info?.ql} level={c.level} who={c.name} />{' '}
                            <QuestLink id={q.id} name={q.name} />{' '}
                            <span className="muted small" data-tip-text={`${q.holders} member(s) already have it`}>
                              ×{q.holders}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="small muted">Nothing to pick up – in sync with the party.</p>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}

/** Quests by recommended-level band of 5 (-1 = unknown level). */
function bands(rows: PartyQuestRow[]): Map<number, PartyQuestRow[]> {
  const out = new Map<number, PartyQuestRow[]>()
  for (const r of rows) {
    const b = r.info?.ql ? Math.floor(r.info.ql / 5) * 5 : -1
    out.set(b, [...(out.get(b) ?? []), r])
  }
  return out
}

export function QuestsPage() {
  const { list, loading } = usePartyChars()
  const { info, zones, rows } = usePartyQuests(list)
  const [who, setWho] = useState('')
  const [show, setShow] = useState<Show>('all')
  const [group, setGroup] = useState<Group>('zone')
  const [query, setQuery] = useState('')
  if (!list.length) {
    return loading ? (
      <p className="muted">Loading the party…</p>
    ) : (
      <Empty title="No party yet" hint="Add members in the Roster." />
    )
  }
  if (!list.some((c) => c.activeQuests)) {
    return <Empty title="No quest logs yet" hint="Quest logs appear after each member's next refresh." />
  }
  const n = list.length
  const idx = list.findIndex((c) => c.slug === who)
  const level = perspectiveLevel(list, who)
  const s = questSummary(rows, n)
  const plan = zonePlan(rows, zones, n)
  const best = plan.find((z) => z.zone && z.together)
  const q = query.trim().toLowerCase()
  const shown = rows.filter(
    (r) =>
      matches(r, show, n, idx) &&
      (!q || r.name.toLowerCase().includes(q) || (zones.get(r.info?.z ?? 0) ?? '').toLowerCase().includes(q)),
  )
  const groups =
    group === 'zone'
      ? zonePlan(shown, zones, n).map((g) => ({
          key: `z${g.zone}`,
          title: g.name,
          rows: g.rows,
          levels: g.levels,
          together: g.together,
          joinable: g.joinable,
        }))
      : [...bands(shown)]
          .sort((a, b) => a[0] - b[0])
          .map(([band, rs]) => ({
            key: `l${band}`,
            title: band < 0 ? 'Unknown level' : `Level ${band}–${band + 4}`,
            rows: [...rs].sort((a, b) => (a.info?.ql ?? 0) - (b.info?.ql ?? 0)),
            levels: null as [number, number] | null,
            together: rs.filter((r) => r.holders === n).length,
            joinable: rs.filter((r) => r.status.some((x) => x.state === 'available')).length,
          }))
  const card = (key: Show, title: string, value: number, sub: string) => (
    <button
      type="button"
      className={`card pq-card${show === key ? ' on' : ''}`}
      onClick={() => setShow(show === key ? 'all' : key)}
    >
      <h3>{title}</h3>
      <div className="big">{value}</div>
      <div className="sub">{sub}</div>
    </button>
  )
  const source = list.find((c) => c.questInfo?.source)?.questInfo?.source
  return (
    <div className="party party-quests-page">
      <section className="block panel-head">
        <div className="ph-top">
          <h2>Party quests</h2>
        </div>
        <p className="ph-desc">
          What you can quest together, where to go and what each member should pick up first. Based on every
          member&apos;s quest log as of their last logout.
        </p>
        <div className="dg-controls">
          <label data-tip-text="Colour levels and judge 'can join' for one member, or the lowest-level member">
            Perspective{' '}
            <select value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="">Whole party (lvl {perspectiveLevel(list, '')})</option>
              {list.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name} (lvl {c.level})
                </option>
              ))}
            </select>
          </label>
          <label>
            Show{' '}
            <select value={show} onChange={(e) => setShow(e.target.value as Show)}>
              {SHOWS.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label>
            Group by{' '}
            <select value={group} onChange={(e) => setGroup(e.target.value as Group)}>
              <option value="zone">Zone</option>
              <option value="level">Level</option>
            </select>
          </label>
          <input
            type="search"
            className="dg-loot"
            placeholder="Find a quest or zone…"
            aria-label="Find a quest or zone"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </section>

      <div className="cards party-sum">
        {card(
          'together',
          'Quest together',
          s.together,
          best ? `best zone: ${best.name} (${best.together})` : 'no quest everyone has',
        )}
        {card('all', 'Shared', s.shared, `of ${rows.length} quests in progress have 2+ members`)}
        {card('join', 'Can join', s.joinable, 'quests someone can still pick up')}
        {card('catchup', 'Catch-up', s.catchUp, 'someone is locked behind earlier quests')}
      </div>

      <PickupRun
        list={idx >= 0 ? [list[idx]] : list}
        rows={idx >= 0 ? rows.map((r) => ({ ...r, status: [r.status[idx]] })) : rows}
        zones={zones}
      />

      {groups.length ? (
        groups.map((g) => (
          <section key={g.key} className="block pq-group">
            <div className="pq-group-head">
              <h3>{g.title}</h3>
              {g.levels ? (
                <span className="pq-range">
                  <LevelPill ql={g.levels[0]} level={level} />
                  {g.levels[1] !== g.levels[0] ? (
                    <>
                      –<LevelPill ql={g.levels[1]} level={level} />
                    </>
                  ) : null}
                </span>
              ) : null}
              <span className="muted small">
                {g.rows.length} quest{g.rows.length === 1 ? '' : 's'}
                {g.together ? ` · ${g.together} together` : ''}
                {g.joinable ? ` · ${g.joinable} to pick up` : ''}
              </span>
            </div>
            <div className="pq-list">
              {g.rows.map((r) => (
                <QuestRow key={r.id} row={r} list={list} info={info} zones={zones} level={level} focus={who} />
              ))}
            </div>
          </section>
        ))
      ) : (
        <p className="muted">No quests match.</p>
      )}

      <p className="small muted pq-source">
        Colours: recommended level <LevelPill ql={level + 5} level={level} /> <LevelPill ql={level + 3} level={level} />{' '}
        <LevelPill ql={level} level={level} /> <LevelPill ql={level - 4} level={level} />{' '}
        <LevelPill ql={Math.max(1, level - 12)} level={level} /> (hard → trivial for level {level}), required level{' '}
        <ReqPill rl={level} level={level} /> met <ReqPill rl={level + 2} level={level} /> not yet.
        {source ? (
          <>
            {' '}
            Quest levels, givers, coordinates and chains:{' '}
            <a href="https://github.com/Questie/QuestieDB" target="_blank" rel="noreferrer">
              {source}
            </a>{' '}
            (GPLv3).
          </>
        ) : null}
      </p>
    </div>
  )
}
