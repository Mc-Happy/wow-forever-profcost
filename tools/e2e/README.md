# Browser parity checks

Run the React app and the legacy single-file page side by side on the **same data** in Chromium and compare what
they render (text of every result table), plus interaction smoke tests (tooltips, drawers, sorting, view switches).

```bash
# 1. data: the golden static site (Python build) as "old", the Rust build-static output as "rust"
python3 tools/golden/capture.py snapshot && python3 tools/golden/capture.py site
mkdir -p /tmp/uitest && cp -r fixtures/data/golden/site /tmp/uitest/old
(cd frontend && npm run build)
cp -r fixtures/data/input /tmp/rustsite-data
UNDERMINE_API_KEY=x-offline-key BNET_CLIENT_ID=x-offline-id BNET_CLIENT_SECRET=x-offline-secret \
  backend/target/debug/profcost --root . --data-dir /tmp/rustsite-data --offline \
  --frozen-now "$(python3 -c "import json;print(json.load(open('fixtures/data/input/meta.json'))['frozenNow'])")" \
  build-static --no-collect --out /tmp/uitest/rust
(cd /tmp/uitest && python3 -m http.server 8790 --bind 127.0.0.1 &)

# 2. checks (Chromium from apt; CHROMIUM=/path overrides)
cd tools/e2e && npm install && npm run estimator && npm run tabs
```

`npm run live` compares `/` (React, ProxySource) with `/legacy.html` on a running `profcost serve --port 8791`.
Only intended differences remain: "proxy.py" is called "the backend" in the new texts.

`node e2e_watch.mjs` (with `BASE=http://127.0.0.1:<port>` of a running `profcost serve`, offline fixtures are fine) runs
the Watchlist: add a chest by ID and by name, notifications on, a target, a faked new snapshot with a lower price →
exactly one notification with the expected text, no repeat on the same snapshot, ★ in the item drawer, settings and list
survive a reload. Notifications are captured in the page (permission granted), nothing is shown on screen.

`node e2e_houses.mjs` (with `BASE=` of a running `profcost serve` that collects 2+ auction houses, live data) checks the
auction houses: the picker and its cuts, switching to Blackwater (`?ah=neutral` requests, hash, 15% cut text), the
Sell-through *Better at* column and *Cross-house* view, the item drawer's house table, ★ following an item at the
picked house, *Buy at all my houses* in the Estimator (per-house shopping lines) and Horde → Blackwater only.
