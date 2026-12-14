# Project plan – publishing and the Rust/React rewrite

Status as of 2026-12-01. Nothing has been committed or pushed yet: the files are staged or untracked in the local
repo, with no commits.

## Goals

1. Publish the code as a **public GitHub repo** (GPL-3.0, repo name `wow-forever-profcost`) and the site on **GitHub
   Pages**, securely: API keys only in Actions secrets, collector state never committed.
2. Rewrite for **maintainability and types**:
   - Backend: **Rust** (Axum + Tokio).
   - Frontend: **React + TypeScript + Vite**.

   The JSON contract, the static-site file layout and the state/cache formats stay unchanged.

## Status overview

| Phase | What | Status |
|---|---|---|
| Publishing prep | Pages workflow, static build, leak guard, CSP, LICENSE, README attribution | ✅ done, not pushed |
| 0 – Golden fixtures | Frozen inputs + recorded outputs of the Python/JS original (`tools/golden/`) | ✅ done |
| 1 – Rust backend | `backend/` (crates `core`, `clients`, `app`); `profcost serve` / `build-static` | ✅ done, matches Python exactly |
| 2 – CI on Rust | `ci.yml` (fmt, clippy, tests, cargo-deny, differential), `pages.yml` builds Rust | ✅ done, never run on GitHub |
| 3 – React frontend | `frontend/`; switchover: React at `/`, old page at `/legacy.html` | ✅ done, matches old page exactly |
| Publish | Create repo, push, secrets, Pages, repo security settings | ✅ done 2026-12-14 – [repo](https://github.com/Mc-Happy/wow-forever-profcost), [site](https://mc-happy.github.io/wow-forever-profcost/); first Pages deploy green; characters published **unlisted** (encrypted by name, secret `PROFCOST_CHARACTERS`) |
| 4 – Clean-up | Remove Python + legacy `index.html` after a week of clean Rust Pages runs | ⏳ waits for Publish |
| Enchant planner | New **Enchants** tab (React + Rust only, no legacy counterpart): armory character → enchants per slot by build weights, AH costs, enchanter prerequisites; new routes `/bnet/character/…`, `/wh/tip/…` | ✅ done 2026-12-01, not pushed |
| Transmutes | New **Transmutes** tab (React only, no new routes): profit per cast / day / batch for every transmute, buy vs own mats, elemental ring, Philosopher's Stone, shopping list + Auctionator | ✅ done 2026-12-03, not pushed |
| Transmutes, round 2 | Details row per transmute (14-day profit history chart, most profitable batch, best hours to buy/sell, suggested post price), smelting option for miners, "above/below usual" tags, bargain/spike tags on inputs; `SeriesChart` handles negative values | ✅ done 2026-12-04, not pushed |
| Sell-through | **Sell-through** tab replaces Market (React only, no new routes): search + profession / skill cap / kind / min-sales filters, ranked by profit per day (margin × units you can sell per day), detail panel with price + listed-units charts, selling facts, recipe economics + batch slider, post price, best hours, order book. Old Movers/Cheapest hours folded in (bargain/spike tags + filter, hours per item). The e2e Market parity check is dropped (no legacy counterpart) | ✅ done 2026-12-04, not pushed |
| Watchlist | New **Watchlist** tab: follow any AH item (gear included) with target / drop / under-usual / rise / restock / any-change alerts as system notifications – from an open tab (also on Pages) or by **Web Push** from `profcost serve` (VAPID, `web-push-native`). New routes `GET /push/key`, `POST /push/{subscribe,unsubscribe,test}`, `GET /wh/search`; config `watchItems`, `pushEnabled`, `pushContact`; market collector also keeps history for watched items. Workspace `rust-version` 1.88 → 1.89 (web-push-native 0.6); `deny.toml` allows BSD-2-Clause (coarsetime via jwt-simple). Browser e2e `tools/e2e/e2e_watch.mjs` | ✅ done 2026-12-08, not pushed – real push delivery and Wowhead search not verifiable in the sandbox |
| Neutral auction house | Blackwater AH (Blizzard 116 = Undermine `pvp-neutral`, verified 2026-12-11) next to Alliance: generic `houses` config (Horde one line away), per-house collectors and state (`*_state.<key>.json`), `?ah=` on house routes + `/ah/houses`, static `h/<key>/`. Page: *Auction house* picker (faction-aware), per-house cut (A 5%, N 15%), *Buy at all my houses* (merged books, per-house shopping/Auctionator), Sell-through *Better at* + *Cross-house*, item drawer comparison, watchlist per house. No `ah` = old behaviour (goldens unchanged). Browser e2e `tools/e2e/e2e_houses.mjs` | ✅ done 2026-12-11, not pushed – neutral cut 15% unverified for Forever |
| Party hub | New **Party** hub (React only, no new routes): Roster (roles, professions, enchant audit incl. wrong-stat enchants, hero member switch), Crafters (profession matrix, upgrades members can make for each other; party crafters cast without a tip in every enchant plan), Enchants (per-member budget plans, "only our enchanter" switch, merged shopping list + Auctionator), Mats & kit (role-based consumables from the party alchemist, gatherer flows, to-buy list). Party names in localStorage `profcost.party`; Pages snapshot needs them in the secret `PROFCOST_CHARACTERS` (unlisted) | ✅ done 2026-12-11, not pushed |
| Gear score | **Gear** tool in the Character hub + roster line: GearQuest Forever lists (All Rights Reserved addon) read live by the browser from the author's GitHub at a pinned commit, IndexedDB cache, never stored or published by us (leak guard + `.gitignore`); gear score 0–100, upgrades per slot with sources, AH upgrades by gain per gold. CSP `connect-src` + `raw.githubusercontent.com` | ✅ done 2026-12-12, not pushed – in-game parity to be spot-checked by the user |
| Optional | Fix outlier handling in the estimator (Tailoring case) | 💡 open |

## Next steps (in order)

### 1. Publish – done 2026-12-14
- Repo `Mc-Happy/wow-forever-profcost` (public); history authored with the GitHub noreply address.
- Secrets `UNDERMINE_API_KEY`, `BNET_CLIENT_ID`, `BNET_CLIENT_SECRET`; Pages source = Actions; default workflow permissions
  read-only; secret scanning + push protection; outside-contributor workflow approval; ruleset on `main` (no deletion,
  no force-push).
- Verified on a local subpath copy: every tab, no CSP violations, Wowhead tooltips work.
- Still to check: the live site in a browser, and that the next hourly run restores the Actions cache.
- Characters: Actions **secret** `PROFCOST_CHARACTERS` (comma-separated); published unlisted, see README "GitHub Pages – unlisted characters".

### 2. Phase 4 – clean-up (about one week after the first clean Pages runs)
- Remove `proxy.py`, `build_static.py`, `market.py`, `tracker.py`, `auction_tracker.py`, `bnet.py` and the legacy
  root `index.html`.
- Remove the `differential` CI job, `tools/golden/` (or archive it), `legacy.html` publishing in `build_static.rs`, and
  the legacy fallback in `routes.rs` / `favor_ids`.
- Add `CONTRIBUTING.md` (test commands) and update the README architecture table.

### 3. Optional – estimator outlier fix
Tailoring 1→300 shows about a 1,200 g profit:
- Almost all of it comes from one Mooncloth Shoulders listing at 450 g, which values 8 leftovers at about 1,400 g.
- Runecloth Belt also shows an implausible 1,103 sales per day.

The rewrite reproduces this on purpose (parity first). Fix it in `frontend/src/domain/` (`sellValue` /
`usualPrice` / `sellThrough`), then re-record the frontend goldens (`TZ=UTC node tools/golden/frontend.mjs`).

## Decisions (keep)

- **Hosting:** static GitHub Pages snapshot rebuilt hourly by Actions; collector state only in the Actions cache.
- **Keys:** only from environment/secrets; secret values never in logs (`SecretString`).
- **Leak guard:** `build-static` deletes the site and fails if any secret or the Blizzard bearer token appears in it.
- **Parity:** routes, file layout and state formats are identical to the Python original. Number semantics follow
  Python (int/float, `round`, CPython `sum`).
- **Merchant favor:** only real listings at real prices – no tail substitution or median fallback. Performance Bonus
  defaults to 3/3.
- **Sell-through ranking:** crafted items by profit per day after materials (default view); materials count at full
  sale price (shown when picked); products you can't make (drop/specialization/reputation recipe) are left out.
- **Shared data:** favor crate tables live in `frontend/src/domain/favor-data.json`, read by both frontend and backend.
- **Watchlist rules:** one semantics in two implementations (`domain/watch.ts`, `core/src/watch.rs`) pinned by the shared
  `frontend/src/domain/watch-cases.json`. Web Push only to the browsers' push services (allowlist), JSON bodies only.
  The static site publishes history for `watchItems` only, never for local push subscribers' lists.

## Sandbox notes
- **Toolchains:** Rust 1.100.1 via rustup (pinned in `backend/rust-toolchain.toml`); Node 24 LTS in `~/.local/node`.
- **System packages:** `gcc-14-base`, `libgcc-s1`, `libstdc++6` and `libcrypt1` were swapped from DHI builds to stock
  Debian (approved) to get a C compiler; Debian `chromium` is installed for browser tests.
- **Firewall:** the allowed hosts cover rustup, crates.io, npm, nodejs.org and GitHub downloads.
  `storage.googleapis.com` (Playwright's own browsers) is still unapproved – not needed while Debian Chromium is used.

## How to verify (any time)

```bash
# backend
cd backend && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test && cargo deny check
# frontend
cd frontend && npm run typecheck && npm run lint && npm run format:check && npm test && npm run build
# parity with the originals (needs local fixtures: python3 tools/golden/capture.py snapshot|routes|site)
python3 tools/golden/compare_rust.py          # Rust vs Python: routes + static site
python3 tools/golden/diff_collectors.py       # collector state machines, random scenarios
TZ=UTC node tools/golden/frontend.mjs         # re-record frontend goldens (old page)
# browser: React vs legacy page side by side – see tools/e2e/README.md
# watchlist in the browser (running `profcost serve`): BASE=http://127.0.0.1:8791 node tools/e2e/e2e_watch.mjs
```
