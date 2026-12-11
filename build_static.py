#!/usr/bin/env python3
"""Build a static snapshot of the site for GitHub Pages.

Runs ONE round of the collectors that proxy.py normally runs in the background (Blizzard auction feed, Undermine
market collector, Wowhead prefetch), saves their state, then writes `site/` with one JSON file per proxy route the
page needs. index.html switches to static mode when it finds <meta name="static-build">.

    UNDERMINE_API_KEY=... BNET_CLIENT_ID=... BNET_CLIENT_SECRET=... python3 build_static.py [--out site]

Environment:
    BUILD_FETCH_BUDGET_S  seconds this run may spend on market backfill + Wowhead prefetch (default 1200)
"""
import argparse
import base64
import hashlib
import json
import os
import re
import shutil
import sys
import time

import proxy as P

OUT_DEFAULT = os.path.join(P.ROOT, "site")
PROFESSIONS = (171, 164, 333, 202, 165, 197, 185, 129)   # same list as PROFESSIONS in index.html
WH_HEADERS = {"Accept": "application/json", "X-Requested-With": "XMLHttpRequest"}
FOREVER = 10 ** 9   # ttl for "anything cached is good enough" when writing the site
CACHE_MAX_AGE = 10 * 86400   # cache entries older than this are pruned (keeps the Actions cache small)


def log(msg):
    sys.stderr.write(f"{time.strftime('%H:%M:%S')} build: {msg}\n")


def wh_url(ep, **q):
    qs = "&".join(f"{k}={v}" for k, v in sorted(q.items()))   # same key order as the proxy's cache keys
    return f"{P.WH_BASE}/profession-leveling-guides/{ep}?{qs}"


# ---------------------------------------------------------------- collect
def collect(deadline):
    if P.BNET:
        P.bnet_tick()
    else:
        log("Blizzard API not configured - order books and sales stats will be missing")
    P.market_tick(prefetch=False)
    while time.time() < deadline:   # the server spreads the backfill over many minutes; here it runs in one go
        if not P.market_backfill():
            break
    log(f"market: {P.market_info['pending']} items still waiting for history backfill")


def load_wowhead():
    """Catalogs + guides of every profession (cached 24 h). Returns {(ep, skill[, guide]): body bytes}."""
    out = {}
    for p in PROFESSIONS:
        for ep in ("catalog", "guides", "community"):
            url = wh_url(ep, skill=p)
            st, _ = P.get_cached_json(url, WH_HEADERS, P.TTL_WOWHEAD)
            hit = P.cache_get(url, FOREVER)
            if hit:
                out[(ep, p)] = hit[0]
            else:
                log(f"wowhead {ep} {p}: HTTP {st}")
        for ep in ("guides", "community"):
            if (ep, p) not in out:
                continue
            for g in json.loads(out[(ep, p)]).get("guides", []):
                if g.get("steps") or (ep, p, g["id"]) in out:
                    continue
                url = wh_url("guides", skill=p, guide=g["id"])   # the page always asks /wh/guides for steps
                st, _ = P.get_cached_json(url, WH_HEADERS, P.TTL_WOWHEAD)
                hit = P.cache_get(url, FOREVER)
                if hit:
                    out[("guides", p, g["id"])] = hit[0]
                time.sleep(0.3)
    return out


def favor_ids():
    """Crate and fill item ids of the Merchant favor tab (constants in index.html)."""
    with open(os.path.join(P.ROOT, "index.html"), encoding="utf-8") as f:
        html = f.read()
    m = re.search(r"const FAVOR_ITEMS = \{(.*?)const FAVOR_TIERS", html, re.S)
    return {int(x) for x in re.findall(r"\b(\d{3,6})\b", m.group(1)) if int(x) >= 500} if m else set()


def item_and_spell_ids(wh):
    items, spells = set(), set()
    for key, body in wh.items():
        if key[0] != "catalog":
            continue
        c = json.loads(body).get("catalog", {})
        items.update(int(i) for i in c.get("items", {}))
        for t in (c.get("tools") or {}).values():
            items.update(t.get("items", []))
        for r in c.get("recipes", []):
            spells.add(r["id"])
            if r.get("creates"):
                items.add(r["creates"][0])
            if r.get("recipeItem"):
                items.add(r["recipeItem"])
            items.update(rid for rid, _ in r.get("reagents", []))
    items |= favor_ids()
    items |= {int(i) for i in P.MARKET.collected}
    return sorted(items), sorted(spells)


