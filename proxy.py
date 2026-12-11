#!/usr/bin/env python3
"""Tiny zero-dependency proxy + static server for the WoW Forever profession cost estimator.

Routes:
  GET /                              -> index.html
  GET /wh/catalog?skill=ID           -> Wowhead planner catalog JSON
  GET /wh/guides?skill=ID[&guide=G]  -> Wowhead guides JSON
  GET /wh/community?skill=ID[...]    -> Wowhead community guides JSON
  GET /wh/item/ID                    -> {"id","name","sell","bop","quality","reqLevel","icon","subclass","subclassName","use"}
                                        parsed from Wowhead item XML
  GET /wh/spell/ID                   -> {"id","castSec","instant","found"} recipe cast time (Wowhead tooltip, WoW Forever data)
  GET /ah/items.json                 -> Undermine realm item summary (all items)
  GET /ah/items/ID/now.json          -> Undermine realm order book for one item
  GET /ah/items/ID/hourly.json       -> Undermine realm ~14-day hourly price/quantity history (cached 6 h)
  GET /ah/status                     -> last seen rate-limit info
  GET /tracker/register|stats|status -> listing tracker (sold vs expired per listing)
  GET /market/status                 -> market collector (history of all crafted items that trade on the AH)

Add ?refresh=1 to bypass the cache. Responses carry X-Cache (HIT/MISS), X-Fetched-At and,
for AH calls, X-RateLimit-Remaining / X-RateLimit-Cost.
"""
import gzip
import hashlib
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import importlib.util
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.abspath(os.environ.get("PROFCOST_DATA_DIR") or ROOT)   # collector state + cache/ (and config.json)
CACHE_DIR = os.path.join(DATA_DIR, "cache")
CONFIG_PATH = os.path.join(DATA_DIR, "config.json")

WH_BASE = "https://www.wowhead.com/forever"
AH_BASE = "https://api.undermine.exchange/v1"
UA = "Mozilla/5.0"  # full browser UA strings get blocked by Wowhead CloudFront from non-browser TLS clients

TTL_WOWHEAD = 24 * 3600
TTL_ITEM = 7 * 24 * 3600
TTL_AH = 30 * 60
TTL_HISTORY = 6 * 3600  # hourly sales history barely changes hour to hour
TTL_SPELL = 30 * 24 * 3600  # recipe cast times don't change
TOOLTIP_BASE = "https://nether.wowhead.com/tooltip/spell"

WH_ENDPOINTS = {"catalog", "guides", "community"}

rate_lock = threading.Lock()
rate_info = {"remaining": None, "limit": None, "reset": None, "updatedAt": None}


# Secrets can come from the environment instead of config.json (GitHub Actions: repository secrets).
ENV_SECRETS = {"apiKey": "UNDERMINE_API_KEY", "bnetClientId": "BNET_CLIENT_ID", "bnetClientSecret": "BNET_CLIENT_SECRET"}


def load_config():
    cfg = {}
    if os.path.exists(CONFIG_PATH):
        with open(CONFIG_PATH, encoding="utf-8") as f:
            cfg = json.load(f)
    elif not os.environ.get(ENV_SECRETS["apiKey"]):
        sys.exit("config.json not found - copy config.example.json to config.json and fill in your API key "
                 "(or set UNDERMINE_API_KEY).")
    for key, env in ENV_SECRETS.items():
        if os.environ.get(env):
            cfg[key] = os.environ[env]
    if os.environ.get("BNET_CLIENT_ID") and os.environ.get("BNET_CLIENT_SECRET"):
        cfg["bnetEnabled"] = True
    cfg.setdefault("region", "euf")
    cfg.setdefault("realm", "pvp-alliance")
    cfg.setdefault("port", 8000)
    cfg.setdefault("host", "0.0.0.0")
    cfg.setdefault("trackerEnabled", True)
    cfg.setdefault("trackerMaxItems", 100)     # items followed by the listing tracker (1 API point each per hour)
    cfg.setdefault("trackerReservePoints", 50)   # background jobs pause when fewer API points are left
    cfg.setdefault("marketEnabled", True)          # collect history for every crafted item that trades on the AH
    cfg.setdefault("marketBackfillPerHour", 1500)  # API points/h the 14-day history backfill may use (3 per item)
    cfg.setdefault("marketTrackMinSoldPerDay", 0.5)  # crafted items selling at least this much get the listing tracker
    cfg.setdefault("marketTrackMax", 1000)         # ... at most this many (1 API point each per hour)
    cfg.setdefault("bnetEnabled", False)           # Blizzard API: exact per-auction tracking + live order books
    cfg.setdefault("bnetRegion", "eu")
    cfg.setdefault("bnetNamespace", f"dynamic-forever-{cfg['bnetRegion']}")
    cfg.setdefault("bnetRuleset", 1)               # 1 = PvP
    cfg.setdefault("bnetAuctionHouse", 110)        # 110 = the Alliance AH Undermine calls pvp-alliance
    if not cfg.get("apiKey"):
        sys.exit("config.json: apiKey is empty (or set UNDERMINE_API_KEY).")
    return cfg


