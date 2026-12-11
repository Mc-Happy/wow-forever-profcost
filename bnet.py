"""Blizzard Battle.net API client for the WoW Forever auction houses (zero dependencies).

* Token: OAuth client credentials (POST https://oauth.battle.net/token), valid 24 h. Kept in memory only and renewed an
  hour before it expires, or right away when the API answers 401.
* Routes (undocumented, namespace dynamic-forever-{region}): /data/wow/ruleset/index -> ruleset -> its auctions index
  -> the configured auction house's key.href (never hardcoded) -> that AH's items feed and its `commodities` feed.
* Snapshots: both feeds are full hourly dumps of every auction (id, item, quantity, price, time left - no seller).
  Polled with If-Modified-Since, so an unchanged snapshot costs a tiny 304.
"""
import base64
import gzip
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from email.utils import formatdate, parsedate_to_datetime

TOKEN_URL = "https://oauth.battle.net/token"
TOKEN_MARGIN = 3600          # renew this long before expiry
DISCOVER_TTL = 6 * 3600
TIME_LEFT = {"SHORT": 0, "MEDIUM": 1, "LONG": 2, "VERY_LONG": 3}   # time left: <30 min, 30 min-2 h, 2 h+, longest bracket


class BnetError(Exception):
    pass


def _http(url, headers=None, data=None, timeout=180):
    req = urllib.request.Request(url, data=data, headers={"Accept-Encoding": "gzip", "User-Agent": "profcost/1.0", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status, hdrs, raw = resp.status, resp.headers, resp.read()
    except urllib.error.HTTPError as e:
        status, hdrs, raw = e.code, e.headers, e.read()
    if hdrs and hdrs.get("Content-Encoding", "").lower() == "gzip":
        raw = gzip.decompress(raw)
    return status, hdrs, raw


class BnetClient:
    def __init__(self, client_id, client_secret, region="eu", namespace=None, ruleset=1, auction_house=110, http=_http):
        self.client_id, self.client_secret = client_id, client_secret
        self.region = region
        self.namespace = namespace or f"dynamic-forever-{region}"
        self.ruleset, self.auction_house = int(ruleset), int(auction_house)
        self.base = f"https://{region}.api.blizzard.com"
        self.http = http
        self._token, self.token_expires = None, 0
        self.items_href = self.commodities_href = None
        self.ah_name = None
        self.discovered_at = 0
        self.last_modified = None    # HTTP date of the last snapshot taken (items feed)
        self.requests = 0

    # ------------------------------------------------------------------ token
    def token(self, force=False):
        if force or not self._token or time.time() > self.token_expires - TOKEN_MARGIN:
            basic = base64.b64encode(f"{self.client_id}:{self.client_secret}".encode()).decode()
            status, _h, raw = self.http(TOKEN_URL, {"Authorization": f"Basic {basic}", "Content-Type": "application/x-www-form-urlencoded"},
                                        data=b"grant_type=client_credentials", timeout=30)
            self.requests += 1
            if status != 200:
                raise BnetError(f"token request failed: HTTP {status}")
            d = json.loads(raw)
            self._token, self.token_expires = d["access_token"], time.time() + int(d.get("expires_in", 86399))
        return self._token

    def get(self, url, if_modified_since=None):
        """GET with the bearer token; one retry with a fresh token on 401. Returns (status, headers, body)."""
        if "namespace=" not in url:
            url += ("&" if "?" in url else "?") + "namespace=" + self.namespace
        for attempt in (0, 1):
            hdrs = {"Authorization": f"Bearer {self.token(force=attempt == 1)}"}
            if if_modified_since:
                hdrs["If-Modified-Since"] = if_modified_since
            status, h, raw = self.http(url, hdrs)
            self.requests += 1
            if status != 401:
                return status, h, raw
        return status, h, raw

    def get_json(self, url):
        status, _h, raw = self.get(url)
        if status != 200:
            raise BnetError(f"HTTP {status} for {urllib.parse.urlsplit(url).path}")
        return json.loads(raw)

    # ------------------------------------------------------------------ discovery
    def discover(self, force=False):
        if not force and self.items_href and time.time() - self.discovered_at < DISCOVER_TTL:
            return
        idx = self.get_json(f"{self.base}/data/wow/ruleset/index")
        rs = next((r for r in idx.get("rulesets", []) if int(r.get("id", -1)) == self.ruleset), None)
        if not rs:
            raise BnetError(f"ruleset {self.ruleset} not found")
        ruleset = self.get_json(rs["key"]["href"])
        auc_idx = self.get_json(ruleset["auctions"]["href"])
        ah = next((a for a in auc_idx.get("auctions", []) if int(a.get("id", -1)) == self.auction_house), None)
        if not ah:
            raise BnetError(f"auction house {self.auction_house} not in ruleset {self.ruleset}")
        name = ah.get("name")
        self.items_href, self.ah_name = ah["key"]["href"], (name.get("en_GB") or name.get("en_US")) if isinstance(name, dict) else name
        self.commodities_href = None          # read from the items feed itself
        self.discovered_at = time.time()

    def auction_houses(self):
        """All auction houses of the ruleset (for status / picking another AH)."""
        idx = self.get_json(f"{self.base}/data/wow/ruleset/index")
        rs = next((r for r in idx.get("rulesets", []) if int(r.get("id", -1)) == self.ruleset), None)
        ruleset = self.get_json(rs["key"]["href"])
        return [{"id": a["id"], "name": a.get("name")} for a in self.get_json(ruleset["auctions"]["href"]).get("auctions", [])]

    # ------------------------------------------------------------------ snapshots
    @staticmethod
    def parse_items(d):
        """Items feed -> [(auction_id, item_id, qty, unit_price, time_left, bid_only)]."""
        out = []
        for a in d.get("auctions", []):
            q = int(a.get("quantity") or 1)
            buy = a.get("buyout")
            out.append((int(a["id"]), int(a["item"]["id"]), q, int(buy) // q if buy else 0, TIME_LEFT.get(a.get("time_left"), 1), not buy))
        return out

    @staticmethod
    def parse_commodities(d):
        return [(int(a["id"]), int(a["item"]["id"]), int(a.get("quantity") or 1), int(a.get("unit_price") or 0),
                 TIME_LEFT.get(a.get("time_left"), 1), False) for a in d.get("auctions", [])]

    def fetch_snapshot(self):
        """Returns None when the snapshot hasn't changed (304), else {"ts", "lastModified", "auctions": [...]}."""
        self.discover()
        status, h, raw = self.get(self.items_href, self.last_modified)
        if status == 304:
            return None
        if status == 404:
            self.discover(force=True)       # routes are undocumented and may move
            status, h, raw = self.get(self.items_href)
        if status != 200:
            raise BnetError(f"auctions feed: HTTP {status}")
        lm = h.get("Last-Modified") if h else None
        d = json.loads(raw)
        raw = None
        auctions = self.parse_items(d)
        self.commodities_href = (d.get("commodities") or {}).get("href") or self.commodities_href
        d = None
        if self.commodities_href:
            cs, _ch, craw = self.get(self.commodities_href)
            if cs != 200:
                raise BnetError(f"commodities feed: HTTP {cs}")
            auctions += self.parse_commodities(json.loads(craw))
        ts = parsedate_to_datetime(lm).timestamp() if lm else time.time()
        self.last_modified = lm or formatdate(ts, usegmt=True)
        return {"ts": ts, "lastModified": self.last_modified, "auctions": auctions}

    def status(self):
        return {"region": self.region, "namespace": self.namespace, "ruleset": self.ruleset, "auctionHouse": self.auction_house,
                "auctionHouseName": self.ah_name, "tokenValidUntil": int(self.token_expires) if self._token else None,
                "discovered": bool(self.items_href), "lastModified": self.last_modified, "requests": self.requests}
