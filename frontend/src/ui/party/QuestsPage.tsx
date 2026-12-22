// Party quests page, in three panels: Plan (what to do tonight: counts, where to go, who must catch up), Pick-ups
// (one card per quest giver) and Quest log (zones rail, member grid, sticky detail panel). Built from every member's
// quest log (Blizzard) and QuestieDB's quest details.
import { useMemo, useState } from 'react'
import {
  behindOn,
  canJoin,
  perspectiveLevel,
  questSummary,
  zonePlan,
  type PartyQuestRow,
  type ZoneGroup,
} from '../../domain/quests'
import { useCharacter } from '../../state/character'
import { Empty } from '../blocks'
import { GridLegend, QuestGrid } from './QuestGrid'
import { QuestPanel } from './QuestPanel'
import { QuestPickups } from './QuestPickups'
import { LevelPill, NextAction, QuestLink, ReqPill, usePartyQuests, useSiteHeadHeight, type Ctx } from './Quests'
import { QuestIcon } from './questIcons'
import { MemberAvatar, usePartyChars } from './shared'

type Pane = 'plan' | 'pickups' | 'log'
const PANES: [Pane, string][] = [
  ['plan', 'Plan'],
  ['pickups', 'Pick-ups'],
  ['log', 'Quest log'],
]
type Show = 'all' | 'join' | 'together' | 'catchup'
const SHOWS: [Show, string][] = [
  ['all', 'All quests in progress'],
  ['together', 'Everyone has it'],
  ['join', 'Someone can join'],
  ['catchup', 'Needs catch-up'],
]
type Rail = 'zone' | 'level'
const CATCHUP_TOP = 10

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

/** Quests by recommended-level band of 5 (-1 = unknown level), lowest first. */
function bands(rows: PartyQuestRow[]): [number, PartyQuestRow[]][] {
  const out = new Map<number, PartyQuestRow[]>()
  for (const r of rows) {
    const b = r.info?.ql ? Math.floor(r.info.ql / 5) * 5 : -1
    out.set(b, [...(out.get(b) ?? []), r])
  }
  return [...out].sort((a, b) => (a[0] < 0 ? 1 : b[0] < 0 ? -1 : a[0] - b[0]))
}

