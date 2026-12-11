// One priced run: leveling plan, shopping list (+ Auctionator export), leftovers, training & recipe costs.
import { useRef, type ReactNode } from 'react'
import { HouseSplit } from '../HouseSplit'
import { cutOf, pctText } from '../../domain/houses'
import type { Catalog, Recipe } from '../../api/types'
import { auctionatorList } from '../../domain/auctionator'
import { fmtQty, profName } from '../../domain/names'
import { avgYield } from '../../domain/pricing'
import { learnInfo, learnSkill, type LearnInfo } from '../../domain/recipes'
import { recipeBuys, runCrafts, type PricedRun } from '../../domain/run'
import { castOf } from '../../domain/time'
import type { Mode } from '../../domain/types'
import { useApp } from '../../state/app'
import { CertaintyCard, TurnBadge } from '../cards'
import { fmtDuration, Money, timeTxt } from '../format'
import { AnomalyTag, copyText, ItemLink, More, RecipeLink, Tip, Warnings } from '../primitives'

function LearnedCell({ cat, li }: { cat: Catalog; li: LearnInfo }) {
  if (li.how === 'Vendor')
    return (
      <More detail={`${li.npcName ?? 'vendor'}${li.zone ? `, ${li.zone}` : ''}${li.limited ? ' (limited stock)' : ''}`}>
        Vendor <Money c={li.cost} />
      </More>
    )
  if (li.how === 'Trainer')
    return (
      <>
        Trainer <Money c={li.cost} />
      </>
    )
  if (li.recipeItem)
    return (
      <>
        {li.how}: <ItemLink cat={cat} id={li.recipeItem} />
        {li.unknown ? null : (
          <>
            {' '}
            <Money c={li.cost} />
          </>
        )}
      </>
    )
  return <>{li.how}</>
}

