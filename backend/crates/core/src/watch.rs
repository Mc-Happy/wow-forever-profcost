//! Watchlist rules and Web Push subscribers.
//!
//! [`evaluate`] / [`advance`] / [`alert_text`] mirror `frontend/src/domain/watch.ts` 1:1 (both run the cases in
//! `frontend/src/domain/watch-cases.json`), so a push from the server says what the page would have said.
//! [`WatchStore`] keeps each subscribed browser's watchlist, settings and rule state in `watch_state.json`.
use crate::state;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

pub const DEFAULT_STEP_PCT: f64 = 5.0;
/// Most items one browser may follow on the server.
pub const MAX_ITEMS: usize = 500;
/// Most browsers the server keeps (oldest updates are dropped first).
pub const MAX_SUBSCRIBERS: usize = 50;
/// A tab's watchlist item no tab mentioned for this long stops being collected.
pub const TAB_IDS_TTL_S: f64 = 30.0 * 86400.0;
const MAX_QUEUED: usize = 50;

/// JavaScript's `Math.round` (halves round up), so text and averages match the page exactly.
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// A rule with every part resolved.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Rule {
    pub target: Option<i64>,
    pub drop_pct: Option<f64>,
    pub below_usual_pct: Option<f64>,
    pub rise: bool,
    pub restock: bool,
    pub any_change: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Guards {
    pub cooldown_h: f64,
    pub min_qty: i64,
}

