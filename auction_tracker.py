"""Exact auction tracker on Blizzard's full AH snapshots (every auction with its id and time-left bracket).

Between two hourly snapshots each auction id is followed:

* NEW id                 -> posted (counted as `posted` units).
* SAME id, fewer units   -> commodities can be bought partially: the difference is SOLD.
* id GONE, last seen LONG or VERY_LONG (2 h+ left): it cannot have expired within the hour -> SOLD (bought, or cancelled).
* id GONE, last seen SHORT / MEDIUM (< 2 h left), priced above a cheaper surviving listing -> EXPIRED (buyers take the
  cheapest), otherwise AMBIGUOUS (bought or expired) - split later at the rate measured on 2 h+ auctions at the bottom.
* REPOST                 -> a GONE auction that had been undercut (not the cheapest any more) and a NEW auction of the
  same item and quantity, up to 10 % cheaper, in the same snapshot: a cancel + relist, not a sale.

Bid-only auctions (no buyout) are ignored. Limits: hourly snapshots, no seller names - a cancel without a relist still
counts as a sale; an auction posted and bought within the same hour is never seen.
"""
import json
import os
import threading
import time

VERSION = 1
MAX_GAP_H = 2.5
KEEP_DAYS = 14
BOTTOM_TOL = 1.05          # "bottom of the book" = within 5 % of the cheapest listing
REPOST_UNDERCUT = 0.10
MIN_CLEAN_EXP = 10.0       # unit-hours of 2 h+ exposure at the bottom needed to split ambiguous removals
COUNTERS = ("posted", "partial", "listed", "sold", "soldClean", "expired", "ambiguous", "reposted", "bottomCleanExp", "bottomAmbExp")


def _day(ts):
    return time.strftime("%Y-%m-%d", time.gmtime(ts))


def _iso(ts):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts))