def prefetch(kind, ids, deadline):
    """Wowhead item infos / spell cast times that are missing or older than their TTL, until the deadline."""
    key, ttl, get = {"item": ("item2:{}", P.TTL_ITEM, P.get_item_info),
                     "spell": ("spell:{}", P.TTL_SPELL, P.get_spell_info)}[kind]
    todo = [i for i in ids if not P.cache_get(key.format(i), ttl)]
    done = 0
    for i in todo:
        if time.time() > deadline:
            break
        try:
            get(i)
            done += 1
        except Exception as e:  # noqa: BLE001 - one bad item must not stop the build
            log(f"{kind} {i}: {e}")
        time.sleep(0.3)
    log(f"wowhead {kind}s: fetched {done}, {len(todo) - done} left for later runs")


# ---------------------------------------------------------------- routes without a socket
class Capture(P.Handler):
    """Runs the proxy's own request handler and keeps the response instead of writing it to a socket."""

    def __init__(self, path):  # noqa: D107 - deliberately skips BaseHTTPRequestHandler.__init__
        self.path, self.headers, self.out = path, {}, None

    def send(self, status, body, ctype=None, extra=None):
        self.out = (status, body.encode() if isinstance(body, str) else body)


def route(path):
    h = Capture(path)
    h.do_GET()
    return h.out


