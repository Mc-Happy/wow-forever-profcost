// Party records from Blizzard's statistics: who leads in kills, deaths, flights, potions …
import type { Character } from '../../domain/character'
import { partyRecords } from '../../domain/party'
import { MemberName } from './shared'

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
