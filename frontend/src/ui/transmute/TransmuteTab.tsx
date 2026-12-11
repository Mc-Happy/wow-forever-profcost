// Transmutes tab: profit per cast / per day / per batch for every Alchemy transmute (bars optionally smelted from ore),
// a details row per transmute (profit history, best batch, timing, post price), the elemental ring's best routes, the
// Philosopher's Stone check, and the shopping list with an Auctionator export.
import { Fragment, useMemo, useRef, useState } from 'react'
import { HouseSplit } from '../HouseSplit'
import { useHouseReload } from '../useHouseReload'
import { cutOf, pctText } from '../../domain/houses'
import type { Catalog } from '../../api/types'
import { fmtQty, itemName } from '../../domain/names'
import { makeUnitCost, vendorPrice } from '../../domain/pricing'
import { priceAlert } from '../../domain/alchemy'
import { learnInfo } from '../../domain/recipes'
import { store } from '../../domain/store'
import {
  bestBatch,
  castsPerDay,
  DEFAULT_TRANSMUTE_OPTS,
  elementalRing,
  philosopherStone,
  profitHistory,
  transmuteAucRows,
  transmuteProfit,
  transmuteShopping,
  type InputMode,
  type TransmuteOpts,
  type TransmuteResult,
} from '../../domain/transmute'
import { loadTransmute, type TransmuteData } from '../../services/tabs'
import { normalizeForm, useApp } from '../../state/app'
import { source } from '../../state/source'
import { ls } from '../../state/storage'
import { AucBox } from '../alchemy/Shop'
import { learnedCell } from '../alchemy/learned'
import { fmtDuration, fmtTime, Money } from '../format'
import { TurnBadge } from '../cards'
import { AlertCell } from '../priceCards'
import { AnomalyTag, ItemLink, More, RecipeLink, WIcon } from '../primitives'
import { useSortable } from '../useSortable'
import { TransmuteDetails } from './Details'
import { NumberInput } from '../NumberInput'
import { Empty, Notes } from '../blocks'

const OPT_KEY = 'profcost.transmuteOpts'
const KNOWN_KEY = 'profcost.transmuteKnown'
const CASTS_KEY = 'profcost.transmuteCasts'

const loadOpts = (): TransmuteOpts => ({ ...DEFAULT_TRANSMUTE_OPTS, ...ls.json<Partial<TransmuteOpts>>(OPT_KEY, {}) })
const loadKnown = () => new Set(ls.json<number[]>(KNOWN_KEY, []).map(Number).filter(Number.isFinite))
const loadCasts = () =>
  new Map(
    Object.entries(ls.json<Record<string, unknown>>(CASTS_KEY, {}))
      .map(([k, v]) => [Number(k), Math.max(0, Math.round(Number(v) || 0))] as [number, number])
      .filter(([, v]) => v > 0),
  )

const icon = (id: number) => <WIcon icon={store.infos.get(id)?.icon} />
const pct = (m: number | null) => (m == null ? '—' : `${m >= 0 ? '+' : '−'}${Math.abs(Math.round(m * 100))}%`)

function Item({ cat, id, n }: { cat: Catalog; id: number; n?: number }) {
  return (
    <span className="nowrap">
      {n != null && n !== 1 ? `${fmtQty(n)}× ` : ''}
      {icon(id)} <ItemLink cat={cat} id={id} ownIcon />
    </span>
  )
}

function Flags({ x }: { x: TransmuteResult }) {
  const f = x.flags
  return (
    <>
      {f.noPrice ? <span className="tag bad">no price</span> : null}
      {f.vendorOnly ? (
        <More detail="Nothing usable on the AH: valued at the vendor price">
          <span className="tag">vendor</span>
        </More>
      ) : null}
      {f.stale ? (
        <More detail="Nothing listed right now: priced at the recent median">
          <span className="tag warn">not listed</span>
        </More>
      ) : null}
      {f.thin ? (
        <More detail="The order book runs out before the batch is bought: the rest is priced at the median">
          <span className="tag warn">thin market</span>
        </More>
      ) : null}
      {f.tail ? (
        <More detail="Only overpriced listings left for part of the batch: priced at the usual median (you'd wait)">
          <span className="tag warn">overpriced tail</span>
        </More>
      ) : null}
      <AnomalyTag id={x.e.out} />
    </>
  )
}

