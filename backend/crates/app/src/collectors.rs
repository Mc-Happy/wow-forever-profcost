//! Background collectors (proxy.py's `market_loop`, `tracker_loop`, `bnet_loop`) as single ticks + Tokio loops.
//! The static build calls the ticks once; `serve` runs the loops.
use crate::app::{App, COLLECTOR_PROFESSIONS, House, TTL_HISTORY};
use futures::StreamExt;
use profcost_clients::HttpError;
use profcost_clients::wowhead::{self, TTL_ITEM, TTL_SPELL, TTL_WOWHEAD, WH_BASE};
use profcost_core::auction::Observed as AuctionObserved;
use profcost_core::listing::Observed as ListingObserved;
use profcost_core::{clock, py, py::Num};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

const WH_HEADERS: [(&str, &str); 2] = [("Accept", "application/json"), ("X-Requested-With", "XMLHttpRequest")];

fn wh_headers() -> Vec<(&'static str, String)> {
    WH_HEADERS.iter().map(|(k, v)| (*k, v.to_string())).collect()
}

pub fn catalog_url(prof: i64) -> String {
    format!("{WH_BASE}/profession-leveling-guides/catalog?skill={prof}")
}

/// Fetch through the disk cache (shared with the page). Returns (status, parsed JSON).
pub async fn get_cached_json(
    app: &App,
    url: &str,
    headers: &[(&str, String)],
    ttl: f64,
    ah: bool,
) -> Result<(u16, Option<Value>), HttpError> {
    if let Some(hit) = app.cache.get(url, ttl) {
        return Ok((200, serde_json::from_slice(&hit.body).ok()));
    }
    let resp = app.http.get(url, headers).await?;
    if ah {
        app.http.note_rate(&resp);
    }
    if resp.status != 200 {
        return Ok((resp.status, None));
    }
    let _ = app.cache.put(url, &resp.body, 200);
    Ok((200, serde_json::from_slice(&resp.body).ok()))
}

// ---------------------------------------------------------------- market collector
async fn refresh_crafted(app: &App, h: &House, summary: &Value) {
    let mut cats = Vec::new();
    for p in COLLECTOR_PROFESSIONS {
        if let Ok((200, Some(data))) = get_cached_json(app, &catalog_url(p), &wh_headers(), TTL_WOWHEAD, false).await
            && let Some(Value::Object(cat)) = data.get("catalog").filter(|c| c.as_object().is_some_and(|o| !o.is_empty()))
        {
            let mut cat = cat.clone();
            cat.insert("_prof".into(), Value::from(p));
            cats.push(Value::Object(cat));
        }
    }
    if cats.len() == COLLECTOR_PROFESSIONS.len() {
        let keys: HashSet<String> =
            summary.get("items").and_then(Value::as_object).map(|o| o.keys().cloned().collect()).unwrap_or_default();
        let (n, m) = h.market.lock().expect("market").set_crafted(&cats, &keys);
        h.market_info.lock().expect("market info").last_crafted = clock::now();
        tracing::info!("market[{}]: {n} crafted items + {m} materials trade on the AH", h.key());
    }
}