class AuctionTracker:
    def __init__(self, path=None):
        self.path = path
        self.lock = threading.RLock()
        self.prev = {}          # auction id -> (item, qty, unit price, time left)
        self.prev_ts = None
        self.hours = {}         # day -> observed hours (the whole AH is observed, so hours are global)
        self.days = {}          # item id (str) -> {day: {counter: value}}
        self.books = {}         # item id -> [[unit price, qty], ...] ascending (latest snapshot)
        self.book_ts = None
        self.glitches = 0
        self.last_diff = None
        if path and os.path.exists(path):
            try:
                with open(path, encoding="utf-8") as f:
                    d = json.load(f)
                if d.get("version") == VERSION:
                    self.prev = {int(a[0]): tuple(a[1:]) for a in d.get("prev", [])}
                    self.prev_ts = d.get("prevTs")
                    self.hours = d.get("hours", {})
                    self.days = d.get("days", {})
                    self._build_books(((i, *v) for i, v in self.prev.items()), self.prev_ts)
            except (OSError, ValueError):
                pass

    def save(self):
        if not self.path:
            return
        with self.lock:
            data = json.dumps({"version": VERSION, "prevTs": self.prev_ts, "hours": self.hours, "days": self.days,
                               "prev": [[i, *v] for i, v in self.prev.items()]}, separators=(",", ":"))
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(data)
        os.replace(tmp, self.path)

    # ------------------------------------------------------------------ books
    def _build_books(self, auctions, ts):
        levels = {}
        for _id, item, qty, price, _tl in auctions:
            lv = levels.setdefault(item, {})
            lv[price] = lv.get(price, 0) + qty
        self.books = {i: sorted([p, q] for p, q in lv.items()) for i, lv in levels.items()}
        self.book_ts = ts

    def book(self, item_id):
        """Undermine-shaped order book (now.json) from the latest snapshot; None when no snapshot yet."""
        with self.lock:
            if self.book_ts is None:
                return None
            lv = self.books.get(int(item_id), [])
            ts = self.book_ts
        qty = sum(q for _, q in lv)
        return {"request": {"itemId": int(item_id), "period": "now", "source": "blizzard"},
                "result": {"lastUpdated": _iso(ts), "lastSeen": _iso(ts) if qty else None, "price": lv[0][0] if lv else 0,
                           "quantity": qty, "auctions": [{"price": p, "quantity": q} for p, q in lv], "source": "blizzard"}}

    # ------------------------------------------------------------------ core
    def observe(self, ts, auctions):
        """auctions: [(id, item, qty, unit_price, time_left 0-3, bid_only)]. Returns a summary dict or a state string."""
        cur = {a[0]: (a[1], a[2], a[3], a[4]) for a in auctions if not a[5] and a[3] > 0}
        with self.lock:
            if self.prev_ts is not None and ts <= self.prev_ts:
                return "same-snapshot"
            self._build_books(((i, *v) for i, v in cur.items()), ts)
            if self.prev_ts is None or (ts - self.prev_ts) / 3600 > MAX_GAP_H:
                self.prev, self.prev_ts = cur, ts
                self.last_diff = {"baseline": True, "auctions": len(cur)}
                return "baseline"
            gap = (ts - self.prev_ts) / 3600
            prev = self.prev
            day = _day(ts)
            self.hours[day] = self.hours.get(day, 0) + gap
            acc = {}

            def c(item):
                return acc.setdefault(item, dict.fromkeys(COUNTERS, 0))

            # per item: cheapest price before, cheapest surviving price now
            floor_prev, floor_surv = {}, {}
            for aid, (item, qty, price, tl) in prev.items():
                if price < floor_prev.get(item, 1 << 62):
                    floor_prev[item] = price
                if aid in cur and price < floor_surv.get(item, 1 << 62):
                    floor_surv[item] = price
            # exposure (listed unit-hours; at the bottom split by 2 h+ vs < 2 h left)
            for aid, (item, qty, price, tl) in prev.items():
                k = c(item)
                k["listed"] += qty * gap
                if price <= floor_prev[item] * BOTTOM_TOL:
                    k["bottomCleanExp" if tl >= 2 else "bottomAmbExp"] += qty * gap
            gone = [(aid, *v) for aid, v in prev.items() if aid not in cur]
            new = [(aid, *v) for aid, v in cur.items() if aid not in prev]
            for aid, v in cur.items():
                p = prev.get(aid)
                if not p or (p[0] == v[0] and p[1] == v[1]):
                    continue
                if p[0] == v[0] and v[1] < p[1]:
                    # commodities can be bought partially: the same auction id with fewer units = units bought
                    k = c(v[0])
                    k["sold"] += p[1] - v[1]
                    k["soldClean"] += p[1] - v[1]
                    k["partial"] += p[1] - v[1]
                else:
                    self.glitches += 1
            # repost matching: undercut auctions (above the old floor) that vanished vs new same-size postings <= 10 % cheaper
            new_by = {}
            for aid, item, qty, price, tl in new:
                new_by.setdefault((item, qty), []).append([price, False])
            reposted = set()
            for aid, item, qty, price, tl in sorted(gone, key=lambda g: g[3]):
                if price <= floor_prev[item]:
                    continue                           # it was the cheapest: no reason to relist, most likely bought
                cands = new_by.get((item, qty))
                if not cands:
                    continue
                best = None
                for cnd in cands:
                    if not cnd[1] and price * (1 - REPOST_UNDERCUT) <= cnd[0] <= price and (best is None or cnd[0] > best[0]):
                        best = cnd
                if best:
                    best[1] = True
                    reposted.add(aid)
            for aid, item, qty, price, tl in gone:
                k = c(item)
                if aid in reposted:
                    k["reposted"] += qty
                elif tl >= 2:
                    k["sold"] += qty
                    k["soldClean"] += qty
                elif item in floor_surv and price > floor_surv[item] * BOTTOM_TOL:
                    k["expired"] += qty                 # cheaper listings survived: nobody bought this one
                else:
                    k["ambiguous"] += qty
            for aid, item, qty, price, tl in new:
                c(item)["posted"] += qty
            for item, k in acc.items():
                dd = self.days.setdefault(str(item), {}).setdefault(day, {})
                for name, v in k.items():
                    if v:
                        dd[name] = dd.get(name, 0) + v
            cutoff = _day(ts - KEEP_DAYS * 86400)
            for d in [d for d in self.hours if d < cutoff]:
                del self.hours[d]
            for item in list(self.days):
                for d in [d for d in self.days[item] if d < cutoff]:
                    del self.days[item][d]
                if not self.days[item]:
                    del self.days[item]
            self.prev, self.prev_ts = cur, ts
            self.last_diff = {"baseline": False, "gapH": round(gap, 2), "auctions": len(cur), "new": len(new), "gone": len(gone),
                              "reposted": len(reposted), "partialSold": sum(k["partial"] for k in acc.values()), "sold": sum(k["sold"] for k in acc.values()),
                              "ambiguous": sum(k["ambiguous"] for k in acc.values()), "expired": sum(k["expired"] for k in acc.values())}
            return self.last_diff

    # ------------------------------------------------------------------ stats (same shape as tracker.ListingTracker.stats)
    def observed_hours(self):
        with self.lock:
            return sum(self.hours.values())

    def stats(self, item_id):
        with self.lock:
            hours = sum(self.hours.values())
            if hours <= 0:
                return None
            days = self.days.get(str(item_id), {})
            tot = {k: sum(d.get(k, 0) for d in days.values()) for k in COUNTERS}
            known = sorted(days)
        # ambiguous (< 2 h left at the bottom): sales expected at the rate measured on 2 h+ auctions at the bottom
        if tot["bottomCleanExp"] >= MIN_CLEAN_EXP:
            rate = tot["soldClean"] / tot["bottomCleanExp"]
            amb_sales = min(rate * tot["bottomAmbExp"], tot["ambiguous"])
        else:
            amb_sales = tot["ambiguous"] * 0.5
        sales = tot["sold"] + amb_sales

        def per_day(v):
            return v / hours * 24
        return {
            "observedHours": round(hours, 2),
            "soldPerDay": per_day(sales),
            "definiteSoldPerDay": per_day(tot["sold"]),
            "expiredPerDay": per_day(tot["expired"] + tot["ambiguous"] - amb_sales),
            "ambiguousPerDay": per_day(tot["ambiguous"]),
            "postedPerDay": per_day(tot["posted"]),
            "avgListed": tot["listed"] / hours,
            "sold": tot["sold"],
            "expired": tot["expired"],
            "ambiguous": tot["ambiguous"],
            "reposted": tot["reposted"],
            "since": known[0] if known else None,
            "lastTs": self.prev_ts,
            "source": "blizzard",
        }

    def status(self):
        with self.lock:
            return {"snapshot": _iso(self.prev_ts) if self.prev_ts else None, "auctions": len(self.prev), "items": len(self.books),
                    "observedHours": round(sum(self.hours.values()), 2), "trackedItems": len(self.days), "glitches": self.glitches,
                    "lastDiff": self.last_diff}