/// What the AH shows now: price 0 / quantity 0 = nothing listed.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Obs {
    pub price: i64,
    pub qty: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchState {
    pub price: Option<i64>,
    pub qty: i64,
    pub hi: Option<i64>,
    pub lo: Option<i64>,
    pub notified_at: Option<f64>,
    pub notified_price: Option<i64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AlertKind {
    Restock,
    Target,
    BelowUsual,
    Drop,
    Rise,
    Change,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Alert {
    pub kind: AlertKind,
    pub price: i64,
    pub qty: i64,
    pub from: Option<i64>,
    pub pct: Option<f64>,
}

fn at_or_below(p: i64, r: i64, pct: f64) -> bool {
    p as f64 * 100.0 <= r as f64 * (100.0 - pct)
}

fn at_or_above(p: i64, r: i64, pct: f64) -> bool {
    p as f64 * 100.0 >= r as f64 * (100.0 + pct)
}

fn listed(cur: Obs, g: Guards) -> bool {
    cur.price > 0 && cur.qty >= g.min_qty.max(1)
}

/// The alert this observation triggers (same precedence and dedupe as the page; see watch.ts).
pub fn evaluate(rule: &Rule, last: Option<&WatchState>, cur: Obs, usual: Option<i64>, now: f64, g: Guards) -> Option<Alert> {
    let is_listed = listed(cur, g);
    let step = rule.drop_pct.unwrap_or(DEFAULT_STEP_PCT);
    let cooling = last.and_then(|l| l.notified_at).is_some_and(|t| now - t < g.cooldown_h * 3600.0);
    let np = last.and_then(|l| l.notified_price);
    let deeper = np.is_some_and(|n| at_or_below(cur.price, n, step));
    let higher = np.is_some_and(|n| at_or_above(cur.price, n, step));
    let prev = last.and_then(|l| l.price);
    let mk = |kind: AlertKind, from: Option<i64>| Alert {
        kind,
        price: cur.price,
        qty: cur.qty,
        from,
        pct: from.filter(|f| *f != 0).map(|f| cur.price as f64 / f as f64 - 1.0),
    };

    if rule.restock && last.is_some() && prev.is_none() && is_listed && !cooling {
        return Some(mk(AlertKind::Restock, None));
    }
    if !is_listed {
        return None;
    }
    let down = |newly: bool| (newly || deeper) && (!cooling || deeper);

    if let Some(t) = rule.target.filter(|t| *t > 0)
        && cur.price <= t
        && down(prev.is_none_or(|p| p > t))
    {
        return Some(mk(AlertKind::Target, Some(t)));
    }
    if let (Some(pct), Some(u)) = (rule.below_usual_pct, usual.filter(|u| *u > 0))
        && at_or_below(cur.price, u, pct)
        && down(prev.is_none_or(|p| !at_or_below(p, u, pct)))
    {
        return Some(mk(AlertKind::BelowUsual, Some(u)));
    }
    if let (Some(d), Some(hi)) = (rule.drop_pct, last.and_then(|l| l.hi))
        && at_or_below(cur.price, hi, d)
        && (!cooling || deeper)
    {
        return Some(mk(AlertKind::Drop, Some(hi)));
    }
    if rule.rise
        && let (Some(d), Some(lo)) = (rule.drop_pct, last.and_then(|l| l.lo))
        && at_or_above(cur.price, lo, d)
        && (!cooling || higher)
    {
        return Some(mk(AlertKind::Rise, Some(lo)));
    }
    if rule.any_change
        && let Some(p) = prev
        && cur.price != p
    {
        return Some(mk(AlertKind::Change, Some(p)));
    }
    None
}

/// The state after this observation (and its alert, if one was sent).
pub fn advance(last: Option<&WatchState>, cur: Obs, alert: Option<&Alert>, now: f64, g: Guards) -> WatchState {
    let p = listed(cur, g).then_some(cur.price);
    let base = last.cloned().unwrap_or_default();
    if let (Some(_), Some(p)) = (alert, p) {
        return WatchState { price: Some(p), qty: cur.qty, hi: Some(p), lo: Some(p), notified_at: Some(now), notified_price: Some(p) };
    }
    WatchState {
        price: p,
        qty: cur.qty,
        hi: match p {
            Some(p) => Some(base.hi.map_or(p, |h| h.max(p))),
            None => base.hi,
        },
        lo: match p {
            Some(p) => Some(base.lo.map_or(p, |l| l.min(p))),
            None => base.lo,
        },
        notified_at: if alert.is_some() { Some(now) } else { base.notified_at },
        notified_price: base.notified_price,
    }
}

/// Minutes since midnight inside quiet hours [start, end) (wrapping past midnight); start == end = off.
pub fn in_quiet(minute: i64, start: i64, end: i64) -> bool {
    if start == end {
        return false;
    }
    if start < end { minute >= start && minute < end } else { minute >= start || minute < end }
}

/// Average unit price of the cheapest `n` units of an order book (`(price, quantity)` sorted by price).
pub fn basis_price(levels: &[(i64, i64)], n: i64) -> Option<i64> {
    let mut left = n.max(1);
    let (mut units, mut cost) = (0i64, 0f64);
    for &(price, qty) in levels {
        if qty <= 0 || price <= 0 {
            continue;
        }
        let take = left.min(qty);
        units += take;
        cost += take as f64 * price as f64;
        left -= take;
        if left == 0 {
            break;
        }
    }
    (units > 0).then(|| js_round(cost / units as f64) as i64)
}

fn grouped(n: i64) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

/// "14g 20s": the two largest coins that matter (gold only from 100 g), as the page shows prices.
pub fn coin_text(c: i64) -> String {
    let v = c.abs();
    if v >= 1_000_000 {
        return format!("{}g", grouped(js_round(v as f64 / 10000.0) as i64));
    }
    if v >= 10_000 {
        let s2 = js_round(v as f64 / 100.0) as i64;
        return if s2 % 100 != 0 { format!("{}g {}s", grouped(s2 / 100), s2 % 100) } else { format!("{}g", grouped(s2 / 100)) };
    }
    if v >= 100 {
        return if v % 100 != 0 { format!("{}s {}c", v / 100, v % 100) } else { format!("{}s", v / 100) };
    }
    format!("{v}c")
}

fn pct_text(p: Option<f64>) -> String {
    p.map_or(String::new(), |p| format!("{}%", js_round(p * 100.0).abs() as i64))
}

/// Notification title and body (the page builds the same text).
pub fn alert_text(name: &str, a: &Alert) -> (String, String) {
    let now = coin_text(a.price);
    let from = a.from.map(coin_text).unwrap_or_default();
    let pct = pct_text(a.pct);
    let body = match a.kind {
        AlertKind::Restock => format!("Back on the AH at {now}"),
        AlertKind::Target => format!("▼ {now} – at or below your target {from}"),
        AlertKind::BelowUsual => format!("▼ {now} – {pct} below the usual {from}"),
        AlertKind::Drop => format!("▼ {pct} to {now} (from {from})"),
        AlertKind::Rise => format!("▲ {pct} to {now} (from {from})"),
        AlertKind::Change => format!("{now} (was {from})"),
    };
    (name.to_string(), format!("{body} · {} listed", a.qty))
}

// ---------------------------------------------------------------- subscribers

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PushKeys {
    pub p256dh: String,
    pub auth: String,
}

/// The browser's `PushSubscription.toJSON()`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Subscription {
    pub endpoint: String,
    pub keys: PushKeys,
}

/// Watch key: `"123"` for the primary auction house, `"123@neutral"` for another one (state, tab and config ids).
pub fn wkey(id: i64, ah: &str) -> String {
    if ah.is_empty() { id.to_string() } else { format!("{id}@{ah}") }
}

/// `"123"` → (123, ""), `"123@neutral"` → (123, "neutral"); `None` for anything else.
pub fn parse_wkey(s: &str) -> Option<(i64, String)> {
    let (id, ah) = s.trim().split_once('@').unwrap_or((s.trim(), ""));
    let id: i64 = id.parse().ok().filter(|i| *i > 0)?;
    valid_house(ah).then(|| (id, ah.to_string()))
}

/// House keys are lowercase letters (empty = the primary house).
pub fn valid_house(ah: &str) -> bool {
    ah.len() <= 20 && ah.chars().all(|c| c.is_ascii_lowercase())
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SubItem {
    pub id: i64,
    /// Auction house key; empty = the primary house.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub ah: String,
    pub name: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub rule: Rule,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SubSettings {
    pub cooldown_h: f64,
    pub min_qty: i64,
    pub quiet_start: i64,
    pub quiet_end: i64,
    /// the browser's offset from UTC in minutes (east positive), for quiet hours
    pub utc_offset_min: i64,
    pub basis_units: i64,
    pub silent: bool,
    pub require_interaction: bool,
}

impl Default for SubSettings {
    fn default() -> Self {
        SubSettings {
            cooldown_h: 6.0,
            min_qty: 1,
            quiet_start: 0,
            quiet_end: 0,
            utc_offset_min: 0,
            basis_units: 1,
            silent: false,
            require_interaction: false,
        }
    }
}

impl SubSettings {
    pub fn guards(&self) -> Guards {
        Guards { cooldown_h: self.cooldown_h, min_qty: self.min_qty }
    }
}

/// `POST /push/subscribe` body.
#[derive(Clone, Debug, Deserialize)]
pub struct SubscribeRequest {
    pub subscription: Subscription,
    #[serde(default)]
    pub items: Vec<SubItem>,
    #[serde(default)]
    pub settings: SubSettings,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Queued {
    pub id: i64,
    pub title: String,
    pub body: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Subscriber {
    pub subscription: Subscription,
    pub items: Vec<SubItem>,
    pub settings: SubSettings,
    /// watch key ([`wkey`]) -> rule state
    #[serde(default)]
    pub state: BTreeMap<String, WatchState>,
    #[serde(default)]
    pub queued: Vec<Queued>,
    #[serde(default)]
    pub updated_at: f64,
}

/// One notification for one browser (the JSON the service worker reads).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub title: String,
    pub body: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// Auction house of the item (non-primary houses only), so a click opens the right house.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ah: Option<String>,
    pub silent: bool,
    pub require_interaction: bool,
}

/// What [`WatchStore::evaluate_all`] needs to know about an item right now.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Market {
    pub obs: Obs,
    pub usual: Option<i64>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct File {
    #[serde(default)]
    subscribers: Vec<Subscriber>,
    #[serde(default, rename = "tabIds")]
    tab_ids: BTreeMap<String, f64>,
}

#[derive(Debug, Default)]
pub struct WatchStore {
    path: Option<PathBuf>,
    pub subscribers: Vec<Subscriber>,
    /// `watchItems` from config.json as watch keys (history for the static site; no notifications)
    pub config_ids: Vec<String>,
    /// watch keys on the watchlists of open tabs (any delivery mode) -> last registered: history only, no notifications
    pub tab_ids: BTreeMap<String, f64>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum SubscribeError {
    BadEndpoint,
    TooManyItems,
}

impl std::error::Error for SubscribeError {}

impl std::fmt::Display for SubscribeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SubscribeError::BadEndpoint => write!(f, "subscription endpoint must be an https URL"),
            SubscribeError::TooManyItems => write!(f, "at most {MAX_ITEMS} items can be followed by push"),
        }
    }
}

impl WatchStore {
    pub fn new(path: Option<PathBuf>, config_ids: Vec<String>) -> Self {
        let f: File = path.as_deref().and_then(state::load).unwrap_or_default();
        WatchStore { path, subscribers: f.subscribers, config_ids, tab_ids: f.tab_ids }
    }

    pub fn save(&self) -> std::io::Result<()> {
        let Some(p) = &self.path else { return Ok(()) };
        state::save(p, &serde_json::json!({ "subscribers": self.subscribers, "tabIds": self.tab_ids }))
    }

    /// Add or update a browser (by endpoint). Rule state survives for items still followed.
    pub fn upsert(&mut self, req: SubscribeRequest, now: f64) -> Result<(), SubscribeError> {
        let ep = &req.subscription.endpoint;
        if !ep.starts_with("https://") || ep.len() > 2048 || ep.chars().any(char::is_whitespace) {
            return Err(SubscribeError::BadEndpoint);
        }
        if req.items.len() > MAX_ITEMS {
            return Err(SubscribeError::TooManyItems);
        }
        let mut seen = BTreeSet::new();
        let items: Vec<SubItem> = req
            .items
            .into_iter()
            .filter(|it| it.id > 0 && valid_house(&it.ah) && seen.insert(wkey(it.id, &it.ah)))
            .map(|mut it| {
                it.name = it.name.chars().take(120).collect();
                it.icon = it.icon.filter(|i| i.len() <= 100 && i.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
                it
            })
            .collect();
        let mut settings = req.settings;
        settings.cooldown_h = settings.cooldown_h.clamp(0.0, 24.0 * 7.0);
        settings.min_qty = settings.min_qty.clamp(1, 1_000_000);
        settings.basis_units = settings.basis_units.clamp(1, 1000);
        settings.quiet_start = settings.quiet_start.clamp(0, 1439);
        settings.quiet_end = settings.quiet_end.clamp(0, 1439);
        settings.utc_offset_min = settings.utc_offset_min.clamp(-14 * 60, 14 * 60);
        let keep: BTreeSet<String> = items.iter().map(|i| wkey(i.id, &i.ah)).collect();
        match self.subscribers.iter_mut().find(|s| s.subscription.endpoint == *ep) {
            Some(s) => {
                s.subscription = req.subscription;
                s.items = items;
                s.settings = settings;
                s.state.retain(|k, _| keep.contains(k));
                s.updated_at = now;
            }
            None => {
                self.subscribers.push(Subscriber {
                    subscription: req.subscription,
                    items,
                    settings,
                    state: BTreeMap::new(),
                    queued: Vec::new(),
                    updated_at: now,
                });
                if self.subscribers.len() > MAX_SUBSCRIBERS {
                    self.subscribers.sort_by(|a, b| b.updated_at.total_cmp(&a.updated_at));
                    self.subscribers.truncate(MAX_SUBSCRIBERS);
                }
            }
        }
        Ok(())
    }

    pub fn remove(&mut self, endpoint: &str) -> bool {
        let n = self.subscribers.len();
        self.subscribers.retain(|s| s.subscription.endpoint != endpoint);
        n != self.subscribers.len()
    }

    pub fn get(&self, endpoint: &str) -> Option<&Subscriber> {
        self.subscribers.iter().find(|s| s.subscription.endpoint == endpoint)
    }

    /// A tab's watchlist (several browsers may register): refreshes its ids, forgets ids no tab registered for
    /// [`TAB_IDS_TTL_S`], keeps the [`MAX_ITEMS`] most recent. Returns whether the id set changed.
    pub fn register_tab_ids(&mut self, keys: &[String], now: f64) -> bool {
        let before: Vec<String> = self.tab_ids.keys().cloned().collect();
        for (id, ah) in keys.iter().filter_map(|k| parse_wkey(k)).take(MAX_ITEMS) {
            self.tab_ids.insert(wkey(id, &ah), now);
        }
        self.tab_ids.retain(|_, t| now - *t <= TAB_IDS_TTL_S);
        if self.tab_ids.len() > MAX_ITEMS {
            let mut by_age: Vec<(String, f64)> = self.tab_ids.iter().map(|(k, v)| (k.clone(), *v)).collect();
            by_age.sort_by(|a, b| b.1.total_cmp(&a.1));
            self.tab_ids = by_age.into_iter().take(MAX_ITEMS).collect();
        }
        !self.tab_ids.keys().eq(before.iter())
    }

    /// Items to collect history for: everything any browser follows, the tabs' watchlists and `watchItems`.
    pub fn ids(&self) -> Vec<i64> {
        let mut s: BTreeSet<i64> = self.keys().iter().filter_map(|k| parse_wkey(k)).map(|k| k.0).collect();
        s.retain(|i| *i > 0);
        s.into_iter().collect()
    }

    /// Every watch key (config, open tabs, push subscribers).
    pub fn keys(&self) -> BTreeSet<String> {
        let mut s: BTreeSet<String> = self.config_ids.iter().chain(self.tab_ids.keys()).cloned().collect();
        for sub in &self.subscribers {
            s.extend(sub.items.iter().map(|i| wkey(i.id, &i.ah)));
        }
        s
    }

    /// Item ids watched on house `house` (`primary` = the primary house's key, which owns the plain-id keys).
    pub fn ids_for(&self, house: &str, primary: &str) -> Vec<i64> {
        let mut s: BTreeSet<i64> = BTreeSet::new();
        for (id, ah) in self.keys().iter().filter_map(|k| parse_wkey(k)) {
            if (if ah.is_empty() { primary } else { ah.as_str() }) == house {
                s.insert(id);
            }
        }
        s.into_iter().collect()
    }

    /// Run every browser's rules on a new snapshot. `market(id, basis_units)` = what the AH shows (None = no data, item
    /// skipped). Advances the rule state and returns the messages to send per subscription; alerts during a browser's
    /// quiet hours are held and summed up in one message on the first run after them.
    /// Only items on house `house` are judged (`primary` = the primary house's key; `house_name` = the name shown in
    /// alerts, `None` for the primary house).
    pub fn evaluate_all(
        &mut self,
        now: f64,
        house: &str,
        primary: &str,
        house_name: Option<&str>,
        market: impl Fn(i64, i64) -> Option<Market>,
    ) -> Vec<(Subscription, Vec<Message>)> {
        let mut out = Vec::new();
        for sub in &mut self.subscribers {
            let st = sub.settings.clone();
            let g = st.guards();
            let msg = |title: String, body: String, id: Option<i64>, icon: Option<String>, ah: Option<String>| Message {
                title,
                body,
                id,
                icon,
                ah,
                silent: st.silent,
                require_interaction: st.require_interaction,
            };
            let mut fresh = Vec::new();
            for it in &sub.items {
                if (if it.ah.is_empty() { primary } else { it.ah.as_str() }) != house {
                    continue;
                }
                let Some(m) = market(it.id, st.basis_units) else { continue };
                let k = wkey(it.id, &it.ah);
                let last = sub.state.get(&k);
                let a = evaluate(&it.rule, last, m.obs, m.usual, now, g);
                let next = advance(last, m.obs, a.as_ref(), now, g);
                sub.state.insert(k, next);
                if let Some(a) = a {
                    let name = house_name.map_or_else(|| it.name.clone(), |h| format!("{} ({h})", it.name));
                    let (title, body) = alert_text(&name, &a);
                    fresh.push((it.id, it.icon.clone(), title, body));
                }
            }
            let ah = house_name.map(|_| house.to_string());
            let minute = ((now / 60.0).floor() as i64 + st.utc_offset_min).rem_euclid(1440);
            if in_quiet(minute, st.quiet_start, st.quiet_end) {
                sub.queued.extend(fresh.into_iter().map(|(id, _, title, body)| Queued { id, title, body }));
                let n = sub.queued.len();
                if n > MAX_QUEUED {
                    sub.queued.drain(..n - MAX_QUEUED);
                }
                continue;
            }
            let mut msgs = Vec::new();
            if !sub.queued.is_empty() {
                let held = std::mem::take(&mut sub.queued);
                let mut lines: Vec<String> = held.iter().take(4).map(|q| format!("{}: {}", q.title, q.body)).collect();
                if held.len() > 4 {
                    lines.push(format!("…and {} more", held.len() - 4));
                }
                let title = format!("{} price alert{} during quiet hours", held.len(), if held.len() > 1 { "s" } else { "" });
                msgs.push(msg(title, lines.join("\n"), None, None, None));
            }
            msgs.extend(fresh.into_iter().map(|(id, icon, title, body)| msg(title, body, Some(id), icon, ah.clone())));
            if !msgs.is_empty() {
                out.push((sub.subscription.clone(), msgs));
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    const CASES: &str = include_str!("../../../../frontend/src/domain/watch-cases.json");

    fn cases() -> Value {
        serde_json::from_str(CASES).expect("watch-cases.json")
    }

    fn from<T: serde::de::DeserializeOwned>(v: &Value) -> T {
        serde_json::from_value(v.clone()).expect("case value")
    }

    #[test]
    fn evaluate_matches_the_page() {
        for c in cases()["evaluate"].as_array().expect("cases") {
            let name = c["name"].as_str().expect("name");
            let rule: Rule = from(&c["rule"]);
            let g = Guards {
                cooldown_h: c["guards"]["cooldownH"].as_f64().unwrap_or(6.0),
                min_qty: c["guards"]["minQty"].as_i64().unwrap_or(1),
            };
            let last: Option<WatchState> = from(&c["last"]);
            let cur: Obs = from(&c["cur"]);
            let now = c["now"].as_f64().unwrap_or(1000.0);
            let usual = c["usual"].as_i64();
            let a = evaluate(&rule, last.as_ref(), cur, usual, now, g);
            let kind = a.as_ref().map(|a| serde_json::to_value(a.kind).expect("kind"));
            assert_eq!(kind.unwrap_or(Value::Null), c["expect"], "{name}");
            if let Some(f) = c.get("from") {
                assert_eq!(a.as_ref().and_then(|a| a.from), f.as_i64(), "{name}: from");
            }
            if let Some(p) = c.get("pct").and_then(Value::as_f64) {
                assert!((a.as_ref().and_then(|a| a.pct).expect("pct") - p).abs() < 1e-9, "{name}: pct");
            }
            if let Some(st) = c.get("state") {
                assert_eq!(advance(last.as_ref(), cur, a.as_ref(), now, g), from::<WatchState>(st), "{name}: state");
            }
        }
    }

    #[test]
    fn helpers_match_the_page() {
        let c = cases();
        for q in c["quiet"].as_array().expect("quiet") {
            let r = in_quiet(q["minute"].as_i64().expect("m"), q["start"].as_i64().expect("s"), q["end"].as_i64().expect("e"));
            assert_eq!(Value::Bool(r), q["expect"], "{q}");
        }
        for b in c["basis"].as_array().expect("basis") {
            let levels: Vec<(i64, i64)> = b["levels"]
                .as_array()
                .expect("levels")
                .iter()
                .map(|l| (l["price"].as_i64().expect("p"), l["quantity"].as_i64().expect("q")))
                .collect();
            assert_eq!(basis_price(&levels, b["n"].as_i64().expect("n")), b["expect"].as_i64(), "{b}");
        }
        for pair in c["coins"].as_array().expect("coins") {
            assert_eq!(coin_text(pair[0].as_i64().expect("c")), pair[1].as_str().expect("t"));
        }
        for t in c["text"].as_array().expect("text") {
            let a: Alert = from(&t["alert"]);
            let (title, body) = alert_text(t["name"].as_str().expect("name"), &a);
            assert_eq!((title.as_str(), body.as_str()), (t["title"].as_str().expect("t"), t["body"].as_str().expect("b")));
        }
    }

    fn req(endpoint: &str, items: Value, settings: Value) -> SubscribeRequest {
        serde_json::from_value(json!({
            "subscription": {"endpoint": endpoint, "keys": {"p256dh": "k", "auth": "a"}},
            "items": items,
            "settings": settings,
        }))
        .expect("request")
    }

    #[test]
    fn store_upsert_keeps_state_and_round_trips() {
        let dir = std::env::temp_dir().join(format!("profcost-watch-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("dir");
        let path = dir.join("watch_state.json");
        let mut s = WatchStore::new(Some(path.clone()), vec!["7".into(), "3".into()]);
        assert_eq!(s.upsert(req("http://x", json!([]), json!({})), 0.0), Err(SubscribeError::BadEndpoint));
        let items = json!([{"id": 3, "name": "A", "rule": {"target": 100}}, {"id": 5, "name": "B"}, {"id": 5, "name": "dup"}]);
        s.upsert(req("https://push.example/1", items, json!({"cooldownH": 2})), 1.0).expect("upsert");
        assert_eq!(s.subscribers[0].items.len(), 2);
        assert_eq!(s.ids(), vec![3, 5, 7]);
        let m = |id: i64, _units: i64| (id == 3).then_some(Market { obs: Obs { price: 90, qty: 2 }, usual: None });
        let out = s.evaluate_all(10.0, "alliance", "alliance", None, m);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].1[0].body, "▼ 90c – at or below your target 1s · 2 listed");
        assert_eq!(out[0].1[0].id, Some(3));
        // same price again: nothing new
        assert!(s.evaluate_all(20.0, "alliance", "alliance", None, m).is_empty());
        // update drops item 5's state, keeps item 3's
        s.upsert(req("https://push.example/1", json!([{"id": 3, "name": "A", "rule": {"target": 100}}]), json!({})), 2.0).expect("upsert");
        assert!(s.subscribers[0].state.contains_key("3"));
        // tab watchlists add history-only ids
        let k = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert!(s.register_tab_ids(&k(&["9", "0", "-1", "9", "x@Bad"]), 100.0));
        assert!(s.register_tab_ids(&k(&["3"]), 200.0)); // another browser: union
        assert!(!s.register_tab_ids(&k(&["3", "9"]), 300.0));
        assert_eq!(s.tab_ids.keys().cloned().collect::<Vec<_>>(), k(&["3", "9"]));
        assert_eq!(s.ids(), vec![3, 7, 9]);
        s.save().expect("save");
        let back = WatchStore::new(Some(path), vec![]);
        assert_eq!(back.subscribers, s.subscribers);
        assert_eq!(back.tab_ids, s.tab_ids);
        // not registered for 30 days: dropped
        let mut s2 = WatchStore::new(None, vec![]);
        s2.register_tab_ids(&k(&["1"]), 0.0);
        assert!(s2.register_tab_ids(&k(&["2"]), TAB_IDS_TTL_S + 1.0));
        assert_eq!(s2.tab_ids.keys().cloned().collect::<Vec<_>>(), k(&["2"]));
        assert!(s.remove("https://push.example/1"));
        assert!(!s.remove("https://push.example/1"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn quiet_hours_hold_and_summarize() {
        let mut s = WatchStore::new(None, vec![]);
        // quiet 00:00-01:00 UTC+60 min → 23:00-00:00 UTC
        let settings = json!({"quietStart": 0, "quietEnd": 60, "utcOffsetMin": 60, "cooldownH": 0});
        s.upsert(req("https://push.example/q", json!([{"id": 1, "name": "A", "rule": {"anyChange": true}}]), settings), 0.0)
            .expect("upsert");
        let at = |p: i64| move |_: i64, _: i64| Some(Market { obs: Obs { price: p, qty: 1 }, usual: None });
        let t0 = 86400.0 * 10.0 + 23.0 * 3600.0; // 23:00 UTC = 00:00 local: quiet
        assert!(s.evaluate_all(t0, "a", "a", None, at(100)).is_empty());
        assert!(s.evaluate_all(t0 + 600.0, "a", "a", None, at(110)).is_empty());
        assert_eq!(s.subscribers[0].queued.len(), 1);
        let out = s.evaluate_all(t0 + 3600.0, "a", "a", None, at(120)); // 01:00 local: summary + the new alert
        let msgs = &out[0].1;
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].title, "1 price alert during quiet hours");
        assert_eq!(msgs[0].body, "A: 1s 10c (was 1s) · 1 listed");
        assert_eq!(msgs[1].body, "1s 20c (was 1s 10c) · 1 listed");
        assert!(s.subscribers[0].queued.is_empty());
    }

    #[test]
    fn items_per_auction_house() {
        assert_eq!(parse_wkey("12@neutral"), Some((12, "neutral".into())));
        assert_eq!(parse_wkey(" 12 "), Some((12, String::new())));
        assert_eq!(parse_wkey("12@Neutral"), None);
        assert_eq!(parse_wkey("0"), None);
        assert_eq!(wkey(12, ""), "12");
        let mut s = WatchStore::new(None, vec!["4@neutral".into()]);
        let items = json!([{"id": 3, "name": "Bar", "rule": {"target": 100}}, {"id": 3, "ah": "neutral", "name": "Bar", "rule": {"target": 100}},
                           {"id": 3, "ah": "neutral", "name": "dup"}, {"id": 8, "ah": "BAD", "name": "x"}]);
        s.upsert(req("https://push.example/n", items, json!({"cooldownH": 0})), 0.0).expect("upsert");
        assert_eq!(s.subscribers[0].items.len(), 2);
        assert_eq!(s.ids_for("alliance", "alliance"), vec![3]);
        assert_eq!(s.ids_for("neutral", "alliance"), vec![3, 4]);
        let m = |_: i64, _: i64| Some(Market { obs: Obs { price: 90, qty: 2 }, usual: None });
        let out = s.evaluate_all(10.0, "neutral", "alliance", Some("Blackwater"), m);
        assert_eq!(out[0].1.len(), 1);
        assert_eq!(out[0].1[0].title, "Bar (Blackwater)");
        assert_eq!(out[0].1[0].ah.as_deref(), Some("neutral"));
        assert!(s.subscribers[0].state.contains_key("3@neutral") && !s.subscribers[0].state.contains_key("3"));
        let out = s.evaluate_all(10.0, "alliance", "alliance", None, m);
        assert_eq!((out[0].1[0].title.as_str(), out[0].1[0].ah.clone()), ("Bar", None));
        // old files: integer-keyed state and tab ids still load
        let f: File = serde_json::from_value(json!({"subscribers": [], "tabIds": {"5": 1.0}})).expect("file");
        assert_eq!(f.tab_ids.keys().cloned().collect::<Vec<_>>(), vec!["5".to_string()]);
    }
}
