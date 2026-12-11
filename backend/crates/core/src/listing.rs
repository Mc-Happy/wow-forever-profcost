//! Listing tracker (`tracker.py`): tells AH sales apart from expirations by following price levels over time.
//!
//! Used with Undermine order books when the Blizzard feed is not live. Each increase at a price is a new "lot" with a
//! first-seen time; between snapshots vanished units are classified as reposted, expired, ambiguous or sold.
use crate::py::{self, Num};
use crate::{clock, state};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::PathBuf;

pub const VERSION: i64 = 3;
pub const DURATIONS_H: [f64; 3] = [2.0, 8.0, 24.0];
pub const MAX_GAP_H: f64 = 2.5;
pub const WINDOW_BEFORE_H: f64 = 1.25;
pub const WINDOW_AFTER_H: f64 = 0.25;
pub const KEEP_DAYS: f64 = 14.0;
pub const REPOST_MAX_UNDERCUT: f64 = 0.05;
pub const BOTTOM_TOLERANCE: f64 = 1.02;
pub const COUNTERS: [&str; 9] =
    ["hours", "listed", "sold", "soldClean", "expired", "ambiguous", "reposted", "bottomCleanExp", "bottomAmbExp"];
pub const MIN_BOTTOM_CLEAN: f64 = 10.0;

/// `[qty, firstSeen | null]`
pub type Lot = (i64, Option<Num>);

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Item {
    #[serde(rename = "lastTs")]
    pub last_ts: Option<Num>,
    #[serde(default)]
    pub lots: IndexMap<String, Vec<Lot>>,
    #[serde(default)]
    pub days: IndexMap<String, IndexMap<String, Num>>,
}

#[derive(Debug, Default, Deserialize)]
struct FileIn {
    version: Option<i64>,
    #[serde(default)]
    items: IndexMap<String, Item>,
    #[serde(default)]
    requested: IndexMap<String, Num>,
    #[serde(default)]
    market: Vec<Value>,
}

#[derive(Debug, PartialEq)]
pub enum Observed {
    SameSnapshot,
    Baseline,
    Counters(IndexMap<String, Num>),
}

#[derive(Debug, Default)]
pub struct ListingTracker {
    path: Option<PathBuf>,
    pub items: IndexMap<String, Item>,
    pub requested: IndexMap<String, f64>,
    pub market: Vec<String>,
}