/// History backfill within the hourly point budget shared by all houses (40 items per call at most; houses are
/// called primary first, so the primary house is never starved). Returns items filled.
pub async fn market_backfill(app: &App, h: &House) -> usize {
    let mut todo = h.market.lock().expect("market").needs_backfill(None);
    let realm = app.realm_url(h);
    // histories the page fetched recently are in the disk cache: take them for free
    let mut free = 0;
    todo.retain(|item| {
        let Some(hit) = app.cache.get(&format!("{realm}/items/{item}/hourly.json"), TTL_HISTORY) else { return true };
        let hourly =
            serde_json::from_slice::<Value>(&hit.body).ok().and_then(|v| v["result"]["hourly"].as_array().cloned()).unwrap_or_default();
        h.market.lock().expect("market").add_backfill(*item, &hourly, Some(hit.ts));
        free += 1;
        false
    });
    if free > 0 {
        let _ = h.market.lock().expect("market").save();
    }
    h.market_info.lock().expect("market info").pending = Some(todo.len());
    if todo.is_empty() {
        return free;
    }
    let budget = app.cfg.market_backfill_per_hour - app.spent_last_hour();
    let n = todo.len().min(budget.div_euclid(3).max(0) as usize).min(40);
    if n == 0 {
        return free;
    }
    let stop = AtomicBool::new(false);
    let done: usize = futures::stream::iter(todo[..n].iter().copied())
        .map(|item| {
            let (stop, realm) = (&stop, &realm);
            async move {
                if stop.load(Ordering::Relaxed) {
                    return 0;
                }
                if app.http.points_left().is_some_and(|left| left < app.cfg.tracker_reserve_points) {
                    stop.store(true, Ordering::Relaxed);
                    return 0;
                }
                let url = format!("{realm}/items/{item}/hourly.json");
                let Ok(resp) = app.http.get(&url, &app.ah_headers()).await else { return 0 };
                app.http.note_rate(&resp);
                if resp.status == 429 {
                    stop.store(true, Ordering::Relaxed);
                    return 0;
                }
                let cost = resp.header("ratelimit-cost").and_then(|c| c.trim().parse().ok()).filter(|c: &i64| *c != 0).unwrap_or(3);
                app.spent.lock().expect("spent").push((clock::now(), cost));
                if resp.status != 200 {
                    return 0;
                }
                let _ = app.cache.put(&url, &resp.body, 200);
                let hourly = serde_json::from_slice::<Value>(&resp.body)
                    .ok()
                    .and_then(|v| v["result"]["hourly"].as_array().cloned())
                    .unwrap_or_default();
                h.market.lock().expect("market").add_backfill(item, &hourly, None);
                1
            }
        })
        .buffer_unordered(4)
        .fold(0, |a, b| async move { a + b })
        .await;
    h.market_info.lock().expect("market info").pending = Some(todo.len() - done);
    let _ = h.market.lock().expect("market").save();
    done + free
}

