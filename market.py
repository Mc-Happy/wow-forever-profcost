"""Market collector: hourly price/quantity history for every crafted item that trades on the AH.

* Backfill: Undermine's `items/{id}/hourly.json` (3 API points, ~14 days) once per item - and again after a gap
  (PC off for more than GAP_REFILL_H).
* Keep fresh: one point per item from the realm summary `items.json` (3 API points for ALL items) each new snapshot.
* Serve: the merged series in Undermine's hourly.json shape, so the page's turnover estimate runs on it at 0 points.
"""
import json
import os
import threading
import time
from datetime import datetime

KEEP_DAYS = 15            # hourly points
KEEP_DAILY_DAYS = 180     # daily rollups [dayTs, min, median, max, avgQty] of older hourly points
GAP_REFILL_H = 6          # a hole longer than this in the series -> re-fetch the 14-day history
EXPIRY_SHARE = 0.68       # default share of postings that expire (2 h .15 + 8 h .45 + 24 h .08), for the seller filter


def iso_ts(s):
    return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp())


def ts_iso(t):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))


class MarketCollector:
    def __init__(self, path=None):
        self.path = path
        self.lock = threading.RLock()
        self.items = {}          # id -> {"s": [[ts, price, qty], ...], "bf": backfilled-at}
        self.crafted = []        # crafted item ids that ever appeared on the AH (sell side; wide tracker targets)
        self.materials = []      # AH-traded, non-vendor reagents (buy side; price history only)
        self.by_prof = {}        # profession id -> {"crafted": [...], "materials": [...]} (for the page's Market tab)
        self.last_snapshot = 0   # ts of the last items.json snapshot appended
        if path and os.path.exists(path):
            try:
                with open(path, encoding="utf-8") as f:
                    d = json.load(f)
                self.items = d.get("items", {})
                self.crafted = d.get("crafted", [])
                self.materials = d.get("materials", [])
                self.by_prof = d.get("byProfession", {})
                self.last_snapshot = d.get("lastSnapshot", 0)
            except (OSError, ValueError):
                pass

    def save(self):
        if not self.path:
            return
        with self.lock:
            data = json.dumps({"items": self.items, "crafted": self.crafted, "materials": self.materials, "byProfession": self.by_prof,
                               "lastSnapshot": self.last_snapshot},
                              separators=(",", ":"))
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(data)
        os.replace(tmp, self.path)

    # ------------------------------------------------------------------ item set
    def set_crafted(self, catalogs, summary_items):
        """catalogs: Wowhead planner catalogs; summary_items: items.json result.items (dict id -> {...})."""
        outs, mats, per = set(), set(), {}
        for cat in catalogs:
            items = cat.get("items", {})
            po, pm = set(), set()
            for r in cat.get("recipes", []):
                if r.get("creates"):
                    po.add(int(r["creates"][0]))
                for rid, _q in r.get("reagents", []):
                    if items.get(str(rid), {}).get("type") != "vendor":   # vendor goods have a fixed price
                        pm.add(int(rid))
            outs |= po
            mats |= pm
            if cat.get("_prof"):
                per[str(cat["_prof"])] = (po, pm)
        with self.lock:
            self.crafted = sorted(i for i in outs if str(i) in summary_items)
            self.materials = sorted(i for i in mats if str(i) in summary_items and i not in outs)
            self.by_prof = {k: {"crafted": sorted(i for i in po if str(i) in summary_items),
                                "materials": sorted(i for i in pm if str(i) in summary_items)} for k, (po, pm) in per.items()}
        return len(self.crafted), len(self.materials)

    def ids(self):
        with self.lock:
            return {"crafted": list(self.crafted), "materials": list(self.materials), "byProfession": self.by_prof}

    def compact(self, item_id):
        """Compact series for bulk transfer: {"h": [[ts, price, qty], ...], "d": [[dayTs, min, med, max, avgQty], ...]}."""
        with self.lock:
            st = self.items.get(str(item_id))
            if not st or not st["s"]:
                return None
            return {"h": st["s"], "d": st.get("d", [])}

    @property
    def collected(self):
        return self.crafted + self.materials

    # ------------------------------------------------------------------ series
    def _merge(self, key, points, now=None):
        st = self.items.setdefault(key, {"s": [], "bf": 0})
        by_ts = {p[0]: p for p in st["s"]}
        for p in points:
            by_ts[p[0]] = p
        now = now or time.time()
        # whole UTC days that are older than KEEP_DAYS are rolled up into one daily entry (exact: the day is complete)
        roll_before = int((now - KEEP_DAYS * 86400) // 86400 * 86400)
        old = sorted((p for p in by_ts.values() if p[0] < roll_before), key=lambda p: p[0])
        if old:
            days = {}
            for p in old:
                days.setdefault(p[0] // 86400 * 86400, []).append(p)
            daily = {d[0]: d for d in st.get("d", [])}
            for day, pts in days.items():
                prices = sorted(p[1] for p in pts if p[2] > 0) or sorted(p[1] for p in pts)
                daily[day] = [day, prices[0], prices[len(prices) // 2], prices[-1],
                              round(sum(p[2] for p in pts) / len(pts), 1)]
            keep_from = now - KEEP_DAILY_DAYS * 86400
            st["d"] = sorted((d for d in daily.values() if d[0] >= keep_from), key=lambda d: d[0])
        st["s"] = sorted((p for p in by_ts.values() if p[0] >= roll_before), key=lambda p: p[0])
        return st

    def add_backfill(self, item_id, hourly, now=None):
        pts = [[iso_ts(h["snapshot"]), int(h.get("price") or 0), int(h.get("quantity") or 0)]
               for h in hourly if h.get("snapshot")]
        with self.lock:
            st = self._merge(str(item_id), pts)
            st["bf"] = now or time.time()

    def append_snapshot(self, result):
        """result: items.json `result` ({snapshot, items}). Adds one point per crafted item; returns True if new."""
        snap = result.get("snapshot")
        if not snap:
            return False
        ts = iso_ts(snap)
        with self.lock:
            if ts <= self.last_snapshot:
                return False
            items = result.get("items", {})
            for i in self.collected:
                v = items.get(str(i))
                if v is None:
                    continue
                st = self.items.get(str(i))
                if st is None or not st["s"]:
                    continue  # not backfilled yet: a lone point is useless, backfill brings the history
                self._merge(str(i), [[ts, int(v.get("price") or 0), int(v.get("quantity") or 0)]])
            self.last_snapshot = ts
        return True

    def needs_backfill(self, now=None):
        now = now or time.time()
        out = []
        with self.lock:
            for i in self.collected:
                st = self.items.get(str(i))
                if not st or not st["s"]:
                    out.append(i)
                    continue
                s = st["s"]
                last = s[-1][0]
                # gap at the end (we were off) or a hole inside the last 14 days that the summary couldn't fill
                hole = any(b[0] - a[0] > GAP_REFILL_H * 3600 for a, b in zip(s, s[1:]) if b[0] > st["bf"])
                if now - last > GAP_REFILL_H * 3600 or hole:
                    out.append(i)
        return out

    def series(self, item_id):
        with self.lock:
            st = self.items.get(str(item_id))
            if not st or not st["s"]:
                return None
            fresh = time.time() - st["s"][-1][0] <= GAP_REFILL_H * 3600
            return {"request": {"itemId": int(item_id), "period": "hourly", "source": "market-store"},
                    "result": {"lastUpdated": ts_iso(st["s"][-1][0]), "fresh": fresh,
                               "hourly": [{"snapshot": ts_iso(t), "price": p, "quantity": q} for t, p, q in st["s"]],
                               "daily": [{"day": ts_iso(d), "min": lo, "median": med, "max": hi, "avgQuantity": aq}
                                         for d, lo, med, hi, aq in st.get("d", [])]}}

    def sold_per_day(self, item_id):
        """Rough aggregate estimate (drops minus the default expiry share of postings) - only to pick tracker targets."""
        with self.lock:
            st = self.items.get(str(item_id))
            s = st["s"] if st else []
        if len(s) < 24:
            return 0.0
        drops = rises = 0
        for a, b in zip(s, s[1:]):
            if b[0] - a[0] > 2 * 3600:
                continue
            d = b[2] - a[2]
            if d < 0:
                drops -= d
            else:
                rises += d
        hours = (s[-1][0] - s[0][0]) / 3600
        return max(0.0, drops - EXPIRY_SHARE * rises) / hours * 24 if hours > 0 else 0.0

    def sellers(self, min_spd, limit):
        with self.lock:
            ids = list(self.crafted)
        scored = [(self.sold_per_day(i), i) for i in ids]
        scored = [x for x in scored if x[0] >= min_spd]
        scored.sort(reverse=True)
        return [i for _, i in scored[:limit]]

    def status(self):
        with self.lock:
            coll = self.collected
            done = sum(1 for i in coll if self.items.get(str(i), {}).get("s"))
            longest = max((len(self.items.get(str(i), {}).get("d", [])) for i in coll), default=0)
            return {"crafted": len(self.crafted), "materials": len(self.materials), "collected": len(coll),
                    "backfilled": done, "dailyDays": longest,
                    "lastSnapshot": ts_iso(self.last_snapshot) if self.last_snapshot else None}
