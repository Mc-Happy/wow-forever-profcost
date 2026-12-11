"""Listing tracker: tells AH sales apart from expirations by following individual price levels over time.

Undermine's realm order book (`items/{id}/now.json`) lists auctions grouped by price. Each increase at a price is
treated as a new "lot" with a first-seen time. Between two snapshots, units that disappear are classified:

* REPOST    - matched by a new posting slightly cheaper (<= 5 %) in the same snapshot (cancel + undercut).
* EXPIRED   - vanished although cheaper listings survived. Buyers take the cheapest offers, so skipping cheaper units
              means nobody bought these: it's an expiry (or a cancel).
* AMBIGUOUS - vanished from the bottom of the book, but the whole lot went at once at an age that matches an auction
              duration (2 h / 8 h / 24 h, Classic), or (any part of) a lot of unknown age: could be a sale or an expiry.
              Split later at the sale rate measured on clean-age lots.
* SOLD      - every other disappearance from the bottom of the book.

Known limits (hourly snapshots): a listing posted and bought within the same hour is never seen, a cancel without a
repost at the bottom of the book counts as a sale, ambiguous removals are dropped. Net effect: sales lean low (strongly
for very fast markets), and dead markets show ~0 sales.
"""
import json
import os
import threading
import time

VERSION = 3
DURATIONS_H = (2, 8, 24)
MAX_GAP_H = 2.5            # longer gaps between snapshots break continuity (ages become unknown)
WINDOW_BEFORE_H = 1.25     # expiry window: age in [d - before, d + gap + after]
WINDOW_AFTER_H = 0.25
KEEP_DAYS = 14
REPOST_MAX_UNDERCUT = 0.05  # a new posting up to 5 % below a vanished price counts as its repost
BOTTOM_TOLERANCE = 1.02     # prices up to 2 % above the cheapest surviving listing still count as "bottom of the book"
COUNTERS = ("hours", "listed", "sold", "soldClean", "expired", "ambiguous", "reposted", "bottomCleanExp", "bottomAmbExp")
MIN_BOTTOM_CLEAN = 10.0     # unit-hours of clean-age exposure at the bottom of the book needed to split ambiguous removals


def _day(ts):
    return time.strftime("%Y-%m-%d", time.gmtime(ts))


