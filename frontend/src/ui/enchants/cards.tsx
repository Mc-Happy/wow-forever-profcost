// Enchant planner details: what an enchant gives, what it costs (reagents / finished item with AH depth and history),
// and what the crafter needs (skill, runed rod chain, recipe source).
import type { ReactNode } from 'react'
import { HouseSplit } from '../HouseSplit'
import type { ItemsLike } from '../../api/types'
import type { Candidate } from '../../domain/enchantCatalog'
import { STAT_LABEL, type StatKey, type Stats } from '../../domain/enchantEffect'
import type { MatLine, Option } from '../../domain/enchantPlan'
import { MERCHANTS_FAVOR, prereq, vendorsFor, type RecipeSource, type ToolNeed } from '../../domain/enchanterReq'
import { profName } from '../../domain/names'
import { usualPrice, type Walk } from '../../domain/pricing'
import { priceSeries } from '../../domain/stats'
import { store } from '../../domain/store'
import type { EnchantData } from '../../services/enchants'
import { useApp } from '../../state/app'
import { Money } from '../format'
import { AnomalyTag, ItemLink, Sparkline, WIcon } from '../primitives'
import { NumberInput } from '../NumberInput'

const PCT: Partial<Record<StatKey, true>> = {
  hit: true,
  crit: true,
  spellCrit: true,
  haste: true,
  meleeHaste: true,
  dodge: true,
  block: true,
  speed: true,
  threat: true,
  threatDown: true,
}

/** "+5 Agility, +3 Stamina" – what an enchant puts on the item, as plain text. */
export const statText = (stats: Stats, fallback: string) =>
  (Object.entries(stats) as [StatKey, number][])
    .map(([k, v]) => `+${v}${PCT[k] ? '%' : ''} ${STAT_LABEL[k]}`)
    .join(', ') || fallback

export function StatList({ stats, fallback }: { stats: Stats; fallback: string }) {
  const e = Object.entries(stats) as [StatKey, number][]
  if (!e.length) return <span className="small muted">{fallback}</span>
  return (
    <span className="en-statlist">
      {e.map(([k, v]) => (
        <span key={k}>
          +{v}
          {PCT[k] ? '%' : ''} {STAT_LABEL[k]}
        </span>
      ))}
    </span>
  )
}

export function WIconFor({ c }: { c: Candidate }) {
  return c.kind === 'item' ? <WIcon icon={store.infos.get(c.id)?.icon} /> : null
}

export function Spark({ id }: { id: number }) {
  const series = priceSeries(store.rawHist.get(id)?.hourly)
  return series.length > 1 ? <Sparkline series={series} /> : <span className="small muted">no history yet</span>
}

function Depth({ w }: { w: Walk | null }) {
  if (!w) return null
  if (w.noPrice) return <span className="small muted">not on the AH</span>
  return (
    <span className="small muted">
      {w.listed.toLocaleString('en-US')} listed
      {w.thin ? ' · fewer than needed, rest at the usual price' : ''}
      {w.tail ? ' · only overpriced listings left' : ''} <HouseSplit by={w.byHouse} />
    </span>
  )
}

