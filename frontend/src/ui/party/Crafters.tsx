// Party crafters: who has which profession at what skill, and the enchants members can make for each other (no tip,
// only the reagents), with what each would gain under the receiver's weights.
import { useRef } from 'react'
import type { Character } from '../../domain/character'
import type { Option } from '../../domain/enchantPlan'
import { fullName, GATHERING, partyProfessions, SECONDARY } from '../../domain/party'
import { Empty, Insight, Notes } from '../blocks'
import { Money } from '../format'
import { useSortable } from '../useSortable'
import { MemberAvatar, MemberName, usePartyChars } from './shared'
import { usePartyEnchantData, usePartyPlans } from './usePartyEnchants'

const kind = (name: string) => (GATHERING.has(name) ? 'Gathering' : SECONDARY.has(name) ? 'Secondary' : 'Crafting')
const ORDER = ['Crafting', 'Gathering', 'Secondary']

function Matrix({ list }: { list: Character[] }) {
  const profs = partyProfessions(list)
  const names = [...profs.keys()].sort(
    (a, b) => ORDER.indexOf(kind(a)) - ORDER.indexOf(kind(b)) || a.localeCompare(b),
  )
  return (
    <table className="party-matrix nosort">
      <thead>
        <tr>
          <th>Profession</th>
          {list.map((c) => (
            <th key={c.slug} className="member-col">
              <MemberName c={c} />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {names.map((n, i) => {
          const best = profs.get(n)?.[0]
          const head = i === 0 || kind(names[i - 1]) !== kind(n)
          return (
            <tr key={n} className={head ? 'group-start' : ''}>
              <td>
                {n} <span className="small muted">{kind(n).toLowerCase()}</span>
              </td>
              {list.map((c) => {
                const p = c.professions.find((x) => x.name === n)
                return (
                  <td key={c.slug} className={`skill${p && best?.slug === c.slug ? ' best' : ''}`}>
                    {p ? (
                      <>
                        {p.skill}
                        <span className="muted">/{p.max}</span>
                        <span className="mc-bar" aria-hidden="true">
                          <i style={{ width: `${Math.min(100, (p.skill / 300) * 100)}%` }} />
                        </span>
                      </>
                    ) : (
                      <span className="muted">–</span>
                    )}
                  </td>
                )
              })}
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

interface Offer {
  maker: string
  to: Character
  slot: string
  o: Option
}

function Offers({ list }: { list: Character[] }) {
  const d = usePartyEnchantData(list)
  const { plans } = usePartyPlans(d)
  const root = useRef<HTMLDivElement>(null)
  useSortable(root, [plans])
  if (!d) return <p className="muted">Loading enchant recipes and prices for the party…</p>
  // per receiver and slot: the biggest usable upgrade a party member can make
  const offers: Offer[] = []
  for (const { c, slots } of plans)
    for (const s of slots) {
      const o = s.options.find((x) => x.cost.byParty && !x.blocked && x.gain > 1e-9 && x.cost.total != null)
      if (o) offers.push({ maker: o.cost.byParty as string, to: c, slot: s.gear.slotName, o })
    }
  if (!offers.length)
    return <Empty title="Nothing to make for each other" hint="No party crafter has an upgrade for anyone's gear." />
  const byMaker = new Map<string, Offer[]>()
  for (const x of offers) byMaker.set(x.maker, [...(byMaker.get(x.maker) ?? []), x])
  const chars = new Map(list.map((c) => [fullName(c), c]))
  return (
    <div ref={root}>
      {[...byMaker].map(([maker, xs]) => {
        const mc = chars.get(maker)
        const total = xs.reduce((a, x) => a + (x.o.cost.total ?? 0), 0)
        return (
          <section key={maker} className="block party-member-block">
            <h2>
              {mc ? <MemberAvatar c={mc} size={28} /> : null}
              <span>{maker} can make</span>
              <span className="grow" />
              <span className="small muted">
                {xs.length} upgrade{xs.length === 1 ? '' : 's'} · reagents <Money c={total} />
              </span>
            </h2>
            <table>
              <thead>
                <tr>
                  <th>For</th>
                  <th>Slot</th>
                  <th>Enchant</th>
                  <th className="num">Gain</th>
                  <th className="num">Reagents</th>
                </tr>
              </thead>
              <tbody>
                {xs.map((x) => (
                  <tr key={`${x.to.slug}-${x.slot}`}>
                    <td data-v={x.to.name}>
                      <MemberName c={x.to} />
                    </td>
                    <td>{x.slot}</td>
                    <td>{x.o.cand.name}</td>
                    <td className="num" data-v={x.o.gain}>
                      <b>+{x.o.gain.toFixed(1)}</b>
                    </td>
                    <td className="num" data-v={x.o.cost.total ?? 0}>
                      <Money c={x.o.cost.total} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )
      })}
      <Notes
        items={[
          'Gain is in points of the receiver’s stat weights (as saved in the Enchants tab).',
          'Only the best upgrade per slot that a party member can cast or craft is shown.',
          'Party crafters charge no tip, so the cost is the reagents at current AH prices.',
        ]}
      />
    </div>
  )
}

export function Crafters() {
  const { list, loading } = usePartyChars()
  if (!list.length)
    return loading ? (
      <p className="muted">Loading the party…</p>
    ) : (
      <Empty title="No party yet" hint="Add members in the Roster first." />
    )
  const profs = partyProfessions(list)
  const missing = ['Enchanting', 'Blacksmithing', 'Leatherworking', 'Alchemy', 'Tailoring', 'Engineering'].filter(
    (p) => !profs.has(p),
  )
  return (
    <div className="party">
      <section className="block panel-head">
        <div className="ph-top">
          <h2>Party crafters</h2>
        </div>
        <p className="ph-desc">Who makes what in your group, and the upgrades you can trade without tips.</p>
      </section>
      <section className="block">
        <h2>Professions</h2>
        <Matrix list={list} />
        {missing.length ? (
          <Insight tone="info" title={`Not covered: ${missing.join(', ')}`}>
            Buy those items on the AH or tip a crafter.
          </Insight>
        ) : null}
      </section>
      <Offers list={list} />
    </div>
  )
}