/// Vendor sell price / soulbound flag for collected items (Wowhead, no API points), a few per call.
pub async fn prefetch_infos(app: &App, limit: usize) {
    let mut ids: Vec<i64> = Vec::new();
    for h in &app.houses {
        for i in h.market.lock().expect("market").collected() {
            if !ids.contains(&i) {
                ids.push(i);
            }
        }
    }
    let mut n = 0;
    for i in ids {
        if n >= limit {
            break;
        }
        if app.cache.get(&format!("item2:{i}"), TTL_ITEM).is_some() {
            continue;
        }
        let _ = wowhead::item_info(&app.cache, &app.http, i, false).await;
        n += 1;
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

/// Cast times of every recipe of the crafting professions (Wowhead tooltips, no API points).
pub async fn prefetch_spells(app: &App, limit: usize) {
    let ids = {
        let mut ids = app.spell_ids.lock().expect("spell ids");
        if ids.is_empty() {
            let mut set = std::collections::BTreeSet::new();
            for p in COLLECTOR_PROFESSIONS {
                if let Some(hit) = app.cache.get(&catalog_url(p), TTL_WOWHEAD * 30.0)
                    && let Ok(v) = serde_json::from_slice::<Value>(&hit.body)
                {
                    set.extend(v["catalog"]["recipes"].as_array().into_iter().flatten().filter_map(|r| r["id"].as_i64()));
                }
            }
            *ids = set.into_iter().collect();
        }
        ids.clone()
    };
    let mut n = 0;
    for sid in ids {
        if n >= limit {
            break;
        }
        if app.cache.get(&format!("spell:{sid}"), TTL_SPELL).is_some() {
            continue;
        }
        let _ = wowhead::spell_info(&app.cache, &app.http, sid, false).await;
        n += 1;
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

/// One round of the market collector (`market_loop` body) for every house, primary first.
pub async fn market_tick(app: &App, prefetch: bool) {
    for h in &app.houses {
        market_house_tick(app, h).await;
    }
    if prefetch {
        prefetch_infos(app, 20).await;
        prefetch_spells(app, 60).await;
    }
}

async fn market_house_tick(app: &App, h: &House) {
    let res: Result<(), String> = async {
        let now = clock::now();
        let (due, crafted_empty) = {
            let m = h.market.lock().expect("market");
            (now - m.last_snapshot as f64 > 55.0 * 60.0, m.crafted.is_empty())
        };
        let last_check = h.market_info.lock().expect("market info").last_summary_check;
        if (due && now - last_check > 600.0) || crafted_empty {
            let left = app.http.points_left();
            if left.is_none_or(|l| l >= app.cfg.tracker_reserve_points) {
                h.market_info.lock().expect("market info").last_summary_check = now;
                let url = format!("{}/items.json", app.realm_url(h));
                let resp = app.http.get(&url, &app.ah_headers()).await.map_err(|e| e.to_string())?;
                app.http.note_rate(&resp);
                if resp.status == 200 {
                    let _ = app.cache.put(&url, &resp.body, 200); // the page reuses it
                    let summary = serde_json::from_slice::<Value>(&resp.body)
                        .map_err(|e| e.to_string())?
                        .get("result")
                        .cloned()
                        .unwrap_or(Value::Null);
                    let need = {
                        let m = h.market.lock().expect("market");
                        m.crafted.is_empty() || m.materials.is_empty() || m.by_prof.is_empty()
                    } || now - h.market_info.lock().expect("market info").last_crafted > 86400.0;
                    if need {
                        refresh_crafted(app, h, &summary).await;
                    }
                    let mut m = h.market.lock().expect("market");
                    if m.append_snapshot(&summary) {
                        h.tracker_info.lock().expect("tracker info").new_snapshot = true;
                        let _ = m.save();
                    }
                }
            }
        }
        let done = market_backfill(app, h).await;
        if done > 0 {
            let spent = app.spent_last_hour();
            let mi = h.market_info.lock().expect("market info");
            tracing::info!("market[{}]: backfilled {done} items, {} to go ({spent} points this hour)", h.key(), mi.pending.unwrap_or(0));
        }
        // wide tracker targets: every 6 h, and once the backfill has finished
        let complete = h.market_info.lock().expect("market info").pending == Some(0);
        let (crafted_any, refresh_sellers) = {
            let mi = h.market_info.lock().expect("market info");
            (
                !h.market.lock().expect("market").crafted.is_empty(),
                now - mi.last_sellers > 6.0 * 3600.0 || mi.sellers == 0 || (complete && !mi.sellers_complete),
            )
        };
        if crafted_any && refresh_sellers {
            let ids = h.market.lock().expect("market").sellers(app.cfg.market_track_min_sold_per_day, app.cfg.market_track_max);
            h.tracker.lock().expect("tracker").set_market(&ids);
            let mut mi = h.market_info.lock().expect("market info");
            mi.sellers = ids.len();
            mi.last_sellers = now;
            mi.sellers_complete = complete;
            tracing::info!("market[{}]: listing tracker follows {} selling crafted items", h.key(), ids.len());
        }
        Ok(())
    }
    .await;
    let mut mi = h.market_info.lock().expect("market info");
    match res {
        Ok(()) => mi.error = None,
        Err(e) => {
            tracing::warn!("market[{}] error: {e}", h.key());
            mi.error = Some(e);
        }
    }
}

// ---------------------------------------------------------------- Blizzard auction feed
/// Fetch each house's Blizzard snapshot (if a new one is out) and feed its auction tracker. `only_due`: skip houses
/// whose next check isn't due yet (the serve loop); false = every house now (the static build). Returns houses checked.
pub async fn bnet_tick(app: &App, only_due: bool) -> usize {
    let mut n = 0;
    for h in &app.houses {
        if only_due && clock::now() < h.bnet_info.lock().expect("bnet info").next_check {
            continue;
        }
        bnet_house_tick(app, h).await;
        n += 1;
    }
    n
}

async fn bnet_house_tick(app: &App, h: &House) {
    let (Some(bnet), Some(auctions), Some(feed)) = (&app.bnet, &h.auctions, &h.feed) else { return };
    let now = clock::now();
    h.bnet_info.lock().expect("bnet info").last_check = Some(now);
    let res = {
        let mut feed = feed.lock().await;
        bnet.lock().await.fetch_snapshot(&app.http, &mut feed).await
    };
    let mut bi = h.bnet_info.lock().expect("bnet info");
    match res {
        Ok(snap) => {
            if let Some(snap) = snap {
                let mut a = auctions.lock().expect("auctions");
                let res = a.observe(snap.ts, &snap.auctions);
                drop(snap);
                if let Err(e) = a.save() {
                    tracing::warn!("saving Blizzard state failed: {e}");
                }
                bi.snapshots += 1;
                bi.last_snapshot_at = Some(clock::now());
                let note = match &res {
                    AuctionObserved::Diff(d) => format!(
                        "{} sold, {} ambiguous, {} expired, {} reposted, {} new",
                        d["sold"], d["ambiguous"], d["expired"], d["reposted"], d["new"]
                    ),
                    AuctionObserved::Baseline => "baseline (sales are counted from the next snapshot)".into(),
                    AuctionObserved::SameSnapshot => "same-snapshot".into(),
                };
                tracing::info!("blizzard[{}]: snapshot {}, {} auctions - {note}", h.key(), a.status()["snapshot"], a.prev.len());
            }
            bi.error = None;
            // Blizzard publishes about hourly: wait ~55 min after the snapshot time, then check every 5 min
            let prev = auctions.lock().expect("auctions").prev_ts.map_or(now, Num::f);
            bi.next_check = (now + 300.0).max(prev + 55.0 * 60.0);
        }
        Err(e) => {
            let msg = format!(
                "{}: {e}",
                match &e {
                    profcost_clients::bnet::BnetError::Api(_) => "BnetError",
                    profcost_clients::bnet::BnetError::Http(_) => "URLError",
                    profcost_clients::bnet::BnetError::Json(_) => "JSONDecodeError",
                }
            );
            tracing::warn!("blizzard[{}] error: {msg}", h.key());
            bi.error = Some(msg);
            bi.next_check = now + 600.0;
        }
    }
}

// ---------------------------------------------------------------- listing tracker (Undermine fallback)
enum Poll {
    Ok,
    Same,
    Skip,
    Stop,
}

async fn poll_one(app: &App, h: &House, item: &str) -> Poll {
    let url = format!("{}/items/{item}/now.json", app.realm_url(h));
    let resp = match app.http.get(&url, &app.ah_headers()).await {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!("tracker: {item}: {e}");
            return Poll::Skip;
        }
    };
    app.http.note_rate(&resp);
    match resp.status {
        429 => return Poll::Stop,
        200 => {}
        _ => return Poll::Skip,
    }
    let _ = app.cache.put(&url, &resp.body, 200); // the page can reuse this order book
    let res = serde_json::from_slice::<Value>(&resp.body).ok().and_then(|v| v.get("result").cloned()).unwrap_or(Value::Null);
    let id: i64 = item.parse().unwrap_or(0);
    let (ts, levels) = match res["lastSeen"].as_str().filter(|_| res["quantity"].as_i64().unwrap_or(0) > 0) {
        Some(seen) => {
            let mut lv = indexmap::IndexMap::new();
            for a in res["auctions"].as_array().into_iter().flatten() {
                lv.insert(a["price"].as_i64().unwrap_or(0), a["quantity"].as_i64().unwrap_or(1));
            }
            (py::iso_ts_f(seen).unwrap_or_else(clock::now), lv.into_iter().collect::<Vec<_>>())
        }
        None => {
            let s = res["lastUpdated"].as_str().map(str::to_string).unwrap_or_else(|| py::iso(clock::now()));
            (py::iso_ts_f(&s).unwrap_or_else(clock::now), Vec::new())
        }
    };
    match h.tracker.lock().expect("tracker").observe(id, Num::F(ts), &levels) {
        ListingObserved::SameSnapshot => Poll::Same,
        _ => Poll::Ok,
    }
}

/// Poll order books (4 in parallel). Returns (polled, unchanged ids + ids skipped because the round stopped).
async fn tracker_poll(app: &App, h: &House, ids: &[String]) -> (i64, Vec<String>) {
    h.tracker_info.lock().expect("tracker info").last_skipped = None;
    let stop = Arc::new(AtomicBool::new(false));
    let results: Vec<(String, Option<Poll>)> = futures::stream::iter(ids.iter().cloned())
        .map(|item| {
            let stop = stop.clone();
            async move {
                if stop.load(Ordering::Relaxed) {
                    return (item, None);
                }
                if let Some(left) = app.http.points_left().filter(|l| *l < app.cfg.tracker_reserve_points) {
                    h.tracker_info.lock().expect("tracker info").last_skipped = Some(format!("API points low ({left}) - paused"));
                    stop.store(true, Ordering::Relaxed);
                    return (item, None);
                }
                let r = poll_one(app, h, &item).await;
                if matches!(r, Poll::Stop) {
                    h.tracker_info.lock().expect("tracker info").last_skipped = Some("rate limited - paused".into());
                    stop.store(true, Ordering::Relaxed);
                }
                (item, Some(r))
            }
        })
        .buffered(4)
        .collect()
        .await;
    let (mut polled, mut same, mut skipped) = (0, Vec::new(), Vec::new());
    for (item, r) in results {
        match r {
            None => skipped.push(item),
            Some(Poll::Ok) => polled += 1,
            Some(Poll::Same) => {
                polled += 1;
                same.push(item);
            }
            Some(_) => {}
        }
    }
    let _ = h.tracker.lock().expect("tracker").save();
    if !skipped.is_empty() {
        tracing::info!("tracker: {} items skipped (API points low) - retrying in 10 min", skipped.len());
    }
    same.extend(skipped);
    (polled, same)
}

/// One scheduling step of `tracker_loop` (called every 15 s) for every house, primary first.
pub async fn tracker_step(app: &App) {
    for h in &app.houses {
        tracker_house_step(app, h).await;
    }
}

async fn tracker_house_step(app: &App, h: &House) {
    if h.healthy() {
        return; // the Blizzard feed tracks every auction exactly (Undermine polling only as a fallback)
    }
    let now = clock::now();
    let all_ids = h.tracker.lock().expect("tracker").tracked_ids(app.cfg.tracker_max_items, 7.0, None, app.cfg.market_track_max);
    let new_ids: Vec<String> = {
        let t = h.tracker.lock().expect("tracker");
        all_ids.iter().filter(|i| t.stats(i.parse().unwrap_or(0)).is_none()).cloned().collect()
    };
    let (nxt, last, new_snapshot, new_pending, retry_empty) = {
        let ti = h.tracker_info.lock().expect("tracker info");
        (ti.next_poll, ti.last_poll, ti.new_snapshot, ti.new_pending, ti.retry_ids.is_empty())
    };
    let snap_trigger = new_snapshot && last.is_none_or(|l| now - l > 40.0 * 60.0);
    let recent = |l: Option<f64>| l.is_none_or(|l| now - l < 3000.0);
    let Some(nxt) = nxt else {
        // with the market collector the next fresh AH snapshot starts the round (no wasted re-poll on restart)
        h.tracker_info.lock().expect("tracker info").next_poll = Some(now + if app.cfg.market_enabled { 3600.0 } else { 10.0 });
        return;
    };
    if new_pending && !snap_trigger && now >= nxt && recent(last) {
        h.tracker_info.lock().expect("tracker info").new_pending = false;
        if !new_ids.is_empty() {
            let (polled, same) = tracker_poll(app, h, &new_ids).await;
            h.tracker_info.lock().expect("tracker info").last_new = polled;
            tracing::info!("tracker[{}]: polled {polled} items ({} unchanged, new)", h.key(), same.len());
        }
        h.tracker_info.lock().expect("tracker info").next_poll = Some(last.map_or(now + 3600.0, |l| l + 3600.0));
    } else if !snap_trigger && now >= nxt && last.is_some_and(|l| now - l < 3000.0) && retry_empty && new_ids.is_empty() {
        h.tracker_info.lock().expect("tracker info").next_poll = last.map(|l| l + 3600.0); // never start a full round early
    } else if snap_trigger || now >= nxt {
        let (ids, kind) = {
            let mut ti = h.tracker_info.lock().expect("tracker info");
            ti.new_snapshot = false;
            if !snap_trigger && last.is_some_and(|l| now - l < 3000.0) && (!ti.retry_ids.is_empty() || !new_ids.is_empty()) {
                // between hourly rounds: items Undermine hadn't published yet + items registered since
                let mut ids: Vec<String> = ti.retry_ids.clone();
                for i in &new_ids {
                    if !ids.contains(i) {
                        ids.push(i.clone());
                    }
                }
                (ids, if ti.retry_ids.is_empty() { "new" } else { "retry" })
            } else {
                (all_ids.clone(), "full")
            }
        };
        let (polled, same) = tracker_poll(app, h, &ids).await;
        let mut ti = h.tracker_info.lock().expect("tracker info");
        ti.retry_ids.clear();
        if kind == "full" {
            ti.last_poll = Some(now);
            ti.last_polled = polled;
            if polled > 0 && same.len() as f64 > polled as f64 / 2.0 && !app.cfg.market_enabled {
                ti.next_poll = Some(now + 600.0); // no snapshot signal: retry everything soon
            } else {
                ti.retry_ids =
                    if !same.is_empty() && ((same.len() as i64) < polled || ti.last_skipped.is_some()) { same.clone() } else { Vec::new() };
                ti.next_poll = Some(now + if ti.retry_ids.is_empty() { 3600.0 } else { 600.0 });
            }
        } else {
            if kind == "new" {
                ti.last_new = polled;
            }
            ti.next_poll = Some(last.unwrap_or(now) + 3600.0);
        }
        if polled > 0 {
            tracing::info!("tracker[{}]: polled {polled} items ({} unchanged, {kind})", h.key(), same.len());
        }
    }
}

// ---------------------------------------------------------------- loops (serve)
pub fn spawn_loops(app: Arc<App>) {
    if app.bnet.is_some() {
        let a = app.clone();
        tokio::spawn(async move {
            loop {
                if bnet_tick(&a, true).await > 0 {
                    crate::watch::watch_tick(&a).await;
                }
                tokio::time::sleep(Duration::from_secs(20)).await;
            }
        });
    }
    if app.cfg.tracker_enabled {
        let a = app.clone();
        tokio::spawn(async move {
            loop {
                tracker_step(&a).await;
                tokio::time::sleep(Duration::from_secs(15)).await;
            }
        });
    }
    if app.cfg.market_enabled {
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(20)).await;
            loop {
                market_tick(&app, true).await;
                crate::watch::watch_tick(&app).await;
                tokio::time::sleep(Duration::from_secs(60)).await;
            }
        });
    }
}
