// Pick-ups: quests members can pick up right now to join the others, one card per quest giver (with who should pick
// each quest up), grouped by the giver's zone.
import type { Character } from '../../domain/character'
import { giverPickups, wayCommand, type PartyQuestRow } from '../../domain/quests'
import { CopyWay, LevelPill } from './Quests'
import { GameIcon, ItemIcon, QuestIcon, TYPE_ICON } from './questIcons'
import { MemberAvatar } from './shared'

export function QuestPickups({
  list,
  rows,
  zones,
  only,
  onOpen,
}: {
  list: Character[]
  rows: PartyQuestRow[]
  zones: Map<number, string>
  /** perspective member index (-1 = everyone) */
  only: number
  onOpen: (id: number) => void
}) {
  const plan = giverPickups(rows, zones, only)
  if (!plan.length) {
    return (
      <p className="muted">
        Nothing to pick up – {only >= 0 ? `${list[only].name} is` : 'everyone is'} in sync with the party&apos;s quests.
      </p>
    )
  }
  return (
    <div className="pq-pickups">
      <p className="small muted">
        Quests someone can pick up now that another member already has – grab them before heading out. Click a quest to
        see it in the quest log.
      </p>
      <div className="pq-givers">
        {plan.flatMap((z) =>
          z.givers.map((g, k) => {
            const at = g.actor?.at[0]
            return (
              <div key={g.actor ? `${g.actor.k}${g.actor.id}` : `?${z.zone}-${k}`} className="pq-giver">
                <span className="kicker pq-giver-zone">{z.name}</span>
                <div className="pq-giver-head">
                  {g.actor?.k === 'item' ? (
                    <ItemIcon id={g.actor.id} size={36} />
                  ) : (
                    <GameIcon icon={g.actor?.k === 'obj' ? TYPE_ICON.start : TYPE_ICON.talk} size={36} />
                  )}
                  <div>
                    <b>{g.actor?.name ?? 'Unknown quest giver'}</b>
                    <div className="muted small">
                      {at
                        ? `${at[0] === z.zone ? '' : `${zones.get(at[0]) ?? `Zone ${at[0]}`} `}${at[1].toFixed(0)}, ${at[2].toFixed(0)}`
                        : g.actor?.k === 'item'
                          ? 'starts from an item'
                          : 'location unknown'}
                    </div>
                  </div>
                  {at && g.actor ? <CopyWay cmd={wayCommand(g.actor, at, zones)} label="/way" /> : null}
                </div>
                <ul>
                  {g.quests.map(({ row, who }) => {
                    const low = Math.min(...who.map((i) => list[i].level))
                    return (
                      <li key={row.id}>
                        <button type="button" className="pq-pick" onClick={() => onOpen(row.id)}>
                          <QuestIcon q={row.info} size={18} />
                          <LevelPill ql={row.info?.ql} level={low} />
                          <span className="pq-pick-name">{row.name}</span>
                        </button>
                        <span
                          className="pq-who-needs"
                          data-tip-text={`Pick up: ${who.map((i) => list[i].name).join(', ')}`}
                        >
                          {who.map((i) => (
                            <MemberAvatar key={i} c={list[i]} size={20} />
                          ))}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )
          }),
        )}
      </div>
    </div>
  )
}
