// Roster extras from Blizzard's statistics and quest log: quests several members have open, and party records.
import type { Character } from '../../domain/character'
import { partyRecords, sharedQuests } from '../../domain/party'
import { MemberName } from './shared'

/** Quests two or more members have in progress (as of each member's last logout). */
export function SharedQuests({ list }: { list: Character[] }) {
  const quests = sharedQuests(list)
  const known = list.filter((c) => c.activeQuests)
  if (!known.length) return null
  const bySlug = new Map(list.map((c) => [c.slug, c]))
  return (
    <section className="block shared-quests">
      <h3>Shared quests</h3>
      <p className="small muted">Quests more than one of you has open, as of each member's last logout.</p>
      {quests.length ? (
        <ul className="sq-list">
          {quests.map((q) => (
            <li key={q.id}>
              <span className="sq-name">{q.name}</span>
              <span className="sq-who">
                {q.slugs.map((s) => {
                  const c = bySlug.get(s)
                  return c ? <MemberName key={s} c={c} /> : null
                })}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          No quests in common right now ({known.map((c) => `${c.name} ${c.activeQuests?.length ?? 0}`).join(' · ')}{' '}
          open).
        </p>
      )}
    </section>
  )
}

/** Who leads the party in kills, deaths, flights, potions … */
export function PartyRecords({ list }: { list: Character[] }) {
  const rows = partyRecords(list)
  if (!rows.length) return null
  return (
    <section className="block party-records">
      <h3>Party records</h3>
      <table className="party-matrix nosort">
        <thead>
          <tr>
            <th>Statistic</th>
            {list.map((c) => (
              <th key={c.slug} className="member-col">
                <MemberName c={c} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <td data-tip-text={r.tip}>{r.label}</td>
              {r.values.map((v, i) => {
                const lead = r.leader === list[i].slug
                return (
                  <td key={list[i].slug} className={`skill${lead ? ' best' : ''}`}>
                    {v === null ? <span className="muted">–</span> : v.toLocaleString('en-GB')}
                    {lead ? <span aria-label="leader"> 👑</span> : null}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
