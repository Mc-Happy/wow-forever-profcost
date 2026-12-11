// Party enchant plan: every member's best enchants within their own budget (their saved weights, party crafters cast
// without a tip), empty and wrong-stat slots highlighted, and one merged shopping list for the whole group.
import { useRef, useState } from 'react'
import type { Copper } from '../../api/types'
import { auctionatorEntries } from '../../domain/auctionator'
import type { Character } from '../../domain/character'
import { afterHave, budgetPlan, shoppingList, type Budgeted, type SlotPlan } from '../../domain/enchantPlan'
import { enchantAudit, roleOf } from '../../domain/party'
import { ENCHANTING } from '../../domain/enchantCatalog'
import { itemName } from '../../domain/names'
import { store } from '../../domain/store'
import { useApp } from '../../state/app'
import { ls } from '../../state/storage'
import { Empty, Insight, Notes } from '../blocks'
import { Money } from '../format'
import { NumberInput } from '../NumberInput'
import { copyText, ItemLink, WIcon } from '../primitives'
import { useSortable } from '../useSortable'
import { ByParty, MemberAvatar, MemberName, RoleBadge, savedWeights, usePartyChars } from './shared'
import { enchantOpts, usePartyEnchantData, usePartyPlans } from './usePartyEnchants'

const BUDGET_KEY = 'profcost.partyBudget'
const ONLY_KEY = 'profcost.partyOnlyEnchanter'

interface Planned {
  c: Character
  slots: SlotPlan[]
  plan: Budgeted
  budgetG: number
}

function howText(p: Budgeted['picks'][number]): string {
  const c = p.option.cost
  if (c.byParty && c.how !== 'buy') return ''
  return c.how === 'enchanter' ? 'enchanter + tip' : c.how === 'buy' ? 'buy on AH' : c.how === 'craft' ? 'craft' : ''
}