function CostDetail({ cat, x, mode }: { cat: Catalog; x: TransmuteResult; mode: InputMode }) {
  return (
    <>
      {x.inputs.map((i) => (
        <div key={i.id}>
          {fmtQty(i.q)}× {itemName(cat, i.id)}: <Money c={i.castCost} />{' '}
          <span className="muted">
            (
            {i.source === 'vendor'
              ? 'vendor'
              : i.source === 'own'
                ? 'what yours would sell for'
                : i.source === 'smelt' && i.ore
                  ? `smelted from ${fmtQty(i.q * i.ore.ratio)}× ${itemName(cat, i.ore.id)} (AH), cheaper than the bar`
                  : 'AH, cheapest listings'}
            )
          </span>
        </div>
      ))}
      {mode === 'buy' && x.n > 0 ? (
        <div className="muted">
          batch of {x.n}: <Money c={x.batchCost} /> (order book walked)
        </div>
      ) : null}
    </>
  )
}

function SellDetail({ x, windowH }: { x: TransmuteResult; windowH: number }) {
  const sv = x.sv
  return (
    <>
      <div>
        AH after the {pctText(cutOf())} cut: <Money c={sv.ah} />
        {sv.capped ? ' (capped at the usual P75)' : ''} · vendor: <Money c={sv.vendor} />
      </div>
      <div>
        {sv.listed} listed now{x.e.yld !== 1 ? ` · ${fmtQty(x.e.yld)} per cast` : ''}
      </div>
      {x.turn && !x.turn.noData ? (
        <div>
          batch of {fmtQty(x.units)}: ~{fmtQty(x.sold)} sell in {windowH} h at <Money c={x.price} /> each
          {x.days != null ? ` · ~${x.days < 1 ? '<1' : Math.round(x.days)} day(s) to sell it all` : ''}
        </div>
      ) : null}
    </>
  )
}

