//! Market collector (`market.py`): hourly price/quantity history for every crafted item and material on the AH.
//!
//! * Backfill: Undermine's `items/{id}/hourly.json` (~14 days) once per item, and again after a gap.
//! * Keep fresh: one point per item from each new realm summary (`items.json`).
//! * Serve: the merged series in Undermine's `hourly.json` shape, plus a compact form for bulk transfer.
use crate::{clock, py, state};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::path::PathBuf;

pub const KEEP_DAYS: f64 = 15.0;
pub const KEEP_DAILY_DAYS: f64 = 180.0;
pub const GAP_REFILL_H: f64 = 6.0;
pub const EXPIRY_SHARE: f64 = 0.68;

/// `[ts, price, qty]`
pub type Point = (i64, i64, i64);
/// `[dayTs, min, median, max, avgQty]`
pub type Daily = (i64, i64, i64, i64, f64);

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Series {
    #[serde(default)]
    pub s: Vec<Point>,
    #[serde(default)]
    pub bf: py::Num,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub d: Option<Vec<Daily>>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ProfessionIds {
    pub crafted: Vec<i64>,
    pub materials: Vec<i64>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct File {
    #[serde(default)]
    items: IndexMap<String, Series>,
    #[serde(default)]
    crafted: Vec<i64>,
    #[serde(default)]
    materials: Vec<i64>,
    #[serde(default, rename = "byProfession")]
    by_prof: IndexMap<String, ProfessionIds>,
    #[serde(default, rename = "lastSnapshot")]
    last_snapshot: i64,
}

#[derive(Debug, Default)]
pub struct MarketCollector {
    path: Option<PathBuf>,
    pub items: IndexMap<String, Series>,
    pub crafted: Vec<i64>,
    pub materials: Vec<i64>,
    pub by_prof: IndexMap<String, ProfessionIds>,
    pub last_snapshot: i64,
    /// Watched items collected on top of crafted items and materials (watchlist; not saved - the app sets it).
    pub extra: Vec<i64>,
}

impl MarketCollector {
    pub fn new(path: Option<PathBuf>) -> Self {
        let f: File = path.as_deref().and_then(state::load).unwrap_or_default();
        MarketCollector {
            path,
            items: f.items,
            crafted: f.crafted,
            materials: f.materials,
            by_prof: f.by_prof,
            last_snapshot: f.last_snapshot,
            extra: Vec::new(),
        }
    }

    pub fn save(&self) -> std::io::Result<()> {
        let Some(p) = &self.path else { return Ok(()) };
        #[derive(Serialize)]
        struct Out<'a> {
            items: &'a IndexMap<String, Series>,
            crafted: &'a [i64],
            materials: &'a [i64],
            #[serde(rename = "byProfession")]
            by_prof: &'a IndexMap<String, ProfessionIds>,
            #[serde(rename = "lastSnapshot")]
            last_snapshot: i64,
        }
        state::save(
            p,
            &Out {
                items: &self.items,
                crafted: &self.crafted,
                materials: &self.materials,
                by_prof: &self.by_prof,
                last_snapshot: self.last_snapshot,
            },
        )
    }

    // ------------------------------------------------------------------ item set
    /// `catalogs`: Wowhead planner catalogs (each optionally with `_prof`); `summary_items`: ids present in items.json.
    pub fn set_crafted(&mut self, catalogs: &[Value], summary_items: &HashSet<String>) -> (usize, usize) {
        let (mut outs, mut mats) = (HashSet::new(), HashSet::new());
        let mut per: Vec<(String, HashSet<i64>, HashSet<i64>)> = Vec::new();
        for cat in catalogs {
            let items = cat.get("items");
            let (mut po, mut pm) = (HashSet::new(), HashSet::new());
            for r in cat.get("recipes").and_then(Value::as_array).into_iter().flatten() {
                if let Some(c) = r.get("creates").and_then(Value::as_array).and_then(|c| c.first()).and_then(as_int) {
                    po.insert(c);
                }
                for rg in r.get("reagents").and_then(Value::as_array).into_iter().flatten() {
                    let Some(rid) = rg.get(0).and_then(as_int) else { continue };
                    let vendor =
                        items.and_then(|i| i.get(rid.to_string())).and_then(|i| i.get("type")).and_then(Value::as_str) == Some("vendor");
                    if !vendor {
                        pm.insert(rid);
                    }
                }
            }
            outs.extend(&po);
            mats.extend(&pm);
            if let Some(p) = cat.get("_prof").filter(|p| truthy(p)) {
                per.push((json_key(p), po, pm));
            }
        }
        let has = |i: &i64| summary_items.contains(&i.to_string());
        self.crafted = sorted(outs.iter().copied().filter(has));
        self.materials = sorted(mats.iter().copied().filter(|i| has(i) && !outs.contains(i)));
        // Python builds a dict: a later catalog for the same profession replaces the earlier one
        let mut by: IndexMap<String, ProfessionIds> = IndexMap::new();
        for (k, po, pm) in per {
            by.insert(k, ProfessionIds { crafted: sorted(po.into_iter().filter(has)), materials: sorted(pm.into_iter().filter(has)) });
        }
        self.by_prof = by;
        (self.crafted.len(), self.materials.len())
    }

    pub fn ids(&self) -> Value {
        json!({"crafted": self.crafted, "materials": self.materials, "byProfession": self.by_prof})
    }

    pub fn compact(&self, item_id: i64) -> Option<Value> {
        let st = self.items.get(&item_id.to_string()).filter(|st| !st.s.is_empty())?;
        Some(json!({"h": st.s, "d": st.d.clone().unwrap_or_default()}))
    }

    /// Crafted items, materials, then watched items not already among them.
    pub fn collected(&self) -> Vec<i64> {
        let mut out: Vec<i64> = self.crafted.iter().chain(&self.materials).copied().collect();
        if !self.extra.is_empty() {
            let have: HashSet<i64> = out.iter().copied().collect();
            out.extend(self.extra.iter().copied().filter(|i| *i > 0 && !have.contains(i)));
        }
        out
    }

    // ------------------------------------------------------------------ series
    fn merge(&mut self, key: &str, points: &[Point], now: Option<f64>) -> &mut Series {
        let st = self.items.entry(key.to_string()).or_default();
        let mut by_ts: IndexMap<i64, Point> = st.s.iter().map(|p| (p.0, *p)).collect();
        for p in points {
            by_ts.insert(p.0, *p);
        }
        let now = now.unwrap_or_else(clock::now);
        let roll_before = (py::floordiv(now - KEEP_DAYS * 86400.0, 86400.0) * 86400.0) as i64;
        let mut old: Vec<Point> = by_ts.values().filter(|p| p.0 < roll_before).copied().collect();
        old.sort_by_key(|p| p.0);
        if !old.is_empty() {
            let mut days: IndexMap<i64, Vec<Point>> = IndexMap::new();
            for p in &old {
                days.entry(p.0.div_euclid(86400) * 86400).or_default().push(*p);
            }
            let mut daily: IndexMap<i64, Daily> = st.d.iter().flatten().map(|d| (d.0, *d)).collect();
            for (day, pts) in &days {
                let mut prices: Vec<i64> = pts.iter().filter(|p| p.2 > 0).map(|p| p.1).collect();
                if prices.is_empty() {
                    prices = pts.iter().map(|p| p.1).collect();
                }
                prices.sort_unstable();
                let avg = py::round(pts.iter().map(|p| p.2).sum::<i64>() as f64 / pts.len() as f64, 1);
                daily.insert(*day, (*day, prices[0], prices[prices.len() / 2], prices[prices.len() - 1], avg));
            }
            let keep_from = now - KEEP_DAILY_DAYS * 86400.0;
            let mut d: Vec<Daily> = daily.into_values().filter(|d| d.0 as f64 >= keep_from).collect();
            d.sort_by_key(|d| d.0);
            st.d = Some(d);
        }
        let mut s: Vec<Point> = by_ts.into_values().filter(|p| p.0 >= roll_before).collect();
        s.sort_by_key(|p| p.0);
        st.s = s;
        st
    }

    /// `hourly`: Undermine `result.hourly` entries ({snapshot, price, quantity}).
    pub fn add_backfill(&mut self, item_id: i64, hourly: &[Value], now: Option<f64>) {
        let pts: Vec<Point> = hourly
            .iter()
            .filter_map(|h| {
                let snap = h.get("snapshot").and_then(Value::as_str).filter(|s| !s.is_empty())?;
                Some((py::iso_ts(snap)?, int_or_zero(h.get("price")), int_or_zero(h.get("quantity"))))
            })
            .collect();
        let st = self.merge(&item_id.to_string(), &pts, None);
        st.bf = match now {
            Some(t) if t != 0.0 => py::Num::F(t),
            _ => py::Num::F(clock::now()),
        };
    }

    /// `result`: items.json `result` ({snapshot, items}). Returns true when the snapshot was new.
    pub fn append_snapshot(&mut self, result: &Value) -> bool {
        let Some(snap) = result.get("snapshot").and_then(Value::as_str).filter(|s| !s.is_empty()) else { return false };
        let Some(ts) = py::iso_ts(snap) else { return false };
        if ts <= self.last_snapshot {
            return false;
        }
        let empty = serde_json::Map::new();
        let items = result.get("items").and_then(Value::as_object).unwrap_or(&empty);
        for i in self.collected() {
            let key = i.to_string();
            let Some(v) = items.get(&key).filter(|v| !v.is_null()) else { continue };
            if self.items.get(&key).is_none_or(|st| st.s.is_empty()) {
                continue; // not backfilled yet: a lone point is useless
            }
            let p = (ts, int_or_zero(v.get("price")), int_or_zero(v.get("quantity")));
            self.merge(&key, &[p], None);
        }
        self.last_snapshot = ts;
        true
    }

    pub fn needs_backfill(&self, now: Option<f64>) -> Vec<i64> {
        let now = now.unwrap_or_else(clock::now);
        let gap = GAP_REFILL_H * 3600.0;
        self.collected()
            .into_iter()
            .filter(|i| match self.items.get(&i.to_string()) {
                // a watched item without any history (never on the AH): ask again only after the gap
                Some(st) if st.s.is_empty() && self.extra.contains(i) => now - st.bf.f() > gap,
                Some(st) if !st.s.is_empty() => {
                    let last = st.s[st.s.len() - 1].0;
                    let bf = st.bf.f();
                    let hole = st.s.windows(2).any(|w| (w[1].0 as f64) > bf && (w[1].0 - w[0].0) as f64 > gap);
                    now - last as f64 > gap || hole
                }
                _ => true,
            })
            .collect()
    }

    pub fn series(&self, item_id: i64) -> Option<Value> {
        let st = self.items.get(&item_id.to_string()).filter(|st| !st.s.is_empty())?;
        let last = st.s[st.s.len() - 1].0;
        let fresh = clock::now() - last as f64 <= GAP_REFILL_H * 3600.0;
        let hourly: Vec<Value> = st.s.iter().map(|&(t, p, q)| json!({"snapshot": py::iso(t as f64), "price": p, "quantity": q})).collect();
        let daily: Vec<Value> =
            st.d.iter()
                .flatten()
                .map(|&(d, lo, med, hi, aq)| json!({"day": py::iso(d as f64), "min": lo, "median": med, "max": hi, "avgQuantity": aq}))
                .collect();
        Some(json!({"request": {"itemId": item_id, "period": "hourly", "source": "market-store"},
                    "result": {"lastUpdated": py::iso(last as f64), "fresh": fresh, "hourly": hourly, "daily": daily}}))
    }

    /// Rough aggregate estimate (drops minus the default expiry share of postings) - only to pick tracker targets.
    pub fn sold_per_day(&self, item_id: i64) -> f64 {
        let s = self.items.get(&item_id.to_string()).map(|st| st.s.as_slice()).unwrap_or(&[]);
        if s.len() < 24 {
            return 0.0;
        }
        let (mut drops, mut rises) = (0i64, 0i64);
        for w in s.windows(2) {
            if w[1].0 - w[0].0 > 2 * 3600 {
                continue;
            }
            let d = w[1].2 - w[0].2;
            if d < 0 { drops -= d } else { rises += d }
        }
        let hours = (s[s.len() - 1].0 - s[0].0) as f64 / 3600.0;
        if hours > 0.0 { (drops as f64 - EXPIRY_SHARE * rises as f64).max(0.0) / hours * 24.0 } else { 0.0 }
    }

    pub fn sellers(&self, min_spd: f64, limit: usize) -> Vec<i64> {
        let mut scored: Vec<(f64, i64)> = self.crafted.iter().map(|&i| (self.sold_per_day(i), i)).filter(|x| x.0 >= min_spd).collect();
        // Python: tuples sorted descending -> ties broken by the larger id first
        scored.sort_by(|a, b| b.0.total_cmp(&a.0).then(b.1.cmp(&a.1)));
        scored.into_iter().take(limit).map(|x| x.1).collect()
    }

    pub fn status(&self) -> Value {
        let coll = self.collected();
        let done = coll.iter().filter(|i| self.items.get(&i.to_string()).is_some_and(|st| !st.s.is_empty())).count();
        let longest =
            coll.iter().map(|i| self.items.get(&i.to_string()).and_then(|st| st.d.as_ref()).map_or(0, Vec::len)).max().unwrap_or(0);
        json!({"crafted": self.crafted.len(), "materials": self.materials.len(), "collected": coll.len(), "backfilled": done,
               "dailyDays": longest, "lastSnapshot": if self.last_snapshot != 0 { Value::from(py::iso(self.last_snapshot as f64)) } else { Value::Null }})
    }
}

fn sorted(it: impl IntoIterator<Item = i64>) -> Vec<i64> {
    let mut v: Vec<i64> = it.into_iter().collect();
    v.sort_unstable();
    v
}

fn as_int(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)).or_else(|| v.as_str().and_then(|s| s.parse().ok()))
}

/// Python `int(v or 0)` for JSON values.
fn int_or_zero(v: Option<&Value>) -> i64 {
    v.filter(|v| truthy(v)).and_then(as_int).unwrap_or(0)
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    }
}

/// `str(value)` for a JSON scalar used as a dict key.
fn json_key(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watched_items_are_collected_once_and_back_off_without_history() {
        let mut m = MarketCollector { crafted: vec![1, 2], materials: vec![3], ..Default::default() };
        m.extra = vec![2, 9, 0];
        assert_eq!(m.collected(), vec![1, 2, 3, 9]);
        let now = 1_000_000.0;
        // never seen: everything needs a backfill
        assert_eq!(m.needs_backfill(Some(now)), vec![1, 2, 3, 9]);
        // a backfill that found nothing: the watched item waits, a crafted one would not
        m.items.insert("9".into(), Series { s: vec![], bf: py::Num::F(now - 60.0), d: None });
        m.items.insert("3".into(), Series { s: vec![], bf: py::Num::F(now - 60.0), d: None });
        assert_eq!(m.needs_backfill(Some(now)), vec![1, 2, 3]);
        assert_eq!(m.needs_backfill(Some(now + GAP_REFILL_H * 3600.0)), vec![1, 2, 3, 9]);
    }
}