function MemberBlock({ m, setBudget }: { m: Planned; setBudget: (g: number) => void }) {
  const audit = enchantAudit(m.c, savedWeights(m.c))
  const flag = new Map(audit.lines.map((l) => [l.gear.slot, l.kind]))
  const pickOf = new Map(m.plan.picks.map((p) => [p.slot.gear.slot, p]))
  const rows = m.slots.filter((s) => flag.has(s.gear.slot) || pickOf.has(s.gear.slot))
  return (
    <section className="block party-member-block" data-member={m.c.slug}>
      <h2>
        <MemberAvatar c={m.c} size={30} />
        <span>
          {m.c.name} {m.c.surname}
        </span>
        <RoleBadge role={roleOf(m.c)} />
        <span className="grow" />
        <label className="small" data-tip-text="Gold this member spends on enchants; 0 = best upgrade in every slot">
          Budget (g){' '}
          <NumberInput
            size="sm"
            min={0}
            step={1}
            value={m.budgetG}
            onChange={(e) => setBudget(Number(e.target.value))}
          />
        </label>
        <span className="small muted">
          {m.plan.picks.length} enchant{m.plan.picks.length === 1 ? '' : 's'} · <Money c={m.plan.cost} />
        </span>
      </h2>
      {rows.length ? (
        <table className="nosort">
          <thead>
            <tr>
              <th>Slot</th>
              <th>Now</th>
              <th>Plan</th>
              <th className="num">Gain</th>
              <th className="num">Cost</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => {
              const f = flag.get(s.gear.slot)
              const p = pickOf.get(s.gear.slot)
              return (
                <tr
                  key={s.gear.slot}
                  className={f === 'empty' ? 'audit-empty' : f === 'wrongStat' ? 'audit-wrong' : ''}
                >
                  <td>{s.gear.slotName}</td>
                  <td>
                    {s.gear.enchant ? (
                      <span className={f === 'wrongStat' ? 'bad' : ''}>
                        {s.gear.enchant.display.replace(/^Enchanted: /, '')}
                        {f === 'wrongStat' ? <span className="tag bad">wrong stat</span> : null}
                      </span>
                    ) : (
                      <span className="muted">empty</span>
                    )}
                  </td>
                  <td>
                    {p ? (
                      <>
                        {p.option.cand.name}
                        {p.option.cost.byParty && p.option.cost.how !== 'buy' ? (
                          <ByParty who={p.option.cost.byParty} />
                        ) : (
                          <span className="small muted"> · {howText(p)}</span>
                        )}
                      </>
                    ) : (
                      <span className="muted">
                        {s.best ? (m.budgetG > 0 ? 'over budget' : 'below min gain / g') : 'no upgrade found'}
                      </span>
                    )}
                  </td>
                  <td className="num">{p ? <b>+{p.option.gain.toFixed(1)}</b> : null}</td>
                  <td className="num">{p ? <Money c={p.option.cost.total} /> : null}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      ) : (
        <p className="muted small">Fully enchanted, nothing better in reach.</p>
      )}
    </section>
  )
}

interface ShopLine {
  id: number
  need: number
  have: number
  buy: number
  total: Copper
  max: Copper
  split: { c: Character; qty: number }[]
}

function mergedShopping(planned: Planned[]): ShopLine[] {
  const m = new Map<number, ShopLine>()
  for (const p of planned) {
    const have = ls.json<Record<number, number>>(`profcost.enchantHave.${p.c.slug}`, {})
    for (const l of afterHave(shoppingList(p.plan.picks), have)) {
      const e = m.get(l.id) ?? { id: l.id, need: 0, have: 0, buy: 0, total: 0, max: 0, split: [] }
      e.need += l.need
      e.have += l.have
      e.buy += l.buy
      e.total += l.total
      e.max = Math.max(e.max, l.max)
      e.split.push({ c: p.c, qty: l.need })
      m.set(l.id, e)
    }
  }
  return [...m.values()].sort((a, b) => b.total - a.total)
}

function Shopping({ planned, items }: { planned: Planned[]; items: Parameters<typeof itemName>[0] }) {
  const lines = mergedShopping(planned)
  const ta = useRef<HTMLTextAreaElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const root = useRef<HTMLDivElement>(null)
  useSortable(root, [lines.length, planned])
  if (!lines.length) return null
  const toBuy = lines.filter((l) => l.buy > 0)
  const total = toBuy.reduce((a, l) => a + l.total, 0)
  const auc = auctionatorEntries(
    'Enchants party',
    toBuy.map((l) => ({ name: itemName(items, l.id), qty: l.buy, max: l.max })),
    { maxPrice: useApp.getState().aucMaxPrice },
  )
  return (
    <section className="block" ref={root}>
      <h2>Party shopping list</h2>
      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th className="num">Need</th>
            <th className="num">Have</th>
            <th className="num">Buy</th>
            <th className="num">Cost</th>
            <th>For</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.id}>
              <td data-v={itemName(items, l.id)}>
                <WIcon icon={store.infos.get(l.id)?.icon} /> <ItemLink id={l.id} cat={items} />
              </td>
              <td className="num">{l.need}</td>
              <td className="num">{l.have || ''}</td>
              <td className="num">
                <b>{l.buy}</b>
              </td>
              <td className="num" data-v={l.total}>
                <Money c={l.total} />
              </td>
              <td>
                <span className="split-list">
                  {l.split.map((s) => (
                    <span key={s.c.slug}>
                      <MemberName c={s.c} avatar={false} /> {s.qty}
                    </span>
                  ))}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="fv-sum">
        <div>
          <span className="muted small">To buy</span>
          <b>
            <Money c={total} />
          </b>
        </div>
        <div>
          <span className="muted small">Items</span>
          <b>{toBuy.length}</b>
        </div>
        <div>
          <button type="button" ref={btn} onClick={() => void copyText(auc, ta.current, btn.current)}>
            Copy Auctionator list
          </button>
          <textarea ref={ta} readOnly value={auc} hidden />
        </div>
      </div>
      <Notes
        items={[
          'Have counts come from each member’s Enchants tab.',
          'Reagents for a party crafter’s enchant go to that crafter; kits bought on the AH go to the wearer.',
        ]}
      />
    </section>
  )
}

export function PartyEnchants() {
  const { list, loading } = usePartyChars()
  const d = usePartyEnchantData(list)
  const [partyOnly, setPartyOnlyState] = useState(() => ls.get(ONLY_KEY) === '1')
  const setPartyOnly = (v: boolean) => {
    ls.set(ONLY_KEY, v ? '1' : '0')
    setPartyOnlyState(v)
  }
  const { plans, crafters } = usePartyPlans(d, partyOnly)
  const enchanter = crafters.find((x) => x.prof === ENCHANTING)
  const [budgets, setBudgets] = useState<Record<string, number>>(() => ls.json(BUDGET_KEY, {}))
  if (!list.length)
    return loading ? (
      <p className="muted">Loading the party…</p>
    ) : (
      <Empty title="No party yet" hint="Add members in the Roster first." />
    )
  if (!d) return <p className="muted">Loading enchant recipes and prices for the party…</p>
  const { budgetG: defBudget, minPerGold } = enchantOpts()
  const setBudget = (slug: string, g: number) => {
    const next = { ...budgets, [slug]: Math.max(0, Number(g) || 0) }
    ls.set(BUDGET_KEY, JSON.stringify(next))
    setBudgets(next)
  }
  const planned: Planned[] = plans.map(({ c, slots }) => {
    const budgetG = budgets[c.slug] ?? defBudget
    return { c, slots, budgetG, plan: budgetPlan(slots, budgetG > 0 ? budgetG * 10000 : null, minPerGold) }
  })
  const cost = planned.reduce((a, p) => a + p.plan.cost, 0)
  const picks = planned.reduce((a, p) => a + p.plan.picks.length, 0)
  const byParty = planned.reduce(
    (a, p) => a + p.plan.picks.filter((x) => x.option.cost.byParty && x.option.cost.how !== 'buy').length,
    0,
  )
  const budgetSum = planned.every((p) => p.budgetG > 0) ? planned.reduce((a, p) => a + p.budgetG * 10000, 0) : null
  let gaps = 0
  let fixed = 0
  for (const p of planned) {
    const picked = new Set(p.plan.picks.map((x) => x.slot.gear.slot))
    for (const l of enchantAudit(p.c, savedWeights(p.c)).lines) {
      gaps++
      if (picked.has(l.gear.slot)) fixed++
    }
  }
  return (
    <div className="party">
      <section className="block panel-head">
        <div className="ph-top">
          <h2>Party enchants</h2>
        </div>
        <p className="ph-desc">Each member&apos;s best enchants within their budget, bought together.</p>
        <p className="ph-hint">Weights, tip and min gain per gold come from each member&apos;s Enchants tab</p>
        <label
          className="switch"
          data-tip-text="Leave out Enchanting spells above your party enchanter's skill, so nobody needs an outside enchanter"
        >
          <input type="checkbox" checked={partyOnly} onChange={(e) => setPartyOnly(e.target.checked)} />
          <span className="sw" />
          {enchanter
            ? `Only what ${enchanter.who.split(' ')[0]} can cast (Enchanting ${enchanter.skill})`
            : 'No outside enchanter'}
        </label>
      </section>
      <div className="cards party-sum">
        <div className="card">
          <h3>Party cost</h3>
          <div className="big">
            <Money c={cost} />
          </div>
          <div className="sub">
            {budgetSum != null ? (
              <>
                of <Money c={budgetSum} /> budget
              </>
            ) : (
              'no total budget'
            )}
          </div>
        </div>
        <div className="card">
          <h3>Enchants</h3>
          <div className="big">{picks}</div>
          <div className="sub">{byParty} by party crafters</div>
        </div>
        <div className="card">
          <h3>Gaps fixed</h3>
          <div className="big">
            {fixed}
            <small className="muted"> / {gaps}</small>
          </div>
          <div className="sub">empty or wrong-stat slots the plan fills</div>
        </div>
      </div>
      {byParty ? (
        <Insight tone="good" title={`${byParty} enchants need no tip`}>
          Your party&apos;s crafters can make them from the reagents.
        </Insight>
      ) : null}
      {planned.map((m) => (
        <MemberBlock key={m.c.slug} m={m} setBudget={(g) => setBudget(m.c.slug, g)} />
      ))}
      <Shopping planned={planned} items={d.items} />
    </div>
  )
}
