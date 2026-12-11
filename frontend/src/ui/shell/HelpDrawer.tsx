// Help & glossary drawer: searchable glossary with illustrations, and how the estimate works.
import { Fragment, useEffect, useRef, useState } from 'react'
import { GLOSSARY } from '../glossary'
import { GA } from '../glossaryArt'
import { StaticHtml } from '../primitives'
import { sentences } from '../format'

/** [heading, text] - author-written text with <b>/<i> markup. */
const HELP_SECTIONS: [string, string][] = [
  [
    'What the estimate is',
    `The cost of leveling a profession in your <b>Alchemy slot</b> (Herbalism is kept): materials bought on the AH and from vendors, recipes and training,
    minus what selling the leftover crafted items brings back. Optionally the cost of learning Alchemy again afterwards (<i>re-level</i>).`,
  ],
  [
    'Crafts and skill-ups',
    `Each recipe has skill-up colors from Wowhead (orange 100%, yellow → grey falling linearly, grey 0%). <b>Typical</b> is the expected number of crafts;
    <b>Safe</b> ≈ 95th percentile (bad luck). Safe can show a lower net when the extra crafts sell for more than their materials.`,
  ],
  [
    'Buying',
    `AH materials are priced by walking the live order book from the cheapest auction up. If supply runs out, the rest is priced at the recent median (<i>thin</i>).
    Listings above 2× the item's usual (14-day P75) price are not bought – the missing units are priced at the usual median (<i>unusual price</i>). Vendor materials use the vendor price. Recipes: trainer cost, vendor price (your faction) or the AH price of the recipe item.`,
  ],
  [
    'Auction houses',
    `<b>Auction house</b> (character bar) picks the market every tab reads: your faction's house or the neutral Blackwater house (Booty Bay, Gadgetzan, Everlook) both factions share.
    Prices, order books, sales numbers and the AH cut follow it. <b>Buy at all my houses</b> merges the order books of every house your faction can use, so materials are bought where they're cheapest –
    shopping lists then name the house per line. Selling stays at the picked house; the Sell-through tab (<i>Better at</i> column, <i>Cross-house</i> view) and the item drawer show where an item sells better.
    A house that was added recently has little sales history: its sell-through numbers stay estimates until about 12 hours of snapshots are observed.`,
  ],
  [
    'Selling leftovers',
    `<b>Vendor only</b> – vendor price, no risk. <b>AH first, unsold to vendor</b> (default) – units expected to sell within the sell window count at the AH price
    after the auction house's cut (5% at faction houses, 15% at the neutral Blackwater house), the rest at vendor price. <b>AH only</b> – everything at the AH price (you relist until it sells); the sell-through is shown as risk information.
    Expected sales are realistic, not best case: you get only <b>your share of buyers</b> (you post at most 5 of an item a day and compete with the units listed
    near the cheapest price), capped by the item's <b>sale rate</b> – the share of listings that actually sell, measured by the tracker (15% assumed until tracked).
    Posting much more than your share of buyers takes pushes the price towards the usual low end (P25). The AH price never counts above what the item usually sold for (its 14-day P75), so a lone overpriced listing
    left after a buyout can't inflate the value (⚠ <i>unusual price</i>). AH deposits and relisting time are ignored.`,
  ],
  [
    'Where sales numbers come from',
    `With Blizzard API credentials, the backend reads the <b>full auction house every hour</b> (every auction with its id, quantity, price and time left)
    for <b>all items</b>: an auction that vanished with 2 h+ left was bought, one with less left may have expired (split at the measured rate), undercut auctions
    relisted slightly cheaper are ignored. Live order books come from the same snapshot. Without it (or if Blizzard fails), the <b>listing tracker</b> follows the
    Undermine order book of about 1,000 crafted items and infers sales from price levels –
    units bought from the cheapest listings count as sold; units vanishing while cheaper ones stay up count as expired.
    Until an item has 12 hours of tracking, a statistical estimate from hourly totals is used and marked "?" – it often overstates demand.`,
  ],
  [
    'Cheapest plan',
    `Built from today's prices: for every skill point it picks the recipe with the lowest expected cost – materials (crafting intermediates when cheaper)
    minus half of what selling the product would bring for the planned quantity, plus learning cost. Half, because materials are planned at the lowest listing while big
    purchases walk deeper into the order book. Recipes come only from the trainer or the AH unless <b>Allow vendor-recipe trips</b> is on (default off – no travelling to recipe vendors).
    Guides (Wowhead official / community) are fixed routes priced the same way.`,
  ],
  [
    'Alchemy planner',
    `The <b>Alchemy planner</b> tab lists Alchemy potions and elixirs, plus First Aid's healing potions (toggle), whose required level is at or below your character level, sorted by that level, with Wowhead's icon and effect text,
    the Alchemy skill needed (optionally only what you can craft at a given skill) and where the recipe comes from. Craft cost uses each ingredient's lowest listing; <i>craft vs buy</i> compares it with the potion's cheapest listing.
    Tick potions and set how many: the shopping list walks the live order books, shows a bargain / spike alert per ingredient against its own history, the list's cost history with a good-time / wait verdict and the cheapest time of day, and a Copy for Auctionator button.`,
  ],
  [
    'Merchant favor planner',
    `The <b>Merchant favor</b> tab finds the cheapest Merchant's Favor: buy an empty <b>Waylaid Crate</b> on the AH, buy one of the bundles printed on it, and turn the sealed crate in
    (Marcy Baker, Redridge – Alliance; Dokimi, The Barrens – Horde). Each crate type shows its cheapest fill, <b>net</b> = crate + fill − silver back (≈ 50c per favor point) and the <b>cost per favor</b>
    (÷ expected favor, including the <i>Performance Bonus</i> legacy perk as its average). The <b>plan</b> for a favor target picks crates one by one, always the cheapest favor next, walking the order books –
    so it switches crate types as cheap listings run out – and ends in a shopping list with a Copy for Auctionator button. Favor per crate is editable (Expert/Artisan values are reported, not confirmed).`,
  ],
  [
    'Price risk & timing',
    `The market collector keeps 15 days of hourly prices (older days as daily min/median/max for 180 days) for every crafted item and material.
    The shopping list's cost is recomputed for every hour of that history. Only the <b>lowest listing</b> per hour is recorded, smoothed with a 3-hour rolling median.
    Percentiles describe the past – not a forecast.`,
  ],
  [
    'API budget',
    `Undermine allows 3,000 points per hour for this key. The AH snapshot costs 3, an order book 1, a 14-day history 3. Background jobs (history collection,
    listing tracker) pause when fewer than the safety reserve (50) are left. Everything is cached, so recalculating is usually free.`,
  ],
]

