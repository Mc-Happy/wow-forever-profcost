//! Every proxy route (`Handler.do_GET` in proxy.py) as a transport-free function: the Axum server and the static
//! build both call [`route`], so the live site and the GitHub Pages snapshot cannot drift apart.
use crate::app::{App, House, TTL_AH, TTL_HISTORY};
use profcost_clients::HttpError;
use profcost_clients::wowhead::{self, ENDPOINTS, TTL_WOWHEAD};
use profcost_core::{clock, py};
use regex::Regex;
use serde_json::{Value, json};
use std::sync::LazyLock;

pub const JSON: &str = "application/json; charset=utf-8";

/// A response before it hits the wire.
#[derive(Debug, Clone)]
pub struct Reply {
    pub status: u16,
    pub ctype: &'static str,
    pub body: Vec<u8>,
    pub headers: Vec<(&'static str, String)>,
}

impl Reply {
    pub(crate) fn raw(status: u16, body: Vec<u8>) -> Reply {
        Reply { status, ctype: JSON, body, headers: Vec::new() }
    }
    pub(crate) fn json(status: u16, v: &Value) -> Reply {
        Reply::raw(status, serde_json::to_vec(v).expect("json"))
    }
    fn header(mut self, k: &'static str, v: impl Into<Option<String>>) -> Reply {
        if let Some(v) = v.into() {
            self.headers.push((k, v));
        }
        self
    }
    pub fn x_cache(&self) -> Option<&str> {
        self.headers.iter().find(|h| h.0 == "X-Cache").map(|h| h.1.as_str())
    }
}

/// `urllib.parse.parse_qs`: decoded, blank values dropped, values grouped per key (insertion order).
pub fn parse_qs(raw: &str) -> Vec<(String, Vec<String>)> {
    let mut out: Vec<(String, Vec<String>)> = Vec::new();
    for (k, v) in form_urlencoded::parse(raw.as_bytes()) {
        if v.is_empty() {
            continue;
        }
        match out.iter_mut().find(|(key, _)| *key == k) {
            Some((_, vals)) => vals.push(v.into_owned()),
            None => out.push((k.into_owned(), vec![v.into_owned()])),
        }
    }
    out
}

fn first<'a>(q: &'a [(String, Vec<String>)], key: &str) -> &'a str {
    q.iter().find(|(k, _)| k == key).and_then(|(_, v)| v.first()).map_or("", String::as_str)
}

/// Python `x.strip().isdigit()` (ASCII digits are what the page sends).
fn is_digit_id(x: &str) -> bool {
    let t = x.trim();
    !t.is_empty() && t.chars().all(|c| c.is_ascii_digit())
}

static WH_EP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/wh/(\w+)$").expect("re"));
static WH_ITEM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/wh/item/(\d+)$").expect("re"));
static WH_SPELL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/wh/spell/(\d+)$").expect("re"));
static WH_TIP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/wh/tip/(spell|item)/(\d+)$").expect("re"));
static BNET_CHAR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/bnet/character/([^/]+)$").expect("re"));
static BNET_HIST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/bnet/history/([^/]+)$").expect("re"));
static AH_NOW: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/ah/items/(\d+)/now\.json$").expect("re"));
static AH_HOURLY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/ah/items/(\d+)/hourly\.json$").expect("re"));

/// `"{type(e).__name__}: {e}"` as the Python proxy reports upstream failures.
fn upstream_error(e: &HttpError) -> Reply {
    let kind = match e {
        HttpError::Offline(_) => "Offline",
        HttpError::Request(r) if r.is_timeout() => "TimeoutError",
        HttpError::Request(_) => "URLError",
        HttpError::Header(_) => "ValueError",
    };
    Reply::json(502, &json!({"error": format!("{kind}: {e}")}))
}

/// Routes whose data belongs to one auction house (`?ah=<key>`; missing = the primary house).
fn house_scoped(path: &str) -> bool {
    (path.starts_with("/ah/") && path != "/ah/status" && path != "/ah/houses")
        || path.starts_with("/market/")
        || path.starts_with("/tracker/")
        || path == "/bnet/status"
}

