# WoW Forever – Profession Swap Cost Estimator

Single-page tool estimating the net gold cost of leveling a profession (in place of Alchemy),
optionally including re-leveling Alchemy 1→225 afterwards.

* Recipes / guides: Wowhead Forever leveling-guide JSON (`catalog`, `guides`, `community`) + item XML (vendor sell price, soulbound).
* Prices: Undermine Exchange API, realms `euf/pvp-alliance` and `euf/pvp-neutral` (bulk `items.json` + per-item
  `now.json` order books), plus the Blizzard auction feed (see [Auction houses](#auction-houses)).

## Architecture

| Part | What | Where |
|---|---|---|
| Backend | Rust (Axum + Tokio), one binary `profcost`: `serve` (data routes, background collectors, the page) and `build-static` (GitHub Pages snapshot) | `backend/` (crates `core` = domain logic, `clients` = upstream APIs + cache, `app` = server / static build) |
| Frontend | React + TypeScript + Vite; domain logic in typed modules (`src/domain`), data access in `src/api` (live backend or static snapshot), UI in `src/ui` | `frontend/` |
| Reference | The original Python proxy and single-file page, kept as the parity reference (served at `/legacy.html`) | `proxy.py`, `*.py`, `index.html` |
| Parity tools | Golden fixtures, Python↔Rust differential tests, React↔legacy browser checks | `tools/golden/`, `tools/e2e/` |

Both halves keep the same JSON contract, so they were migrated independently and are checked against the original
behaviour: the Rust backend returns exactly what `proxy.py` returned (17,395 recorded responses and the full static
site, plus random collector scenarios), and the React app renders exactly what the old page rendered (golden tests on
every planner, and side-by-side browser comparisons of every tab).

## Run

```bash
cp config.example.json config.json   # your Undermine API key (+ optional Battle.net credentials, see below)
(cd frontend && npm ci && npm run build)
cd backend && cargo run --release -- --root .. serve    # http://localhost:8000
```

The backend keeps the API keys server-side, works around Wowhead's missing CORS headers and caches on disk in `cache/`
(Wowhead 24 h, item info 7 days, AH data 30 min). "Refresh prices" bypasses the AH cache. Without a frontend build the
backend serves the legacy single-file page. Development: `cargo run -- --root .. serve` plus `cd frontend && npm run dev`
(Vite on :5173 proxies the data routes to :8000).

Checks: `cargo fmt --check && cargo clippy -- -D warnings && cargo test` (backend), `npm run typecheck && npm run lint &&
npm test` (frontend). The golden tests need local fixtures (`python3 tools/golden/capture.py snapshot|routes|site`,
`TZ=UTC node tools/golden/frontend.mjs`); without them they are skipped.

### Blizzard API (exact auction data)

With Battle.net API credentials in `config.json` (`bnetEnabled: true`, `bnetClientId`, `bnetClientSecret`; optional
`bnetRegion` "eu", `bnetNamespace` "dynamic-forever-eu", `bnetRuleset` 1 = PvP, `bnetAuctionHouse` 110) the backend reads
the full auction house every hour – about 350,000 auctions (items + commodities feeds, ~35 MB) with id, quantity, price
and time left, no seller:

* **Token** – OAuth client credentials (`POST https://oauth.battle.net/token`), valid 24 h; kept in memory and renewed an
  hour before it expires or on a 401. The secret never leaves the backend.
* **Routes** (undocumented, may change): `/data/wow/ruleset/index` → ruleset → `/auctions/index` → the auction house's
  `key.href` (not hardcoded) → its items feed and `commodities` feed. Polled with `If-Modified-Since` (a 304 when
  nothing changed), from ~55 min after the last snapshot every 5 min. AH 110 is identical to Undermine's `pvp-alliance`.
* **Uses** – live order books for `/ah/items/ID/now.json` (0 Undermine points) and the exact tracker
  (`backend/crates/core/src/auction.rs`, state in `bnet_state.json`). While it is live, Undermine's per-item listing tracker pauses
  (~1,000 points/h saved); Undermine still provides the hourly price summary and the 14-day history. If Blizzard fails
  or no snapshot arrives for 2.5 h, everything falls back to Undermine automatically. Status: *Data & API status* drawer
  or `/bnet/status`.
* **Limits** – hourly snapshots (an auction posted and bought within the hour is never seen), no seller names (a cancel
  without a relist looks like a sale), < 2 h-left removals are split statistically.

### Auction houses

WoW Forever has a faction house per side and the neutral **Blackwater Auction House** (Booty Bay, Gadgetzan, Everlook)
that both factions share. The backend collects every enabled house separately, and the page picks one in the character
bar (*Auction house*). By default Alliance and Blackwater are enabled:

| key | name | Blizzard AH (ruleset 1) | Undermine realm | cut | default |
|---|---|---|---|---|---|
| `alliance` | Alliance | 110 | `pvp-alliance` | 5% | on (primary) |
| `neutral` | Blackwater | 116 | `pvp-neutral` | 15% | on |
| `horde` | Horde | 113 | `pvp-horde` | 5% | off |

These ids were checked against live data on 2026-12-11: Blizzard 116 and Undermine `pvp-neutral` showed the same
Linen Cloth book. The 15% neutral cut is the Classic value and is not confirmed for Forever. To override the defaults,
put a `houses` list in `config.json` (keys `key`, `name`, `side` A/H/N, `bnetAuctionHouse`, `realm`, `cut`, `enabled`).
`primaryHouse` (default `alliance`) names the house that answers requests without `?ah=`:

```json
"houses": [
  {"key": "alliance", "name": "Alliance", "side": "A", "bnetAuctionHouse": 110, "realm": "pvp-alliance", "cut": 0.05},
  {"key": "neutral", "name": "Blackwater", "side": "N", "bnetAuctionHouse": 116, "realm": "pvp-neutral", "cut": 0.15},
  {"key": "horde", "name": "Horde", "side": "H", "bnetAuctionHouse": 113, "realm": "pvp-horde", "cut": 0.05, "enabled": false}
]
```

* **Collection** – one Blizzard token shared by every house's feed. Each house has its own snapshot tracker
  (`bnet_state.<key>.json`), market collector (`market_state.<key>.json`) and listing tracker
  (`tracker_state.<key>.json`). The primary house keeps the old file names. Undermine gives each house its hourly
  summary (3 points). History backfill shares the one `marketBackfillPerHour` budget, primary house first. Undermine
  `now.json` polling runs only for a house whose Blizzard feed is down.
* **Routes** – `?ah=<key>` on `/ah/*`, `/market/*`, `/tracker/*` and `/bnet/status`. Without it you get the primary
  house, exactly as before. An unknown key returns 404. `GET /ah/houses` lists the houses with cut, health and last
  snapshot. The static site keeps the primary house at the usual paths and writes the others under `h/<key>/`
  (`manifest.houses`).
* **Page** – the picker only offers houses the character's faction can use. A Horde character with no Horde house
  enabled gets Blackwater plus a note. Every tab follows the picked house: prices, books, sales, post prices, and the
  AH cut in all values and texts. **Buy at all my houses** merges the order books of the usable houses: materials,
  reagents and recipe items are bought wherever they're cheapest, shopping lists and the Auctionator export are split
  per house, and selling stays at the picked house. The **Sell-through** tab adds a *Better at* column (a house that
  nets clearly more per unit after its own cut) and a *Cross-house* view (buy at one house, sell at the other, ranked by
  profit per day). The item drawer compares every house. Watchlist items belong to a house (`123@neutral` in
  `watchItems` and push subscriptions); alerts name non-primary houses, e.g. "Arcanite Bar (Blackwater)".
* **New house** – sell-through numbers are estimates until about 12 h of Blizzard snapshots have been observed; until
  then cross-house rows are tagged *estimated*.

From a sandbox: publish the port on the host, e.g. `sbx ports <sandbox-name> --publish 8000:8000`.

Secrets can also come from the environment instead of `config.json`: `UNDERMINE_API_KEY`, `BNET_CLIENT_ID`,
`BNET_CLIENT_SECRET` (both Blizzard values set → `bnetEnabled` is switched on).

## GitHub Pages (static snapshot)

GitHub Pages only serves static files, so the public site is a **snapshot rebuilt about every hour** by
`.github/workflows/pages.yml`:

1. Restores the collector state (`*_state.json`, `cache/`) from the **Actions cache**. It is never committed.
2. Builds the frontend (`npm run build`) and the backend (`cargo build --release`).
3. `profcost --root . build-static --out site` runs one round of what `serve` does in the background: the Blizzard
   snapshot, the Undermine realm summary and history backfill, and the Wowhead item/recipe prefetch (bounded by
   `BUILD_FETCH_BUDGET_S`, default 1200 s). A cold start fills in over a few runs.
4. Writes `site/`: the React app (`index.html` + `assets/`), the legacy page as `legacy.html`, one JSON file per data
   route plus `manifest.json`. Both pages get `<meta name="static-build">` and a Content-Security-Policy (hashes of
   their inline scripts). In static mode the app reads those files instead of calling the backend; "Refresh prices" is
   hidden and the status pill shows *Data as of …*.
5. **Leak guard:** if any file in `site/` contains one of the secret values (or the Blizzard access token), the build
   fails and nothing is deployed.
6. Saves the state back to the cache and deploys `site/` with `actions/deploy-pages`.

| Data route | Static file |
|---|---|
| `/wh/{catalog,guides,community}?skill=S` · `&guide=G` | `wh/<ep>/S.json` · `wh/guides/S/G.json` |
| `/wh/item/ID`, `/wh/spell/ID` | `wh/item/ID.json`, `wh/spell/ID.json` |
| `/ah/items.json` | `ah/items.json` |
| `/ah/items/ID/now.json` | `ah/now/ID.json` (every listed item; absent = empty book) |
| `/ah/items/ID/hourly.json`, `/market/series?ids=` | `market/series/ID.json` |
| `/tracker/stats?ids=` | `tracker/stats.json` |
| `/market/ids`, `/{ah,tracker,market,bnet}/status` | `market/ids.json`, `status/<x>.json` |

Build and preview locally (uses your `config.json` and local state; `--no-collect` makes no API calls except a
stale `items.json`):

```bash
(cd frontend && npm run build) && backend/target/release/profcost --root . build-static --no-collect --out /tmp/site
python3 -m http.server -d /tmp/site 8080
```

One-time repo setup:
- **Settings → Pages → Source:** GitHub Actions.
- **Settings → Secrets and variables → Actions:** add `UNDERMINE_API_KEY`, `BNET_CLIENT_ID` and `BNET_CLIENT_SECRET`.

Notes:
- GitHub disables scheduled workflows after 60 days without repo activity; re-enable them in the Actions tab.

### Seeding the Pages history from a local collector

The Actions cache starts empty for a new repository. To give the site the history a local `profcost serve` has
collected:

1. Run `profcost export-seed --out /tmp/seed/seed.bin --key-file /tmp/seed/seed.key`.
   - It exports only the per-house `tracker_state`, `market_state` and `bnet_state` files.
   - It removes items only your watchlist added, the items your browser tabs requested, and the last raw snapshot.
   - It refuses to write if a secret, a character name or a personal marker is found.
   - It encrypts the export with a one-time key. The key is written to a 0600 file and never printed.
2. Run `gh secret set STATE_SEED_KEY < /tmp/seed/seed.key`.
3. Run `gh release create seed-state --draft --title seed /tmp/seed/seed.bin`. Drafts are visible only to repo writers.
4. Run the **Seed collector state** workflow. It imports the seed into the newest `state-` cache entry and deletes the
   draft.
5. Then run **Build & deploy site**.
6. Delete the secret and the local files: `gh secret delete STATE_SEED_KEY` and `shred -u /tmp/seed/*`.
- Actions caches nobody uses for 7 days are evicted, so history restarts if runs stop for a week.
- The workflow uses the same Undermine API point budget as a local `profcost serve` running with the same key.

## Data sources & attribution

- Recipes, guides, item and spell data: [Wowhead](https://www.wowhead.com/forever).
- Auction prices and history: [Undermine Exchange](https://undermine.exchange) API and the Blizzard Battle.net API.
- Character profiles (Enchants tab): the Blizzard Battle.net Profile API.
- Gear lists and scores (Gear tab): [GearQuest Forever](https://www.curseforge.com/wow/addons/gearquest-forever) by
  weber8210 (All Rights Reserved). The visitor's browser reads its tables from the addon's GitHub repository; this
  repository and the published site hold no copy of them.

World of Warcraft and related names are trademarks of Blizzard Entertainment, Inc. This is a fan-made tool. It is not
affiliated with or endorsed by Blizzard, Wowhead or Undermine Exchange. Data belongs to its respective owners.

## Layout

* **Top bar** – tabs *Estimator · Legacy planner · Sell-through · Alchemy planner · Merchant favor · Enchants · Transmutes · Watchlist*, a **Next prices in N min** pill (time until the
  next hourly AH snapshot – Blizzard feed when live, else Undermine – expected ~1 h after the last one; turns "due now" /
  "late by …" when it hasn't arrived; hover for the last snapshot time and when the backend checks next), a status pill
  (API points / tracker; click for the **Data & API** panel) and **?** for the **Help & glossary** panel (every term explained, searchable).
* **Settings** – one shared form, but each tab shows only the inputs it uses (values are shared between tabs):
  * Estimator – everything; after a calculation the form collapses into a one-line summary (*Edit inputs* reopens it).
  * Legacy planner – level, faction, plan type, selling, time value, Working Overtime, re-level, vendor trips
    (professions and skill ranges come from its milestones grid).
  * Market – faction and vendor trips (for Proven sellers; it always values products as "AH first, 24 h").
  * Alchemy planner – level, faction and vendor trips.
  * Merchant favor – level and faction.
  Pressing Enter in the form runs the current tab's action.
* **Estimator** – a section menu on the left (jumps, highlights where you are, shows each section's key number;
  *Expand all / Collapse all*). Every section is collapsible and remembers its state. Tables have sticky headers and
  sort by clicking a column header.
* **Item details** – click any item name for a side panel with its price chart, percentiles, volatility, best time of
  day, sales per day, order-book depth, where it appears in your plan and an Auctionator line. Ctrl/middle-click opens
  Wowhead instead.
* **Market tab** – for any profession and skill range (collector data, 0 API points): proven sellers, *movers now*
  (materials and products currently far below / above their usual price) and the typical cheapest hours for materials.
* **Prices** – rounded to the two largest coins that matter (≥ 100 g gold only, ≥ 1 g gold + silver, else silver +
  copper), with small gold/silver/copper dots; hover any price for the exact value. *Exact prices* in the top bar shows
  full g/s/c; *Compact* shrinks rows and text. Cells with a dotted underline open a detail card on hover/tap (e.g.
  spend · safe · income behind a net cost); comparison tables use ▲/▼ % chips and a small P10–median–P90 range strip.
* **ⓘ markers / dotted hints** – hover, focus or tap for an explanation; *More…* opens the glossary entry.
  Every glossary term has a small self-drawn animated diagram (in the tooltip and next to the entry in the glossary;
  it replays on hover; static when the system asks for reduced motion).

## How the estimate works

1. **Plan** – a Wowhead guide clipped to your skill range, or *Cheapest (AH-optimized)*: dynamic programming over skill points
   choosing recipes by expected material cost (minus half a conservative resale value) per skill-up, including learn cost.
   Materials are priced by **walking their order books for the quantity the plan needs** (one stack before the totals are
   known), so a few cheap listings can't make a plan that needs 1,000 units look cheap. It re-plans with each plan's own
   totals (up to 6 passes) and keeps the plan that is cheapest at its own real cost.
2. **Crafts** – from recipe colors: orange 100 %, yellow→grey linear `(grey − skill)/(grey − yellow)`.
   *Typical* = expected crafts, *Safe* ≈ 95th percentile. **Working Overtime** (input "Working Overtime (legacy pts)",
   0–5) adds 4 percentage points per point to every chance between orange and grey (50 % → 70 % at 5/5).
3. **Character level** caps skill: 75 (lvl 5) / 150 (lvl 10) / 225 (lvl 20) / 300 (lvl 35).
4. **Materials** – the plan is simulated in order with an inventory: items crafted in earlier steps are consumed first,
   missing intermediates are crafted or bought, whichever is cheaper. Vendor items use vendor price.
   **Intermediates give skill-ups too**: in each step they're crafted first (e.g. all Rough Blasting Powder, then the
   Rough Dynamite), the expected skill is walked through them until they turn grey, and the main recipe is crafted only as
   often as still needed to reach the step's target (smallest count, found by binary search; *Safe* keeps the step's bad-luck
   margin). Overshoot carries over – a step can be reached before it starts ("reached via intermediates – skip"). The plan
   table shows "First craft: N × … (skill a → b)" and "(was N)" where the old count was higher. The Cheapest optimizer also
   counts intermediate skill-ups (and their cast time) when ranking recipes.
   Tools (e.g. Philosopher's Stone, Blacksmith Hammer) are acquired once and kept.
5. **Buying** – walks the live AH order book from the cheapest offer; if supply runs out the rest is priced at the recent median.
6. **Leftovers** – valued per the **Sell leftovers** setting (soulbound items always go to the vendor):
   * *Vendor only (guaranteed)* – vendor sell price, no AH risk; no sales history is loaded and the Cheapest plan ignores
     resale value.
   * *AH first, unsold to vendor* (default) – units expected to sell on the AH within the *sell window* (12/24/48 h)
     count at AH min price − 5 % cut, the rest at vendor sell price.
   * *AH only (relist until sold)* – everything at AH min price − 5 % (vendor if that pays more); the expected share sold
     within the sell window and "~N days to sell" are shown as risk information (the income certainty figure).

   **Hover cards:** the *income certainty* figure (summary card, cost tables, plan comparison, Leftovers total) breaks
   the income down into all-sold value, expected AH and vendor parts and the guaranteed vendor floor. It also shows the
   plan's best, expected and worst-case net, the leftovers behind the uncertainty, and what to do about them. Each
   *Sells in N h* badge shows the market data (source, bought/expired per day), your position (competition, share of
   buyers, sale rate, units/day, days to clear all), the AH, realistic and vendor price per unit, and practical advice.

   For the AH modes, expected sales are **realistic, not best case** – a dozen armor pieces don't sell in a day:
   * **Your share of buyers** – buyers take the cheapest offers and you share them with the units listed within 5 % of
     the cheapest price (live order book, else ¼ of the usual listed amount). You post at most 5 of an item per day, so
     share = posted ÷ (posted + competitors); your buyers ~ Poisson(sales/day × share × window/24), capped at what you
     can post in the window.
   * **Sale rate** – the share of listings that actually sell (tracker: sold ÷ (sold + expired), ambiguous removals split
     at the measured rate; ~29 % median across tracked items). Until an item has 12 h of tracking, a cautious **15 %** is
     assumed (tag "sale rate assumed"). Expected sold = min(your buyers, units × (1 − (1 − rate)^(window/24))).
   * **Flooding** – posting more than your share of buyers takes in the window pushes the price towards the usual low end
     (P25 of the 14-day history, else −20 %), fully at 4× or more; never below the vendor price.
   * *AH only* days-to-sell use what you can realistically move per day. AH deposits and relisting time are ignored.

   **Sales/day** comes from:
   * **Blizzard auction feed** (best, "EXACT" in the badge tooltip) – see *Blizzard API* below. Every auction of every
     item is followed by its id: vanished with 2 h+ left = bought (or cancelled), vanished with < 2 h left = ambiguous
     (split at the rate measured on 2 h+ auctions at the bottom of the book) or expired (if cheaper listings survived),
     an undercut auction replaced by a same-size posting ≤ 10 % cheaper = cancel + relist (ignored).
   * **Listing tracker** (fallback when the Blizzard feed is off or failing, no "?" on the badge): while the backend runs it checks the order book (`now.json`, 1 API point)
     of every leftover item from your recent estimates hourly (max `trackerMaxItems`, default 100) and follows each price
     level. Buyers take the cheapest offers, so units vanishing while cheaper listings survive are expirations/cancels;
     units vanishing from the bottom of the book are sales – unless a whole lot vanished at an age of 2 h / 8 h / 24 h
     (Classic auction durations), which is ambiguous and split using the sale rate measured on listings at other ages.
     A lot reappearing with the same size ≤ 5 % cheaper in the same snapshot is a repost and ignored. State is saved in
     `tracker_state.json` and accumulates across sessions – gaps while the PC is off are simply skipped. Used once an item
     has ≥ 12 h of observation (high confidence from 48 h). Simulations: no false sales when nothing sells; otherwise
     ~0.35–0.6× the true sales (listings posted and bought within the same hour are never seen), so it errs low.
   * **Estimate** (fallback, badge shows "?"): from Undermine's ~14-day hourly totals, drops in listed quantity minus
     expirations detected as drops 2/8/24 h after postings (regression). Can overstate demand for slow items.
7. **Crafting time** – crafts × each recipe's cast time (Wowhead's WoW Forever tooltip data, fetched via `/wh/spell/ID`,
   cached 30 days, prefetched in the background; no API points). Shown per step, per plan, in the summary, cards, plan
   comparison, legacy planner (per row and running total) and as gold per hour in Proven sellers. Only casting is
   counted – travel, buying and selling are not. Unknown cast times use the profession's typical value ("~").
   **My time (gold / hour)** in the inputs adds that cost per hour of crafting: the Cheapest plan then prefers faster
   recipes and the legacy planner ranks by gold + time (0 = gold only, unchanged results).
   **Allow vendor-recipe trips** (inputs, default off): off, the Cheapest plan and Proven sellers skip recipes that are
   only sold by a recipe vendor and buy the recipe item on the AH when it is listed there (even if the vendor is cheaper);
   trainer and AH recipes only, so no travelling. Guide plans are unchanged. On = the old behaviour.
8. **Fixed costs** – trainer recipe costs, vendor recipe prices (faction-filtered), AH price of recipe items, rank training fees (approx. Classic values).

API budget: ~3 points for the bulk snapshot + 1 point per bought item (typically 20–40 points per calculation; cached 30 min).

## Auctionator export

Each shopping list has a **Copy for Auctionator** button, and there is a **Copy all shopping lists** button at the top.
In game: Auction House → Auctionator → Shopping → Import, paste. One line = one list, in Auctionator's batch format
`List Name^"Item";;;;;;;;;<maxPrice gold>;;#;;<qty>^…` (exact-name searches, quantity from the selected Typical/Safe estimate).
AH materials and recipe items (patterns, plans, schematics, formulas) are exported; vendor items are not. Recipes appear
in the shopping list as "AH – recipe" (quantity 1). Their cost is still counted once, under Training & recipes. This
covers recipes listed on the AH now, recipes not listed now (priced at their recent median) and drop recipes that may be
listed later. The optional max price is the highest unit price the estimate paid for that item; for recipes it's the
current listing, and there's no cap when none is listed.

## Market data (all crafted items)

While the backend runs, a background collector keeps sales data for every crafted item of the six crafting professions
that trades on this realm's AH (~1,070 items):

* **History** – once per item Undermine's 14-day hourly history (3 API points each, ~3,200 points in total, paced at
  `marketBackfillPerHour` = 1,500 points/h → ~2 h on first start). Histories the page fetched recently are reused for free.
  Afterwards it stays current from the realm summary `items.json` (3 points for all items) whenever a new hourly snapshot
  is out. After the PC was off for more than 6 h, the affected items are re-fetched (same pacing).
* **Listing tracker** – crafted items that sell (rough estimate ≥ `marketTrackMinSoldPerDay` = 0.5/day, max
  `marketTrackMax` = 1,000) are followed by the listing tracker too (1 point per item per hour). The hourly round starts
  as soon as a new AH snapshot is published, and only items that hadn't updated yet are retried.
* Everything pauses below `trackerReservePoints` (50 – the API key is used only by this project) and on HTTP 429. State: `market_state.json`, `tracker_state.json`.
  Steady state ≈ 1,000 points/h, leaving ~2,000/h for the page.

Uses:

* **Cheapest plan** – credits half of what you craft would earn, based on how much of it actually sells for the
  planned quantity (same rule as leftovers, under the selected selling mode) instead of half of the AH price. Half,
  to stay conservative; full credit made plans chase resale (tested: worse net on 4 of 5 professions); products
  without collected data count at a quarter of their AH price. It plans, re-values materials (order books walked for
  the planned totals) and resale with the planned craft counts, and re-plans (up to 6 passes, cheapest real cost kept).
  The legacy planner uses the same optimizer.
* **Proven sellers** – for the selected profession and range: recipes whose product sells ≥ 1/day and is worth more on
  the AH (after cut) than its materials, with profit per craft, sales/day and the 24 h sell-through for 5 crafts.

The page itself reads this data at 0 API points (`hourly.json` is served from the collector when it is fresh).

## Price risk & timing

Below the plan description, **Price risk & timing** shows how the cost of your shopping list moved over the collected
history, so you can pick a good moment to level:

* **Chart** – cost of the list per hour (Σ quantity × smoothed lowest listing price, scaled to today's order-book cost),
  with the 10–90 % band, the median and today's value; hover for any hour.
* **Headline** – cost now vs the period median, the cheapest 10 % of hours, today's percentile, a ± price-risk figure
  (half the P10–P90 width, measured over the last 3 days only) and the 3-day trend. Verdict: *good time* (≤ 25th percentile), *normal*, or *expensive now –
  consider waiting* (≥ 75th). The verdict also appears on the main card and as a tag on every legacy-planner row.
* **Best time of day** – a 3-hour window (your local time) when the list is typically ≥ 2 % cheaper, shown only if that
  held on ≥ 60 % of days.
* **Per-material table** – now, median, P10–P90, volatility (coefficient of variation), now vs median, a 14-day
  sparkline, "spike now" / "bargain" flags; sorted by cost share × volatility.
* **Income side** – P10–P90 range of what the leftovers expected to sell on the AH were worth.

Data: the market collector also follows the AH-traded materials of all six professions (~210 extra items, ~630 points
once). Hourly points are kept 15 days; older days are rolled up into daily min/median/max/avg-quantity and kept 180 days
(weekly patterns become visible after ~3 weeks). Limits: Undermine records only the **lowest listing** per hour (no
depth), smoothed with a 3-hour rolling median; percentiles describe the past, not a forecast.

### Unusual prices (outliers)

One odd listing must not drive the numbers. Typical case: all cheap Linen Boots (~2–3 s) get bought out and a lone
10 g listing becomes the "lowest price". Each item has a **usual price** – its 14-day hourly lowest-price history with the
last 3 h left out (else Undermine's `recentMedian`):

* **Selling** – the AH value never exceeds the usual **P75** (a crafted item is worth at most what it usually sold for).
  Lower current prices are used as is (cautious).
* **Buying** – the order-book walk stops at listings above **2× the usual P75**; the missing units are priced at the usual
  median with an "only overpriced listings – wait, farm or craft" warning. Cheap outliers are bought (they are real) but
  flagged "may vanish". The planner's unit costs use the same rule.
* **Flag** – ⚠ *unusual price* when the current price is ≥ 2.5× or ≤ 0.4× the usual median, or the book emptied (≤ 3
  listed where usually ≥ 15). Shown in the plan, shopping list, leftovers, Proven sellers, price-risk rows (as "not a
  timing signal" instead of spike/bargain), Market movers and the item drawer; listed under *About this plan*.

## About this plan

Below the summary, a section explains the selected plan: what it is (Cheapest optimizer, Wowhead official guide or a
community guide), its strengths and known weaknesses, and problems found in this particular run (uncosted steps,
guessed learn levels, vendor recipe trips, one material dominating the cost, thin AH supply, reliance on uncertain
leftover sales, bad-luck sensitivity). It then prices every other plan for the same profession/range/settings and shows a
comparison table (net, safe net, spend, crafts, recipes, fixed costs, income certainty, Δ vs selected) plus how each
differs (shared/unique recipes, biggest material cost differences), with a "Use this plan" button. The comparison uses a
few extra API points (cached order books are reused) and can be switched off; it never adds items to the listing tracker.

## Alchemy planner

Tab **Alchemy planner** → **Load potions**. Lists Alchemy potions and elixirs – plus the healing potions **First Aid**
makes in WoW Forever (toggle *First Aid potions*, tagged "First Aid"; bandages/poultices are not potions and are not
listed) – whose *required level* is at or below the
character level from the inputs, sorted by that level, with icon, effect ("Use:" text, under the name), the
ingredients per craft (icon, quantity, cost at the lowest listing, vendor/crafted marks), Alchemy skill colors and learn
level, recipe source and cost (respects *Allow vendor-recipe trips*), craft cost per potion (lowest listings, vendor
items at vendor price, intermediates crafted when cheaper), the potion's cheapest AH listing and **craft vs buy**.
Filters: Potions / Elixirs / First Aid potions, "only craftable at my skill" with separate Alchemy and First Aid skill
values (each potion is checked against its own profession). Tick potions and set quantities (default 5; the
selection is remembered in localStorage `profcost.alchemySel`).

The **shopping list** sums the ingredients, walks each order book (1 API point per item, cached 30 min), shows a
**price alert** per ingredient (bargain = below its P10 → buy now, spike = above P90 → wait, unusual listing = not a
timing signal), AH / vendor / recipe-learn totals (learn cost only added when ticked), craft-vs-buy for the whole
selection and a **Copy for Auctionator** list. **Cost history & when to buy** charts the AH part's cost over the
collected history (same method as *Price risk & timing*), with a good-time / normal / wait verdict, the cheapest time of
day and buy-now / wait advice. All of these suggestions (alerts, verdict, percentile, cheapest hours, chart and
sparklines, ingredient card) look only at the **last 3 days** of history (`SUGGEST_DAYS`); older prices are ignored.
Exception: the best time of day needs ≥ 4 complete days to see a daily pattern, so it uses the last 7 days (`PATTERN_DAYS`).

**Craft or buy** (toggle *Buy potions on the AH when cheaper*, on by default): every selected potion gets a plan. When
the *Craft vs buy* column says the AH is cheaper per potion (lowest listings) **and** enough is listed at a normal price,
the potion is bought: it moves to the *Potions to buy on the AH* table (cost walked from its order book, saving vs
crafting, price alert) and its ingredients drop out of the ingredients table, which only lists what the **crafted**
potions need. Otherwise it is crafted (the Plan column says why when the AH would have been cheaper: too few listed, or
buying turned off). Bought potions count in the total, the cost history and the Auctionator list; recipe learn cost only
counts for crafted recipes. In the ingredient card, potions that are cheaper to buy are greyed ("AH cheaper") and don't
count towards "you need".

**Cost breakdown hover** (Selected potions → *Total cost*, also on the Total row): the ingredients behind that cost
with icon, count, cost at the shopping list's order-book prices, share of the cost and the deviation of today's lowest
listing from the 3-day median (green cheaper, red dearer, with bargain / spike / unusual tags; vendor items "fixed").

**Price alert hover** (ingredients table, 📈): a card with the ingredient's last 7 days of prices – the last 3 days
marked with their usual range (P10–P90) and median, the recommended buying hours shaded on every day, today's price as
a dot – a 24-hour strip of how cheap/dear each hour usually is vs that day's median, and advice combining the alert
with the best hours ("buy now", "wait – next cheap window in N h", or "no reliable cheap hours"). A window counts as
reliable when it is ≥ 2 % cheaper and cheaper on ≥ 60 % of ≥ 4 complete days (as in *Best time of day*).

**Checklist** (under the shopping list): tick what you've done to see what's left. Groups: potions to buy on the AH,
ingredients to buy on the AH, vendor ingredients, potions to craft.
* **Got ✓** locks the line at the current order-book price; the *Paid / unit* field is editable (`2s 50c`, `1.2g`,
  `45s`, plain number = copper) and marked *locked* / *edited*. New snapshots don't change locked prices.
* **Crafted ✓** marks a potion done – its ingredients then count as got ("used in crafting").
* **Have it** = already in your bags: an ingredient costs nothing and drops out of the shopping list, totals, cost
  history and Auctionator list; a potion drops out of the plan together with its ingredients.
* If you raise a quantity after ticking, the line shows "10 of 16 – 6 left" and only the rest is priced.
* Header: progress (N of M done), **spent** (locked prices), **left to get** (current prices), expected total;
  **Copy what's left for Auctionator** exports only the remaining AH purchases. Saved in localStorage
  (`profcost.alchemyCheck`) until **Reset checklist**.

**Tiers**: potions of one family (Minor / Lesser / – / Greater / Superior / Major X, e.g. the Mana Potions) are
recognised by name. Once a higher tier is ticked, the lower tiers are greyed out with "superseded by …" (still
tickable; if you tick one anyway it shows "higher tier selected too"). The tier word decides the order, not the
required level, and a selected tier counts even when filters hide it.

**Potion card**: hovering any potion/elixir link in the planner shows a card under Wowhead's tooltip: type, level,
selected quantity, the craft-or-buy decision (with the reason – cheaper, too few listed, buying turned off), and the
ingredients per craft with icon, quantity, unit price, cost and deviation from the 3-day median (vendor / crafted
marked), plus the craft cost and the potion's AH price. When the potion is bought on the AH (or buying is suggested),
the card leads with the potion's own AH price block – verdict, now, deviation, range bar, percentile – and shows the
ingredients dimmed as "crafting instead would cost …".

**Ingredient card**: hovering an ingredient (potion list or shopping list) shows a second card right under Wowhead's item
tooltip (beside / above it when there is no room): the current price vs its 3-day median with a bargain / spike /
normal / unusual-listing tag, percentile and usual P10–P90 range (vendor items: fixed price), and which listed potions
and elixirs use it (per craft; your selected ones first with the planned quantity and how many you need in total).

**Presets** (row under the filters): type a name and press **Save preset** to store the ticked potions, their
quantities and the planner filters; pick one from **Preset** to load it (loads the potion list if needed), **Delete**
removes it. Saving with an empty name (or the selected preset's name) updates the selected preset. Stored in
localStorage `profcost.alchemyPresets`; character level and faction are not part of a preset. Item level, icon, subclass and effect come from Wowhead's item XML via `/wh/item/ID`
(cached 7 days; older backends must be restarted once after updating – they don't return them).

## Merchant favor planner

The **Merchant favor** tab finds the cheapest way to farm **Merchant's Favor** (WoW Forever trade-faction currency: new
profession recipes, Pack Kodo 6,000, Minimule …). You buy an empty **Waylaid Crate** on the AH, buy one of the bundles
printed on it, and turn the sealed crate in: Marcy Baker, Redridge (Azeroth Commerce Authority, Alliance) or Dokimi,
The Barrens (Durotar Supply and Logistics, Horde).

* **Data** – the 30 crates (18 white = raw materials, 12 green = crafted goods) with all fill options are a static table
  in index.html (`FAVOR_CRATES`, ids checked against Wowhead tooltips). Prices: live order books (`/ah/items/ID/now.json`,
  Blizzard snapshot, 0 API points) for the crates and all ~100 fill items; *Load prices* again refreshes them.
* **Favor per crate** – Apprentice 5 / 10 (white / green), Journeyman 10 / 20, Expert 15 / 30, Artisan 20 / 40. Expert
  and Artisan are reported, not confirmed; all eight values are editable (localStorage `profcost.favorValues`).
* **Performance Bonus** – the legacy perk, 0–3 ranks (default 3): 5% chance per rank of double favor, counted as the
  average (expected favor ×1.15 at 3/3). Silver back (≈ 50c per favor point, reported) is counted on the base favor.
* **Ranking** – per crate: cheapest fill option for one crate, net = crate + fill − silver, **cost per favor** = net ÷
  expected favor, and *At this price* = how many crates before the cost per favor gets 10% worse. Crates above your
  character level are greyed out and left out of the plan unless *Include crates above my level* is ticked.
* **Plan** – for a target (default 1,000; buttons for 1,800 and 6,000): greedy, always the next crate with the lowest cost
  per favor, consuming the order books as it goes (so it moves on to other crates as cheap listings run out). Only what
  is listed right now counts, at its real price – nothing is priced past the listed supply; if the eligible listings
  run out first, the shortfall is shown. Output: totals (buy for, silver back, net, per favor, turn-ins), crates to
  turn in with their fills, a shopping list and **Copy for Auctionator**. The first turn-in's one-time +50 is not counted.
* Settings (target, ranks, include locked) are stored in localStorage `profcost.favorOpts`.

## Enchant planner

The **Enchants** tab loads a character from the Blizzard armory and ranks every enchant that fits each equipped item by
the character's build, with the AH cost and what an enchanter needs to make it.

* **Character** – WoW Forever characters have a first name and a surname and **no realm**. The backend reads
  `GET /profile/wow/character/{first-surname}?namespace=profile-forever-{region}` plus `/equipment`, `/statistics`,
  `/specializations` and `/professions` with the same client-credentials token as the AH feed, and serves the bundle at
  `/bnet/character/{first-surname}` (cached 30 min, *Refresh* bypasses it). Profiles appear from level 10, after
  logging out at least once; they update when you log out.
* **Candidates** – every Enchanting recipe named `Enchant <Slot> - …`, plus enchant items made by Leatherworking (armor
  kits), Engineering (scopes) and Blacksmithing (counterweights, stones), Enchanting oils, and the items behind the
  enchants already on the gear. Effects come from the Wowhead Forever tooltip text (`/wh/tip/{spell|item}/{id}`, cached
  30 / 7 days) and are parsed into stats (`frontend/src/domain/enchantEffect.ts`). Procs (Crusader, Fiery …) and slayer
  enchants have no fixed stats: give them your own value. Slot rules follow the recipe name or the item's Use text
  (2H enchants only on two-handers, scopes on bows and guns, kits on chest/legs/hands/feet, items level N+ for kits).
* **Build** – the talent tree with the most points picks a stat-weight preset for the class (`buildWeights.ts`, all nine
  classes); every weight is editable and saved per character (`profcost.enchantWeights.<slug>`).
  Value = Σ weight × stat, **gain** = value − the enchant already on the item.
* **Cost** – enchants: the reagents you bring the enchanter, walking the live order books (vendor items at vendor
  price, craftable reagents at the cheaper of AH or crafting), plus an optional tip. Items: the cheaper of buying it on
  the AH or its crafting materials. *Best value* = the most gain per gold among options worth at least half the best
  gain.
* **Enchanter side** – per enchant: the profession skill (Wowhead's learn level, or estimated from the skill-up colours),
  the runed rod / tools, the recipe source (trainer and cost, vendor NPC and zone for your faction, Merchant's Favor,
  reputation, drop, quest) and the recipe item's AH price; reagents show the usual price, depth and a 14-day line.
  *Cost to level it* opens the Estimator for that profession.
  **Enchanter skill** (option; empty = any enchanter): Enchanting enchants that need more skill than your enchanter has
  are blocked ("needs Enchanting 295") and left out of the suggestions and the plan; *use mine* fills in the loaded
  character's Enchanting. Items (kits, scopes, stones, oils) are not affected. *Show blocked enchants* lists them greyed.
  **Include recipes in the shopping list** (option): the recipe items the picks need – Formula / Pattern / Schematic /
  Plans, once each – at the cheaper of the AH and a gold vendor for your faction; Merchant's Favor recipes are listed
  without gold. They add to the total but not to the ranking (a one-time cost your enchanter may already have paid).
* **Plan** – one enchant per slot: the biggest gain everywhere, or with a **budget** the best gain per gold first and
  then upgrades with what is left. Shopping list + *Copy for Auctionator*.
* **GitHub Pages – unlisted characters** – the static snapshot includes the characters listed in `characters`
  (config) or `PROFCOST_CHARACTERS` (comma-separated "First Surname"; on GitHub an Actions **secret**, so the names never
  enter the repository). The site holds no character name in readable form and cannot list them:
  - each profile is stored as `bnet/c/{id}.json`, where `id` and an AES-256-GCM key are derived from the name with
    PBKDF2-SHA256 (600,000 rounds; `backend/crates/app/src/unlisted.rs` = `frontend/src/api/unlisted.ts`);
  - a visitor who types the exact name derives both in the browser, while any other name only gets "not found";
  - the manifest has no character list, the build logs characters by number, the workflow masks each name, the
    profiles are removed from the Actions cache, and the leak guard fails the build if a name appears anywhere in
    `site/`.

  Unlisted is not secret: anyone who knows or guesses an exact name can load that profile, just as on the armory.
  Any other name needs a local backend (`profcost serve`).

## Gear score (GearQuest Forever)

The **Gear** tool in the Character hub scores the loaded character's worn gear with the ranked lists of the
[GearQuest Forever](https://www.curseforge.com/wow/addons/gearquest-forever) addon (class, spec, level, faction).

* **Data** – the browser fetches `GearQuest/_generated/*.lua` from `github.com/Henrik8210/gear-quest-forever` at a
  pinned commit (or *latest* on `main`), parses the Lua tables (`domain/luaTable.ts`) and keeps the text in
  IndexedDB. Nothing is proxied, cached server-side or published: the static build's leak guard fails if GearQuest
  rows appear in `site/`, and `*.generated.lua` is git-ignored. CSP `connect-src` allows `raw.githubusercontent.com`.
  A changed table format shows "GearQuest data unavailable" instead of wrong numbers.
* **Score** – the addon's formula: (Σ stat × weight + DPS × weight) × armor-type factor; items in its lists use its
  own score (procs included), random-enchantment items the roll the armory shows, unlisted items their Wowhead
  tooltip (marked *est.*). Slot index 0–100 against the list's worst / best (rings and trinkets: second best);
  weapons as one loadout; gear score = average, empty slots 0.
* **Upgrades** – per slot the list at your level (or a later one) with gain, source, zone / NPC / quest; and the
  ones listed on the auction house now, by gain per gold (random suffixes: any roll). Party roster cards show
  each member's score.
* **Long-term pick** – per slot, the upgrade wearable within 5 levels that stays within 10% of each level's best
  piece for the most consecutive levels (at least 4; the stretch may start when today's best drops off). Shown as a
  ⏳ chip on the best upgrade when it is the same item, else one "Long-term" line under it; expanded slots draw a
  16-level strip per option (#1 / near the top / not wearable yet); the AH table has a *Lasts* column.
* **AH prices everywhere** – any list item listed on the picked auction house now carries an `AH <price>` chip
  (best upgrade, long-term line, expanded lists with a ★ watch toggle, weakest-slot tooltip).

## Transmutes

The **Transmutes** tab prices every Alchemy transmute in the catalog (Iron to Gold, Mithril to Truesilver, Arcanite,
Legionite, the elemental essences, Elemental Fire) from the live order books. No new backend routes: it uses the
Alchemy catalog, order books, price series and the local sales history.

* **Per cast** – input cost vs. what the result sells for (AH after the 5 % cut, capped at the usual 14-day P75, vendor
  price as the floor), profit, margin, and **profit per day** = profit × the casts the cooldown allows in 24 h
  (cooldowns as in the Wowhead Forever data).
* **Inputs** – *Buy on the AH* (cheapest listings per cast; a batch walks the order book, never into an overpriced
  tail) or *Own mats* (reagents valued at what you would get selling them instead).
* **Batch** – type a number of casts: the batch profit if everything sells, with the result priced for flooding, and how
  many are likely to sell within the sell window (24 h – 1 week).
* **Sell chance** – under each result, the same "sells in N h" badge as the Estimator: the chance one cast's output
  sells within the window (the planned batch once you type casts), with the market and competition card on hover.
* **Known** – tick the transmutes you have learned (the Battle.net profile doesn't list recipes); the others show where
  the recipe comes from.
* **Elemental ring** – the essence conversions ranked by profit, and the best thing to turn each essence into.
* **Philosopher's Stone** – required for every transmute; without one, its crafting cost is shown and its reagents join
  the shopping list.
* **Smelting (miner)** – option *I can smelt*: Iron, Mithril and Thorium Bars are priced at the cheaper of the bar or
  its ore (1 ore = 1 bar, table in `frontend/src/domain/smelting.ts`); the shopping list then buys ore. Heavy Thorium
  Bar is left out (recipe not confirmed); Arcane / Fel Crystal can't be crafted.
* **Details (▸)** per transmute:
  * *Profit history* – profit per cast over the last 14 days, rebuilt from each item's hourly lowest listing, with the
    P10–P90 band; the table tags today's profit "above usual" / "below usual" when it's outside that band.
  * *Most profitable batch* – batch profit for growing cast counts (every count to 30, then by 5 to 100, then by 10 to
    200): where it peaks, how far it stays positive, and whether the market, the input supply or the cooldown limits
    you. For short cooldowns a *best: N* link under the Casts box fills it in.
  * *Best time to buy & sell* – the cheapest 3-hour window for each input and the priciest for the result, from the
    last 7 days (local time, only when the pattern held on most days); inputs at a bargain or a spike are tagged in
    the table.
  * *Suggested post price* – 1c under the floor. If the floor is below the usual P25 with only a few units there
    (someone dumped), the usual median instead; with plenty there, the market has moved (undercut, with a warning).
    Never below what a vendor pays.
* **Shopping list** – reagents of the planned casts merged across transmutes (one order-book walk per item) +
  *Copy for Auctionator*. Settings, known recipes and casts are stored in localStorage (`profcost.transmute*`).

## Watchlist (price alerts)

The **Watchlist** tab follows any item on the AH – gear included (a chest, a weapon, a pattern) – and can send a
system notification when its price moves. Following an item costs nothing: the hourly realm summary (`/ah/items.json`)
already lists every item on the AH with its lowest buyout, quantity and recent median.

* **Adding items** – type a name (items the app knows from the profession catalogs; on the live backend also any item
  through Wowhead's name search, `/wh/search?q=`), paste an item ID, a Wowhead link or an in-game item link, or click
  **☆ Watch** in any item's details panel.
* **Table** – price now, units listed, change since you added it and over 24 h, the usual price (14-day median of the
  backend's history, else of what this browser recorded, else the recent median), a trend sparkline, the alert rule and a
  status tag (*at target* / *bargain* / *pricey* / *sold out*). **▸** opens the rule editor, the price chart and the order
  book.
* **Alerts** (per item, with defaults in ⚙ Settings): *target* (price ≤ X), *drop* (fell N % from its high since the last
  alert), *under usual* (N % below the 14-day median), *rises* (optional, the same % upwards), *restock* (back after
  selling out), *any change*. A level condition (target, under usual) fires when it becomes true, and again only when the
  price falls a further step (the drop %, 5 % if unset). The **cooldown** stops repeats unless the price drops that
  further step; **quiet hours** hold alerts and send one summary afterwards. Other settings: check interval, minimum
  units listed (ignore a lone listing), silent, keep until clicked, and the **price basis** (lowest buyout, or the
  average of the cheapest 5–50 units, read from the order book).
* **Delivery** – *From this tab*: the page checks for a new snapshot every few minutes (default 10) and shows
  notifications while a tab is open, even in the background – this is what the GitHub Pages copy can do. *Web Push*:
  with your own `profcost serve`, **Enable push** subscribes the browser; the backend then checks the same rules on every
  new snapshot and notifies you even with the browser closed (the tab stays quiet to avoid duplicates; *Both* = tab and
  push). Browsers only allow push on `https://` or `http://localhost`, so reaching the server over a LAN IP needs a
  reverse proxy with TLS or a tunnel. Clicking a notification opens the Watchlist at that item.
* **Rules are shared** – the page (`frontend/src/domain/watch.ts`) and the backend (`backend/crates/core/src/watch.rs`)
  run the same test cases (`frontend/src/domain/watch-cases.json`), so a push says exactly what the page would.
* **History for gear** – the market collector normally keeps history for crafted items and materials only. It also
  collects everything on an open tab's watchlist (any delivery mode; the page sends the IDs to `/watch/register`, an ID
  no tab mentions for 30 days is dropped), everything a push subscriber follows, plus the item IDs in `watchItems` in
  config.json – use that list to get history for gear on the GitHub Pages snapshot (the static build publishes
  `watchItems` only; local watchlists stay private).
* **Initial history** – when you add an item the backend has no history for, the page fetches its Undermine history
  right away (about 3 API points per item, at most 5 per add or tab visit; the collector fills in the rest within its
  `marketBackfillPerHour` budget), so the chart, Δ 24 h and the 14-day “usual” price work from the start. Live backend
  only – the Pages site shows history for `watchItems` and what your browser recorded.
* **Storage** – the list, settings and recorded prices live in localStorage (`profcost.watch.*`); **Export / Import** in
  ⚙ Settings moves them between the Pages site and a local server. On the backend: `watch_state.json` (subscribers,
  their lists and rule state) and `vapid.json` (the server's Web Push key pair, created on first use, owner-only file
  permissions) in the data directory – neither is ever part of the static site.
* **Config** – `pushEnabled` (default `true`), `pushContact` (a `mailto:` or `https:` contact push services may use to
  reach you), `watchItems` (item IDs). Subscriptions are accepted only for the browsers' push services (Google, Mozilla,
  Microsoft, Apple) and only as JSON, at most 500 items per browser.
* Items with random enchantments ("…of the Bear") share one price across all variants – the AH data is per item ID.

## Legacy point planner

Top panel. Each primary crafting profession (Alchemy, Blacksmithing, Enchanting, Engineering, Leatherworking, Tailoring)
gives 1 legacy point at 150, 225 and 300. The planner prices every remaining milestone segment (1→150, 150→225, 225→300)
with the selected plan type, then ranks them by `net cost + time value × crafts/100` per point, as a running sum
(points, net gold, and net incl. the one-time Alchemy re-level 1→225 once you swap Alchemy out).

* **One step per milestone** – each milestone is its own row (own net, crafts, cost per point); a profession's steps stay
  next to each other (3a, 3b…) in the group's cost-per-point order, since leveling another profession in the Alchemy slot
  wipes the progress.
* **Skip** – a checkbox per step leaves it out of the running sums (Σ pts, Σ net, Σ incl. re-level, crafting time and
  the cards update instantly, no recalculation). Skipping a step also skips the later steps of that profession;
  un-skipping a step brings back the earlier ones. Saved in the browser (`profcost.legacySkip`); "Clear skips" resets.
* Tick milestones you already have (default: Alchemy 150 & 225). Alchemy continues from its current skill without a swap;
  other professions start from 1 (unlearning loses progress).
* Each profession appears once, as one run from 1 to its last milestone reachable at your level (learning another profession in the Alchemy slot wipes the previous one; Herbalism is kept). Multi-milestone runs show where you could stop; milestones needing level 35 are listed as locked 1→300 runs that replace the shorter row.
* Each row: Details (steps, biggest buys, cost breakdown, Auctionator copy) and "Open in estimator" for the full tables.