impl ListingTracker {
    pub fn new(path: Option<PathBuf>) -> Self {
        let mut t = ListingTracker { path, ..Default::default() };
        if let Some(f) = t.path.as_deref().and_then(state::load::<FileIn>) {
            t.items = f.items;
            t.requested = f.requested.into_iter().map(|(k, v)| (k, v.f())).collect();
            t.market = f.market.iter().map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).collect();
            if f.version != Some(VERSION) {
                for st in t.items.values_mut() {
                    st.days.clear(); // counters changed meaning; lot state stays valid
                }
            }
        }
        t
    }

    pub fn save(&self) -> std::io::Result<()> {
        let Some(p) = &self.path else { return Ok(()) };
        state::save(p, &json!({"version": VERSION, "items": self.items, "requested": self.requested, "market": self.market}))
    }

    pub fn register(&mut self, ids: &[i64], now: Option<f64>) {
        let now = now.filter(|t| *t != 0.0).unwrap_or_else(clock::now);
        for i in ids {
            self.requested.insert(i.to_string(), now);
        }
    }

    pub fn set_market(&mut self, ids: &[i64]) {
        self.market = ids.iter().map(i64::to_string).collect();
    }

    /// Page-requested items first (newest first, up to `max_items`), then market sellers (up to `market_max`).
    pub fn tracked_ids(&self, max_items: usize, max_age_days: f64, now: Option<f64>, market_max: usize) -> Vec<String> {
        let now = now.filter(|t| *t != 0.0).unwrap_or_else(clock::now);
        let mut live: Vec<(f64, &String)> =
            self.requested.iter().filter(|(_, t)| now - **t <= max_age_days * 86400.0).map(|(k, t)| (*t, k)).collect();
        live.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| b.1.cmp(a.1)));
        let mut out: Vec<String> = live.into_iter().take(max_items).map(|(_, k)| k.clone()).collect();
        let seen: std::collections::HashSet<String> = out.iter().cloned().collect();
        out.extend(self.market.iter().take(market_max).filter(|k| !seen.contains(*k)).cloned());
        out
    }

    /// Feed one order-book snapshot. `levels`: price -> quantity. `ts`: snapshot time (epoch seconds).
    pub fn observe(&mut self, item_id: i64, ts: Num, levels: &[(i64, i64)]) -> Observed {
        let mut lv: IndexMap<String, i64> = IndexMap::new();
        for &(p, q) in levels {
            if q > 0 {
                lv.insert(p.to_string(), q);
            }
        }
        let st = self.items.entry(item_id.to_string()).or_default();
        let tsf = ts.f();
        if let Some(last) = st.last_ts
            && tsf <= last.f()
        {
            return Observed::SameSnapshot;
        }
        let last = match st.last_ts {
            Some(l) if (tsf - l.f()) / 3600.0 <= MAX_GAP_H => l.f(),
            _ => {
                // (re)start: we don't know when the current listings were posted
                st.lots = lv.iter().map(|(p, q)| (p.clone(), vec![(*q, None)])).collect();
                st.last_ts = Some(ts);
                return Observed::Baseline;
            }
        };
        let gap_h = (tsf - last) / 3600.0;
        let at_boundary = |first: Option<Num>| -> bool {
            let age = (tsf - first.map_or(0.0, Num::f)) / 3600.0;
            DURATIONS_H.iter().any(|d| d - WINDOW_BEFORE_H <= age && age <= d + gap_h + WINDOW_AFTER_H)
        };
        let mut c: IndexMap<String, Num> = COUNTERS.iter().map(|k| (k.to_string(), Num::I(0))).collect();
        let add = |c: &mut IndexMap<String, Num>, k: &str, v: Num| {
            let e = c.get_mut(k).expect("counter");
            *e += v;
        };
        c.insert("hours".into(), Num::F(gap_h));
        let lots = &mut st.lots;
        let old_q: IndexMap<String, i64> = lots.iter().map(|(p, l)| (p.clone(), l.iter().map(|x| x.0).sum())).collect();
        c.insert("listed".into(), Num::F(old_q.values().sum::<i64>() as f64 * gap_h));
        // exposure at the bottom of the book: clean ages vs ages where a removal is ambiguous
        let reference = lots.keys().filter_map(|p| p.parse::<i64>().ok()).min().unwrap_or(0);
        for (p, plist) in lots.iter() {
            if p.parse::<i64>().unwrap_or(0) as f64 > reference as f64 * BOTTOM_TOLERANCE {
                continue;
            }
            for lot in plist {
                let amb = lot.1.is_none() || at_boundary(lot.1);
                add(&mut c, if amb { "bottomAmbExp" } else { "bottomCleanExp" }, Num::F(lot.0 as f64 * gap_h));
            }
        }
        // removals / additions per price level (Python iterates a set here; every step below is per price, so any
        // order gives the same counters - we use ascending price for determinism)
        let mut prices: Vec<String> = lots.keys().chain(lv.keys()).cloned().collect();
        prices.sort_by_key(|p| p.parse::<i64>().unwrap_or(0));
        prices.dedup();
        let mut removals: Vec<(String, i64)> = Vec::new();
        let mut additions: Vec<(String, i64)> = Vec::new();
        for p in &prices {
            let (o, n) = (old_q.get(p).copied().unwrap_or(0), lv.get(p).copied().unwrap_or(0));
            if n < o {
                removals.push((p.clone(), o - n));
            } else if n > o {
                additions.push((p.clone(), n - o));
            }
        }
        // 1) cancel + repost: a whole lot vanished and a lot of exactly the same size appeared slightly cheaper
        let ip = |p: &str| p.parse::<i64>().unwrap_or(0);
        let mut rem_order: Vec<usize> = (0..removals.len()).collect();
        rem_order.sort_by_key(|&i| ip(&removals[i].0));
        let mut add_order: Vec<usize> = (0..additions.len()).collect();
        add_order.sort_by_key(|&i| -ip(&additions[i].0));
        for ri in rem_order {
            let rp = removals[ri].0.clone();
            let mut lot_order: Vec<usize> = (0..lots[&rp].len()).collect();
            lot_order.sort_by(|&a, &b| {
                let fa = lots[&rp][a].1.map_or(0.0, Num::f);
                let fb = lots[&rp][b].1.map_or(0.0, Num::f);
                fb.total_cmp(&fa) // key -(firstSeen or 0), stable
            });
            for li in lot_order {
                let lot_q = lots[&rp][li].0;
                if lot_q == 0 || lot_q > removals[ri].1 {
                    continue;
                }
                for &ai in &add_order {
                    let (ap, aq) = (additions[ai].0.clone(), additions[ai].1);
                    let sizes: Vec<i64> = lots[&rp].iter().map(|l| l.0).collect();
                    if aq >= lot_q
                        && ip(&rp) as f64 * (1.0 - REPOST_MAX_UNDERCUT) <= ip(&ap) as f64
                        && ip(&ap) < ip(&rp)
                        && (aq == lot_q || sizes.contains(&(aq - lot_q)))
                    {
                        let take = lot_q;
                        additions[ai].1 -= take;
                        removals[ri].1 -= take;
                        lots.get_mut(&rp).expect("price")[li].0 = 0;
                        add(&mut c, "reposted", Num::I(take));
                        lots.entry(ap).or_default().push((take, Some(ts)));
                        break;
                    }
                }
            }
        }
        // 2) bottom of the book: the cheapest old price level that still has units after this snapshot
        let floor = old_q.keys().filter(|p| lv.get(*p).copied().unwrap_or(0) > 0).map(|p| ip(p)).min();
        for (p, k) in &removals {
            let mut k = *k;
            if k <= 0 {
                continue;
            }
            let plist = lots.get_mut(p).expect("price");
            if let Some(f) = floor
                && ip(p) as f64 > f as f64 * BOTTOM_TOLERANCE
            {
                add(&mut c, "expired", Num::I(k)); // buyers skipped cheaper listings -> not bought
                take_newest(plist, k);
                continue;
            }
            let mut order: Vec<usize> = (0..plist.len()).collect();
            order.sort_by(|&a, &b| plist[a].1.map_or(0.0, Num::f).total_cmp(&plist[b].1.map_or(0.0, Num::f))); // oldest first
            for i in order {
                if k == 0 {
                    break;
                }
                if plist[i].0 == 0 {
                    continue;
                }
                let take = plist[i].0.min(k);
                let amb_age = plist[i].1.is_none() || at_boundary(plist[i].1);
                if (take == plist[i].0 && amb_age) || plist[i].1.is_none() {
                    add(&mut c, "ambiguous", Num::I(take));
                } else {
                    add(&mut c, "sold", Num::I(take)); // partial take (expiries remove whole lots) or clean age
                    if !amb_age {
                        add(&mut c, "soldClean", Num::I(take));
                    }
                }
                plist[i].0 -= take;
                k -= take;
            }
        }
        for (p, k) in &additions {
            if *k > 0 {
                lots.entry(p.clone()).or_default().push((*k, Some(ts)));
            }
        }
        // drop emptied lots and lots older than any possible duration (glitches) to keep state bounded
        let max_age = DURATIONS_H[2] + 6.0;
        for plist in lots.values_mut() {
            plist.retain(|l| l.0 > 0 && l.1.is_none_or(|f| (tsf - f.f()) / 3600.0 <= max_age));
        }
        lots.retain(|_, l| !l.is_empty());
        let day = st.days.entry(py::day(tsf)).or_default();
        for (name, v) in &c {
            let e = day.entry(name.clone()).or_insert(Num::I(0));
            *e += *v;
        }
        let cutoff = py::day(tsf - KEEP_DAYS * 86400.0);
        st.days.retain(|d, _| *d >= cutoff);
        st.last_ts = Some(ts);
        Observed::Counters(c)
    }

    pub fn mark_empty(&mut self, item_id: i64, ts: Num) -> Observed {
        self.observe(item_id, ts, &[])
    }

    pub fn stats(&self, item_id: i64) -> Option<Value> {
        let st = self.items.get(&item_id.to_string())?;
        let tot = |k: &str| py::sum(st.days.values().map(|d| d.get(k).copied().unwrap_or(Num::I(0))));
        let hours = tot("hours").f();
        let per_day = |v: f64| if hours > 0.0 { py::num_f(v / hours * 24.0) } else { Value::Null };
        let (sold, sold_clean, amb) = (tot("sold"), tot("soldClean"), tot("ambiguous"));
        let sold_amb_lots = (sold - sold_clean).f();
        let (bce, bae) = (tot("bottomCleanExp").f(), tot("bottomAmbExp").f());
        let amb_sales = if bce >= MIN_BOTTOM_CLEAN {
            let rate = sold_clean.f() / bce;
            (rate * bae).max(sold_amb_lots).min(sold_amb_lots + amb.f())
        } else {
            sold_amb_lots
        };
        let sales = sold_clean.f() + amb_sales;
        let mut known: Vec<&String> = st.days.keys().collect();
        known.sort();
        Some(json!({
            "observedHours": py::round(hours, 2),
            "soldPerDay": per_day(sales),
            "definiteSoldPerDay": per_day(sold.f()),
            "expiredPerDay": per_day(tot("expired").f() + amb.f() - (amb_sales - sold_amb_lots)),
            "ambiguousPerDay": per_day(amb.f()),
            "avgListed": if hours > 0.0 { py::num_f(tot("listed").f() / hours) } else { Value::from(0) },
            "sold": sold, "expired": tot("expired"), "ambiguous": amb, "reposted": tot("reposted"),
            "since": known.first(),
            "lastTs": st.last_ts,
        }))
    }
}

/// Remove `k` units from a price level, newest lots first (keeps old ages).
fn take_newest(plist: &mut [Lot], mut k: i64) {
    let mut order: Vec<usize> = (0..plist.len()).collect();
    order.sort_by(|&a, &b| plist[b].1.map_or(0.0, Num::f).total_cmp(&plist[a].1.map_or(0.0, Num::f)));
    for i in order {
        if k == 0 {
            break;
        }
        let take = plist[i].0.min(k);
        plist[i].0 -= take;
        k -= take;
    }
}