function PlanTable({ rn, m }: { rn: PricedRun; m: Mode }) {
  const r = rn.res[m]
  const cat = rn.cat
  const learned = (rc: Recipe) => (
    <LearnedCell cat={cat} li={learnInfo(cat, rc, rn.ctx.faction, rn.ctx.travel === true)} />
  )
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th className="num">Skill</th>
            <th>Recipe</th>
            <th className="num">Crafts (typ / safe)</th>
            <th className="num">
              Time ({m}) <Tip k="craftTime" />
            </th>
            <th>Materials ({m})</th>
            <th>Learned from</th>
            <th>Notes</th>
          </tr>
        </thead>
        <tbody>
          {r.steps.map((st, i) => {
            const out = st.recipe.creates?.[0]
            const pre = (st.pre ?? []).filter((x) => x.runs > 0)
            const preSec = pre.reduce((t, x) => t + x.runs * castOf(cat, x.recipe).sec, 0)
            const cast = castOf(cat, st.recipe)
            const fewer = st.planned && st.crafts.typical < st.planned.typical && !st.reachedEarly
            return (
              <tr key={i} className={st.reachedEarly ? 'muted' : undefined}>
                <td className="num">
                  {st.from}–{st.to}
                </td>
                <td>
                  <RecipeLink r={st.recipe} />
                  {out ? (
                    <>
                      <br />
                      <span className="small muted">
                        makes <ItemLink cat={cat} id={out} />
                        {avgYield(st.recipe) !== 1 ? ` ×${avgYield(st.recipe)}` : ''}
                      </span>
                      <AnomalyTag id={out} />
                    </>
                  ) : null}
                  {st.note ? (
                    <>
                      <br />
                      <span className="small muted">{st.note}</span>
                    </>
                  ) : null}
                </td>
                <td className="num">
                  {st.crafts.typical} / {st.crafts.safe}
                  {fewer ? (
                    <>
                      {' '}
                      <span
                        className="small muted"
                        data-tip-text={`Without counting the skill-ups from intermediates this step would need ${st.planned.typical} crafts`}
                      >
                        (was {st.planned.typical})
                      </span>
                    </>
                  ) : null}
                  {st.reachedEarly ? (
                    <>
                      {' '}
                      <span
                        className="tag good"
                        data-tip-text="Skill-ups from intermediates crafted earlier already got you past this step"
                      >
                        reached via intermediates – skip
                      </span>
                    </>
                  ) : null}
                </td>
                <td
                  className="num"
                  data-v={st.n * cast.sec + preSec}
                  data-tip-text={`${st.n} crafts × ${cast.known ? '' : '~'}${cast.sec} s cast${pre.length ? ` + intermediates crafted first (${fmtDuration(preSec)})` : ''}${
                    cast.known ? '' : ' (cast time unknown – typical value for this profession assumed)'
                  }`}
                >
                  {cast.known ? '' : '~'}
                  {fmtDuration(st.n * cast.sec + preSec)}
                </td>
                <td className="mats">
                  {pre.length ? (
                    <div className="pre-batch">
                      <b>First craft:</b>{' '}
                      {pre.map((x, j) => (
                        <span key={j}>
                          {j ? ', ' : ''}
                          {x.runs} × <RecipeLink r={x.recipe} />{' '}
                          <span className="small muted">
                            (skill {Math.floor(x.from)} → {Math.floor(x.to)}; learned from: {learned(x.recipe)})
                          </span>
                        </span>
                      ))}
                      <br />
                      <b>then</b> {st.n} × {st.recipe.name}:
                    </div>
                  ) : null}
                  {st.mats.map((x, j) => (
                    <div key={j}>
                      {fmtQty(x.qty)} × <ItemLink cat={cat} id={x.id} />{' '}
                      {x.tool ? <span className="tag">tool, kept</span> : null}
                      {x.fromInv > 1e-9 ? <span className="tag inter">{fmtQty(x.fromInv)} crafted earlier</span> : null}
                      {x.crafted > 1e-9 ? (
                        <span className="tag extra">
                          {fmtQty(x.crafted)} crafted extra ({x.craftRecipe?.name})
                        </span>
                      ) : null}
                      {x.vendor > 1e-9 ? <span className="tag">vendor</span> : null}
                    </div>
                  ))}
                </td>
                <td>{learned(st.recipe)}</td>
                <td>
                  {st.warnings.map((w, j) => (
                    <span key={j}>
                      {j ? ' ' : ''}
                      <span className="tag warn">{w}</span>
                    </span>
                  ))}
                </td>
              </tr>
            )
          })}
          {[...r.extraCrafts].map(([id, n]) => {
            const rc = cat.byId.get(id) as Recipe
            const cast = castOf(cat, rc)
            return (
              <tr key={`x${id}`}>
                <td className="num muted">—</td>
                <td>
                  <RecipeLink r={rc} /> <span className="tag extra">intermediates – total</span>{' '}
                  <span className="small muted">(crafted at the start of their steps, see above)</span>
                </td>
                <td className="num">{n}</td>
                <td className="num">
                  {cast.known ? '' : '~'}
                  {fmtDuration(n * cast.sec)}
                </td>
                <td className="mats">
                  {rc.reagents.map(([i, q]) => (
                    <div key={i}>
                      {fmtQty(q * n)} × <ItemLink cat={cat} id={i} />
                    </div>
                  ))}
                </td>
                <td>{learned(rc)}</td>
                <td />
              </tr>
            )
          })}
          <tr className="sumrow">
            <td />
            <td>
              Total crafting time <Tip k="craftTime" />
            </td>
            <td className="num">{runCrafts(rn, m)}</td>
            <td className="num">{timeTxt({ sec: rn.cost[m].totals.timeSec, known: rn.cost[m].totals.timeKnown })}</td>
            <td colSpan={3} />
          </tr>
        </tbody>
      </table>
    </div>
  )
}

export function AuctionatorBox({ rn, m }: { rn: PricedRun; m: Mode }) {
  const maxPrice = useApp((s) => s.aucMaxPrice)
  const ta = useRef<HTMLTextAreaElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const n = rn.cost[m].ah.filter((x) => !x.noPrice && x.n > 0).length + recipeBuys(rn, m).length
  if (!n) return null
  const text = auctionatorList(rn, m, { maxPrice })
  return (
    <div className="auc-box">
      <div className="row auc-actions">
        <button type="button" className="secondary" ref={btn} onClick={() => copyText(text, ta.current, btn.current)}>
          Copy for Auctionator ({n} items)
        </button>
      </div>
      <textarea readOnly rows={2} ref={ta} value={text} />
    </div>
  )
}