# ---------------------------------------------------------------- write site
class Site:
    def __init__(self, root):
        self.root, self.files, self.bytes = root, 0, 0

    def write(self, rel, body):
        if not isinstance(body, (bytes, bytearray)):
            body = json.dumps(body, separators=(",", ":")).encode()
        path = os.path.join(self.root, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(body)
        self.files += 1
        self.bytes += len(body)


def csp_meta(html):
    """Content-Security-Policy for the published page: only our two inline scripts (by hash), Wowhead's tooltip
    script and its assets; no plugins, no foreign forms, no <base> tricks. Data files are same-origin."""
    hashes = " ".join("'sha256-%s'" % base64.b64encode(hashlib.sha256(m.encode()).digest()).decode()
                      for m in re.findall(r"<script(?:\s+type=\"module\")?>(.*?)</script>", html, re.S))
    policy = "; ".join([
        "default-src 'self'",
        f"script-src 'self' {hashes} https://wow.zamimg.com https://nether.wowhead.com",
        "style-src 'self' 'unsafe-inline' https://wow.zamimg.com",
        "img-src 'self' data: https://wow.zamimg.com https://*.wowhead.com",
        "font-src 'self' https://wow.zamimg.com",
        "connect-src 'self' https://nether.wowhead.com https://*.wowhead.com",
        "object-src 'none'", "base-uri 'none'", "form-action 'none'",
    ])
    return f'<meta http-equiv="Content-Security-Policy" content="{policy}">'


def strip_status(d):
    """Status payloads: drop anything that is not plain public state (defence in depth - none of these hold secrets)."""
    return {k: v for k, v in d.items() if not re.search(r"secret|key|token(?!ValidUntil)|auth", k, re.I)}


def build_site(out, wh, items, spells, built_at):
    tmp = out + ".tmp"
    shutil.rmtree(tmp, ignore_errors=True)
    s = Site(tmp)
    # "now": items with listings (an item missing from it has an empty book when "nowTs" is set);
    # "series": items with collected price history (market/series/<id>.json, also serves /ah/items/<id>/hourly.json)
    manifest = {"builtAt": built_at, "nowTs": None, "now": [], "series": [], "item": [], "spell": [], "guide": []}

    # page
    with open(os.path.join(P.ROOT, "index.html"), encoding="utf-8") as f:
        html = f.read()
    head = f'<meta charset="UTF-8">\n<meta name="static-build" content="{built_at}">\n{csp_meta(html)}'
    html = html.replace('<meta charset="UTF-8">', head, 1)
    s.write("index.html", html.encode())
    s.write(".nojekyll", b"")

    # wowhead
    for key, body in wh.items():
        if len(key) == 2:
            s.write(f"wh/{key[0]}/{key[1]}.json", body)
        else:
            s.write(f"wh/guides/{key[1]}/{key[2]}.json", body)
            manifest["guide"].append(f"{key[1]}/{key[2]}")
    for i in items:
        hit = P.cache_get(f"item2:{i}", FOREVER)
        if hit:
            s.write(f"wh/item/{i}.json", hit[0])
            manifest["item"].append(i)
    for i in spells:
        hit = P.cache_get(f"spell:{i}", FOREVER)
        if hit:
            s.write(f"wh/spell/{i}.json", hit[0])
            manifest["spell"].append(i)

    # auction house
    st, body = route("/ah/items.json")
    if st != 200:
        raise SystemExit(f"realm summary (items.json): HTTP {st} - not deploying a site without prices")
    s.write("ah/items.json", body)
    live = P.bnet_healthy()
    if not live:
        log("no fresh Blizzard snapshot - order books (now.json) not published this run")
    else:
        manifest["nowTs"] = P.AUCTIONS.book(0)["result"]["lastUpdated"]
        # every item listed in the full AH snapshot, so "not in the manifest" really means "no listings"
        with P.AUCTIONS.lock:
            listed = sorted(i for i, lv in P.AUCTIONS.books.items() if lv)
        for i in listed:
            s.write(f"ah/now/{i}.json", P.AUCTIONS.book(i))
            manifest["now"].append(i)
    for i in items:
        ser = P.MARKET.compact(i)
        if ser:
            s.write(f"market/series/{i}.json", ser)
            manifest["series"].append(i)

    # tracker / market
    use_bnet = P.AUCTIONS is not None and P.AUCTIONS.observed_hours() > 0
    stats = {}
    for i in items:
        v = (P.AUCTIONS.stats(i) if use_bnet else None) or P.TRACKER.stats(i)
        if v:
            stats[i] = v
    s.write("tracker/stats.json", stats)
    s.write("market/ids.json", route("/market/ids")[1])
    for name in ("ah", "tracker", "market", "bnet"):
        st, body = route(f"/{name}/status")
        s.write(f"status/{name}.json", strip_status(json.loads(body)) if st == 200 else {"enabled": False})
    s.write("manifest.json", manifest)

    shutil.rmtree(out, ignore_errors=True)
    os.replace(tmp, out)
    log(f"site: {s.files} files, {s.bytes / 1e6:.1f} MB -> {out}")


# ---------------------------------------------------------------- leak guard
def secrets():
    vals = [P.CFG.get(k) for k in P.ENV_SECRETS]
    if P.BNET and P.BNET._token:
        vals.append(P.BNET._token)
    return [v for v in vals if v and len(v) >= 8 and not v.startswith(("PASTE_", "YOUR_"))]


def leak_guard(out):
    needles = [v.encode() for v in secrets()]
    bad = []
    for d, _, files in os.walk(out):
        for fn in files:
            p = os.path.join(d, fn)
            with open(p, "rb") as f:
                data = f.read()
            if any(n in data for n in needles):
                bad.append(os.path.relpath(p, out))
    if bad:
        shutil.rmtree(out, ignore_errors=True)
        raise SystemExit(f"LEAK GUARD: a secret value was found in {len(bad)} file(s) (e.g. {bad[0]}) - site deleted, not deploying")
    log(f"leak guard: {len(needles)} secret values checked, none found")


def prune_cache():
    now, n = time.time(), 0
    for fn in os.listdir(P.CACHE_DIR):
        p = os.path.join(P.CACHE_DIR, fn)
        try:
            if now - os.path.getmtime(p) > CACHE_MAX_AGE:
                os.remove(p)
                n += 1
        except OSError:
            pass
    if n:
        log(f"cache: pruned {n} old files")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", default=OUT_DEFAULT)
    ap.add_argument("--no-collect", action="store_true", help="only write the site from the current state and cache")
    args = ap.parse_args()
    start = time.time()
    deadline = start + float(os.environ.get("BUILD_FETCH_BUDGET_S", 1200))
    if not args.no_collect:
        collect(deadline)
    wh = load_wowhead()
    items, spells = item_and_spell_ids(wh)
    log(f"{len(items)} items, {len(spells)} recipes referenced")
    if not args.no_collect:
        prefetch("item", items, deadline)
        prefetch("spell", spells, deadline)
        P.MARKET.save()
        P.TRACKER.save()
        if P.AUCTIONS:
            P.AUCTIONS.save()
        prune_cache()
    built_at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time()))
    build_site(args.out, wh, items, spells, built_at)
    leak_guard(args.out)
    log(f"done in {time.time() - start:.0f} s")


if __name__ == "__main__":
    main()
