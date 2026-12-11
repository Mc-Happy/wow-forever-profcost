//! Exact auction tracker on Blizzard's full AH snapshots (`auction_tracker.py`).
//!
//! Between two hourly snapshots each auction id is followed: new ids are postings; the same id with fewer units is a
//! partial sale (commodities); a vanished id is sold (2 h+ left), expired (cheaper listings survived), ambiguous, or a
//! repost (cancel + relist up to 10 % cheaper with the same quantity).
use crate::py::{self, Num};
use crate::{clock, state};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

pub const VERSION: i64 = 1;
pub const MAX_GAP_H: f64 = 2.5;
pub const KEEP_DAYS: f64 = 14.0;
pub const BOTTOM_TOL: f64 = 1.05;
pub const REPOST_UNDERCUT: f64 = 0.10;
pub const MIN_CLEAN_EXP: f64 = 10.0;
pub const COUNTERS: [&str; 10] =
    ["posted", "partial", "listed", "sold", "soldClean", "expired", "ambiguous", "reposted", "bottomCleanExp", "bottomAmbExp"];

/// One auction in a snapshot: id, item, quantity, unit price, time left (0-3), bid only.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Auction {
    pub id: i64,
    pub item: i64,
    pub qty: i64,
    pub price: i64,
    pub time_left: i64,
    pub bid_only: bool,
}

/// `(item, qty, unit price, time left)` - the value side of `prev`.
pub type Listing = (i64, i64, i64, i64);
/// day -> counter -> value
pub type DayCounters = IndexMap<String, IndexMap<String, Num>>;

#[derive(Debug, Default)]
pub struct AuctionTracker {
    path: Option<PathBuf>,
    pub prev: IndexMap<i64, Listing>,
    pub prev_ts: Option<Num>,
    pub hours: IndexMap<String, Num>,
    pub days: IndexMap<String, DayCounters>,
    pub books: HashMap<i64, Vec<(i64, i64)>>,
    pub book_ts: Option<Num>,
    pub glitches: i64,
    pub last_diff: Option<Value>,
}

#[derive(Deserialize)]
struct FileIn {
    version: Option<i64>,
    #[serde(rename = "prevTs")]
    prev_ts: Option<Num>,
    #[serde(default)]
    hours: IndexMap<String, Num>,
    #[serde(default)]
    days: IndexMap<String, DayCounters>,
    #[serde(default)]
    prev: Vec<Vec<i64>>,
}

/// Outcome of [`AuctionTracker::observe`].
#[derive(Debug, PartialEq)]
pub enum Observed {
    SameSnapshot,
    Baseline,
    Diff(Value),
}

impl AuctionTracker {
    pub fn new(path: Option<PathBuf>) -> Self {
        let mut t = AuctionTracker { path, ..Default::default() };
        if let Some(f) = t.path.as_deref().and_then(state::load::<FileIn>)
            && f.version == Some(VERSION)
        {
            t.prev = f.prev.iter().filter(|a| a.len() >= 5).map(|a| (a[0], (a[1], a[2], a[3], a[4]))).collect();
            t.prev_ts = f.prev_ts;
            t.hours = f.hours;
            t.days = f.days;
            let snapshot: Vec<(i64, Listing)> = t.prev.iter().map(|(k, v)| (*k, *v)).collect();
            let ts = t.prev_ts;
            t.build_books(&snapshot, ts);
        }
        t
    }

    pub fn save(&self) -> std::io::Result<()> {
        let Some(p) = &self.path else { return Ok(()) };
        let prev: Vec<[i64; 5]> = self.prev.iter().map(|(i, v)| [*i, v.0, v.1, v.2, v.3]).collect();
        state::save(p, &json!({"version": VERSION, "prevTs": self.prev_ts, "hours": self.hours, "days": self.days, "prev": prev}))
    }

    fn build_books(&mut self, auctions: &[(i64, Listing)], ts: Option<Num>) {
        let mut levels: HashMap<i64, IndexMap<i64, i64>> = HashMap::new();
        for (_id, (item, qty, price, _tl)) in auctions {
            *levels.entry(*item).or_default().entry(*price).or_insert(0) += qty;
        }
        self.books = levels
            .into_iter()
            .map(|(i, lv)| {
                let mut v: Vec<(i64, i64)> = lv.into_iter().collect();
                v.sort_unstable();
                (i, v)
            })
            .collect();
        self.book_ts = ts;
    }

    /// Undermine-shaped order book (`now.json`) from the latest snapshot; `None` before the first snapshot.
    pub fn book(&self, item_id: i64) -> Option<Value> {
        let ts = self.book_ts?.f();
        let empty = Vec::new();
        let lv = self.books.get(&item_id).unwrap_or(&empty);
        let qty: i64 = lv.iter().map(|x| x.1).sum();
        let auctions: Vec<Value> = lv.iter().map(|&(p, q)| json!({"price": p, "quantity": q})).collect();
        Some(json!({"request": {"itemId": item_id, "period": "now", "source": "blizzard"},
                    "result": {"lastUpdated": py::iso(ts), "lastSeen": if qty != 0 { Value::from(py::iso(ts)) } else { Value::Null },
                               "price": lv.first().map_or(0, |x| x.0), "quantity": qty, "auctions": auctions, "source": "blizzard"}}))
    }