function MatsTable({ lines, items }: { lines: MatLine[]; items: ItemsLike }) {
  return (
    <table className="nosort en-mats">
      <thead>
        <tr>
          <th>Reagent</th>
          <th className="num">Qty</th>
          <th>From</th>
          <th className="num">Each</th>
          <th className="num">Usual</th>
          <th className="num">Total</th>
          <th>14 days</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => {
          const u = usualPrice(l.id)
          return (
            <tr key={l.id}>
              <td>
                <WIcon icon={store.infos.get(l.id)?.icon} />
                <ItemLink cat={items} id={l.id} ownIcon /> <AnomalyTag id={l.id} side="buy" />
                <div>
                  <Depth w={l.source === 'vendor' ? null : l.walk} />
                </div>
              </td>
              <td className="num">{Number.isInteger(l.qty) ? l.qty : l.qty.toFixed(2)}</td>
              <td>{{ vendor: 'vendor', ah: 'AH', craft: 'crafted', none: '—' }[l.source]}</td>
              <td className="num">
                <Money c={l.unit} />
              </td>
              <td className="num">{l.source === 'vendor' ? null : <Money c={u?.med ?? null} />}</td>
              <td className="num">
                <Money c={l.total} />
              </td>
              <td>{l.source === 'vendor' ? null : <Spark id={l.id} />}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function ToolLine({ t, items }: { t: ToolNeed; items: ItemsLike }): ReactNode {
  return (
    <li>
      <ItemLink cat={items} id={t.items[0]} label={t.name} />
      {t.skill != null ? (
        <span className="muted"> · crafted at skill {t.skill}</span>
      ) : (
        <span className="muted"> · bought</span>
      )}
      {t.chain.length ? (
        <ul>
          {t.chain.map((c) => (
            <ToolLine key={c.name} t={c} items={items} />
          ))}
        </ul>
      ) : null}
    </li>
  )
}

function goFavor() {
  useApp.getState().set({ tab: 'favor' })
  const h = new URLSearchParams(location.hash.slice(1))
  h.set('tab', 'favor')
  history.replaceState(null, '', `#${h}`)
}

function SourceLine({ s, faction }: { s: RecipeSource; faction: string }) {
  switch (s.kind) {
    case 'trainer':
      return (
        <li>
          Trainer
          {s.cost ? (
            <>
              {' '}
              (<Money c={s.cost} />)
            </>
          ) : null}
        </li>
      )
    case 'starter':
      return <li>Known when learning the profession</li>
    case 'vendor': {
      const mine = vendorsFor(s.npcs, faction)
      const list = mine.length ? mine : s.npcs
      return (
        <li>
          Vendor{mine.length ? '' : ' (other faction only)'}:{' '}
          {list.map((n, i) => (
            <span key={n.npc}>
              {i ? '; ' : ''}
              <a href={`https://www.wowhead.com/forever/npc=${n.npc}`} target="_blank" rel="noopener">
                {n.name}
              </a>
              {n.zone ? <span className="muted"> ({n.zone})</span> : null}
              {n.currency ? (
                n.currency[0] === MERCHANTS_FAVOR ? (
                  <>
                    {' '}
                    – {n.currency[1]} Merchant's Favor{' '}
                    <button type="button" className="linkish small" onClick={goFavor}>
                      plan the favor
                    </button>
                  </>
                ) : (
                  <>
                    {' '}
                    – {n.currency[1]} ×{' '}
                    <a
                      href={`https://www.wowhead.com/forever/currency=${n.currency[0]}`}
                      target="_blank"
                      rel="noopener"
                    >
                      currency {n.currency[0]}
                    </a>
                  </>
                )
              ) : n.price ? (
                <>
                  {' '}
                  – <Money c={n.price} />
                </>
              ) : null}
              {n.limited ? <span className="tag">limited supply</span> : null}
            </span>
          ))}
        </li>
      )
    }
    case 'reputation':
      return (
        <li>
          Reputation: {s.faction} – {s.standing}
        </li>
      )
    case 'drop':
      return <li>World drop (the recipe item may be on the AH)</li>
    case 'quest':
      return <li>Quest reward</li>
    case 'event':
      return <li>World event</li>
    default:
      return <li className="muted">Source unknown on Wowhead</li>
  }
}

function Prereqs({ c, d }: { c: Candidate; d: EnchantData }) {
  if (!c.recipe || c.prof == null)
    return <p className="small muted">No profession recipe makes this – it comes from a vendor, drop or quest.</p>
  const cat = d.cats.get(c.prof)
  if (!cat) return null
  const p = prereq(cat, c.prof, c.recipe)
  const ri = p.recipeItem
  return (
    <div className="en-prereq">
      <div className="it-k">{c.kind === 'spell' ? 'The enchanter needs' : 'The crafter needs'}</div>
      <ul>
        <li>
          <b>
            {profName(c.prof)} {p.skill}
          </b>
          {p.guessed ? <span className="muted"> (estimated – Wowhead has no learn level)</span> : null}{' '}
          <button
            type="button"
            className="linkish small"
            data-tip-text="Open the Estimator: the cheapest way to level this profession to the needed skill"
            onClick={() => {
              const app = useApp.getState()
              app.setForm({ prof: c.prof as number, from: 1, to: Math.max(2, p.skill) })
              app.set({ tab: 'estimator' })
            }}
          >
            cost to level it
          </button>
        </li>
        {p.tools.map((t) => (
          <ToolLine key={t.name} t={t} items={d.items} />
        ))}
      </ul>
      <div className="it-k">Recipe from</div>
      <ul>
        {p.sources.map((s, i) => (
          <SourceLine key={i} s={s} faction={d.char.faction} />
        ))}
        {ri ? (
          <li>
            Recipe item: <ItemLink cat={d.items} id={ri} /> – AH <Money c={store.prices?.items?.[ri]?.price ?? null} />{' '}
            <AnomalyTag id={ri} side="buy" /> <Spark id={ri} />
          </li>
        ) : null}
      </ul>
    </div>
  )
}

export function OptionDetail({
  o,
  d,
  manual,
  setManual,
}: {
  o: Option
  d: EnchantData
  manual: number | undefined
  setManual: (v: number | null) => void
}) {
  const c = o.cand
  const cost = o.cost
  return (
    <div className="en-detail-body">
      <p>
        {c.effect.text}
        {c.effect.minItemLevel ? <span className="muted"> · items level {c.effect.minItemLevel}+</span> : null}
        {c.effect.reqLevel ? <span className="muted"> · requires level {c.effect.reqLevel}</span> : null}
      </p>
      <p className="small">
        <label>
          Value for you (points){' '}
          <NumberInput
            size="sm"
            step={0.5}
            value={manual ?? ''}
            placeholder={o.manual ? '' : o.value.toFixed(1)}
            onChange={(e) => setManual(e.target.value === '' ? null : Number(e.target.value))}
          />
        </label>{' '}
        <span className="muted">
          {c.effect.unparsed || c.effect.situational
            ? 'This effect has no fixed stats (a proc or a special case): type what it is worth to you.'
            : 'Leave empty to use the stat weights.'}
        </span>
      </p>
      <div className="en-detail-grid">
        <div>
          {c.kind === 'spell' ? (
            <>
              <div className="it-k">
                Reagents to bring the enchanter · <Money c={cost.matsTotal} />
                {cost.tip ? (
                  <>
                    {' '}
                    + tip <Money c={cost.tip} />
                  </>
                ) : null}
              </div>
              <MatsTable lines={cost.mats} items={d.items} />
            </>
          ) : (
            <>
              <div className="it-k">Buy it</div>
              <p>
                <ItemLink cat={d.items} id={c.id} /> on the AH:{' '}
                <Money c={cost.buy && !cost.buy.noPrice ? cost.buy.cost : null} /> <AnomalyTag id={c.id} side="buy" />{' '}
                <Depth w={cost.buy} /> <Spark id={c.id} />
                {cost.how === 'buy' ? <span className="tag">cheapest</span> : null}
              </p>
              {cost.mats.length ? (
                <>
                  <div className="it-k">
                    Or have it crafted ({c.prof != null ? profName(c.prof) : '?'}) · materials{' '}
                    <Money c={cost.matsTotal} />
                    {cost.how === 'craft' ? <span className="tag">cheapest</span> : null}
                  </div>
                  <MatsTable lines={cost.mats} items={d.items} />
                </>
              ) : null}
              <p className="small muted">Anyone can use it on their own gear – no enchanter needed.</p>
            </>
          )}
        </div>
        <Prereqs c={c} d={d} />
      </div>
    </div>
  )
}
