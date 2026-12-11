// Alchemy hover cards: ingredient card, potion card (companion tooltip) and the cost breakdown of a potion's cost.
import type { Catalog } from '../../api/types'
import { alchPlan, ALCH_SUBCLASS, craftVsBuy, priceAlert, type AlchOpts } from '../../domain/alchemy'
import { FIRST_AID } from '../../domain/constants'
import { fmtQty, itemName } from '../../domain/names'
import { bulk, makeUnitCost, vendorPrice } from '../../domain/pricing'
import { SUGGEST_DAYS } from '../../domain/stats'
import { store } from '../../domain/store'
import type { Ctx } from '../../domain/types'
import type { AlchemyData } from '../../services/tabs'
import { Money } from '../format'
import { WIcon } from '../primitives'
import { Dev, PriceSection } from '../priceCards'

const INGR_TIP_MAX = 8
const icon = (id: number) => <WIcon icon={store.infos.get(id)?.icon} />

export function IngrCard({
  A,
  sel,
  ctx,
  o,
  id,
}: {
  A: AlchemyData
  sel: Map<number, number>
  ctx: Ctx
  o: AlchOpts
  id: number
}) {
  const cat = A.cat
  const unitCost = makeUnitCost(cat, ctx)
  const { plan } = alchPlan(cat, ctx, sel, o)
  const uses = (A.usedIn.get(id) ?? [])
    .map((u) => {
      const p = plan.get(u.x.r.id)
      const cvb = craftVsBuy(cat, u.x.r, unitCost)
      // greyed: cheaper to buy on the AH (unless it is selected and crafted anyway, e.g. too few listed)
      return {
        ...u,
        sel: sel.get(u.x.r.id) ?? 0,
        mode: p?.mode,
        buyBetter: cvb.diff != null && cvb.diff < 0 && !(p && p.mode === 'craft'),
      }
    })
    .sort(
      (a, b) =>
        Number(b.sel > 0) - Number(a.sel > 0) ||
        (b.x.info.reqLevel ?? 1) - (a.x.info.reqLevel ?? 1) ||
        (a.x.info.name ?? '').localeCompare(b.x.info.name ?? ''),
    )
  const need = uses.reduce((t, u) => t + (u.sel && u.mode === 'craft' ? Math.ceil(u.sel / u.x.yld) * u.q : 0), 0)
  const shown = uses.slice(0, INGR_TIP_MAX)
  const greyed = shown.some((u) => u.buyBetter)
  return (
    <>
      <h4>
        {icon(id)}
        {itemName(cat, id)}
      </h4>
      <PriceSection cat={cat} id={id} />
      <div className="it-sec">
        <div className="it-k">
          Used in {uses.length} potion{uses.length === 1 ? '' : 's'} / elixir{uses.length === 1 ? '' : 's'}
          {need ? ` · you need ${fmtQty(need)}` : ''}
        </div>
        {uses.length ? (
          <>
            <ul>
              {shown.map((u) => (
                <li key={u.x.r.id} className={[u.sel ? 'sel' : '', u.buyBetter ? 'buy' : ''].filter(Boolean).join(' ')}>
                  <WIcon icon={u.x.info.icon} />
                  <span className="n">{u.x.info.name}</span>
                  <span className="q">
                    {u.buyBetter ? (
                      <>
                        <span className="ah">AH cheaper</span>
                        {u.sel ? ` · ${u.sel} bought` : ''}
                      </>
                    ) : (
                      `${fmtQty(u.q)} / craft${u.sel ? ` · ${u.sel} planned` : ''}`
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {uses.length > INGR_TIP_MAX ? (
              <div className="small muted">…and {uses.length - INGR_TIP_MAX} more</div>
            ) : null}
            {greyed ? (
              <div className="small muted it-note">Greyed: cheaper to buy the potion on the AH than to craft it.</div>
            ) : null}
          </>
        ) : (
          <div className="small muted">Not used by any listed potion or elixir.</div>
        )}
      </div>
    </>
  )
}

export function PotionCard({
  A,
  sel,
  ctx,
  o,
  out,
}: {
  A: AlchemyData
  sel: Map<number, number>
  ctx: Ctx
  o: AlchOpts
  out: number
}) {
  const x = A.potionByOut.get(out)
  if (!x) return null
  const cat = A.cat
  const unitCost = makeUnitCost(cat, ctx)
  const { r, info, yld } = x
  const cvb = craftVsBuy(cat, r, unitCost)
  const p = alchPlan(cat, ctx, sel, o).plan.get(r.id)
  const cheaper = cvb.diff != null && cvb.diff < 0
  const mode = p ? p.mode : o.buyCheaper !== false && cheaper ? 'buy' : 'craft'
  const verdict = p ? (
    p.mode === 'buy' ? (
      <>
        <span className="tag warn">Buy on AH</span> <b>Buying {p.qty}</b> – cheaper than crafting by{' '}
        <Money c={-(cvb.diff as number)} /> each
      </>
    ) : p.short ? (
      <>
        <span className="tag good">Craft</span> <b>Crafting {p.qty}</b> – the AH is cheaper, but only{' '}
        {p.w?.available ?? 0} are listed
      </>
    ) : cheaper ? (
      <>
        <span className="tag good">Craft</span> <b>Crafting {p.qty}</b> – the AH is cheaper, but buying is turned off
      </>
    ) : (
      <>
        <span className="tag good">Craft</span> <b>Crafting {p.qty}</b> – cheaper than buying
        {cvb.diff != null ? (
          <>
            {' '}
            by <Money c={cvb.diff} /> each
          </>
        ) : (
          ''
        )}
      </>
    )
  ) : cvb.diff == null ? (
    <>
      <span className="tag">Craft</span> No AH price to compare with
    </>
  ) : cheaper ? (
    <>
      <span className="tag warn">Buy on AH</span> cheaper than crafting by <Money c={-cvb.diff} /> per potion
    </>
  ) : (
    <>
      <span className="tag good">Craft</span> cheaper than buying by <Money c={cvb.diff} /> per potion
    </>
  )
  const per = cvb.per
  const ingr = (
    <table className={`pc ${mode === 'buy' ? 'dim' : ''}`}>
      <thead>
        <tr>
          <th>Ingredient</th>
          <th className="num">Qty</th>
          <th className="num">Unit</th>
          <th className="num">Cost</th>
          <th className="num">vs median</th>
        </tr>
      </thead>
      <tbody>
        {r.reagents.map(([id, q]) => {
          const u = unitCost(id)
          let dev
          if (vendorPrice(cat, id) != null) dev = <span className="small muted">vendor</span>
          else if (u?.source === 'craft') dev = <span className="small muted">crafted</span>
          else {
            const a = priceAlert(id)
            dev =
              a.kind === 'nodata' || !a.st ? (
                <span className="small muted">—</span>
              ) : (
                <>
                  <Dev vs={a.st.now / a.st.med - 1} />
                  {a.kind === 'spike' ? (
                    <>
                      {' '}
                      <span className="tag warn">spike</span>
                    </>
                  ) : a.kind === 'bargain' ? (
                    <>
                      {' '}
                      <span className="tag good">bargain</span>
                    </>
                  ) : null}
                </>
              )
          }
          return (
            <tr key={id}>
              <td>
                {icon(id)}
                {itemName(cat, id)}
              </td>
              <td className="num">{fmtQty(q)}×</td>
              <td className="num">{u ? <Money c={u.price} /> : '—'}</td>
              <td className="num">{u ? <Money c={u.price * q} /> : '—'}</td>
              <td className="num">{dev}</td>
            </tr>
          )
        })}
        <tr className="pc-sum">
          <td colSpan={3}>Craft cost{yld !== 1 ? ` (per craft → ${fmtQty(yld)} potions)` : ' per potion'}</td>
          <td className="num">
            <b>{per != null ? <Money c={per * yld} /> : '—'}</b>
          </td>
          <td />
        </tr>
        {yld !== 1 && per != null ? (
          <tr className="pc-sum">
            <td colSpan={3}>per potion</td>
            <td className="num">
              <Money c={per} />
            </td>
            <td />
          </tr>
        ) : null}
      </tbody>
    </table>
  )
  const b = bulk(out)
  const pa = b ? priceAlert(out) : null
  const selQty = sel.get(r.id)
  const head = (
    <>
      <h4>
        <WIcon icon={info.icon} />
        {info.name}
      </h4>
      <div className="small muted pc-sub">
        {ALCH_SUBCLASS[info.subclass as number] ?? ''}
        {x.prof === FIRST_AID ? ' · First Aid' : ''} · level {info.reqLevel ?? 1}
        {selQty ? (
          <>
            {' '}
            · <b>{selQty} selected</b>
          </>
        ) : null}
      </div>
      <div className="it-verdict">{verdict}</div>
    </>
  )
  if (mode === 'buy' && b)
    return (
      <>
        {head}
        <div className="it-k">AH price of the potion</div>
        <PriceSection cat={cat} id={out} />
        <div className="it-sec">
          <div className="it-k">Crafting instead would cost {per != null ? <Money c={per} /> : '—'} per potion</div>
          {ingr}
        </div>
      </>
    )
  return (
    <>
      {head}
      <div className="it-k">Ingredients per craft</div>
      {ingr}
      {b ? (
        <div className="pc-ah">
          <span className="it-k">AH price</span> <Money c={b.price} />
          {b.stale ? (
            <>
              {' '}
              <span className="small muted">(not listed now)</span>
            </>
          ) : (
            <>
              {' '}
              <span className="small muted">· {b.qty.toLocaleString('en-US')} listed</span>
            </>
          )}
          {pa && pa.kind !== 'nodata' && pa.st ? (
            <>
              {' '}
              · <Dev vs={pa.st.now / pa.st.med - 1} /> <span className="small muted">vs {SUGGEST_DAYS}-day median</span>
            </>
          ) : null}
        </div>
      ) : (
        <div className="pc-ah small muted">Not on the AH.</div>
      )}
    </>
  )
}

/** Ingredients behind a cost – icon, count, cost, share and deviation from the recent median. */
export function CostBreakdown({
  cat,
  title,
  parts,
}: {
  cat: Catalog
  title: string
  parts: { id: number; n: number; cost: number; noPrice: boolean; bought?: boolean }[]
}) {
  const total = parts.reduce((a, x) => a + x.cost, 0)
  return (
    <>
      <div className="cb-title">
        <b>{title}</b>{' '}
        <span className="small muted">
          ·{' '}
          {parts.every((x) => x.bought)
            ? 'AH purchase'
            : parts.some((x) => x.bought)
              ? 'ingredients and bought potions'
              : 'ingredients'}
        </span>
      </div>
      <table className="cb">
        <thead>
          <tr>
            <th>Ingredient</th>
            <th className="num">Count</th>
            <th className="num">Cost</th>
            <th className="num">Share</th>
            <th className="num">vs {SUGGEST_DAYS}-day median</th>
          </tr>
        </thead>
        <tbody>
          {[...parts]
            .sort((a, b) => b.cost - a.cost)
            .map((x) => {
              let dev
              if (vendorPrice(cat, x.id) != null) dev = <span className="small muted">vendor – fixed</span>
              else if (x.noPrice) dev = <span className="small muted">no price</span>
              else {
                const a = priceAlert(x.id)
                dev =
                  a.kind === 'nodata' || !a.st ? (
                    <span className="small muted">no history</span>
                  ) : (
                    <>
                      <Dev vs={a.st.now / a.st.med - 1} />
                      {a.kind === 'bargain' ? (
                        <>
                          {' '}
                          <span className="tag good">bargain</span>
                        </>
                      ) : a.kind === 'spike' ? (
                        <>
                          {' '}
                          <span className="tag warn">spike</span>
                        </>
                      ) : a.kind === 'anomaly' ? (
                        <>
                          {' '}
                          <span className="tag warn">unusual</span>
                        </>
                      ) : null}
                    </>
                  )
              }
              return (
                <tr key={x.id}>
                  <td>
                    {icon(x.id)}
                    {itemName(cat, x.id)}
                    {x.bought ? (
                      <>
                        {' '}
                        <span className="tag warn">potion · bought on AH</span>
                      </>
                    ) : null}
                  </td>
                  <td className="num">{fmtQty(x.n)}</td>
                  <td className="num">{x.noPrice ? '—' : <Money c={x.cost} />}</td>
                  <td className="num muted">{total ? Math.round((x.cost / total) * 100) : 0}%</td>
                  <td className="num">{dev}</td>
                </tr>
              )
            })}
          <tr className="cb-sum">
            <td>Total</td>
            <td />
            <td className="num">
              <b>
                <Money c={total} />
              </b>
            </td>
            <td className="num muted">100%</td>
            <td />
          </tr>
        </tbody>
      </table>
      <div className="small muted">
        Costs at the shopping list's order-book prices; deviation = lowest listing now vs the median of the last{' '}
        {SUGGEST_DAYS} days (green cheaper, red dearer).
      </div>
    </>
  )
}