    pub fn observe(&mut self, ts: Num, auctions: &[Auction]) -> Observed {
        let cur: IndexMap<i64, Listing> =
            auctions.iter().filter(|a| !a.bid_only && a.price > 0).map(|a| (a.id, (a.item, a.qty, a.price, a.time_left))).collect();
        if let Some(prev_ts) = self.prev_ts
            && ts.f() <= prev_ts.f()
        {
            return Observed::SameSnapshot;
        }
        let snapshot: Vec<(i64, Listing)> = cur.iter().map(|(k, v)| (*k, *v)).collect();
        self.build_books(&snapshot, Some(ts));
        let prev_ts = match self.prev_ts {
            Some(p) if (ts.f() - p.f()) / 3600.0 <= MAX_GAP_H => p,
            _ => {
                self.last_diff = Some(json!({"baseline": true, "auctions": cur.len()}));
                self.prev = cur;
                self.prev_ts = Some(ts);
                return Observed::Baseline;
            }
        };
        let gap = (ts.f() - prev_ts.f()) / 3600.0;
        let day = py::day(ts.f());
        let h = self.hours.entry(day.clone()).or_insert(Num::I(0));
        *h += Num::F(gap);
        let prev = std::mem::take(&mut self.prev);
        let mut acc: IndexMap<i64, IndexMap<&'static str, Num>> = IndexMap::new();
        fn c<'a>(acc: &'a mut IndexMap<i64, IndexMap<&'static str, Num>>, item: i64) -> &'a mut IndexMap<&'static str, Num> {
            acc.entry(item).or_insert_with(|| COUNTERS.iter().map(|k| (*k, Num::I(0))).collect())
        }
        fn bump(m: &mut IndexMap<&'static str, Num>, k: &'static str, v: Num) {
            let e = m.get_mut(k).expect("counter");
            *e += v;
        }
        // per item: cheapest price before, cheapest surviving price now
        let (mut floor_prev, mut floor_surv): (HashMap<i64, i64>, HashMap<i64, i64>) = (HashMap::new(), HashMap::new());
        for (aid, &(item, _qty, price, _tl)) in &prev {
            if price < *floor_prev.get(&item).unwrap_or(&(1 << 62)) {
                floor_prev.insert(item, price);
            }
            if cur.contains_key(aid) && price < *floor_surv.get(&item).unwrap_or(&(1 << 62)) {
                floor_surv.insert(item, price);
            }
        }
        // exposure (listed unit-hours; at the bottom split by 2 h+ vs < 2 h left)
        for &(item, qty, price, tl) in prev.values() {
            let k = c(&mut acc, item);
            bump(k, "listed", Num::F(qty as f64 * gap));
            if price as f64 <= floor_prev[&item] as f64 * BOTTOM_TOL {
                bump(k, if tl >= 2 { "bottomCleanExp" } else { "bottomAmbExp" }, Num::F(qty as f64 * gap));
            }
        }
        let gone: Vec<(i64, Listing)> = prev.iter().filter(|(a, _)| !cur.contains_key(*a)).map(|(a, v)| (*a, *v)).collect();
        let new: Vec<(i64, Listing)> = cur.iter().filter(|(a, _)| !prev.contains_key(*a)).map(|(a, v)| (*a, *v)).collect();
        for (aid, v) in &cur {
            let Some(p) = prev.get(aid) else { continue };
            if p.0 == v.0 && p.1 == v.1 {
                continue;
            }
            if p.0 == v.0 && v.1 < p.1 {
                // commodities can be bought partially: the same auction id with fewer units = units bought
                let k = c(&mut acc, v.0);
                for name in ["sold", "soldClean", "partial"] {
                    bump(k, name, Num::I(p.1 - v.1));
                }
            } else {
                self.glitches += 1;
            }
        }
        // repost matching: undercut auctions that vanished vs new same-size postings <= 10 % cheaper
        let mut new_by: IndexMap<(i64, i64), Vec<(i64, bool)>> = IndexMap::new();
        for &(_aid, (item, qty, price, _tl)) in &new {
            new_by.entry((item, qty)).or_default().push((price, false));
        }
        let mut reposted: HashSet<i64> = HashSet::new();
        let mut by_price = gone.clone();
        by_price.sort_by_key(|g| g.1.2); // stable, like Python's sorted(key=...)
        for &(aid, (item, qty, price, _tl)) in &by_price {
            if price <= floor_prev[&item] {
                continue; // it was the cheapest: no reason to relist, most likely bought
            }
            let Some(cands) = new_by.get_mut(&(item, qty)) else { continue };
            let mut best: Option<usize> = None;
            for (i, cnd) in cands.iter().enumerate() {
                if !cnd.1
                    && price as f64 * (1.0 - REPOST_UNDERCUT) <= cnd.0 as f64
                    && cnd.0 <= price
                    && best.is_none_or(|b| cnd.0 > cands[b].0)
                {
                    best = Some(i);
                }
            }
            if let Some(b) = best {
                cands[b].1 = true;
                reposted.insert(aid);
            }
        }
        for &(aid, (item, qty, price, tl)) in &gone {
            let surv = floor_surv.get(&item).copied();
            let k = c(&mut acc, item);
            if reposted.contains(&aid) {
                bump(k, "reposted", Num::I(qty));
            } else if tl >= 2 {
                bump(k, "sold", Num::I(qty));
                bump(k, "soldClean", Num::I(qty));
            } else if surv.is_some_and(|s| price as f64 > s as f64 * BOTTOM_TOL) {
                bump(k, "expired", Num::I(qty)); // cheaper listings survived: nobody bought this one
            } else {
                bump(k, "ambiguous", Num::I(qty));
            }
        }
        for &(_aid, (item, qty, _price, _tl)) in &new {
            bump(c(&mut acc, item), "posted", Num::I(qty));
        }
        for (item, k) in &acc {
            let dd = self.days.entry(item.to_string()).or_default().entry(day.clone()).or_default();
            for (name, v) in k {
                if !v.is_zero() {
                    let e = dd.entry((*name).to_string()).or_insert(Num::I(0));
                    *e += *v;
                }
            }
        }
        let cutoff = py::day(ts.f() - KEEP_DAYS * 86400.0);
        self.hours.retain(|d, _| *d >= cutoff);
        for days in self.days.values_mut() {
            days.retain(|d, _| *d >= cutoff);
        }
        self.days.retain(|_, d| !d.is_empty());
        let sum = |name: &str| py::sum(acc.values().map(|k| k[name]));
        let diff = json!({"baseline": false, "gapH": py::round(gap, 2), "auctions": cur.len(), "new": new.len(), "gone": gone.len(),
                          "reposted": reposted.len(), "partialSold": sum("partial"), "sold": sum("sold"),
                          "ambiguous": sum("ambiguous"), "expired": sum("expired")});
        self.prev = cur;
        self.prev_ts = Some(ts);
        self.last_diff = Some(diff.clone());
        Observed::Diff(diff)
    }

    pub fn observed_hours(&self) -> f64 {
        py::sum(self.hours.values().copied()).f()
    }

    pub fn stats(&self, item_id: i64) -> Option<Value> {
        let hours = self.observed_hours();
        if hours <= 0.0 {
            return None;
        }
        let empty = IndexMap::new();
        let days = self.days.get(&item_id.to_string()).unwrap_or(&empty);
        let tot = |k: &str| py::sum(days.values().map(|d| d.get(k).copied().unwrap_or(Num::I(0))));
        let mut known: Vec<&String> = days.keys().collect();
        known.sort();
        let (sold, sold_clean, amb) = (tot("sold"), tot("soldClean"), tot("ambiguous"));
        let (bce, bae) = (tot("bottomCleanExp"), tot("bottomAmbExp"));
        // ambiguous (< 2 h left at the bottom): sales expected at the rate measured on 2 h+ auctions at the bottom
        let amb_sales = if bce.f() >= MIN_CLEAN_EXP { (sold_clean.f() / bce.f() * bae.f()).min(amb.f()) } else { amb.f() * 0.5 };
        let sales = sold.f() + amb_sales;
        let per_day = |v: f64| py::num_f(v / hours * 24.0);
        Some(json!({
            "observedHours": py::round(hours, 2),
            "soldPerDay": per_day(sales),
            "definiteSoldPerDay": per_day(sold.f()),
            "expiredPerDay": per_day(tot("expired").f() + amb.f() - amb_sales),
            "ambiguousPerDay": per_day(amb.f()),
            "postedPerDay": per_day(tot("posted").f()),
            "avgListed": py::num_f(tot("listed").f() / hours),
            "sold": sold, "expired": tot("expired"), "ambiguous": amb, "reposted": tot("reposted"),
            "since": known.first(),
            "lastTs": self.prev_ts,
            "source": "blizzard",
        }))
    }

    pub fn status(&self) -> Value {
        json!({"snapshot": self.prev_ts.map(|t| py::iso(t.f())), "auctions": self.prev.len(), "items": self.books.len(),
               "observedHours": py::round(self.observed_hours(), 2), "trackedItems": self.days.len(), "glitches": self.glitches,
               "lastDiff": self.last_diff})
    }

    /// Seconds since the latest snapshot (for the "feed is healthy" check).
    pub fn age(&self) -> Option<f64> {
        self.prev_ts.map(|t| clock::now() - t.f())
    }
}