pub async fn route(app: &App, path: &str, raw_query: &str) -> Reply {
    let mut q = parse_qs(raw_query);
    let refresh = first(&q, "refresh") == "1";
    let ah = first(&q, "ah").to_string();
    q.retain(|(k, _)| k != "refresh" && k != "ah");
    let Some(house) = app.house(&ah) else {
        return Reply::json(404, &json!({"error": "unknown auction house", "ah": ah})).header("Cache-Control", "no-store".to_string());
    };
    if !ah.is_empty() && !house_scoped(path) {
        return Reply::json(400, &json!({"error": "this route is not per auction house"})).header("Cache-Control", "no-store".to_string());
    }
    match route_inner(app, house, path, &q, refresh).await {
        Ok(r) => r,
        Err(e) => upstream_error(&e),
    }
    .header("Cache-Control", "no-store".to_string())
}

async fn route_inner(app: &App, h: &House, path: &str, q: &[(String, Vec<String>)], refresh: bool) -> Result<Reply, HttpError> {
    if path == "/" || path == "/index.html" || path == "/legacy.html" {
        // the React build when present; the legacy single-file page at /legacy.html (and at / without a build)
        let file = match (&app.web, path) {
            (Some(web), "/" | "/index.html") => web.join("index.html"),
            _ => app.root.join("index.html"),
        };
        return Ok(match std::fs::read(file) {
            Ok(b) => Reply { status: 200, ctype: "text/html; charset=utf-8", body: b, headers: Vec::new() },
            Err(e) => Reply::json(502, &json!({"error": format!("FileNotFoundError: {e}")})),
        });
    }
    if let Some(r) = app.web.as_deref().and_then(|web| static_file(web, path)) {
        return Ok(r);
    }
    if path == "/ah/status" {
        return Ok(Reply::json(200, &app.http.rate().to_json()));
    }
    if path == "/ah/houses" {
        return Ok(Reply::json(200, &app.houses_json()));
    }
    if path == "/questie/levels" {
        // QuestieDB quest levels by name, for the Gear tab's "recommended level" hints (public, no character data)
        return Ok(match app.questie().await {
            Some(db) => Reply::json(200, &json!({"source": format!("QuestieDB {}", db.version), "quests": db.quest_levels()})),
            None => Reply::json(503, &json!({"error": "QuestieDB unavailable"})),
        });
    }
    if let Some(m) = WH_EP.captures(path)
        && ENDPOINTS.contains(&&m[1])
    {
        let pairs: Vec<(String, String)> = q.iter().map(|(k, v)| (k.clone(), v[0].clone())).collect();
        let url = wowhead::guide_url(&m[1], &pairs);
        let headers = [("Accept", "application/json".to_string()), ("X-Requested-With", "XMLHttpRequest".to_string())];
        return proxy(app, &url, &headers, TTL_WOWHEAD, refresh, false).await;
    }
    if let Some(m) = WH_ITEM.captures(path) {
        let id: i64 = m[1].parse().unwrap_or(0);
        let r = wowhead::item_info(&app.cache, &app.http, id, refresh).await?;
        return Ok(lookup_reply(r, id));
    }
    if let Some(m) = WH_SPELL.captures(path) {
        let id: i64 = m[1].parse().unwrap_or(0);
        let r = wowhead::spell_info(&app.cache, &app.http, id, refresh).await?;
        return Ok(lookup_reply(r, id));
    }
    if let Some(m) = WH_TIP.captures(path) {
        let id: i64 = m[2].parse().unwrap_or(0);
        let kind = wowhead::TipKind::parse(&m[1]).expect("regex");
        let r = wowhead::tooltip_text(&app.cache, &app.http, kind, id, refresh).await?;
        return Ok(lookup_reply(r, id));
    }
    if let Some(m) = BNET_CHAR.captures(path) {
        return Ok(character(app, &m[1], refresh).await);
    }
    if let Some(m) = BNET_HIST.captures(path) {
        return Ok(history(app, &m[1]));
    }
    if path == "/watch/register" {
        // watch keys: 123 (primary house) or 123@neutral
        let keys: Vec<String> = first(q, "ids").split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect();
        return Ok(crate::watch::register(app, &keys));
    }
    if path == "/push/key" {
        return Ok(crate::watch::key(app));
    }
    if path == "/wh/search" {
        let q = first(q, "q").trim().to_string();
        if q.chars().count() < 2 {
            return Ok(Reply::json(200, &json!([])));
        }
        let r = wowhead::search(&app.cache, &app.http, &q, refresh).await?;
        return Ok(match r.body {
            Some(b) if r.status == 200 => Reply::raw(200, b).header("X-Cache", if r.hit { "HIT" } else { "MISS" }.to_string()),
            _ => Reply::json(502, &json!({"error": format!("Wowhead search: upstream HTTP {}", r.status)})),
        });
    }
    if path == "/tracker/register" {
        let ids: Vec<i64> = first(q, "ids").split(',').filter(|x| is_digit_id(x)).filter_map(|x| x.trim().parse().ok()).collect();
        let mut tracker = h.tracker.lock().expect("tracker");
        tracker.register(&ids, None);
        let new = ids.iter().filter(|i| tracker.stats(**i).is_none()).count();
        let tracked = tracker.tracked_ids(app.cfg.tracker_max_items, 7.0, None, app.cfg.market_track_max).len();
        drop(tracker);
        if new > 0 {
            let mut ti = h.tracker_info.lock().expect("tracker info");
            ti.new_pending = true; // poll just these soon (never a full round)
            let now = clock::now();
            ti.next_poll = Some(ti.next_poll.filter(|t| *t != 0.0).unwrap_or(now).min(now + 5.0));
        }
        return Ok(Reply::json(200, &json!({"tracked": tracked, "new": new, "enabled": app.cfg.tracker_enabled})));
    }
    if path == "/tracker/stats" {
        let ids: Vec<&str> = first(q, "ids").split(',').filter(|x| is_digit_id(x)).collect();
        let use_bnet = h.auctions.as_ref().is_some_and(|a| a.lock().expect("auctions").observed_hours() > 0.0);
        let mut out = serde_json::Map::new();
        for raw in ids {
            let id: i64 = raw.trim().parse().unwrap_or(0);
            let v = if use_bnet { h.auctions.as_ref().and_then(|a| a.lock().expect("auctions").stats(id)) } else { None }
                .or_else(|| h.tracker.lock().expect("tracker").stats(id));
            out.insert(raw.to_string(), v.unwrap_or(Value::Null));
        }
        return Ok(Reply::json(200, &Value::Object(out)));
    }
    if path == "/bnet/status" {
        return Ok(Reply::json(200, &app.bnet_status(h).await));
    }
    if path == "/tracker/status" {
        return Ok(Reply::json(200, &app.tracker_status(h)));
    }
    if path == "/market/ids" {
        return Ok(Reply::json(200, &h.market.lock().expect("market").ids()));
    }
    if path == "/market/series" {
        let market = h.market.lock().expect("market");
        let out: serde_json::Map<String, Value> = first(q, "ids")
            .split(',')
            .filter(|x| is_digit_id(x))
            .take(2000)
            .map(|raw| (raw.to_string(), market.compact(raw.trim().parse().unwrap_or(0)).unwrap_or(Value::Null)))
            .collect();
        return Ok(Reply::json(200, &Value::Object(out)));
    }
    if path == "/market/status" {
        return Ok(Reply::json(200, &app.market_status(h)));
    }
    let realm = app.realm_url(h);
    if path == "/ah/items.json" {
        return proxy(app, &format!("{realm}/items.json"), &app.ah_headers(), TTL_AH, refresh, true).await;
    }
    if let Some(m) = AH_NOW.captures(path) {
        let id: i64 = m[1].parse().unwrap_or(0);
        if h.healthy()
            && let Some(book) = h.auctions.as_ref().and_then(|a| a.lock().expect("auctions").book(id))
        {
            return Ok(Reply::json(200, &book).header("X-Cache", "BLIZZARD".to_string())); // live Blizzard snapshot: 0 points
        }
        return proxy(app, &format!("{realm}/items/{}/now.json", &m[1]), &app.ah_headers(), TTL_AH, refresh, true).await;
    }
    if let Some(m) = AH_HOURLY.captures(path) {
        if !refresh {
            let ser = h.market.lock().expect("market").series(m[1].parse().unwrap_or(0));
            if let Some(ser) = ser.filter(|s| s["result"]["fresh"] == Value::Bool(true)) {
                return Ok(Reply::json(200, &ser).header("X-Cache", "MARKET".to_string())); // kept fresh by the collector
            }
            if first(q, "local") == "1" {
                return Ok(Reply::json(404, &json!({"error": "not collected yet"})));
            }
        }
        return proxy(app, &format!("{realm}/items/{}/hourly.json", &m[1]), &app.ah_headers(), TTL_HISTORY, refresh, true).await;
    }
    Ok(Reply::json(404, &json!({"error": "not found"})))
}

