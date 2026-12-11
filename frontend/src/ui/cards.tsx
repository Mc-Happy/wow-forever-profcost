// Hover cards: a titled table of facts + practical advice (wide tooltip) - the "Sells in" badge and income certainty.
import type { ReactNode } from 'react'
import type { Cost } from '../domain/costing'
import { DEFAULT_SALE_RATE, MAX_POST_PER_ITEM } from '../domain/constants'
import { fmtQty, itemName } from '../domain/names'
import type { Run } from '../domain/run'
import type { SellThrough } from '../domain/turnover'
import type { Ctx, Mode } from '../domain/types'
import { fmtDays, fmtRate, Money } from './format'
import { More } from './primitives'

type Row = [ReactNode, ReactNode, ReactNode?] | null | false | undefined
interface Section {
  head?: string
  rows: Row[]
}

export function TipCard({
  title,
  sections,
  advice = [],
  notes = [],
}: {
  title: ReactNode
  sections: Section[]
  advice?: ReactNode[]
  notes?: ReactNode[]
}) {
  const secs = sections.filter((sc) => sc.rows.some(Boolean))
  return (
    <>
      <b className="term">{title}</b>
      {secs.map((sc, i) => (
        <span key={i}>
          {sc.head ? <div className="tt-head">{sc.head}</div> : null}
          <table className="tt">
            <tbody>
              {sc.rows
                .filter((r): r is [ReactNode, ReactNode, ReactNode?] => !!r)
                .map(([k, v, hint], j) => (
                  <tr key={j}>
                    <td>{k}</td>
                    <td>
                      {v}
                      {hint ? (
                        <>
                          {' '}
                          <span className="tt-hint">{hint}</span>
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </span>
      ))}
      {advice.length ? (
        <>
          <div className="tt-head">What to do</div>
          <ul className="tt-adv">
            {advice.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </>
      ) : null}
      {notes.length ? (
        <div className="tt-note">
          {notes.map((n, i) => (
            <span key={i}>
              {i ? <br /> : null}
              {n}
            </span>
          ))}
        </div>
      ) : null}
    </>
  )
}

const MoreWide = ({ main, detail }: { main: ReactNode; detail: ReactNode }) => (
  <More wide detail={detail}>
    {main}
  </More>
)

/** "Sells in N h" badge with a hover card. extra: { price, vendor, ah } per unit after the cut. */
export function TurnBadge({
  t,
  extra = {},
}: {
  t: SellThrough | null | undefined
  extra?: { price?: number | null; vendor?: number; ah?: number }
}) {
  if (!t) return null
  if (t.noData) {
    const card = (
      <TipCard
        title="No sales data on this realm"
        sections={[
          {
            rows: [
              ['Status', t.trackingNote ?? 'not tracked yet'],
              (extra.vendor ?? 0) > 0
                ? ['Vendor pays', <Money key="k120" c={extra.vendor} />, 'per unit – guaranteed']
                : null,
            ],
          },
        ]}
        advice={[
          'Plan with the vendor price – nothing proves this sells here.',
          'Keep the backend running: the listing tracker and market collector will measure real sales.',
          'If you list anyway: post 1–2 at the usual price and see whether they move.',
        ]}
      />
    )
    return <MoreWide main={<span className="tag">no market data</span>} detail={card} />
  }
  const c = turnCard(t, extra)
  return (
    <MoreWide
      main={
        <span className={`tag ${c.cls}`}>
          {c.pct}%{t.source === 'tracked' ? '' : '?'}
        </span>
      }
      detail={<TipCard title={c.title} sections={c.sections} advice={c.advice} notes={c.notes} />}
    />
  )
}

type TurnExtra = { price?: number | null; vendor?: number; ah?: number }

/** The facts and advice behind a "Sells in N h" estimate with sales data (badge hover card, Sell-through tab). */
export function turnCard(t: SellThrough, extra: TurnExtra = {}) {
  const n = t.n ?? null
  const win = t.windowH ?? 24
  const pct = Math.round(t.pct * 100)
  const cls = pct >= 80 ? 'good' : pct >= 40 ? 'warn' : 'bad'
  const src =
    t.source === 'tracked' && t.exact ? (
      <>
        <b>Exact</b> – Blizzard auction feed, every auction followed ({Math.round(t.observedHours ?? 0)} h observed)
      </>
    ) : t.source === 'tracked' ? (
      <>
        <b>Tracked</b> listings ({Math.round(t.observedHours ?? 0)} h observed)
      </>
    ) : (
      <>
        <b>Estimate</b> from hourly totals ({t.trackingNote ?? ''})
      </>
    )
  const conf = t.confidence ? ` · confidence ${t.confidence}` : ''
  const ourPerDay = t.ourPerDay ?? 0
  const clearDays = n != null && ourPerDay > 0 ? n / ourPerDay : null
  const title =
    n != null
      ? n === 1
        ? `Sells in ${win} h: ${pct}% chance`
        : `Sells in ${win} h: ~${fmtQty(t.sold)} of ${n} (${pct}%)`
      : `Sells in ${win} h: ${pct}%`
  const market: Section = {
    head: 'Market (all sellers)',
    rows: [
      [
        'Data',
        <>
          {src}
          {conf}
        </>,
      ],
      ['Bought per day', `~${fmtRate(t.D)}`],
      t.expired != null ? ['Expired per day', `~${fmtRate(t.expired)}`, 'listings that ran out unsold'] : null,
      t.source === 'tracked' && t.seenSold != null
        ? ['Observed', `${t.seenSold} bought · ${t.ambiguous ?? 0} unclear · ${t.reposted ?? 0} relists ignored`]
        : null,
    ],
  }
  const you: Section =
    t.share != null
      ? {
          head: 'You, listing at the cheapest price',
          rows: [
            [
              'Competition',
              `~${Math.round(t.competitors ?? 0)} units`,
              t.compSrc === 'book' ? 'within 5% of the lowest price (order book)' : 'near the lowest price (estimated)',
            ],
            ['Your share of buyers', `~${Math.round(t.share * 100)}%`, `posting ≤ ${MAX_POST_PER_ITEM} at a time`],
            [
              'Listings that sell',
              `${Math.round((t.saleRate ?? 0) * 100)}%`,
              t.rateSrc === 'tracked' ? 'measured for this item' : 'assumed – not tracked long enough',
            ],
            ['Chance ≥ 1 sells', `${Math.round(t.pAny * 100)}%`],
            t.ourPerDay != null
              ? [
                  'You can move',
                  `~${fmtRate(t.ourPerDay)} / day`,
                  clearDays != null && n != null && n > 1 ? `all ${n} in ~${fmtDays(clearDays)}` : '',
                ]
              : null,
            (t.flood ?? 0) > 0
              ? [
                  'Price pressure',
                  `${Math.round((t.flood ?? 0) * 100)}%`,
                  'towards the usual low end – more units than buyers',
                ]
              : null,
          ],
        }
      : { rows: [] }
  const prices: Section =
    extra.ah != null || extra.vendor != null
      ? {
          head: 'Per unit',
          rows: [
            extra.ah != null ? ['AH now (after cut)', <Money key="k55" c={extra.ah} />] : null,
            extra.price != null && extra.ah != null && extra.price < extra.ah
              ? ['Realistic AH price', <Money key="k104" c={extra.price} />, 'after undercutting']
              : null,
            extra.vendor != null ? ['Vendor', <Money key="k47" c={extra.vendor} />, 'guaranteed'] : null,
          ],
        }
      : { rows: [] }
  const adv: ReactNode[] = []
  const p = extra.price ?? extra.ah
  const vendor = extra.vendor ?? 0
  if (n != null && n > MAX_POST_PER_ITEM)
    adv.push(
      `Post ${MAX_POST_PER_ITEM} at a time and relist as they sell${clearDays != null ? ` – clearing all ${n} takes ~${fmtDays(clearDays)}` : ''}.`,
    )
  if (pct < 40 && vendor > 0)
    adv.push(
      <>
        Most won't sell within {win} h – count on the vendor (<Money c={vendor} /> each) for the rest.
      </>,
    )
  if (p != null && vendor > 0 && p < vendor * 1.15)
    adv.push('The AH barely beats the vendor – vendoring saves time and deposits.')
  if ((t.flood ?? 0) > 0.3) adv.push("You'd flood the market: spread the sales over several days or craft fewer.")
  if (pct >= 80 && n != null) adv.push('Sells reliably – fine to list all of it.')
  if (t.rateSrc === 'assumed')
    adv.push(
      `Sale rate is a cautious guess (${Math.round(DEFAULT_SALE_RATE * 100)}%) until the tracker has watched this item – keep the backend running.`,
    )
  if (win < 72 && pct < 80 && n != null && n > 1)
    adv.push('A longer sell window (Inputs → Sell window) counts slower sales too.')
  const notes =
    t.source === 'tracked' && t.exact
      ? ['A cancel without relist still looks like a sale.']
      : t.source === 'tracked'
        ? ['Tends to understate busy markets (listings bought within the hour are never seen).']
        : ['Estimates can overstate demand for slow items.']
  return { pct, cls, title, sections: [market, you, prices], advice: adv, notes }
}

/** Income certainty with a hover card explaining it from the run's leftovers. */
export function CertaintyCard({ c, ctx }: { c: Cost; ctx: Ctx | undefined }) {
  const t = c.totals
  const mode = ctx?.sellMode ?? 'ahFirst'
  const win = ctx?.window ?? 24
  const left = c.left.filter((l) => !l.kept && l.sv)
  const floor = left.reduce((s, l) => s + l.qty * (l.sv?.vendor ?? 0), 0)
  const ahPart = mode === 'ahOnly' ? 0 : left.reduce((s, l) => s + (l.ahSold ?? 0) * (l.price ?? 0), 0)
  const pct = Math.round(t.incomeCertainty * 100)
  const worstNet = t.spend - floor
  const bestNet = t.spend - t.optimisticIncome
  const gaps = left
    .map((l) => ({ l, gap: mode === 'ahOnly' ? l.total - l.certain : (l.optimistic ?? l.total) - l.total }))
    .filter((x) => x.gap > 0.5)
    .sort((a, b) => b.gap - a.gap)
  const name = (id: number) => itemName(c._cat ?? { items: {} }, id)
  const gapRow = ({ l, gap }: (typeof gaps)[number]): Row => {
    const sold =
      l.turn && !l.turn.noData
        ? `~${fmtQty(mode === 'ahOnly' ? l.turn.sold : (l.ahSold ?? 0))} of ${l.qty} sell in ${win} h`
        : 'no sales data'
    return [
      `${l.qty} × ${name(l.id)}`,
      <>
        −<Money c={gap} />
      </>,
      sold,
    ]
  }
  if (mode === 'vendor') {
    return (
      <TipCard
        title="Income certainty: 100%"
        sections={[
          {
            rows: [
              ['Selling', 'Vendor only'],
              ['Income', <Money key="k68" c={t.income} />, 'guaranteed – no AH risk'],
            ],
          },
        ]}
        advice={
          t.optimisticIncome > t.income + 0.5
            ? [
                <>
                  Listing on the AH could add up to <Money c={t.optimisticIncome - t.income} /> if everything sold –
                  switch "Sell leftovers" to see the realistic part.
                </>,
              ]
            : []
        }
      />
    )
  }
  const rows: Row[] =
    mode === 'ahOnly'
      ? [
          ['All at AH price', <Money key="k31" c={t.income} />, 'what the plan counts (you relist until sold)'],
          [
            'Expected within window',
            <Money key="k38" c={t.certainIncome} />,
            `${pct}% – sold within ${win} h, rest later`,
          ],
          ['Vendor floor', <Money key="k28" c={floor} />, 'if you vendor everything instead'],
        ]
      : [
          ['If everything sold', <Money key="k34" c={t.optimisticIncome} />, "every leftover at today's AH price"],
          ['Expected (counted)', <Money key="k34" c={t.income} />, `${pct}% of that`],
          ['· from the AH', <Money key="k29" c={ahPart} />, `sold within ${win} h`],
          ['· from the vendor', <Money key="k33" c={t.income - ahPart} />, 'the unsold rest'],
          ['Guaranteed floor', <Money key="k32" c={floor} />, 'everything to the vendor'],
        ]
  const nets: Section = {
    head: 'Net cost of the plan',
    rows: [
      ['Best case', <Money key="k21" c={bestNet} />, 'everything sells on the AH'],
      ['Expected', <Money key="k20" c={t.net} />],
      ['Worst case', <Money key="k22" c={worstNet} />, 'everything to the vendor'],
    ],
  }
  const top: Section = { head: gaps.length ? 'Where the uncertainty is' : '', rows: gaps.slice(0, 5).map(gapRow) }
  const adv: ReactNode[] = []
  if (pct < 70 && t.spend > 0)
    adv.push(
      <>
        The net leans on resale – budget for the worst case (<Money c={worstNet} />
        ).
      </>,
    )
  if (gaps[0]) {
    const l = gaps[0].l
    const ourPerDay = l.turn?.ourPerDay ?? 0
    const d = ourPerDay > 0 ? l.qty / ourPerDay : null
    adv.push(
      `Biggest gap: ${name(l.id)}${d != null ? ` – selling all ${l.qty} takes ~${fmtDays(d)} at ≤ ${MAX_POST_PER_ITEM} listed` : ''}. Check its "Sells in" badge in Leftovers.`,
    )
  }
  if (mode === 'ahFirst' && win < 72 && pct < 90)
    adv.push('If you can relist for a few days, raise "Sell window" – slower sales then count.')
  if (pct >= 90) adv.push("Income is reliable – the net is close to what you'll really pay.")
  return (
    <TipCard
      title={`Income certainty: ${pct}%`}
      sections={[{ rows }, nets, top]}
      advice={adv}
      notes={['Expected = units likely to sell within the window at a realistic price, the rest at the vendor price.']}
    />
  )
}

export function CertaintyHover({ rn, m, children }: { rn: Run | undefined; m: Mode; children: ReactNode }) {
  const c = rn?.cost?.[m]
  if (!c || !rn) return <>{children}</>
  return <MoreWide main={children} detail={<CertaintyCard c={c} ctx={rn.ctx} />} />
}
