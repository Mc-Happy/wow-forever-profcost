// Mats & kit: a consumables kit per member by role (crafted by the party's alchemist when cheaper than the AH), the
// reagents it and the party enchant plan need, which of those a party gatherer can collect, and what is left to buy.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Catalog } from '../../api/types'
import type { AlchEntry } from '../../domain/alchemy'
import { craftVsBuy } from '../../domain/alchemy'
import { auctionatorEntries } from '../../domain/auctionator'
import { shoppingList } from '../../domain/enchantPlan'
import { fullName, partyProfessions, roleOf } from '../../domain/party'
import { flows, kitRules, matNeeds, pickEntry, type KitLine } from '../../domain/partyMats'
import { makeUnitCost } from '../../domain/pricing'
import { learnSkill } from '../../domain/recipes'
import { itemName } from '../../domain/names'
import { store } from '../../domain/store'
import { loadAlchemy } from '../../services/tabs'
import { useApp } from '../../state/app'
import { source } from '../../state/source'
import { ls } from '../../state/storage'
import { Empty, Insight, Notes } from '../blocks'
import { Money } from '../format'
import { NumberInput } from '../NumberInput'
import { copyText, ItemLink } from '../primitives'
import { MemberName, usePartyChars } from './shared'
import { BUDGET_KEY, ONLY_KEY, planBudgets, usePartyEnchantData, usePartyPlans } from './usePartyEnchants'

const KIT_KEY = 'profcost.partyKit'

interface Priced extends KitLine {
  craft: boolean
  /** copper per potion: crafted (materials) or bought */
  unit: number | null
  total: number | null
  /** the alchemist can't make it yet */
  needSkill: number | null
}

function useAlchemy(level: number) {
  const form = useApp((s) => s.form)
  const house = useApp((s) => s.houseVersion)
  const [data, setData] = useState<{ cat: Catalog; list: AlchEntry[] } | null>(null)
  useEffect(() => {
    let live = true
    useApp.getState().set({ busy: true })
    loadAlchemy(source(), { ...form, level }, (m) => useApp.getState().setStatus(m))
      .then((d) => {
        if (!live) return
        setData({ cat: d.cat, list: d.list })
        useApp.getState().setStatus('')
        useApp.getState().bump()
      })
      .catch((e) => useApp.getState().setStatus((e as Error).message, true))
      .finally(() => useApp.getState().set({ busy: false }))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level, form.faction, house])
  return data
}

