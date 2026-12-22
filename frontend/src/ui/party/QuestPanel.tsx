// The selected quest's details beside the quest grid: what to do (objectives with icons), what it needs and gives,
// where to pick it up / turn it in (with /way and the map), each member's next action and the chain.
import { difficulty, type PartyQuestRow } from '../../domain/quests'
import { classColor } from '../character/classes'
import {
  ActorCard,
  Chain,
  DIFF_WORD,
  LevelPill,
  NextAction,
  QuestMap,
  ReqPill,
  StatusChip,
  questUrl,
  type Ctx,
  type Pin,
} from './Quests'
import { GameIcon, GoalList, ItemChip, QuestIcon, TYPE_ICON } from './questIcons'
import { MemberAvatar } from './shared'

export function QuestPanel({ row, ctx }: { row: PartyQuestRow; ctx: Ctx }) {
  const q = row.info
  const { zones, level, factions } = ctx
  const first = q?.start?.find((a) => a.at.length)?.at[0]
  const pins: Pin[] = first
    ? [...(q?.start ?? []).map((a) => [a, false] as const), ...(q?.end ?? []).map((a) => [a, true] as const)].flatMap(
        ([a, end]) =>
          a.at
            .filter((p) => p[0] === first[0])
            .map((p) => ({ x: p[1], y: p[2], end, label: `${end ? 'Turn in' : 'Pick up'}: ${a.name}` })),
      )
    : []
  const startItem = q?.start?.find((a) => a.k === 'item')
  const needs = !!(q?.srcItem || q?.reqItems?.length || startItem)
  return (
    <article className="pq-panel-body" aria-live="polite">
      <header className="pq-panel-head">
        <QuestIcon q={q} size={36} />
        <div>
          <h3>
            <a href={questUrl(row.id)} target="_blank" rel="noreferrer">
              {row.name}
            </a>
          </h3>
          <div className="pq-facts">
            <LevelPill ql={q?.ql} level={level} />
            <ReqPill rl={q?.rl} level={level} />
            {q?.z ? <span>{zones.get(q.z) ?? `Zone ${q.z}`}</span> : null}
            <a className="pq-wh small" href={questUrl(row.id)} target="_blank" rel="noreferrer">
              Wowhead ↗
            </a>
          </div>
          {q?.bcFor ? (
            <p className="small muted">Optional breadcrumb to {ctx.info.get(q.bcFor)?.n ?? `quest ${q.bcFor}`}</p>
          ) : null}
        </div>
      </header>
      {!q ? <p className="muted">No QuestieDB details for this quest yet.</p> : null}

      {q?.goals?.length || q?.obj ? (
        <section className="pq-sec">
          <h5>Objectives</h5>
          {q.goals?.length ? <GoalList goals={q.goals} /> : null}
          {q.obj ? <blockquote className="pq-obj">{q.obj}</blockquote> : null}
        </section>
      ) : null}

      {needs || q?.rep?.length ? (
        <div className="pq-needs-gives">
          {needs ? (
            <section className="pq-sec">
              <h5>Needs</h5>
              <div className="pq-items">
                {startItem ? <ItemChip item={startItem} label="Starts from" /> : null}
                {q?.srcItem && q.srcItem.id !== startItem?.id ? <ItemChip item={q.srcItem} label="Given" /> : null}
                {q?.reqItems?.map((it) => (
                  <ItemChip key={it.id} item={it} label="Carry" />
                ))}
              </div>
            </section>
          ) : null}
          {q?.rep?.length ? (
            <section className="pq-sec">
              <h5>Reputation</h5>
              <ul className="pq-rep">
                {q.rep.map(([f, n]) => (
                  <li key={f}>
                    <GameIcon icon={TYPE_ICON.rep} size={18} />
                    <span>{factions.get(f) ?? `Faction #${f}`}</span>
                    <b className={n > 0 ? 'pq-go' : 'pq-bad'}>
                      {n > 0 ? '+' : ''}
                      {n}
                    </b>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}

      {q?.start?.length || q?.end?.length ? (
        <section className="pq-sec">
          <h5>Where</h5>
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
        <ul className="pq-party">
          {ctx.list.map((c, i) => {
            const s = row.status[i]
            const d = difficulty(q?.ql, c.level)
            return (
              <li key={c.slug} style={{ '--cls': classColor(c.classId) } as React.CSSProperties}>
                <div className="pq-who">
                  <MemberAvatar c={c} size={22} /> <b style={{ color: classColor(c.classId) }}>{c.name}</b>{' '}
                  <span
                    className={`lvl-pill q-${d}`}
                    data-tip-text={`${c.name} is level ${c.level}${q?.ql ? ` – this quest is ${DIFF_WORD[d]} for them` : ''}`}
                  >
                    {c.level}
                  </span>
                  <StatusChip c={c} s={s} words />
                </div>
                <div className="pq-next">
                  <NextAction c={c} s={s} id={row.id} q={q} ctx={ctx} />
                </div>
              </li>
            )
          })}
        </ul>
      </section>

      <Chain id={row.id} ctx={ctx} />
    </article>
  )
}