function ShoppingTable({ rn, m }: { rn: PricedRun; m: Mode }) {
  const c = rn.cost[m]
  const cat = rn.cat
  const rb = recipeBuys(rn, m)
  return (
    <>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Qty</th>
              <th>Source</th>
              <th className="num">
                Avg unit <Tip k="orderBook" />
              </th>
              <th className="num">Total</th>
              <th>
                Supply <Tip k="thin" />
              </th>
            </tr>
          </thead>
          <tbody>
            {c.ah.map((x) => (
              <tr key={`a${x.id}`}>
                <td>
                  <ItemLink cat={cat} id={x.id} />
                </td>
                <td className="num">{x.n}</td>
                <td>
                  AH <HouseSplit by={x.byHouse} />
                </td>
                <td className="num">{x.noPrice ? '—' : <Money c={x.unit} />}</td>
                <td className="num">{x.noPrice ? <span className="tag bad">no price</span> : <Money c={x.cost} />}</td>
                <td>
                  {x.tail ? (
                    <span className="tag warn">
                      only overpriced listings after {x.available} – {x.tailUnits} at the usual <Money c={x.usualMed} />
                      : wait, farm or craft
                    </span>
                  ) : x.thin ? (
                    <span className="tag warn">only {x.available} listed – rest at median</span>
                  ) : (
                    <span className="small muted">{x.listed} listed</span>
                  )}
                  <AnomalyTag id={x.id} side="buy" />
                </td>
              </tr>
            ))}
            {c.vendor.map((x) => (
              <tr key={`v${x.id}`}>
                <td>
                  <ItemLink cat={cat} id={x.id} />
                </td>
                <td className="num">{x.n}</td>
                <td>Vendor</td>
                <td className="num">
                  <Money c={x.unit} />
                </td>
                <td className="num">
                  <Money c={x.cost} />
                </td>
                <td />
              </tr>
            ))}
            {rb.map((x) => (
              <tr key={`r${x.id}`}>
                <td>
                  <ItemLink cat={cat} id={x.id} />
                </td>
                <td className="num">1</td>
                <td>AH – recipe</td>
                <td className="num">{x.unknown ? '—' : <Money c={x.cost} />}</td>
                <td className="num">{x.unknown ? '—' : <Money c={x.cost} />}</td>
                <td>
                  {x.listed ? (
                    <span className="small muted">listed now</span>
                  ) : x.unknown ? (
                    <span className="tag warn">drop – not on the AH now, cost unknown</span>
                  ) : (
                    <span className="tag warn">not listed now – recent median</span>
                  )}{' '}
                  <span className="small muted">teaches {x.recipe.name}</span>
                </td>
              </tr>
            ))}
            <tr className="sumrow">
              <td colSpan={4}>AH materials</td>
              <td className="num">
                <Money c={c.totals.ah} />
              </td>
              <td />
            </tr>
            <tr className="sumrow">
              <td colSpan={4}>Vendor materials</td>
              <td className="num">
                <Money c={c.totals.vendor} />
              </td>
              <td />
            </tr>
            {rb.length ? (
              <tr className="sumrow">
                <td colSpan={4}>
                  AH recipes <span className="small muted">(counted under Training &amp; recipes)</span>
                </td>
                <td className="num">
                  <Money c={rb.reduce((a, x) => a + x.cost, 0)} />
                </td>
                <td />
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <AuctionatorBox rn={rn} m={m} />
    </>
  )
}

function LeftoverTable({ rn, m }: { rn: PricedRun; m: Mode }) {
  const c = rn.cost[m]
  const cat = rn.cat
  if (!c.left.length) return <p className="muted">No leftovers.</p>
  const win = rn.ctx.window ?? 24
  const mode = rn.ctx.sellMode ?? 'ahFirst'
  const certNote =
    mode === 'vendor' ? (
      'vendor only – guaranteed'
    ) : mode === 'ahOnly' ? (
      `AH only – all at AH price; ${Math.round(c.totals.incomeCertainty * 100)}% of it expected within ${win}h`
    ) : (
      <>
        AH first – certainty {Math.round(c.totals.incomeCertainty * 100)}% of the all-sold value{' '}
        <Money c={c.totals.optimisticIncome} />
      </>
    )
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th className="num">Qty</th>
            <th className="num">
              AH (after {pctText(cutOf())} cut) <Tip k="ahCut" />
            </th>
            <th className="num" data-tip="sellThrough">
              Sells in {win}h
              {mode === 'ahFirst' ? null : (
                <>
                  {' '}
                  <span className="muted small">(info)</span>
                </>
              )}
            </th>
            <th className="num">Vendor sell</th>
            <th>
              Sell to (expected) <Tip k="sellWindow" />
            </th>
            <th className="num">
              Income <Tip k="income" />
            </th>
          </tr>
        </thead>
        <tbody>
          {c.left.map((l) => {
            if (l.kept || !l.sv)
              return (
                <tr key={l.id}>
                  <td>
                    <ItemLink cat={cat} id={l.id} />
                  </td>
                  <td className="num">{l.qty}</td>
                  <td colSpan={4} className="muted">
                    tool – kept (not sold)
                  </td>
                  <td className="num">—</td>
                </tr>
              )
            const sv = l.sv
            let sellTo: ReactNode
            if (!l.turn) sellTo = sv.vendor > 0 ? 'vendor' : '—'
            else if (mode === 'ahOnly')
              sellTo = (
                <>
                  AH
                  {l.days != null ? (
                    <>
                      {' '}
                      <span className={l.days > 7 ? 'tag warn' : 'muted small'}>
                        ~{l.days < 1 ? '<1' : fmtQty(l.days)} day{l.days >= 1.5 ? 's' : ''} to sell
                      </span>
                    </>
                  ) : (
                    <>
                      {' '}
                      <span className="tag warn">sales rate unknown</span>
                    </>
                  )}
                </>
              )
            else {
              const ahN = l.ahSold ?? 0
              const venN = l.qty - ahN
              sellTo =
                venN < 0.05
                  ? 'AH'
                  : ahN < 0.05
                    ? sv.vendor > 0
                      ? 'vendor'
                      : 'unsold'
                    : `~${fmtQty(ahN)} AH + ${fmtQty(venN)} ${sv.vendor > 0 ? 'vendor' : 'unsold'}`
            }
            return (
              <tr key={l.id}>
                <td>
                  <ItemLink cat={cat} id={l.id} />
                </td>
                <td className="num">{l.qty}</td>
                <td className="num">
                  {sv.bop ? (
                    <span className="tag">soulbound</span>
                  ) : sv.hasAh ? (
                    <>
                      {l.price != null && l.price < sv.ah ? (
                        <More
                          detail={
                            <>
                              {l.qty} units are more than your share of buyers takes in the window – you'd have to
                              undercut: price pushed {Math.round((l.turn?.flood ?? 0) * 100)}% from <Money c={sv.ah} />{' '}
                              towards the usual low end (after the {pctText(cutOf())} cut)
                            </>
                          }
                        >
                          <Money c={l.price} />
                        </More>
                      ) : sv.capped ? (
                        <More
                          detail={
                            <>
                              listed now <Money c={sv.rawAh} /> (after the {pctText(cutOf())} cut) – counted at what it
                              usually sells for (14-day P75, after the cut)
                            </>
                          }
                        >
                          <Money c={sv.ah} />
                        </More>
                      ) : (
                        <Money c={sv.ah} />
                      )}
                      {sv.stale ? (
                        <>
                          {' '}
                          <span className="tag warn">none listed now</span>
                        </>
                      ) : null}
                      <AnomalyTag id={l.id} />
                    </>
                  ) : (
                    <span className="muted">no AH data</span>
                  )}
                </td>
                <td className="num" data-v={l.turn ? (l.turn.noData ? -1 : l.turn.pct) : -2}>
                  {l.turn ? (
                    <>
                      <TurnBadge t={l.turn} extra={{ ah: sv.ah, vendor: sv.vendor, price: l.price }} />
                      {l.turn.noData ? null : (
                        <>
                          {' '}
                          <span className="small muted">
                            ~{fmtQty(l.turn.sold)} of {l.qty}
                          </span>
                        </>
                      )}
                      {l.turn.rateSrc === 'assumed' && !l.turn.noData ? (
                        <>
                          {' '}
                          <span className="tag" data-tip="saleRate">
                            sale rate assumed
                          </span>
                        </>
                      ) : null}
                    </>
                  ) : (
                    <span className="muted small">
                      {sv.bop || !sv.hasAh || mode === 'vendor' ? '—' : 'vendor pays more'}
                    </span>
                  )}
                </td>
                <td className="num">
                  <Money c={sv.vendor} />
                </td>
                <td>{sellTo}</td>
                <td className="num">
                  <Money c={l.total} />
                </td>
              </tr>
            )
          })}
          <tr className="sumrow">
            <td colSpan={6}>
              Leftover income{' '}
              <span className="muted small">
                (
                <More wide detail={<CertaintyCard c={c} ctx={rn.ctx} />}>
                  {certNote}
                </More>
                )
              </span>
            </td>
            <td className="num">
              <Money c={c.totals.income} />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}

function FixedTable({ rn, m }: { rn: PricedRun; m: Mode }) {
  const c = rn.cost[m]
  const cat = rn.cat
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th>Source</th>
            <th className="num">Cost</th>
          </tr>
        </thead>
        <tbody>
          {c.ranks.map((x) => (
            <tr key={x.name}>
              <td>{x.name}</td>
              <td className="muted">{x.detail}</td>
              <td className="num">
                <Money c={x.cost} />
              </td>
            </tr>
          ))}
          {c.recipes
            .filter((x) => x.cost > 0 || x.unknown)
            .map((x) => (
              <tr key={x.r.id}>
                <td>
                  <RecipeLink r={x.r} /> <span className="small muted">({learnSkill(x.r).skill})</span>
                </td>
                <td>
                  {x.how}
                  {x.npcName ? ` – ${x.npcName}` : ''}
                  {x.recipeItem && x.how !== 'Vendor' ? (
                    <>
                      {' '}
                      <ItemLink cat={cat} id={x.recipeItem} />
                    </>
                  ) : null}
                  {x.unknown ? (
                    <>
                      {' '}
                      <span className="tag warn">cost unknown</span>
                    </>
                  ) : null}
                </td>
                <td className="num">{x.unknown ? '—' : <Money c={x.cost} />}</td>
              </tr>
            ))}
          <tr className="sumrow">
            <td colSpan={2}>Training &amp; recipes</td>
            <td className="num">
              <Money c={c.totals.fixed} />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}

export function RunSection({ rn, m, open }: { rn: PricedRun; m: Mode; open: boolean }) {
  const t = rn.cost[m].totals
  return (
    <>
      <Warnings list={rn.plan.warnings} />
      <details open={open} className="subcard">
        <summary>Leveling plan</summary>
        <PlanTable rn={rn} m={m} />
      </details>
      <details open={open} className="subcard">
        <summary>
          Shopping list
          <span className="sub-total">
            <Money c={t.ah + t.vendor} />
          </span>
        </summary>
        <ShoppingTable rn={rn} m={m} />
      </details>
      <details open={open} className="subcard">
        <summary>
          Leftovers to sell
          <span className="sub-total">
            <Money c={t.income} />
          </span>
        </summary>
        <LeftoverTable rn={rn} m={m} />
      </details>
      <details className="subcard">
        <summary>
          Training &amp; recipe costs
          <span className="sub-total">
            <Money c={t.fixed} />
          </span>
        </summary>
        <FixedTable rn={rn} m={m} />
      </details>
    </>
  )
}

export const runTitle = (rn: PricedRun) => (
  <>
    {profName(rn.profId)} {rn.plan.from}→{rn.plan.to}
    {rn.relevel ? ' – re-level after swap' : ''} <span className="small muted">· plan: {rn.plan.name}</span>
  </>
)