/// A file of the frontend build (assets, favicon); None for anything outside it or not a file.
fn static_file(web: &std::path::Path, path: &str) -> Option<Reply> {
    let rel = path.trim_start_matches('/');
    if rel.is_empty() || rel.split('/').any(|seg| seg.is_empty() || seg == "." || seg == ".." || seg.contains('\\')) {
        return None;
    }
    let base = web.canonicalize().ok()?;
    let file = base.join(rel).canonicalize().ok()?;
    if !file.starts_with(&base) || !file.is_file() {
        return None;
    }
    let ctype = match file.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "ico" => "image/x-icon",
        "json" | "map" => "application/json; charset=utf-8",
        "html" => "text/html; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    };
    let body = std::fs::read(&file).ok()?;
    Some(Reply { status: 200, ctype, body, headers: Vec::new() })
}

fn lookup_reply(r: wowhead::Lookup, id: i64) -> Reply {
    match r.body {
        Some(b) if r.status == 200 => Reply::raw(200, b).header("X-Cache", if r.hit { "HIT" } else { "MISS" }.to_string()),
        _ => Reply::json(r.status, &json!({"error": format!("upstream HTTP {}", r.status), "id": id})),
    }
}

/// Percent-decode one path segment.
fn decode_segment(seg: &str) -> String {
    let bytes = seg.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Ok(b) = u8::from_str_radix(std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("zz"), 16)
        {
            out.push(b);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub const TTL_CHARACTER: f64 = 30.0 * 60.0;

/// `/bnet/character/{first-surname}`: the Forever character profile bundle, cached 30 min.
async fn character(app: &App, raw: &str, refresh: bool) -> Reply {
    let Some(slug) = profcost_clients::bnet::character_slug(&decode_segment(raw)) else {
        return Reply::json(400, &json!({"error": "expected a first name and a surname, e.g. Mirelle Hartwood"}));
    };
    let key = format!("bnet:character:{slug}");
    if !refresh && let Some(hit) = app.cache.get(&key, TTL_CHARACTER) {
        return Reply::raw(200, hit.body).header("X-Cache", "HIT".to_string()).header("X-Fetched-At", py::iso(hit.ts));
    }
    let Some(bnet) = &app.bnet else {
        return Reply::json(503, &json!({"error": "Battle.net API is not configured (bnetEnabled + credentials)"}));
    };
    let res = bnet.lock().await.character(&app.http, &slug).await;
    match res {
        Ok(Some(mut v)) => {
            record_history(app, &slug, &v);
            // the completed-quest list feeds the history; the bundle (cached, published sealed) keeps the count and
            // the ids (the party quest status needs them), not the names
            if let Some(q) = v["extra"]["quests"].as_array() {
                let done: Vec<Value> = q.iter().filter_map(|p| p.get(0).cloned()).collect();
                v["extra"]["quests"] = q.len().into();
                v["extra"]["done"] = done.into();
            }
            if let Some(qi) = quest_info(app, &v).await {
                v["questInfo"] = qi;
            }
            let body = serde_json::to_vec(&v).expect("json");
            let _ = app.cache.put(&key, &body, 200);
            Reply::raw(200, body).header("X-Cache", "MISS".to_string()).header("X-Fetched-At", py::iso(clock::now()))
        }
        Ok(None) => {
            Reply::json(404, &json!({"error": "character not found - profiles appear from level 10 after logging out", "slug": slug}))
        }
        Err(e) => Reply::json(502, &json!({"error": format!("Battle.net: {e}")})),
    }
}

pub const TTL_QUEST_AREAS: f64 = 7.0 * 86400.0;

/// QuestieDB details for the character's quests in progress and their chains (`{"quests": {id: quest}, "zones":
/// {id: name}, "source"}`); `None` without quests in progress or without the database.
async fn quest_info(app: &App, bundle: &Value) -> Option<Value> {
    let active: Vec<i64> = bundle["extra"]["active"].as_array()?.iter().filter_map(|p| p.get(0).and_then(Value::as_i64)).collect();
    if active.is_empty() {
        return None;
    }
    let db = app.questie().await?;
    let quests = db.party_quests(&active);
    // zone names for the quests and their givers / enders
    let mut zones = std::collections::BTreeSet::new();
    for q in quests.as_object()?.values() {
        zones.extend(q["z"].as_i64());
        for k in ["start", "end"] {
            for a in q[k].as_array().into_iter().flatten() {
                zones.extend(a["at"].as_array().into_iter().flatten().filter_map(|p| p.get(0).and_then(Value::as_i64)));
            }
        }
    }
    let areas = static_names(app, StaticIndex::QuestAreas).await.unwrap_or_default();
    let names: serde_json::Map<String, Value> = zones
        .iter()
        .filter_map(|z| {
            let name = areas.get(&z.to_string()).cloned().or_else(|| db.zone_name(*z).map(Value::from))?;
            Some((z.to_string(), name))
        })
        .collect();
    // reputation reward faction names
    let reps: std::collections::BTreeSet<i64> = quests
        .as_object()?
        .values()
        .flat_map(|q| q["rep"].as_array().cloned().unwrap_or_default())
        .filter_map(|r| r.get(0).and_then(Value::as_i64))
        .collect();
    let factions: serde_json::Map<String, Value> = if reps.is_empty() {
        serde_json::Map::new()
    } else {
        let all = static_names(app, StaticIndex::Factions).await.unwrap_or_default();
        reps.iter().filter_map(|f| Some((f.to_string(), all.get(&f.to_string())?.clone()))).collect()
    };
    Some(json!({"quests": quests, "zones": names, "factions": factions, "source": format!("QuestieDB {}", db.version)}))
}

#[derive(Clone, Copy)]
enum StaticIndex {
    QuestAreas,
    Factions,
}

/// Blizzard's quest areas / reputation factions (`{id: name}`), cached a week.
async fn static_names(app: &App, which: StaticIndex) -> Option<serde_json::Map<String, Value>> {
    let key = match which {
        StaticIndex::QuestAreas => "bnet:quest-areas",
        StaticIndex::Factions => "bnet:rep-factions",
    };
    if let Some(hit) = app.cache.get(key, TTL_QUEST_AREAS) {
        return serde_json::from_slice(&hit.body).ok();
    }
    let bnet = app.bnet.as_ref()?;
    let got = {
        let mut b = bnet.lock().await;
        match which {
            StaticIndex::QuestAreas => b.quest_areas(&app.http).await,
            StaticIndex::Factions => b.reputation_factions(&app.http).await,
        }
    };
    match got {
        Ok(Value::Object(m)) => {
            let _ = app.cache.put(key, &serde_json::to_vec(&m).expect("json"), 200);
            Some(m)
        }
        Ok(_) => None,
        Err(e) => {
            tracing::warn!("{key}: {e}");
            app.cache.get(key, f64::INFINITY).and_then(|h| serde_json::from_slice(&h.body).ok())
        }
    }
}

/// Add a fresh profile to the character history - only for the configured (party) characters, never for lookups.
fn record_history(app: &App, slug: &str, bundle: &Value) {
    if !app.cfg.characters.iter().any(|c| c == slug) {
        return;
    }
    if let Err(e) = app.charlog.lock().expect("charlog").record(slug, bundle) {
        tracing::warn!("character history: {e}");
    }
}

/// `/bnet/history/{first-surname}`: a configured character's change log (local server; the static site has it sealed).
fn history(app: &App, raw: &str) -> Reply {
    let Some(slug) = profcost_clients::bnet::character_slug(&decode_segment(raw)) else {
        return Reply::json(400, &json!({"error": "expected a first name and a surname"}));
    };
    if !app.cfg.characters.contains(&slug) {
        return Reply::json(404, &json!({"error": "no history for this character"}));
    }
    let log = app.charlog.lock().expect("charlog").log(&slug);
    Reply::json(200, &serde_json::to_value(log).expect("json"))
}

/// Cached upstream GET (`Handler.proxy`).
async fn proxy(app: &App, url: &str, headers: &[(&str, String)], ttl: f64, refresh: bool, ah: bool) -> Result<Reply, HttpError> {
    if !refresh && let Some(hit) = app.cache.get(url, ttl) {
        let remaining = if ah { app.http.rate().remaining.map(|r| r.to_string()) } else { None };
        return Ok(Reply::raw(200, hit.body)
            .header("X-Cache", "HIT".to_string())
            .header("X-Fetched-At", py::iso(hit.ts))
            .header("X-RateLimit-Remaining", remaining));
    }
    let resp = app.http.get(url, headers).await?;
    if ah {
        app.http.note_rate(&resp);
    }
    let hdr = |k: &str| resp.header(k).map(str::to_string);
    let extra = |r: Reply| {
        r.header("X-Cache", "MISS".to_string())
            .header("X-Fetched-At", py::iso(clock::now()))
            .header("X-RateLimit-Remaining", hdr("ratelimit-remaining"))
            .header("X-RateLimit-Cost", hdr("ratelimit-cost"))
            .header("Retry-After", hdr("retry-after"))
    };
    if resp.status == 200 {
        let _ = app.cache.put(url, &resp.body, 200);
        return Ok(extra(Reply::raw(200, resp.body.clone())));
    }
    let ctype = resp.header("Content-Type").unwrap_or("application/json");
    let body = if ctype.contains("json") {
        resp.body.clone()
    } else {
        let detail: String = String::from_utf8_lossy(&resp.body).chars().take(500).collect();
        serde_json::to_vec(&json!({"error": format!("upstream HTTP {}", resp.status), "detail": detail})).expect("json")
    };
    Ok(extra(Reply::raw(resp.status, body)))
}

#[cfg(test)]
mod tests {
    use super::{decode_segment, house_scoped};

    #[test]
    fn per_house_routes() {
        for p in ["/ah/items.json", "/ah/items/2589/now.json", "/market/series", "/tracker/stats", "/bnet/status"] {
            assert!(house_scoped(p), "{p}");
        }
        for p in ["/ah/status", "/ah/houses", "/wh/item/1", "/watch/register", "/bnet/character/a-b", "/"] {
            assert!(!house_scoped(p), "{p}");
        }
    }

    #[test]
    fn decodes_path_segments() {
        assert_eq!(decode_segment("mirelle-hartwood"), "mirelle-hartwood");
        assert_eq!(decode_segment("Mirelle%20Hartwood"), "Mirelle Hartwood");
        assert_eq!(decode_segment("%C3%A4d%C3%A4-x"), "ädä-x");
        assert_eq!(decode_segment("bad%zz%2"), "bad%zz%2");
    }
}