function ZoneCard({ z, ctx, onOpen }: { z: ZoneGroup; ctx: Ctx; onOpen: () => void }) {
  const top = z.rows.filter((r) => r.holders >= 2).slice(0, 3)
  const locked = z.rows.filter((r) => r.status.some((s) => s.state === 'locked')).length
  return (
    <div className="pq-zone-card">
      <div className="pq-zone-head">
        <h4>{z.name}</h4>
        {z.levels ? (
          <span className="pq-range">
            <LevelPill ql={z.levels[0]} level={ctx.level} />
            {z.levels[1] !== z.levels[0] ? (
              <>
                –<LevelPill ql={z.levels[1]} level={ctx.level} />
              </>
            ) : null}
          </span>
        ) : null}
      </div>
      <p className="small">
        <b>{z.together}</b> together · <b>{z.joinable}</b> to pick up · <b>{locked}</b> catch-up ·{' '}
        <span className="muted">{z.rows.length} in total</span>
      </p>
      {top.length ? (
        <ul className="pq-zone-top">
          {top.map((r) => (
            <li key={r.id}>
              <QuestIcon q={r.info} size={18} /> <LevelPill ql={r.info?.ql} level={ctx.level} />{' '}
              <QuestLink id={r.id} name={r.name} /> <span className="muted small">×{r.holders}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <button type="button" className="secondary pq-zone-open" onClick={onOpen}>
        Open in quest log →
      </button>
    </div>
  )
}

/** Who is locked behind earlier quests, and where to start catching up (one line per member and quest). */
function CatchUpList({
  rows,
  ctx,
  only,
  onOpen,
}: {
  rows: PartyQuestRow[]
  ctx: Ctx
  only: number
  onOpen: (id: number) => void
}) {
  const [all, setAll] = useState(false)
  // one line per quest: who is locked on it (the next action is the first locked member's)
  const items = rows
    .flatMap((r) => {
      if (r.holders < 1) return []
      const who = r.status.flatMap((st, i) => ((only < 0 || i === only) && st.state === 'locked' ? [i] : []))
      return who.length ? [{ r, who }] : []
    })
    .sort((a, b) => b.r.holders - a.r.holders || (a.r.info?.ql ?? 99) - (b.r.info?.ql ?? 99))
  if (!items.length) return <p className="small muted">Nobody is locked behind earlier quests.</p>
  const shown = all ? items : items.slice(0, CATCHUP_TOP)
  return (
    <>
      <ul className="pq-catchup">
        {shown.map(({ r, who }) => {
          const c = ctx.list[who[0]]
          return (
            <li key={r.id}>
              <span className="pq-who-needs" data-tip-text={`Locked: ${who.map((i) => ctx.list[i].name).join(', ')}`}>
                {who.map((i) => (
                  <MemberAvatar key={i} c={ctx.list[i]} size={20} />
                ))}
              </span>
              <button type="button" className="linkish pq-pick" onClick={() => onOpen(r.id)}>
                <QuestIcon q={r.info} size={18} />
                <LevelPill ql={r.info?.ql} level={ctx.level} /> <span className="pq-pick-name">{r.name}</span>
                <span className="muted small">×{r.holders}</span>
              </button>
              <span className="pq-next small">
                <NextAction c={c} s={r.status[who[0]]} id={r.id} q={r.info} ctx={ctx} />
              </span>
            </li>
          )
        })}
      </ul>
      {items.length > CATCHUP_TOP ? (
        <button type="button" className="secondary pq-more" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      ) : null}
    </>
  )
}

export function QuestsPage() {
  const { list, loading } = usePartyChars()
  const { info, zones, factions, rows } = usePartyQuests(list)
  const [pane, setPane] = useState<Pane>('plan')
  const [who, setWho] = useState('')
  const [show, setShow] = useState<Show>('all')
  const [rail, setRail] = useState<Rail>('zone')
  const [place, setPlace] = useState('')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<number>()
  const me = useCharacter((st) => st.char?.slug)
  useSiteHeadHeight(pane === 'log')
  const n = list.length
  const idx = list.findIndex((c) => c.slug === who)
  const level = perspectiveLevel(list, who)
  const ctx: Ctx = useMemo(() => ({ list, info, zones, factions, level }), [list, info, zones, factions, level])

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

  const s = questSummary(rows, n)
  const plan = zonePlan(rows, zones, n)
  const best = plan.find((z) => z.zone && z.together)
  const q = query.trim().toLowerCase()
  // "behind" view: one member, quests others have that they could still take (pick-ups first)
  const behind = show === 'join' && idx >= 0 ? behindOn(rows, idx) : null
  const filtered = (behind ? behind.rows : rows).filter(
    (r) =>
      matches(r, show, n, idx) &&
      (!q || r.name.toLowerCase().includes(q) || (zones.get(r.info?.z ?? 0) ?? '').toLowerCase().includes(q)),
  )
  const railItems =
    rail === 'zone'
      ? zonePlan(filtered, zones, n).map((g) => ({
          key: `z${g.zone}`,
          title: g.name,
          rows: g.rows,
          levels: g.levels,
          together: g.together,
        }))
      : bands(filtered).map(([band, rs]) => ({
          key: `l${band}`,
          title: band < 0 ? 'Unknown level' : `Level ${band}–${band + 4}`,
          rows: [...rs].sort((a, b) => (a.info?.ql ?? 0) - (b.info?.ql ?? 0)),
          levels: null as [number, number] | null,
          together: rs.filter((r) => n > 1 && r.holders === n).length,
        }))
  const current = railItems.find((g) => g.key === place)
  const shown = current ? current.rows : filtered
  const sel = shown.find((r) => r.id === selected) ?? shown[0]

  const openLog = (opts: { show?: Show; place?: string; id?: number }) => {
    setPane('log')
    setShow(opts.show ?? 'all')
    setRail('zone')
    setQuery('')
    setPlace(opts.place ?? '')
    if (opts.id !== undefined) setSelected(opts.id)
  }
  const showBehind = (slug: string) => {
    setWho(slug)
    openLog({ show: 'join' })
  }
  const card = (key: Show, title: string, value: number, sub: string) => (
    <button type="button" className="card pq-card" onClick={() => openLog({ show: key })}>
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
          <div className="tool-pills pq-tabs" role="tablist" aria-label="Party quests panels">
            {PANES.map(([k, t]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={pane === k}
                className={pane === k ? 'on' : ''}
                onClick={() => setPane(k)}
              >
                {t}
              </button>
            ))}
          </div>
        </div>
        <p className="ph-desc">
          What you can quest together, what to pick up first and who needs to catch up – from every member&apos;s quest
          log as of their last logout.
        </p>
        <div className="dg-controls">
          <label data-tip-text="Colour levels and judge pick-ups for one member, or for the lowest-level member">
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
          {n > 1 ? (
            <div className="pq-behind" role="group" aria-label="What is each member behind on">
              <span className="small muted">Behind on:</span>
              {[...list]
                .sort((a, b) => (a.slug === me ? -1 : b.slug === me ? 1 : 0))
                .map((c) => {
                  const b = behindOn(rows, list.indexOf(c))
                  const on = behind && c.slug === who
                  return (
                    <button
                      key={c.slug}
                      type="button"
                      className={`secondary pq-behind-btn${c.slug === me ? ' me' : ''}${on ? ' on' : ''}`}
                      onClick={() => showBehind(c.slug)}
                      data-tip-text={`Quests the others have that ${c.name} doesn't: ${b.pickUp} to pick up now, ${b.locked} locked behind earlier quests, ${b.low} level too low`}
                    >
                      <MemberAvatar c={c} size={20} />
                      {c.slug === me ? 'Me' : c.name.split(' ')[0]}
                      <b>{b.rows.length}</b>
                    </button>
                  )
                })}
            </div>
          ) : null}
        </div>
      </section>

      {pane === 'plan' ? (
        <>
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
          <section className="block">
            <h3>Where to go</h3>
            <p className="small muted">Zones with the most quests you can do together.</p>
            <div className="pq-zone-cards">
              {plan
                .filter((z) => z.zone && z.rows.some((r) => r.holders >= 2))
                .slice(0, 4)
                .map((z) => (
                  <ZoneCard key={z.zone} z={z} ctx={ctx} onOpen={() => openLog({ place: `z${z.zone}` })} />
                ))}
            </div>
          </section>
          <section className="block">
            <h3>Catch-up</h3>
            <p className="small muted">Quests a member has that others can&apos;t take yet – and where to start.</p>
            <CatchUpList rows={rows} ctx={ctx} only={idx} onOpen={(id) => openLog({ id })} />
          </section>
        </>
      ) : null}

      {pane === 'pickups' ? (
        <section className="block">
          <QuestPickups list={list} rows={rows} zones={zones} only={idx} onOpen={(id) => openLog({ id })} />
        </section>
      ) : null}

      {pane === 'log' ? (
        <div className="pq-log">
          <nav className="block pq-rail" aria-label="Zones">
            <div className="seg small" role="group" aria-label="Group by">
              {(
                [
                  ['zone', 'Zones'],
                  ['level', 'Levels'],
                ] as const
              ).map(([k, t]) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={rail === k}
                  className={rail === k ? 'on' : ''}
                  onClick={() => {
                    setRail(k)
                    setPlace('')
                  }}
                >
                  {t}
                </button>
              ))}
            </div>
            <ul>
              <li>
                <button type="button" className={!current ? 'on' : ''} onClick={() => setPlace('')}>
                  <span>All</span>
                  <span className="pq-rail-n">{filtered.length}</span>
                </button>
              </li>
              {railItems.map((g) => (
                <li key={g.key}>
                  <button type="button" className={current?.key === g.key ? 'on' : ''} onClick={() => setPlace(g.key)}>
                    <span className="pq-rail-name">
                      {g.title}
                      {g.levels ? (
                        <small className="pq-range">
                          <LevelPill ql={g.levels[0]} level={level} />
                          {g.levels[1] !== g.levels[0] ? <LevelPill ql={g.levels[1]} level={level} /> : null}
                        </small>
                      ) : null}
                    </span>
                    <span className="pq-rail-n" data-tip-text={`${g.together} together`}>
                      {g.rows.length}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <section className="block pq-main">
            <div className="dg-controls pq-filters">
              <label>
                Show{' '}
                <select value={show} onChange={(e) => setShow(e.target.value as Show)}>
                  {SHOWS.map(([k, l]) => (
                    <option key={k} value={k}>
                      {k === 'join' && idx >= 0 ? `${list[idx].name.split(' ')[0]} is behind on` : l}
                    </option>
                  ))}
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
            {behind ? (
              <div className="pq-behind-bar">
                <MemberAvatar c={list[idx]} size={24} />
                <span>
                  <b>{list[idx].name}</b> is behind on <b>{behind.rows.length}</b> quest
                  {behind.rows.length === 1 ? '' : 's'} the others have: <b className="pq-go">{behind.pickUp}</b> to
                  pick up now · <b>{behind.locked}</b> locked behind earlier quests · <b>{behind.low}</b> level too low
                </span>
                {behind.pickUp ? (
                  <button type="button" className="secondary" onClick={() => setPane('pickups')}>
                    Pick-up run →
                  </button>
                ) : null}
              </div>
            ) : null}
            {shown.length ? (
              <QuestGrid
                rows={shown}
                ctx={ctx}
                selected={sel?.id}
                onSelect={(id) => {
                  setSelected(id)
                  // one-column layout: the details sit below the grid
                  if (window.matchMedia('(max-width: 900px)').matches)
                    requestAnimationFrame(() => document.querySelector('.pq-panel')?.scrollIntoView({ block: 'start' }))
                }}
                focus={who}
                showZone={!current || rail === 'level'}
              />
            ) : (
              <p className="muted">No quests match.</p>
            )}
          </section>
          <aside className="block pq-panel">{sel ? <QuestPanel row={sel} ctx={ctx} /> : null}</aside>
        </div>
      ) : null}

      <p className="small muted pq-source">
        {pane === 'log' ? (
          <>
            <GridLegend /> ·{' '}
          </>
        ) : null}
        Levels: <LevelPill ql={level + 5} level={level} /> <LevelPill ql={level + 3} level={level} />{' '}
        <LevelPill ql={level} level={level} /> <LevelPill ql={level - 4} level={level} />{' '}
        <LevelPill ql={Math.max(1, level - 12)} level={level} /> hard → trivial for level {level}, required{' '}
        <ReqPill rl={level + 2} level={level} /> not yet (shown in lists only while it blocks).
        {source ? (
          <>
            {' '}
            Quest data:{' '}
            <a href="https://github.com/Questie/QuestieDB" target="_blank" rel="noreferrer">
              {source}
            </a>{' '}
            (GPLv3), item icons: Wowhead.
          </>
        ) : null}
      </p>
    </div>
  )
}