class ListingTracker:
    def __init__(self, path=None):
        self.path = path
        self.lock = threading.RLock()
        self.items = {}       # id -> {"lastTs", "lots": {price: [[qty, firstSeen|None], ...]}, "days": {day: counters}}
        self.requested = {}   # id -> last time the page asked for it
        self.market = []      # crafted items that sell (market collector), followed after the page's items
        if path and os.path.exists(path):
            try:
                with open(path, encoding="utf-8") as f:
                    data = json.load(f)
                self.items = data.get("items", {})
                self.requested = {k: float(v) for k, v in data.get("requested", {}).items()}
                self.market = [str(i) for i in data.get("market", [])]
                if data.get("version") != VERSION:
                    for st in self.items.values():   # counters changed meaning; lot state stays valid
                        st["days"] = {}
            except (OSError, ValueError):
                pass

    # ------------------------------------------------------------------ persistence
    def save(self):
        if not self.path:
            return
        with self.lock:
            data = json.dumps({"version": VERSION, "items": self.items, "requested": self.requested, "market": self.market})
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(data)
        os.replace(tmp, self.path)

    # ------------------------------------------------------------------ registration
    def register(self, ids, now=None):
        now = now or time.time()
        with self.lock:
            for i in ids:
                self.requested[str(i)] = now

    def set_market(self, ids):
        with self.lock:
            self.market = [str(i) for i in ids]

    def tracked_ids(self, max_items, max_age_days=7, now=None, market_max=0):
        """Page-requested items first (newest first, up to max_items), then market sellers (up to market_max)."""
        now = now or time.time()
        with self.lock:
            live = [(t, k) for k, t in self.requested.items() if now - t <= max_age_days * 86400]
            market = list(self.market)
        live.sort(reverse=True)
        out = [k for _, k in live[:max_items]]
        seen = set(out)
        out += [k for k in market[:market_max] if k not in seen]
        return out

    # ------------------------------------------------------------------ core
    def observe(self, item_id, ts, levels):
        """Feed one order-book snapshot. levels: {price: quantity}. ts: snapshot time (epoch seconds)."""
        key = str(item_id)
        levels = {str(int(p)): int(q) for p, q in levels.items() if int(q) > 0}
        with self.lock:
            st = self.items.setdefault(key, {"lastTs": None, "lots": {}, "days": {}})
            last = st["lastTs"]
            if last is not None and ts <= last:
                return "same-snapshot"
            if last is None or (ts - last) / 3600 > MAX_GAP_H:
                # (re)start: we don't know when the current listings were posted
                st["lots"] = {p: [[q, None]] for p, q in levels.items()}
                st["lastTs"] = ts
                return "baseline"
            gap_h = (ts - last) / 3600
            lots = st["lots"]

            def at_boundary(lot):
                age = (ts - lot[1]) / 3600
                return any(d - WINDOW_BEFORE_H <= age <= d + gap_h + WINDOW_AFTER_H for d in DURATIONS_H)

            c = {k: 0 for k in COUNTERS}
            c["hours"] = gap_h
            old_q = {p: sum(l[0] for l in plist) for p, plist in lots.items()}
            c["listed"] = sum(old_q.values()) * gap_h
            # exposure at the bottom of the book (where buyers buy): clean ages vs ages where a removal is ambiguous
            ref = min((int(p) for p in lots), default=0)
            for p, plist in lots.items():
                if int(p) > ref * BOTTOM_TOLERANCE:
                    continue
                for lot in plist:
                    amb = lot[1] is None or at_boundary(lot)
                    c["bottomAmbExp" if amb else "bottomCleanExp"] += lot[0] * gap_h
            removals, additions = [], []
            for p in set(lots) | set(levels):
                o, n = old_q.get(p, 0), levels.get(p, 0)
                if n < o:
                    removals.append([p, o - n])
                elif n > o:
                    additions.append([p, n - o])

            # 1) cancel + repost: a whole lot vanished and a lot of exactly the same size appeared slightly cheaper in the
            #    same snapshot (matching any cheaper posting would swallow real sales in busy markets)
            for r in sorted(removals, key=lambda r: int(r[0])):
                for lot in sorted(lots[r[0]], key=lambda l: -(l[1] or 0)):
                    if lot[0] == 0 or lot[0] > r[1]:
                        continue
                    for a in sorted(additions, key=lambda a: -int(a[0])):
                        if a[1] >= lot[0] and int(r[0]) * (1 - REPOST_MAX_UNDERCUT) <= int(a[0]) < int(r[0]) \
                                and (a[1] == lot[0] or a[1] - lot[0] in [l[0] for l in lots[r[0]]]):
                            take = lot[0]
                            a[1] -= take
                            r[1] -= take
                            lot[0] = 0
                            c["reposted"] += take
                            lots.setdefault(a[0], []).append([take, ts])
                            break

            # 2) bottom of the book: the cheapest old price level that still has units after this snapshot
            surviving = [int(p) for p in old_q if levels.get(p, 0) > 0]
            floor = min(surviving) if surviving else None
            for p, k in removals:
                if k <= 0:
                    continue
                plist = lots[p]
                if floor is not None and int(p) > floor * BOTTOM_TOLERANCE:
                    c["expired"] += k            # buyers skipped cheaper listings -> not bought
                    self._take(plist, k)
                    continue
                for lot in sorted(plist, key=lambda l: l[1] or 0):   # oldest first (unknown age counts as oldest)
                    if k == 0:
                        break
                    if lot[0] == 0:
                        continue
                    take = min(lot[0], k)
                    amb_age = lot[1] is None or at_boundary(lot)
                    if (take == lot[0] and amb_age) or lot[1] is None:
                        # whole lot gone at a duration age, or any part of a lot of unknown age (seen at a (re)start, it
                        # can hold many auctions with different end times - one expiring looks like a partial take)
                        c["ambiguous"] += take
                    else:
                        c["sold"] += take            # partial take (expiries remove whole lots) or clean age
                        if not amb_age:
                            c["soldClean"] += take
                    lot[0] -= take
                    k -= take

            for p, k in additions:
                if k > 0:
                    lots.setdefault(p, []).append([k, ts])
            # drop emptied lots and lots older than any possible duration (glitches) to keep state bounded
            for p in list(lots):
                lots[p] = [l for l in lots[p] if l[0] > 0 and (l[1] is None or (ts - l[1]) / 3600 <= max(DURATIONS_H) + 6)]
                if not lots[p]:
                    del lots[p]
            day = st["days"].setdefault(_day(ts), {})
            for name, v in c.items():
                day[name] = day.get(name, 0) + v
            cutoff = _day(ts - KEEP_DAYS * 86400)
            for d in [d for d in st["days"] if d < cutoff]:
                del st["days"][d]
            st["lastTs"] = ts
            return c

    @staticmethod
    def _take(plist, k):
        """Remove k units from a price level, newest lots first (which lot left is unknowable; this keeps old ages)."""
        for lot in sorted(plist, key=lambda l: -(l[1] or 0)):
            if k == 0:
                break
            take = min(lot[0], k)
            lot[0] -= take
            k -= take

    def mark_empty(self, item_id, ts):
        """Item has no listings at time ts (order book empty)."""
        return self.observe(item_id, ts, {})

    def stats(self, item_id):
        with self.lock:
            st = self.items.get(str(item_id))
            if not st:
                return None
            days = list(st["days"].values())
            tot = {k: sum(d.get(k, 0) for d in days) for k in COUNTERS}
            hours = tot["hours"]

            def per_day(v):
                return v / hours * 24 if hours > 0 else None
            # ambiguous removals: sales expected there at the rate measured on clean-age lots at the bottom of the book
            # (buyers choose by price, not by age), within [definite sales, definite + ambiguous]
            sold_amb_lots = tot["sold"] - tot["soldClean"]
            if tot["bottomCleanExp"] >= MIN_BOTTOM_CLEAN:
                rate = tot["soldClean"] / tot["bottomCleanExp"]
                amb_sales = min(max(rate * tot["bottomAmbExp"], sold_amb_lots), sold_amb_lots + tot["ambiguous"])
            else:
                amb_sales = sold_amb_lots
            sales = tot["soldClean"] + amb_sales
            known_days = sorted(st["days"])
            return {
                "observedHours": round(hours, 2),
                "soldPerDay": per_day(sales),
                "definiteSoldPerDay": per_day(tot["sold"]),
                "expiredPerDay": per_day(tot["expired"] + tot["ambiguous"] - (amb_sales - sold_amb_lots)),
                "ambiguousPerDay": per_day(tot["ambiguous"]),
                "avgListed": tot["listed"] / hours if hours > 0 else 0,
                "sold": tot["sold"],
                "expired": tot["expired"],
                "ambiguous": tot["ambiguous"],
                "reposted": tot["reposted"],
                "since": known_days[0] if known_days else None,
                "lastTs": st["lastTs"],
            }