export function MatsKit() {
  const { list, loading } = usePartyChars()
  const maxLevel = list.reduce((a, c) => Math.max(a, c.level), 1)
  const alch = useAlchemy(maxLevel)
  const dataVersion = useApp((s) => s.dataVersion)
  const [qtys, setQtys] = useState<Record<string, number>>(() => ls.json(KIT_KEY, {}))
  // the party enchant plan (same budgets and enchanter switch as the Enchants tool) for its reagents
  const ench = usePartyEnchantData(list)
  const { plans } = usePartyPlans(ench, ls.get(ONLY_KEY) === '1')
  const ta = useRef<HTMLTextAreaElement>(null)
  const btn = useRef<HTMLButtonElement>(null)

  const profs = useMemo(() => partyProfessions(list), [list])
  const alchemist = profs.get('Alchemy')?.[0] ?? null

  const kit = useMemo<Priced[]>(() => {
    if (!alch) return []
    const uc = makeUnitCost(alch.cat, { faction: list[0]?.faction ?? 'A' })
    const out: Priced[] = []
    for (const c of list)
      for (const rule of kitRules(c, roleOf(c))) {
        const x = pickEntry(alch.list, rule, c.level, alchemist?.skill ?? null)
        if (!x) continue
        const qty = qtys[`${c.slug}:${rule.key}`] ?? rule.qty
        const cvb = craftVsBuy(alch.cat, x.r, uc)
        const need = learnSkill(x.r).skill
        const canCraft = !!alchemist && alchemist.skill >= need && cvb.per != null
        const craft = canCraft && (cvb.buy == null || (cvb.per as number) <= cvb.buy)
        const unit = craft ? cvb.per : (cvb.buy ?? (canCraft ? cvb.per : null))
        out.push({
          c,
          rule,
          x,
          qty,
          craft,
          unit,
          total: unit == null ? null : unit * qty,
          needSkill: alchemist && alchemist.skill < need ? need : null,
        })
      }
    return out
    // dataVersion: prices changed in the store
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alch, list, qtys, alchemist, dataVersion])

  const enchantShop = useMemo(() => {
    const planned = planBudgets(plans, ls.json(BUDGET_KEY, {}))
    return shoppingList(planned.flatMap((p) => p.plan.picks))
  }, [plans])

  if (!list.length)
    return loading ? (
      <p className="muted">Loading the party…</p>
    ) : (
      <Empty title="No party yet" hint="Add members in the Roster first." />
    )
  if (!alch) return <p className="muted">Loading Alchemy recipes and prices…</p>

  const setQty = (key: string, n: number) => {
    const next = { ...qtys, [key]: Math.max(0, Math.round(Number(n) || 0)) }
    ls.set(KIT_KEY, JSON.stringify(next))
    setQtys(next)
  }
  const uc = makeUnitCost(alch.cat, { faction: list[0]?.faction ?? 'A' })
  const needs = matNeeds(
    kit.map((k) => ({ x: k.x, qty: k.qty, craft: k.craft })),
    enchantShop.map((e) => ({ id: e.id, qty: e.qty })),
  )
  const value = (id: number, qty: number) => {
    const fromEnchant = enchantShop.find((e) => e.id === id)
    const u = uc(id)?.price ?? (fromEnchant ? fromEnchant.total / fromEnchant.qty : null)
    return u == null ? null : u * qty
  }
  // crafted goods (armor kits, bars from a catalog) share the raw material's subclass: never "gathered"
  const crafted = (id: number) =>
    alch.cat.creators.has(id) || [...(ench?.cats.values() ?? [])].some((c) => c.creators.has(id))
  const flowRows = flows(needs, (id) => (crafted(id) ? null : store.infos.get(id)?.subclass), profs)
  const gathered = new Set(flowRows.filter((f) => f.gatherer).map((f) => f.need.id))
  const savedByGathering = flowRows.reduce((a, f) => a + (f.gatherer ? (value(f.need.id, f.need.qty) ?? 0) : 0), 0)
  const kitCost = kit.reduce((a, k) => a + (k.total ?? 0), 0)
  const craftedLines = kit.filter((k) => k.craft && k.qty > 0).length

  // what is left to buy: bought potions + mats nobody in the party gathers
  const buyRows = [
    ...kit
      .filter((k) => !k.craft && k.qty > 0)
      .map((k) => ({ id: k.x.out, qty: k.qty, total: k.total, why: `${k.c.name} · ${k.rule.label}` })),
    ...needs
      .filter((n) => !gathered.has(n.id))
      .map((n) => ({ id: n.id, qty: n.qty, total: value(n.id, n.qty), why: [...n.uses].join(' + ') })),
  ]
  const merged = new Map<number, { id: number; qty: number; total: number | null; why: Set<string> }>()
  for (const r of buyRows) {
    const e = merged.get(r.id) ?? { id: r.id, qty: 0, total: 0, why: new Set<string>() }
    e.qty += r.qty
    e.total = e.total == null || r.total == null ? null : e.total + r.total
    e.why.add(r.why)
    merged.set(r.id, e)
  }
  const toBuy = [...merged.values()].sort((a, b) => (b.total ?? 0) - (a.total ?? 0))
  const buyTotal = toBuy.reduce((a, r) => a + (r.total ?? 0), 0)
  const names = { items: { ...alch.cat.items, ...(ench?.items.items ?? {}) } }
  const auc = auctionatorEntries(
    'Party supplies',
    toBuy.map((r) => ({ name: itemName(names, r.id), qty: r.qty, max: 0 })),
    { maxPrice: false },
  )

  return (
    <div className="party">
      <section className="block panel-head">
        <div className="ph-top">
          <h2>Mats &amp; kit</h2>
        </div>
        <p className="ph-desc">Consumables per role, and the reagents your gatherers can bring instead of buying.</p>
        <p className="ph-hint">
          {alchemist
            ? `${alchemist.who} crafts potions (Alchemy ${alchemist.skill}) when that beats the AH`
            : 'No alchemist in the party: potions are priced on the AH'}
        </p>
      </section>

      <div className="cards party-sum">
        <div className="card">
          <h3>Kit cost</h3>
          <div className="big">
            <Money c={kitCost} />
          </div>
          <div className="sub">
            {craftedLines} of {kit.filter((k) => k.qty > 0).length} lines crafted
          </div>
        </div>
        <div className="card">
          <h3>Gather instead</h3>
          <div className="big">
            <Money c={savedByGathering} />
          </div>
          <div className="sub">AH value of mats the party can collect</div>
        </div>
        <div className="card">
          <h3>Still to buy</h3>
          <div className="big">
            <Money c={buyTotal} />
          </div>
          <div className="sub">{toBuy.length} items, potions and enchants</div>
        </div>
      </div>

      <section className="block">
        <h2>Consumables kit</h2>
        <table className="nosort">
          <thead>
            <tr>
              <th>Member</th>
              <th>For</th>
              <th>Item</th>
              <th className="num">Qty</th>
              <th>Source</th>
              <th className="num">Each</th>
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {kit.map((k, i) => (
              <tr key={`${k.c.slug}:${k.rule.key}`} className={i > 0 && kit[i - 1].c !== k.c ? 'group-start' : ''}>
                <td>{i === 0 || kit[i - 1].c !== k.c ? <MemberName c={k.c} /> : null}</td>
                <td className="small muted">{k.rule.label}</td>
                <td>
                  <ItemLink id={k.x.out} cat={names} />
                </td>
                <td className="num">
                  <NumberInput
                    size="sm"
                    min={0}
                    step={1}
                    value={k.qty}
                    aria-label={`${k.rule.label} for ${k.c.name}`}
                    onChange={(e) => setQty(`${k.c.slug}:${k.rule.key}`, Number(e.target.value))}
                  />
                </td>
                <td className="small">
                  {k.craft ? (
                    <span className="by-party">craft · {alchemist?.who.split(' ')[0]}</span>
                  ) : k.needSkill ? (
                    <span className="muted">buy · needs Alchemy {k.needSkill}</span>
                  ) : (
                    <span className="muted">buy on AH</span>
                  )}
                </td>
                <td className="num">
                  <Money c={k.unit} />
                </td>
                <td className="num">
                  <Money c={k.total} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="block">
        <h2>Gather instead of buying</h2>
        {flowRows.length ? (
          <table className="nosort">
            <thead>
              <tr>
                <th>Material</th>
                <th className="num">Qty</th>
                <th>Needed for</th>
                <th>Who gathers it</th>
                <th className="num">AH value</th>
              </tr>
            </thead>
            <tbody>
              {flowRows
                .sort((a, b) => (value(b.need.id, b.need.qty) ?? 0) - (value(a.need.id, a.need.qty) ?? 0))
                .map((f) => {
                  const gc = f.gatherer ? list.find((c) => fullName(c) === f.gatherer?.who) : null
                  return (
                    <tr key={f.need.id}>
                      <td>
                        <ItemLink id={f.need.id} cat={names} />
                      </td>
                      <td className="num">{f.need.qty}</td>
                      <td className="small">{[...f.need.uses].join(' + ')}</td>
                      <td>
                        {gc ? (
                          <>
                            <MemberName c={gc} /> <span className="small muted">{f.prof}</span>
                          </>
                        ) : (
                          <span className="muted small">nobody · {f.prof}</span>
                        )}
                      </td>
                      <td className="num">
                        <Money c={value(f.need.id, f.need.qty)} />
                      </td>
                    </tr>
                  )
                })}
            </tbody>
          </table>
        ) : (
          <Empty title="No gatherable materials" hint="The kit and enchants only need bought or vendor items." />
        )}
        {!ench ? (
          <Insight tone="info" title="Enchant materials still loading">
            They join this list once the party enchant plan is priced.
          </Insight>
        ) : null}
      </section>

      <section className="block">
        <h2>Still to buy</h2>
        {toBuy.length ? (
          <>
            <table className="nosort">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="num">Qty</th>
                  <th>For</th>
                  <th className="num">Cost</th>
                </tr>
              </thead>
              <tbody>
                {toBuy.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <ItemLink id={r.id} cat={names} />
                    </td>
                    <td className="num">{Number.isInteger(r.qty) ? r.qty : r.qty.toFixed(1)}</td>
                    <td className="small muted">{[...r.why].join(', ')}</td>
                    <td className="num">
                      <Money c={r.total} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="fv-sum">
              <div>
                <span className="muted small">Total</span>
                <b>
                  <Money c={buyTotal} />
                </b>
              </div>
              <div>
                <button type="button" ref={btn} onClick={() => void copyText(auc, ta.current, btn.current)}>
                  Copy Auctionator list
                </button>
                <textarea ref={ta} readOnly value={auc} hidden />
              </div>
            </div>
          </>
        ) : (
          <Empty title="Nothing to buy" hint="The party gathers or crafts everything." />
        )}
        <Notes
          items={[
            'Kit picks: the highest product each member can use that the party alchemist can make.',
            'Mats a party member gathers are left out of the to-buy list.',
            'Enchant reagents follow the budgets and the enchanter switch of the party Enchants tool.',
          ]}
        />
      </section>
    </div>
  )
}