export function TransmuteTab() {
  const { form, busy, dataVersion, setStatus } = useApp()
  const ctx = normalizeForm(form)
  const [T, setT] = useState<TransmuteData | null>(null)
  const [o, setO] = useState(loadOpts)
  const [known, setKnown] = useState(loadKnown)
  const [casts, setCasts] = useState(loadCasts)
  const [loadedAt, setLoadedAt] = useState<string | null>(null)
  const [open, setOpen] = useState<Set<number>>(() => new Set())
  const toggleOpen = (id: number) => {
    const next = new Set(open)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setOpen(next)
  }
  const listRef = useRef<HTMLDivElement>(null)
  const shopRef = useRef<HTMLDivElement>(null)

  const saveOpts = (next: TransmuteOpts) => {
    ls.set(OPT_KEY, JSON.stringify(next))
    setO(next)
  }
  const toggleKnown = (id: number) => {
    const next = new Set(known)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    ls.set(KNOWN_KEY, JSON.stringify([...next]))
    setKnown(next)
  }
  const setCast = (id: number, v: number) => {
    const next = new Map(casts)
    if (v > 0) next.set(id, v)
    else next.delete(id)
    ls.set(CASTS_KEY, JSON.stringify(Object.fromEntries(next)))
    setCasts(next)
  }

  const load = async (refresh = false) => {
    useApp.getState().set({ busy: true })
    try {
      setT(await loadTransmute(source(), refresh, (m) => setStatus(m)))
      setLoadedAt(new Date().toISOString())
      useApp.getState().bump()
      setStatus('')
    } catch (e) {
      console.error(e)
      setStatus((e as Error).message, true)
    } finally {
      useApp.getState().set({ busy: false })
    }
  }
  useHouseReload(() => load(), !!T)

  const view = useMemo(() => {
    if (!T) return null
    const results = T.list.map((e) => transmuteProfit(T.cat, e, casts.get(e.r.id) ?? 0, o))
    const history = new Map(T.list.map((e) => [e.r.id, profitHistory(T.cat, e, o)]))
    const batch = new Map(T.list.map((e) => [e.r.id, bestBatch(T.cat, e, o)]))
    const stone = philosopherStone(T.cat, makeUnitCost(T.cat, ctx))
    const ring = elementalRing(results)
    const planned = results.filter((x) => x.n > 0)
    const shop = transmuteShopping(
      T.cat,
      planned.map((x) => ({ e: x.e, n: x.n })),
      stone,
      o.haveStone,
      o.smelt,
    )
    return { results, history, batch, stone, ring, planned, shop }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [T, casts, o, ctx.faction, dataVersion])

  useSortable(listRef, [view])
  useSortable(shopRef, [view])

  const cat = T?.cat
  const plannedProfit = view?.planned.reduce((a, x) => a + x.batchProfit, 0) ?? 0
  const plannedNeedsStone = !!view?.planned.some((x) => x.e.needsStone)

  return (
    <div>
      <section className="block panel-head">
        <div className="ph-top">
          <h2>
            Transmutes{' '}
            <span data-tip="transmute" className="info" tabIndex={0}>
              ⓘ
            </span>
          </h2>
          <div className="ph-actions">
            <button type="button" disabled={busy} onClick={() => load(false)}>
              {T ? 'Reload' : 'Load transmutes'}
            </button>
            {T && !source().isStatic ? (
              <button type="button" className="secondary" disabled={busy} onClick={() => load(true)}>
                Refresh prices
              </button>
            ) : null}
          </div>
        </div>
        <p className="ph-desc">What each transmute earns now: input cost against what the result sells for.</p>
        <p className="ph-hint">
          Type a number of casts to plan a batch{loadedAt ? ` · loaded ${fmtTime(loadedAt)}` : ''}
        </p>
        <div className="ph-row">
          <span className="ph-label">
            Inputs{' '}
            <span data-tip="transmuteInput" className="info" tabIndex={0}>
              ⓘ
            </span>
          </span>
          <div className="ph-fields">
            <label className="fchip">
              <input
                type="radio"
                name="tmMode"
                checked={o.mode === 'buy'}
                onChange={() => saveOpts({ ...o, mode: 'buy' })}
              />
              Buy on the AH
            </label>
            <label className="fchip">
              <input
                type="radio"
                name="tmMode"
                checked={o.mode === 'own'}
                onChange={() => saveOpts({ ...o, mode: 'own' })}
              />
              Own mats (valued at their sell price)
            </label>
            <label className="switch" data-tip="transmuteSmelt">
              <input type="checkbox" checked={o.smelt} onChange={(e) => saveOpts({ ...o, smelt: e.target.checked })} />
              <span className="sw" />I can smelt (miner): buy ore when it&apos;s cheaper than bars
            </label>
          </div>
        </div>
        <div className="ph-row">
          <span className="ph-label">Selling</span>
          <div className="ph-fields">
            <label>
              Sell window{' '}
              <select value={o.windowH} onChange={(e) => saveOpts({ ...o, windowH: Number(e.target.value) })}>
                {[24, 48, 72, 168].map((h) => (
                  <option key={h} value={h}>
                    {h < 168 ? `${h} h` : '1 week'}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
        <div className="ph-row">
          <span className="ph-label">Stone</span>
          <div className="ph-fields">
            <label className="switch">
              <input
                type="checkbox"
                checked={o.haveStone}
                onChange={(e) => saveOpts({ ...o, haveStone: e.target.checked })}
              />
              <span className="sw" />I have a Philosopher&apos;s Stone
            </label>
            {view?.stone && cat ? (
              <span className="small">
                {o.haveStone ? (
                  <span className="muted">every transmute needs it in your bags</span>
                ) : (
                  <>
                    <span className="tag warn">needed for every transmute</span> craft{' '}
                    <Item cat={cat} id={view.stone.id} />
                    {view.stone.cost != null ? (
                      <>
                        {' '}
                        for ~<Money c={view.stone.cost} />
                        {view.stone.source === 'craft' ? ' (from AH materials)' : ''}
                      </>
                    ) : null}
                    {view.stone.recipe ? (
                      <span className="muted"> · learn at Alchemy {view.stone.recipe.learn}</span>
                    ) : null}
                    {plannedNeedsStone ? <span className="muted"> · its reagents are in the shopping list</span> : null}
                  </>
                )}
              </span>
            ) : null}
          </div>
        </div>
      </section>

      {view && cat ? (
        <>
          <div ref={listRef} key={`tm-${dataVersion}-${o.mode}-${o.windowH}-${o.smelt}`}>
            <section className="block">
              <h2>
                Profit by transmute <span className="small muted">· {view.results.length} transmutes</span>
              </h2>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th data-tip-text="Tick the transmutes you have learned (the Battle.net profile doesn't list them)">
                        Known
                      </th>
                      <th>Transmute</th>
                      <th className="num">Cooldown</th>
                      <th>Ingredients</th>
                      <th>Result</th>
                      <th className="num">Cost / cast</th>
                      <th className="num">Sells for</th>
                      <th className="num">Profit / cast</th>
                      <th className="num" data-tip-text="Profit per cast × casts the cooldown allows in 24 h">
                        Profit / day
                      </th>
                      <th className="num">Casts</th>
                      <th
                        className="num"
                        data-tip-text="Batch: inputs walked through the order book, result priced for flooding"
                      >
                        Batch profit
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {view.results.map((x) => {
                      const r = x.e.r
                      const k = known.has(r.id)
                      const cpd = castsPerDay(x.e)
                      const h = view.history.get(r.id)!
                      const b = view.batch.get(r.id)!
                      const isOpen = open.has(r.id)
                      return (
                        <Fragment key={r.id}>
                          <tr className={k ? undefined : 'tm-unknown'}>
                            <td data-v={k ? 1 : 0}>
                              <input
                                type="checkbox"
                                checked={k}
                                aria-label={`I know ${r.name}`}
                                onChange={() => toggleKnown(r.id)}
                              />
                            </td>
                            <td>
                              <button
                                type="button"
                                className="tm-toggle"
                                aria-expanded={isOpen}
                                aria-label={`Details for ${r.name}`}
                                data-tip="transmuteDetails"
                                onClick={() => toggleOpen(r.id)}
                              >
                                {isOpen ? '▾' : '▸'}
                              </button>{' '}
                              <RecipeLink r={{ ...r, name: r.name.replace(/^Transmute:\s*/i, '') }} />
                              {k ? null : (
                                <div className="small muted">
                                  {learnedCell(cat, learnInfo(cat, r, ctx.faction, ctx.travel))} · Alchemy {r.learn}
                                </div>
                              )}
                            </td>
                            <td className="num" data-v={x.e.cdSec}>
                              {x.e.cdSec ? fmtDuration(x.e.cdSec) : 'none'}
                            </td>
                            <td>
                              {x.inputs.map((i) => {
                                const al = vendorPrice(cat, i.id) == null ? priceAlert(i.ore?.id ?? i.id) : null
                                return (
                                  <div key={i.id}>
                                    <Item cat={cat} id={i.id} n={i.q} />
                                    {i.ore ? (
                                      <More detail={`Smelted from ${itemName(cat, i.ore.id)} bought on the AH`}>
                                        <span className="tag">smelted</span>
                                      </More>
                                    ) : null}
                                    {al && (al.kind === 'bargain' || al.kind === 'spike') ? (
                                      <>
                                        {' '}
                                        <AlertCell cat={cat} id={i.ore?.id ?? i.id} a={al} />
                                      </>
                                    ) : null}
                                  </div>
                                )
                              })}
                            </td>
                            <td>
                              <Item cat={cat} id={x.e.out} n={x.e.yld} />
                              {x.sell ? (
                                <div>
                                  <TurnBadge
                                    t={x.sell}
                                    extra={{ ah: x.sv.ah, vendor: x.sv.vendor, price: x.n ? x.price : undefined }}
                                  />
                                </div>
                              ) : null}
                              <div>
                                <Flags x={x} />
                              </div>
                            </td>
                            <td className="num">
                              <More detail={<CostDetail cat={cat} x={x} mode={o.mode} />}>
                                <Money c={x.costCast} />
                              </More>
                            </td>
                            <td className="num">
                              <More detail={<SellDetail x={x} windowH={o.windowH} />}>
                                <Money c={x.valueCast} />
                              </More>
                            </td>
                            <td className="num">
                              <b>
                                <Money c={x.flags.noPrice ? null : x.profitCast} signed profit />
                              </b>
                              {x.flags.noPrice ? null : <div className="small muted">{pct(x.margin)} margin</div>}
                              {!x.flags.noPrice && h.st && x.profitCast > h.st.p90 ? (
                                <More detail="Higher than 90% of the last 14 days (open the details for the chart)">
                                  <span className="tag good">▲ above usual</span>
                                </More>
                              ) : !x.flags.noPrice && h.st && x.profitCast < h.st.p10 ? (
                                <More detail="Lower than 90% of the last 14 days (open the details for the chart)">
                                  <span className="tag warn">▼ below usual</span>
                                </More>
                              ) : null}
                            </td>
                            <td className="num" data-v={x.perDay ?? (x.profitCast > 0 ? 1e12 : -1e12)}>
                              {x.flags.noPrice ? (
                                '—'
                              ) : x.perDay != null ? (
                                <More detail={`${fmtQty(cpd)} cast(s) per day`}>
                                  <Money c={x.perDay} signed profit />
                                </More>
                              ) : (
                                <span className="muted">no cooldown</span>
                              )}
                            </td>
                            <td className="num" data-v={x.n}>
                              <NumberInput
                                size="sm"
                                className="alch-qty"
                                min={0}
                                step={1}
                                value={x.n || ''}
                                placeholder="0"
                                aria-label={`Casts of ${r.name}`}
                                onChange={(e) => setCast(r.id, Math.max(0, Math.round(Number(e.target.value) || 0)))}
                              />
                              {b.best != null && b.best !== x.n && x.e.cdSec < 20 * 3600 ? (
                                <div className="small">
                                  <button
                                    type="button"
                                    className="linkish"
                                    data-tip-text="Most profitable batch at today's prices (click to use)"
                                    onClick={() => setCast(r.id, b.best as number)}
                                  >
                                    best: {b.limit === 'cap' ? '≥' : ''}
                                    {b.best}
                                  </button>
                                </div>
                              ) : null}
                            </td>
                            <td className="num" data-v={x.n ? x.batchProfit : -1e12}>
                              {x.n ? (
                                <>
                                  <More detail={<SellDetail x={x} windowH={o.windowH} />}>
                                    <Money c={x.flags.noPrice ? null : x.batchProfit} signed profit />
                                  </More>
                                  {x.turn && !x.turn.noData ? (
                                    <div className="small muted">
                                      ~{fmtQty(Math.round(x.sold))} of {fmtQty(x.units)} sell in {o.windowH} h
                                    </div>
                                  ) : null}
                                </>
                              ) : (
                                <span className="muted">—</span>
                              )}
                            </td>
                          </tr>
                          <tr className="legacy-detail-row tm-detail-row" hidden={!isOpen}>
                            <td colSpan={11}>
                              {isOpen ? (
                                <TransmuteDetails cat={cat} x={x} h={h} b={b} onUse={(n) => setCast(r.id, n)} />
                              ) : null}
                            </td>
                          </tr>
                        </Fragment>
                      )
                    })}
                    {view.planned.length ? (
                      <tr className="sumrow">
                        <td colSpan={9}>Planned: {view.planned.length} transmute(s)</td>
                        <td className="num">{view.planned.reduce((a, x) => a + x.n, 0)}</td>
                        <td className="num">
                          <Money c={plannedProfit} signed profit />
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
              <Notes
                items={[
                  'Cooldowns come from the Wowhead Forever data.',
                  `Sale values are after the ${pctText(cutOf())} AH cut and never above the item’s usual 14-day P75.`,
                  'Hover a price for the details.',
                ]}
              />
            </section>
          </div>

          <section className="block">
            <h2>
              Elemental ring{' '}
              <span data-tip="transmuteRing" className="info" tabIndex={0}>
                ⓘ
              </span>
            </h2>
            {view.ring.routes.length ? (
              <>
                {view.ring.routes[0].res.profitCast > 0 ? (
                  <p>
                    Best right now: {o.mode === 'buy' ? 'buy' : 'take your'}{' '}
                    <Item cat={cat} id={view.ring.routes[0].from} /> and transmute it into{' '}
                    <Item cat={cat} id={view.ring.routes[0].to} /> for{' '}
                    <b>
                      <Money c={view.ring.routes[0].res.profitCast} signed profit />
                    </b>{' '}
                    per cast.
                  </p>
                ) : (
                  <Empty title="No essence conversion makes a profit today" />
                )}
                <div className="scroll">
                  <table className="nosort">
                    <thead>
                      <tr>
                        <th>If you have</th>
                        <th>Best turn it into</th>
                        <th className="num">Profit / cast</th>
                        <th>Other options</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...view.ring.bestFrom.values()].map((b) => (
                        <tr key={b.from}>
                          <td>
                            <Item cat={cat} id={b.from} />
                          </td>
                          <td>
                            {b.res.profitCast > 0 ? (
                              <Item cat={cat} id={b.to} />
                            ) : (
                              <span className="muted">keep / sell it</span>
                            )}
                          </td>
                          <td className="num">
                            <Money c={b.res.profitCast} signed profit />
                          </td>
                          <td className="small">
                            {view.ring.routes
                              .filter((rt) => rt.from === b.from && rt !== b)
                              .map((rt) => (
                                <span key={rt.to} className="nowrap">
                                  → {itemName(cat, rt.to)} <Money c={rt.res.profitCast} signed profit />{' '}
                                </span>
                              ))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <Empty title="No prices for the essences" />
            )}
          </section>

          <div ref={shopRef}>
            <section className="block">
              <h2>Shopping list</h2>
              {view.shop.lines.length ? (
                <>
                  {o.mode === 'own' ? (
                    <p className="small muted">
                      You chose own mats: this is what you&apos;d buy for the planned casts if you don&apos;t have them.
                    </p>
                  ) : null}
                  <div className="scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Item</th>
                          <th className="num">Qty</th>
                          <th className="num">Avg price</th>
                          <th className="num">Highest price</th>
                          <th className="num">Cost</th>
                          <th>For</th>
                        </tr>
                      </thead>
                      <tbody>
                        {view.shop.lines.map((l) => (
                          <tr key={l.id}>
                            <td>
                              <Item cat={cat} id={l.id} />
                              {l.smeltInto ? (
                                <span className="tag">smelt into {itemName(cat, l.smeltInto)}</span>
                              ) : null}
                              {l.vendor ? <span className="tag">vendor</span> : null}
                              {l.thin ? <span className="tag warn">thin market</span> : null}
                              <HouseSplit by={l.byHouse} />
                              {l.noPrice ? <span className="tag bad">no price</span> : null}
                            </td>
                            <td className="num">{fmtQty(l.n)}</td>
                            <td className="num">
                              <Money c={l.unit} />
                            </td>
                            <td className="num">
                              <Money c={l.maxUnit} />
                            </td>
                            <td className="num">
                              <Money c={l.cost} />
                            </td>
                            <td className="small muted">{l.forWhat.join(', ')}</td>
                          </tr>
                        ))}
                        <tr className="sumrow">
                          <td colSpan={4}>Total{view.shop.noPrice ? ' (some items without a price)' : ''}</td>
                          <td className="num">
                            <Money c={view.shop.total} />
                          </td>
                          <td />
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  {transmuteAucRows(cat, view.shop.lines).length ? (
                    <AucBox
                      name="Transmutes"
                      rows={transmuteAucRows(cat, view.shop.lines)}
                      label="Copy for Auctionator"
                    />
                  ) : null}
                </>
              ) : (
                <Empty title="No batch planned" hint="Type a number of casts in the table." />
              )}
            </section>
          </div>
        </>
      ) : (
        <section className="block">
          <Empty title="Not loaded yet" hint="Press “Load transmutes” to price them at the picked auction house." />
        </section>
      )}
    </div>
  )
}