CFG = load_config()
os.makedirs(CACHE_DIR, exist_ok=True)

_spec = importlib.util.spec_from_file_location("tracker", os.path.join(ROOT, "tracker.py"))
tracker_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(tracker_mod)
TRACKER = tracker_mod.ListingTracker(os.path.join(DATA_DIR, "tracker_state.json"))
tracker_info = {"lastPoll": None, "nextPoll": None, "lastPolled": 0, "lastNew": 0, "lastSkipped": None,
                "retryIds": [], "newSnapshot": False}

_mspec = importlib.util.spec_from_file_location("market", os.path.join(ROOT, "market.py"))
market_mod = importlib.util.module_from_spec(_mspec)
_mspec.loader.exec_module(market_mod)
MARKET = market_mod.MarketCollector(os.path.join(DATA_DIR, "market_state.json"))
market_info = {"spent": [], "lastSummaryCheck": 0, "lastCrafted": 0, "lastSellers": 0, "sellers": 0, "error": None,
               "pending": None}
PROFESSIONS = (164, 165, 171, 197, 202, 333)


def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(ROOT, f"{name}.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


bnet_mod, auction_mod = _load("bnet"), _load("auction_tracker")
BNET = None
if CFG["bnetEnabled"] and CFG.get("bnetClientId") and CFG.get("bnetClientSecret"):
    BNET = bnet_mod.BnetClient(CFG["bnetClientId"], CFG["bnetClientSecret"], CFG["bnetRegion"], CFG["bnetNamespace"],
                               CFG["bnetRuleset"], CFG["bnetAuctionHouse"])
AUCTIONS = auction_mod.AuctionTracker(os.path.join(DATA_DIR, "bnet_state.json")) if BNET else None
bnet_info = {"error": None, "lastCheck": None, "nextCheck": 0, "lastSnapshotAt": None, "snapshots": 0}
BNET_FRESH_S = 2.5 * 3600


def bnet_healthy():
    """Blizzard feed delivered a snapshot recently: it serves order books and sales stats, Undermine polling pauses."""
    return bool(AUCTIONS and AUCTIONS.prev_ts and time.time() - AUCTIONS.prev_ts < BNET_FRESH_S)


# ---------------------------------------------------------------- cache helpers
def cache_paths(key):
    h = hashlib.sha1(key.encode()).hexdigest()
    return os.path.join(CACHE_DIR, h + ".body"), os.path.join(CACHE_DIR, h + ".meta")


def cache_get(key, ttl):
    body_p, meta_p = cache_paths(key)
    try:
        with open(meta_p, encoding="utf-8") as f:
            meta = json.load(f)
        if time.time() - meta["ts"] > ttl:
            return None
        with open(body_p, "rb") as f:
            return f.read(), meta
    except (OSError, ValueError, KeyError):
        return None


def cache_put(key, body, meta):
    body_p, meta_p = cache_paths(key)
    meta = dict(meta, ts=time.time(), key=key)
    tmp = body_p + ".tmp"
    with open(tmp, "wb") as f:
        f.write(body)
    os.replace(tmp, body_p)
    with open(meta_p, "w", encoding="utf-8") as f:
        json.dump(meta, f)


# ---------------------------------------------------------------- upstream fetch
def fetch(url, headers):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip", **headers})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            status, hdrs, raw = resp.status, resp.headers, resp.read()
    except urllib.error.HTTPError as e:
        status, hdrs, raw = e.code, e.headers, e.read()
    if hdrs.get("Content-Encoding", "").lower() == "gzip":
        raw = gzip.decompress(raw)
    return status, hdrs, raw


def note_rate(hdrs):
    if hdrs.get("ratelimit-remaining") is None:
        return
    with rate_lock:
        rate_info.update(
            remaining=int(hdrs.get("ratelimit-remaining")),
            limit=int(hdrs.get("ratelimit-limit") or 0) or None,
            reset=hdrs.get("ratelimit-reset"),
            updatedAt=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            seenAt=time.time(),
        )


def parse_item_xml(item_id, xml):
    text = xml.decode("utf-8", "replace")
    name = re.search(r"<name><!\[CDATA\[(.*?)\]\]></name>", text)
    quality = re.search(r'<quality id="(\d+)"', text)
    sell = 0
    m = re.search(r'whtt-sellprice">Sell Price:(.*?)</div>', text, re.S)
    if m:
        for unit, amount in re.findall(r'class="money(gold|silver|copper)">(\d+)<', m.group(1)):
            sell += int(amount) * {"gold": 10000, "silver": 100, "copper": 1}[unit]
    # the item's own JSON block (recipe tooltips embed other items' data in the tooltip HTML)
    js = re.search(r"<json><!\[CDATA\[(.*?)\]\]></json>", text, re.S)
    req = re.search(r'"reqlevel":(\d+)', js.group(1)) if js else None
    if not req:
        req = re.search(r"Requires Level (?:<!--rlvl-->)?(\d+)", text)
    icon = re.search(r"<icon[^>]*>([^<]+)</icon>", text)
    sub = re.search(r'<subclass id="(-?\d+)"><!\[CDATA\[(.*?)\]\]>', text)
    use = None
    m = re.search(r'class="q2">Use: (.*?)</span>', text, re.S)
    if m:
        use = re.sub(r"<br\s*/?>", " ", m.group(1))
        use = re.sub(r"<[^>]+>", "", use)
        use = re.sub(r"\s+", " ", use).strip()
    return {
        "id": item_id,
        "name": name.group(1) if name else None,
        "reqLevel": int(req.group(1)) if req else None,
        "icon": icon.group(1).strip() if icon else None,
        "subclass": int(sub.group(1)) if sub else None,
        "subclassName": sub.group(2) if sub else None,
        "use": use,
        "quality": int(quality.group(1)) if quality else None,
        "sell": sell,
        # recipe tooltips embed the crafted item's tooltip after the first table; only inspect the item itself
        "bop": "Binds when picked up" in text.split("</table>", 1)[0],
        "found": bool(name),
    }


def realm_url():
    return f"{AH_BASE}/realm/{CFG['region']}/{CFG['realm']}"


def ah_headers():
    return {"Authorization": f"ApiKey {CFG['apiKey']}", "Accept": "application/json"}


def points_left():
    """Last known remaining API points; None if unknown or stale. The figure only refreshes with an API call, so a
    reading older than 10 minutes is ignored - otherwise a pause below the reserve would never end."""
    with rate_lock:
        if rate_info["remaining"] is None or time.time() - rate_info.get("seenAt", 0) > 600:
            return None
        return rate_info["remaining"]


def get_cached_json(url, headers, ttl, ah=False):
    """Fetch through the disk cache (shared with the page). Returns (status, parsed JSON or None)."""
    hit = cache_get(url, ttl)
    if hit:
        return 200, json.loads(hit[0])
    status, hdrs, body = fetch(url, headers)
    if ah:
        note_rate(hdrs)
    if status != 200:
        return status, None
    cache_put(url, body, {"status": status})
    return status, json.loads(body)


def get_item_info(item_id, refresh=False):
    key = f"item2:{item_id}"   # v2: + reqLevel, icon, subclass, use
    hit = None if refresh else cache_get(key, TTL_ITEM)
    if hit:
        return 200, hit[0], True
    status, _, body = fetch(f"{WH_BASE}/item={item_id}&xml", {"Accept": "application/xml"})
    if status != 200:
        return status, None, False
    data = json.dumps(parse_item_xml(item_id, body)).encode()
    cache_put(key, data, {"status": 200})
    return 200, data, False


def get_spell_info(spell_id, refresh=False):
    """Cast time of a recipe spell from Wowhead's tooltip service (dataEnv 16 = WoW Forever). Cached 30 days."""
    key = f"spell:{spell_id}"
    hit = None if refresh else cache_get(key, TTL_SPELL)
    if hit:
        return 200, hit[0], True
    status, _, body = fetch(f"{TOOLTIP_BASE}/{spell_id}?dataEnv=16&locale=0", {"Accept": "application/json"})
    if status != 200:
        return status, None, False
    try:
        tip = json.loads(body).get("tooltip", "")
    except ValueError:
        tip = ""
    m = re.search(r"([\d.]+) sec cast", tip)
    instant = bool(re.search(r">Instant<|<br />Instant", tip))
    info = {"id": spell_id, "castSec": float(m.group(1)) if m else (0.0 if instant else None), "instant": instant, "found": bool(m or instant)}
    data = json.dumps(info).encode()
    cache_put(key, data, {"status": 200})
    return 200, data, False


# ---------------------------------------------------------------- HTTP handler
class Handler(BaseHTTPRequestHandler):
    server_version = "ProfCostProxy/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    def send(self, status, body, ctype="application/json; charset=utf-8", extra=None):
        if isinstance(body, str):
            body = body.encode()
        gz = "gzip" in self.headers.get("Accept-Encoding", "") and len(body) > 1024
        if gz:
            body = gzip.compress(body, 5)
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if gz:
            self.send_header("Content-Encoding", "gzip")
        for k, v in (extra or {}).items():
            if v is not None:
                self.send_header(k, str(v))
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, status, obj, extra=None):
        self.send(status, json.dumps(obj), extra=extra)

    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)
        refresh = query.pop("refresh", ["0"])[0] == "1"
        try:
            if path in ("/", "/index.html"):
                with open(os.path.join(ROOT, "index.html"), "rb") as f:
                    return self.send(200, f.read(), "text/html; charset=utf-8")
            if path == "/ah/status":
                with rate_lock:
                    return self.send_json(200, {k: v for k, v in rate_info.items() if k != "seenAt"})
            m = re.fullmatch(r"/wh/(\w+)", path)
            if m and m.group(1) in WH_ENDPOINTS:
                qs = urllib.parse.urlencode({k: v[0] for k, v in sorted(query.items())})
                url = f"{WH_BASE}/profession-leveling-guides/{m.group(1)}" + (f"?{qs}" if qs else "")
                return self.proxy(url, {"Accept": "application/json", "X-Requested-With": "XMLHttpRequest"},
                                  TTL_WOWHEAD, refresh)
            m = re.fullmatch(r"/wh/item/(\d+)", path)
            if m:
                return self.item(int(m.group(1)), refresh)
            m = re.fullmatch(r"/wh/spell/(\d+)", path)
            if m:
                status, data, hit = get_spell_info(int(m.group(1)), refresh)
                if status != 200:
                    return self.send_json(status, {"error": f"upstream HTTP {status}", "id": int(m.group(1))})
                return self.send(200, data, extra={"X-Cache": "HIT" if hit else "MISS"})
            if path == "/tracker/register":
                ids = [int(x) for x in query.get("ids", [""])[0].split(",") if x.strip().isdigit()]
                TRACKER.register(ids)
                new = [i for i in ids if TRACKER.stats(i) is None]
                if new:
                    tracker_info["newPending"] = True   # poll just these soon (never a full round)
                    tracker_info["nextPoll"] = min(tracker_info["nextPoll"] or time.time(), time.time() + 5)
                return self.send_json(200, {"tracked": len(TRACKER.tracked_ids(CFG["trackerMaxItems"], market_max=CFG["marketTrackMax"])), "new": len(new),
                                            "enabled": CFG["trackerEnabled"]})
            if path == "/tracker/stats":
                ids = [x for x in query.get("ids", [""])[0].split(",") if x.strip().isdigit()]
                use_bnet = AUCTIONS is not None and AUCTIONS.observed_hours() > 0
                return self.send_json(200, {i: (AUCTIONS.stats(i) if use_bnet else None) or TRACKER.stats(i) for i in ids})
            if path == "/bnet/status":
                if not BNET:
                    return self.send_json(200, {"enabled": False})
                return self.send_json(200, {"enabled": True, "healthy": bnet_healthy(), **BNET.status(), **AUCTIONS.status(),
                                            **{k: v for k, v in bnet_info.items()}})
            if path == "/tracker/status":
                ids = TRACKER.tracked_ids(CFG["trackerMaxItems"], market_max=CFG["marketTrackMax"])
                hours = [s["observedHours"] for s in (TRACKER.stats(i) for i in ids) if s]
                info = {k: v for k, v in tracker_info.items() if k not in ("retryIds", "newSnapshot", "newPending")}
                if bnet_healthy():
                    info["lastSkipped"] = "paused - the Blizzard feed tracks every auction exactly"
                return self.send_json(200, {**info, "enabled": CFG["trackerEnabled"], "tracked": len(ids),
                                            "source": "blizzard" if bnet_healthy() else "undermine",
                                            "maxItems": CFG["trackerMaxItems"], "market": len(TRACKER.market),
                                            "medianObservedHours": sorted(hours)[len(hours) // 2] if hours else 0})
            if path == "/market/ids":
                return self.send_json(200, MARKET.ids())
            if path == "/market/series":
                ids = [x for x in query.get("ids", [""])[0].split(",") if x.strip().isdigit()][:2000]
                return self.send_json(200, {i: MARKET.compact(i) for i in ids})
            if path == "/market/status":
                now = time.time()
                spent = sum(c for t, c in market_info["spent"] if now - t < 3600)
                return self.send_json(200, {**MARKET.status(), "enabled": CFG["marketEnabled"], "pending": market_info["pending"],
                                            "trackedSellers": market_info["sellers"], "backfillPointsLastHour": spent,
                                            "backfillPerHour": CFG["marketBackfillPerHour"], "error": market_info["error"]})
            realm = f"{AH_BASE}/realm/{CFG['region']}/{CFG['realm']}"
            if path == "/ah/items.json":
                return self.proxy(f"{realm}/items.json", self.ah_headers(), TTL_AH, refresh, ah=True)
            m = re.fullmatch(r"/ah/items/(\d+)/now\.json", path)
            if m and bnet_healthy():
                book = AUCTIONS.book(m.group(1))       # live Blizzard snapshot: exact, 0 Undermine points
                if book:
                    return self.send_json(200, book, extra={"X-Cache": "BLIZZARD"})
            if m:
                return self.proxy(f"{realm}/items/{m.group(1)}/now.json", self.ah_headers(), TTL_AH, refresh, ah=True)
            m = re.fullmatch(r"/ah/items/(\d+)/hourly\.json", path)
            if m and not refresh:
                ser = MARKET.series(m.group(1))
                if ser and ser["result"]["fresh"]:   # kept up to date by the market collector: 0 API points
                    return self.send_json(200, ser, extra={"X-Cache": "MARKET"})
                if query.get("local", ["0"])[0] == "1":  # caller only wants what the collector already has
                    return self.send_json(404, {"error": "not collected yet"})
            if m:
                return self.proxy(f"{realm}/items/{m.group(1)}/hourly.json", self.ah_headers(), TTL_HISTORY, refresh, ah=True)
            self.send_json(404, {"error": "not found"})
        except Exception as e:  # noqa: BLE001 - surface any upstream/parse error to the page
            self.send_json(502, {"error": f"{type(e).__name__}: {e}"})

    @staticmethod
    def ah_headers():
        return ah_headers()

    def proxy(self, url, headers, ttl, refresh, ah=False):
        hit = None if refresh else cache_get(url, ttl)
        if hit:
            body, meta = hit
            return self.send(200, body, extra={
                "X-Cache": "HIT",
                "X-Fetched-At": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(meta["ts"])),
                "X-RateLimit-Remaining": rate_info["remaining"] if ah else None,
            })
        status, hdrs, body = fetch(url, headers)
        if ah:
            note_rate(hdrs)
        extra = {
            "X-Cache": "MISS",
            "X-Fetched-At": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "X-RateLimit-Remaining": hdrs.get("ratelimit-remaining"),
            "X-RateLimit-Cost": hdrs.get("ratelimit-cost"),
            "Retry-After": hdrs.get("retry-after"),
        }
        if status == 200:
            cache_put(url, body, {"status": status})
            return self.send(200, body, extra=extra)
        ctype = hdrs.get("Content-Type", "application/json")
        if "json" not in ctype:
            body = json.dumps({"error": f"upstream HTTP {status}", "detail": body.decode("utf-8", "replace")[:500]}).encode()
        self.send(status, body, extra=extra)

    def item(self, item_id, refresh):
        status, data, hit = get_item_info(item_id, refresh)
        if status != 200:
            return self.send_json(status, {"error": f"upstream HTTP {status}", "id": item_id})
        self.send(200, data, extra={"X-Cache": "HIT" if hit else "MISS"})


# ---------------------------------------------------------------- listing tracker poller
def _iso(ts):
    return datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()


def _poll_one(item_id):
    """Fetch one order book and feed the tracker. Returns 'ok' | 'same' | 'skip' | 'stop'."""
    url = f"{realm_url()}/items/{item_id}/now.json"
    try:
        status, hdrs, body = fetch(url, ah_headers())
    except Exception as e:  # noqa: BLE001 - network hiccup: try again next round
        sys.stderr.write(f"tracker: {item_id}: {e}\n")
        return "skip"
    note_rate(hdrs)
    if status == 429:
        return "stop"
    if status != 200:
        return "skip"
    cache_put(url, body, {"status": status})  # the page can reuse this order book
    res = json.loads(body).get("result", {})
    if res.get("quantity", 0) > 0 and res.get("lastSeen"):
        ts, levels = _iso(res["lastSeen"]), {a["price"]: a.get("quantity", 1) for a in res.get("auctions", [])}
    else:
        ts, levels = _iso(res.get("lastUpdated") or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())), {}
    return "same" if TRACKER.observe(item_id, ts, levels) == "same-snapshot" else "ok"


def tracker_poll(ids):
    """Poll order books (4 in parallel). Returns (polled, unchanged ids + ids skipped because the round stopped)."""
    polled, same, stop = 0, [], threading.Event()
    skipped = []
    tracker_info["lastSkipped"] = None

    def work(item_id):
        if stop.is_set():
            return
        left = points_left()
        if left is not None and left < CFG["trackerReservePoints"]:
            tracker_info["lastSkipped"] = f"API points low ({left}) - paused"
            stop.set()
            return
        r = _poll_one(item_id)
        if r == "stop":
            tracker_info["lastSkipped"] = "rate limited - paused"
            stop.set()
        return item_id, r

    with ThreadPoolExecutor(4) as ex:
        for item_id, res in zip(ids, ex.map(work, ids)):
            if not res:
                skipped.append(item_id)   # stopped (points low / rate limited): retry when the budget is back
                continue
            item_id, r = res
            if r in ("ok", "same"):
                polled += 1
            if r == "same":
                same.append(item_id)
    TRACKER.save()
    if skipped:
        sys.stderr.write(f"{time.strftime('%H:%M:%S')} tracker: {len(skipped)} items skipped (API points low) - retrying in 10 min\n")
    return polled, same + skipped


def tracker_loop():
    while True:
        if bnet_healthy():
            time.sleep(60)        # Blizzard feed tracks every auction exactly - no Undermine now.json polling needed
            continue
        try:
            now = time.time()
            nxt = tracker_info["nextPoll"]
            all_ids = TRACKER.tracked_ids(CFG["trackerMaxItems"], market_max=CFG["marketTrackMax"])
            new_ids = [i for i in all_ids if TRACKER.stats(i) is None]
            last = tracker_info["lastPoll"]
            # a fresh AH snapshot (seen by the market collector) starts the hourly round right away
            snap_trigger = tracker_info["newSnapshot"] and (last is None or now - last > 40 * 60)
            if nxt is None:
                # with the market collector the next fresh AH snapshot starts the round (no wasted re-poll on restart)
                tracker_info["nextPoll"] = now + (3600 if CFG["marketEnabled"] else 10)
            elif tracker_info.get("newPending") and not snap_trigger and now >= nxt and (last is None or now - last < 3000):
                tracker_info["newPending"] = False
                if new_ids:
                    polled, same = tracker_poll(new_ids)
                    tracker_info["lastNew"] = polled
                    sys.stderr.write(f"{time.strftime('%H:%M:%S')} tracker: polled {polled} items ({len(same)} unchanged, new)\n")
                tracker_info["nextPoll"] = (last + 3600) if last else now + 3600
            elif not snap_trigger and now >= nxt and last and now - last < 3000 and not (tracker_info["retryIds"] or new_ids):
                tracker_info["nextPoll"] = last + 3600   # woken early with nothing to do: never start a full round early
            elif snap_trigger or now >= nxt:
                tracker_info["newSnapshot"] = False
                if not snap_trigger and last and now - last < 3000 and (tracker_info["retryIds"] or new_ids):
                    # between hourly rounds: items Undermine hadn't published yet + items registered since
                    ids = list(dict.fromkeys(tracker_info["retryIds"] + new_ids))
                    kind = "retry" if tracker_info["retryIds"] else "new"
                else:
                    ids, kind = all_ids, "full"
                polled, same = tracker_poll(ids)
                tracker_info["retryIds"] = []
                if kind == "full":
                    tracker_info["lastPoll"], tracker_info["lastPolled"] = now, polled
                    if polled and len(same) > polled / 2 and not CFG["marketEnabled"]:
                        tracker_info["nextPoll"] = now + 600     # no snapshot signal: retry everything soon
                    else:
                        tracker_info["retryIds"] = same if same and (len(same) < polled or tracker_info["lastSkipped"]) else []
                        tracker_info["nextPoll"] = now + (600 if tracker_info["retryIds"] else 3600)
                else:
                    if kind == "new":
                        tracker_info["lastNew"] = polled
                    tracker_info["nextPoll"] = (last or now) + 3600
                if polled:
                    sys.stderr.write(f"{time.strftime('%H:%M:%S')} tracker: polled {polled} items ({len(same)} unchanged, {kind})\n")
        except Exception as e:  # noqa: BLE001 - never let the tracker kill the server
            sys.stderr.write(f"tracker error: {e}\n")
            tracker_info["nextPoll"] = time.time() + 600
        time.sleep(15)


# ---------------------------------------------------------------- market collector
def market_spent_last_hour():
    now = time.time()
    market_info["spent"] = [(t, c) for t, c in market_info["spent"] if now - t < 3600]
    return sum(c for _, c in market_info["spent"])


def market_refresh_crafted(summary):
    cats = []
    for p in PROFESSIONS:
        st, data = get_cached_json(f"{WH_BASE}/profession-leveling-guides/catalog?skill={p}",
                                   {"Accept": "application/json", "X-Requested-With": "XMLHttpRequest"}, TTL_WOWHEAD)
        if st == 200 and data and data.get("catalog"):
            cats.append(dict(data["catalog"], _prof=p))
    if len(cats) == len(PROFESSIONS):
        n, m = MARKET.set_crafted(cats, summary.get("items", {}))
        market_info["lastCrafted"] = time.time()
        sys.stderr.write(f"{time.strftime('%H:%M:%S')} market: {n} crafted items + {m} materials trade on the AH\n")


def market_backfill():
    todo = MARKET.needs_backfill()
    # histories the page fetched recently are in the disk cache: take them for free
    free = 0
    for item_id in list(todo):
        hit = cache_get(f"{realm_url()}/items/{item_id}/hourly.json", TTL_HISTORY)
        if hit:
            MARKET.add_backfill(item_id, json.loads(hit[0]).get("result", {}).get("hourly", []), now=hit[1]["ts"])
            todo.remove(item_id)
            free += 1
    if free:
        MARKET.save()
    market_info["pending"] = len(todo)
    if not todo:
        return free
    budget = CFG["marketBackfillPerHour"] - market_spent_last_hour()
    n = min(len(todo), max(0, budget // 3), 40)   # small batches; the loop comes back every minute
    if n <= 0:
        return free
    stop = threading.Event()

    def work(item_id):
        if stop.is_set():
            return 0
        left = points_left()
        if left is not None and left < CFG["trackerReservePoints"]:
            stop.set()
            return 0
        url = f"{realm_url()}/items/{item_id}/hourly.json"
        status, hdrs, body = fetch(url, ah_headers())
        note_rate(hdrs)
        if status == 429:
            stop.set()
            return 0
        market_info["spent"].append((time.time(), int(hdrs.get("ratelimit-cost") or 3)))
        if status != 200:
            return 0
        cache_put(url, body, {"status": status})
        MARKET.add_backfill(item_id, json.loads(body).get("result", {}).get("hourly", []))
        return 1

    with ThreadPoolExecutor(4) as ex:
        done = sum(ex.map(work, todo[:n]))
    market_info["pending"] = len(todo) - done
    MARKET.save()
    return done + free


def market_prefetch_infos(limit=20):
    """Vendor sell price / soulbound flag for crafted items (Wowhead, no API points), a few per minute."""
    n = 0
    for i in MARKET.collected:
        if n >= limit:
            break
        if cache_get(f"item2:{i}", TTL_ITEM):
            continue
        try:
            get_item_info(i)
        except Exception:  # noqa: BLE001
            pass
        n += 1
        time.sleep(0.5)


_spell_ids = []


def market_prefetch_spells(limit=60):
    """Cast times of every recipe of the crafting professions (Wowhead tooltips, no API points), ~2 per second."""
    global _spell_ids
    if not _spell_ids:
        ids = set()
        for p in PROFESSIONS:
            hit = cache_get(f"{WH_BASE}/profession-leveling-guides/catalog?skill={p}", TTL_WOWHEAD * 30)
            if hit:
                ids.update(r["id"] for r in json.loads(hit[0]).get("catalog", {}).get("recipes", []))
        _spell_ids = sorted(ids)
    n = 0
    for sid in _spell_ids:
        if n >= limit:
            break
        if cache_get(f"spell:{sid}", TTL_SPELL):
            continue
        try:
            get_spell_info(sid)
        except Exception:  # noqa: BLE001
            pass
        n += 1
        time.sleep(0.5)


def market_tick(prefetch=True):
    """One round of the market collector: realm summary when a snapshot is due, history backfill, tracker targets."""
    try:
        now = time.time()
        # realm summary: only around the time a new hourly snapshot is due (3 API points per check)
        due = now - (MARKET.last_snapshot or 0) > 55 * 60
        if (due and now - market_info["lastSummaryCheck"] > 600) or not MARKET.crafted:
            left = points_left()
            if left is None or left >= CFG["trackerReservePoints"]:
                market_info["lastSummaryCheck"] = now
                url = f"{realm_url()}/items.json"
                status, hdrs, body = fetch(url, ah_headers())
                note_rate(hdrs)
                if status == 200:
                    cache_put(url, body, {"status": status})   # the page reuses it
                    summary = json.loads(body).get("result", {})
                    if not MARKET.crafted or not MARKET.materials or not MARKET.by_prof or now - market_info["lastCrafted"] > 86400:
                        market_refresh_crafted(summary)
                    if MARKET.append_snapshot(summary):
                        tracker_info["newSnapshot"] = True
                        MARKET.save()
        done = market_backfill()
        if done:
            sys.stderr.write(f"{time.strftime('%H:%M:%S')} market: backfilled {done} items, {market_info['pending']} to go "
                             f"({market_spent_last_hour()} points this hour)\n")
        # wide tracker targets: every 6 h, and once the backfill has finished
        complete = market_info["pending"] == 0
        if MARKET.crafted and (now - market_info["lastSellers"] > 6 * 3600 or market_info["sellers"] == 0
                               or (complete and not market_info.get("sellersComplete"))):
            ids = MARKET.sellers(CFG["marketTrackMinSoldPerDay"], CFG["marketTrackMax"])
            TRACKER.set_market(ids)
            market_info.update(sellers=len(ids), lastSellers=now, sellersComplete=complete)
            sys.stderr.write(f"{time.strftime('%H:%M:%S')} market: listing tracker follows {len(ids)} selling crafted items\n")
        if prefetch:
            market_prefetch_infos()
            market_prefetch_spells()
        market_info["error"] = None
    except Exception as e:  # noqa: BLE001 - never let the collector kill the server
        market_info["error"] = f"{type(e).__name__}: {e}"
        sys.stderr.write(f"market error: {e}\n")


def market_loop():
    time.sleep(20)
    while True:
        market_tick()
        time.sleep(60)


# ---------------------------------------------------------------- Blizzard auction feed
def bnet_tick():
    """Fetch the Blizzard auction snapshot (if a new one is out) and feed the auction tracker."""
    now = time.time()
    bnet_info["lastCheck"] = now
    try:
        snap = BNET.fetch_snapshot()
        if snap:
            res = AUCTIONS.observe(snap["ts"], snap["auctions"])
            snap = None
            AUCTIONS.save()
            bnet_info["snapshots"] += 1
            bnet_info["lastSnapshotAt"] = time.time()
            if isinstance(res, dict) and not res.get("baseline"):
                note = (f"{res['sold']} sold, {res['ambiguous']} ambiguous, {res['expired']} expired, "
                        f"{res['reposted']} reposted, {res['new']} new")
            else:
                note = "baseline (sales are counted from the next snapshot)" if res == "baseline" or isinstance(res, dict) else str(res)
            sys.stderr.write(f"{time.strftime('%H:%M:%S')} blizzard: snapshot {AUCTIONS.status()['snapshot']}, "
                             f"{len(AUCTIONS.prev)} auctions - {note}\n")
        bnet_info["error"] = None
        # Blizzard publishes about hourly: wait ~55 min after the snapshot time, then check every 5 min (304 = tiny)
        bnet_info["nextCheck"] = max(now + 300, (AUCTIONS.prev_ts or now) + 55 * 60)
    except Exception as e:  # noqa: BLE001 - never let the feed kill the server; Undermine takes over
        bnet_info["error"] = f"{type(e).__name__}: {e}"
        sys.stderr.write(f"blizzard error: {bnet_info['error']}\n")
        bnet_info["nextCheck"] = now + 600


def bnet_loop():
    while True:
        if time.time() >= bnet_info["nextCheck"]:
            bnet_tick()
        time.sleep(20)


def main():
    if BNET:
        threading.Thread(target=bnet_loop, daemon=True).start()
    if CFG["trackerEnabled"]:
        threading.Thread(target=tracker_loop, daemon=True).start()
    if CFG["marketEnabled"]:
        threading.Thread(target=market_loop, daemon=True).start()
    srv = ThreadingHTTPServer((CFG["host"], int(CFG["port"])), Handler)
    print(f"Serving on http://localhost:{CFG['port']}  (AH: {CFG['region']}/{CFG['realm']})")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