/** Re-inserting an SVG restarts its CSS animations. */
const replayArt = (el: Element | null) => {
  const svg = el?.querySelector('svg.ga')
  if (svg) svg.replaceWith(svg.cloneNode(true))
}

export function HelpBody({ focus }: { focus?: string }) {
  const [q, setQ] = useState('')
  const list = useRef<HTMLDListElement>(null)
  const entries = Object.entries(GLOSSARY).sort((a, b) => a[1].term.localeCompare(b[1].term))
  useEffect(() => {
    const body = list.current?.closest('.drawer-body')
    const arts = list.current?.querySelectorAll('.g-art') ?? []
    let io: IntersectionObserver | null = null
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (es) =>
          es.forEach((en) => {
            if (en.isIntersecting) {
              replayArt(en.target)
              io?.unobserve(en.target)
            }
          }),
        { root: body ?? null },
      )
      arts.forEach((a) => io?.observe(a))
    }
    if (focus) {
      const dt = document.getElementById(`g-${focus}`)
      dt?.classList.add('hl')
      dt?.scrollIntoView?.({ block: 'start' })
    }
    return () => io?.disconnect()
  }, [focus])
  const hit = (k: string) => {
    if (!q) return true
    const g = GLOSSARY[k]
    return `${g.term} ${g.short} ${g.long}`.toLowerCase().includes(q.toLowerCase())
  }
  return (
    <>
      <input
        type="search"
        placeholder="Search terms…"
        style={{ width: '100%' }}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <h3>Glossary</h3>
      <dl className="glossary" ref={list}>
        {entries.map(([k, g]) => (
          <Fragment key={k}>
            <div
              className="g-art"
              data-art={k}
              data-tip-text="Replay"
              hidden={!hit(k)}
              onMouseEnter={(e) => replayArt(e.currentTarget)}
              onClick={(e) => replayArt(e.currentTarget)}
            >
              {GA[k] ? <StaticHtml html={GA[k]} /> : null}
            </div>
            <dt id={`g-${k}`} hidden={!hit(k)}>
              {g.term}
            </dt>
            <dd hidden={!hit(k)}>
              {g.short}
              {g.long ? (
                <ul className="g-long">
                  {sentences(g.long).map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
                </ul>
              ) : null}
            </dd>
          </Fragment>
        ))}
      </dl>
      <h3>How the estimate works</h3>
      {HELP_SECTIONS.map(([h, t]) => (
        <section key={h} className="help-sec">
          <h4>{h}</h4>
          <ul>
            {sentences(t).map((x, i) => (
              <StaticHtml as="li" key={i} html={x} />
            ))}
          </ul>
        </section>
      ))}
    </>
  )
}
