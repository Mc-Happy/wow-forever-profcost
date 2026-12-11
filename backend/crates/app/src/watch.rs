//! Watchlist on the server: the `/push/*` routes (browsers subscribe with their watchlist), and [`watch_tick`], which
//! runs every subscriber's rules on each new AH snapshot and sends Web Push messages.
use crate::app::{App, House};
use crate::routes::Reply;
use profcost_clients::push::{self, Delivery};
use profcost_core::clock;
use profcost_core::watch::{Market, Message, Obs, SubscribeRequest, Subscription};
use serde_json::{Value, json};

/// Push services browsers use. Subscriptions elsewhere are refused, so a stranger on the network can't make this server
/// POST to arbitrary URLs.
const PUSH_HOSTS: [&str; 6] = [
    "fcm.googleapis.com",
    "android.googleapis.com",
    ".push.services.mozilla.com",
    ".notify.windows.com",
    ".push.apple.com",
    "push.apple.com",
];
pub const MAX_BODY: usize = 64 * 1024;
const USUAL_DAYS: f64 = 14.0;
/// The realm summary is refreshed about hourly; older than this is not judged.
const SUMMARY_MAX_AGE: f64 = 3.0 * 3600.0;

pub fn push_host_allowed(endpoint: &str) -> bool {
    let host = push::host(endpoint).split(':').next().unwrap_or("").to_ascii_lowercase();
    endpoint.starts_with("https://")
        && PUSH_HOSTS.iter().any(|h| if let Some(suffix) = h.strip_prefix('.') { host.ends_with(h) || host == suffix } else { host == *h })
}

/// Each house's market collector also keeps history for everything watched on that house.
pub fn sync_ids(app: &App) {
    for h in &app.houses {
        let ids = app.watch_ids(h);
        h.market.lock().expect("market").extra = ids;
    }
}

fn err(status: u16, msg: impl std::fmt::Display) -> Reply {
    Reply::json(status, &json!({"error": msg.to_string()}))
}

/// Only JSON bodies: a cross-site page then needs a CORS preflight, which this server never grants.
fn json_body<T: serde::de::DeserializeOwned>(ctype: Option<&str>, body: &[u8]) -> Result<T, Reply> {
    if !ctype.is_some_and(|c| c.to_ascii_lowercase().starts_with("application/json")) {
        return Err(err(415, "expected Content-Type: application/json"));
    }
    if body.len() > MAX_BODY {
        return Err(err(413, "request too large"));
    }
    serde_json::from_slice(body).map_err(|e| err(400, format!("bad request: {e}")))
}

/// `GET /push/key`
pub fn key(app: &App) -> Reply {
    let v = app.vapid();
    let n = app.watch.lock().expect("watch").subscribers.len();
    Reply::json(200, &json!({"publicKey": v.map(|v| v.public_key.clone()), "enabled": v.is_some(), "subscribers": n}))
}

/// `GET /watch/register?ids=`: a tab's watchlist as watch keys (`123`, `123@neutral`); each house's market collector
/// keeps (and backfills) their history.
pub fn register(app: &App, ids: &[String]) -> Reply {
    let changed = {
        let mut w = app.watch.lock().expect("watch");
        let changed = w.register_tab_ids(ids, clock::now());
        if let Err(e) = w.save() {
            tracing::warn!("saving watch state failed: {e}");
        }
        changed
    };
    if changed {
        sync_ids(app);
    }
    let collected = app.watch.lock().expect("watch").keys().len();
    Reply::json(200, &json!({"ok": true, "collected": collected}))
}

/// `POST /push/{subscribe,unsubscribe,test}`
pub async fn post(app: &App, path: &str, ctype: Option<&str>, body: &[u8]) -> Reply {
    if app.vapid().is_none() {
        return err(503, "Web Push is turned off (pushEnabled in config.json)");
    }
    let r = match path {
        "/push/subscribe" => subscribe(app, ctype, body),
        "/push/unsubscribe" => unsubscribe(app, ctype, body),
        "/push/test" => test(app, ctype, body).await,
        _ => Err(err(404, "not found")),
    };
    r.unwrap_or_else(|e| e)
}

fn subscribe(app: &App, ctype: Option<&str>, body: &[u8]) -> Result<Reply, Reply> {
    let req: SubscribeRequest = json_body(ctype, body)?;
    if !push_host_allowed(&req.subscription.endpoint) {
        return Err(err(400, format!("unknown push service {}", push::host(&req.subscription.endpoint))));
    }
    let n = req.items.len();
    {
        let mut w = app.watch.lock().expect("watch");
        w.upsert(req, clock::now()).map_err(|e| err(400, e))?;
        if let Err(e) = w.save() {
            tracing::warn!("saving watch state failed: {e}");
        }
    }
    sync_ids(app);
    Ok(Reply::json(200, &json!({"ok": true, "items": n})))
}

#[derive(serde::Deserialize)]
struct EndpointReq {
    endpoint: String,
}

fn unsubscribe(app: &App, ctype: Option<&str>, body: &[u8]) -> Result<Reply, Reply> {
    let req: EndpointReq = json_body(ctype, body)?;
    let removed = {
        let mut w = app.watch.lock().expect("watch");
        let removed = w.remove(&req.endpoint);
        let _ = w.save();
        removed
    };
    sync_ids(app);
    Ok(Reply::json(200, &json!({"ok": true, "removed": removed})))
}

async fn test(app: &App, ctype: Option<&str>, body: &[u8]) -> Result<Reply, Reply> {
    let req: EndpointReq = json_body(ctype, body)?;
    let sub = app.watch.lock().expect("watch").get(&req.endpoint).map(|s| (s.subscription.clone(), s.settings.clone()));
    let Some((sub, st)) = sub else { return Err(err(404, "this browser is not subscribed")) };
    let msg = Message {
        title: "Watchlist test".into(),
        body: "Web Push works – price alerts will arrive like this, even with the page closed.".into(),
        id: None,
        icon: None,
        ah: None,
        silent: st.silent,
        require_interaction: st.require_interaction,
    };
    match deliver(app, &sub, &msg).await {
        Delivery::Sent => Ok(Reply::json(200, &json!({"ok": true}))),
        Delivery::Gone => Err(err(410, "the push service says this subscription expired – enable push again")),
        Delivery::Failed(s) => Err(err(502, format!("the push service answered HTTP {s}"))),
    }
}

async fn deliver(app: &App, sub: &Subscription, msg: &Message) -> Delivery {
    let Some(v) = app.vapid() else { return Delivery::Failed(0) };
    let d = match push::send(&app.http, v, sub, msg).await {
        Ok(d) => d,
        Err(e) => {
            tracing::warn!("web push to {} failed: {e}", push::host(&sub.endpoint));
            Delivery::Failed(0)
        }
    };
    if d == Delivery::Gone {
        tracing::info!("web push: {} dropped a subscription - forgetting it", push::host(&sub.endpoint));
        let mut w = app.watch.lock().expect("watch");
        w.remove(&sub.endpoint);
        let _ = w.save();
    }
    d
}

/// Summary item: (price, quantity, recentMedian).
type SummaryRow = (i64, i64, Option<i64>);

fn summary_rows(v: &Value) -> (String, std::collections::HashMap<i64, SummaryRow>) {
    let snap = v["result"]["snapshot"].as_str().unwrap_or("").to_string();
    let rows = v["result"]["items"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(k, it)| {
            let id = k.parse().ok()?;
            Some((id, (it["price"].as_i64().unwrap_or(0), it["quantity"].as_i64().unwrap_or(0), it["recentMedian"].as_i64())))
        })
        .collect();
    (snap, rows)
}

/// Median of the last 14 days of collected history (at least a day of points).
fn usual_from_history(h: &House, id: i64, now: f64) -> Option<i64> {
    let m = h.market.lock().expect("market");
    let st = m.items.get(&id.to_string())?;
    let cut = (now - USUAL_DAYS * 86400.0) as i64;
    let mut ps: Vec<i64> = st.s.iter().filter(|p| p.0 >= cut && p.1 > 0 && p.2 > 0).map(|p| p.1).collect();
    if ps.len() < 24 {
        return None;
    }
    ps.sort_unstable();
    // same pick as the page's quantile(sorted, 0.5)
    Some(ps[((ps.len() - 1) as f64 * 0.5 + 0.5).floor() as usize])
}

/// After a new realm summary or Blizzard snapshot: judge every subscriber's items (house by house) and send the alerts.
pub async fn watch_tick(app: &App) {
    if app.watch.lock().expect("watch").subscribers.is_empty() || app.vapid().is_none() {
        return;
    }
    for h in &app.houses {
        watch_house_tick(app, h).await;
    }
}

async fn watch_house_tick(app: &App, h: &House) {
    let now = clock::now();
    let summary = app
        .cache
        .get(&format!("{}/items.json", app.realm_url(h)), SUMMARY_MAX_AGE)
        .and_then(|h| serde_json::from_slice::<Value>(&h.body).ok());
    let (snap, rows) = summary.as_ref().map(summary_rows).unwrap_or_default();
    // Blizzard order books when the feed is healthy (fresher, and needed for the cheapest-N price)
    let books = if h.healthy() { h.auctions.as_ref() } else { None };
    let book_ts = books.and_then(|a| a.lock().expect("auctions").book_ts.map(|t| t.f()));
    let key = format!("{snap}|{}", book_ts.unwrap_or(0.0));
    if snap.is_empty() && book_ts.is_none() {
        return;
    }
    {
        let mut last = h.watch_key.lock().expect("watch key");
        if *last == key {
            return;
        }
        last.clone_from(&key);
    }
    let ids = app.watch_ids(h);
    if ids.is_empty() {
        return;
    }
    let usual: std::collections::HashMap<i64, Option<i64>> =
        ids.iter().map(|&id| (id, usual_from_history(h, id, now).or_else(|| rows.get(&id).and_then(|r| r.2)))).collect();
    let levels: std::collections::HashMap<i64, Vec<(i64, i64)>> = match books {
        Some(a) => {
            let a = a.lock().expect("auctions");
            ids.iter().map(|&id| (id, a.books.get(&id).cloned().unwrap_or_default())).collect()
        }
        None => Default::default(),
    };
    let market = |id: i64, units: i64| -> Option<Market> {
        let obs = if books.is_some() {
            let lv = levels.get(&id)?;
            let qty: i64 = lv.iter().map(|x| x.1).sum();
            let price = if units > 1 { profcost_core::watch::basis_price(lv, units) } else { lv.first().map(|x| x.0) };
            Obs { price: price.unwrap_or(0), qty: if price.is_some() { qty } else { 0 } }
        } else {
            match rows.get(&id) {
                Some(&(p, q, _)) if q > 0 => Obs { price: p, qty: q },
                Some(_) => Obs { price: 0, qty: 0 },
                // not in a full summary = not listed
                None if !rows.is_empty() => Obs { price: 0, qty: 0 },
                None => return None,
            }
        };
        Some(Market { obs, usual: usual.get(&id).copied().flatten() })
    };
    let out = {
        let mut w = app.watch.lock().expect("watch");
        let name = (!h.primary).then_some(h.cfg.name.as_str());
        let out = w.evaluate_all(now, h.key(), app.primary().key(), name, market);
        if let Err(e) = w.save() {
            tracing::warn!("saving watch state failed: {e}");
        }
        out
    };
    let n: usize = out.iter().map(|o| o.1.len()).sum();
    if n > 0 {
        tracing::info!("watchlist[{}]: sending {n} alert(s) to {} browser(s)", h.key(), out.len());
    }
    for (sub, msgs) in out {
        for m in msgs {
            if deliver(app, &sub, &m).await == Delivery::Gone {
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_push_services() {
        assert!(push_host_allowed("https://fcm.googleapis.com/fcm/send/abc"));
        assert!(push_host_allowed("https://updates.push.services.mozilla.com/wpush/v2/x"));
        assert!(push_host_allowed("https://wns2-par02p.notify.windows.com/w/?token=x"));
        assert!(push_host_allowed("https://web.push.apple.com/QAbc"));
        assert!(!push_host_allowed("http://fcm.googleapis.com/fcm/send/abc"));
        assert!(!push_host_allowed("https://evil.example/fcm.googleapis.com"));
        assert!(!push_host_allowed("https://fcm.googleapis.com.evil.example/x"));
        assert!(!push_host_allowed("https://notpush.services.mozilla.com.evil/x"));
        assert!(!push_host_allowed("https://169.254.169.254/latest"));
    }

    /// The real send path against a local stand-in for a push service: encrypted body, VAPID header, 410 = gone.
    #[tokio::test]
    async fn sends_to_a_push_service() {
        use axum::body::Bytes;
        use axum::http::{HeaderMap, StatusCode};
        use base64::Engine as _;
        use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
        use profcost_clients::push::Vapid;
        use profcost_core::watch::PushKeys;
        use std::sync::{Arc, Mutex};
        use web_push_native::p256::{self, elliptic_curve::sec1::ToSec1Point as _};

        type Seen = Arc<Mutex<Vec<(HeaderMap, Vec<u8>)>>>;
        let seen: Seen = Arc::default();
        let s2 = seen.clone();
        let router = axum::Router::new()
            .route(
                "/ok",
                axum::routing::post(move |h: HeaderMap, b: Bytes| {
                    let s2 = s2.clone();
                    async move {
                        s2.lock().expect("seen").push((h, b.to_vec()));
                        StatusCode::CREATED
                    }
                }),
            )
            .route("/gone", axum::routing::post(|| async { StatusCode::GONE }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move { axum::serve(listener, router).await.expect("serve") });

        let dir = std::env::temp_dir().join(format!("profcost-watch-send-{}", std::process::id()));
        let vapid = Vapid::load_or_create(&dir.join("vapid.json"), "mailto:me@example.com").expect("vapid");
        let ua_secret = p256::SecretKey::from_slice(&[0x22; 32]).expect("scalar");
        let auth = [9u8; 16];
        let keys =
            PushKeys { p256dh: B64.encode(ua_secret.public_key().as_affine().to_sec1_point(false).as_bytes()), auth: B64.encode(auth) };
        let sub = |path: &str| Subscription { endpoint: format!("http://{addr}{path}"), keys: keys.clone() };
        let msg = Message {
            title: "Robe".into(),
            body: "▼ 90c".into(),
            id: Some(3),
            icon: Some("inv_robe".into()),
            ah: None,
            silent: false,
            require_interaction: true,
        };
        let http = profcost_clients::Http::new(false);
        assert_eq!(push::send(&http, &vapid, &sub("/ok"), &msg).await.expect("send"), Delivery::Sent);
        assert_eq!(push::send(&http, &vapid, &sub("/gone"), &msg).await.expect("send"), Delivery::Gone);

        let (headers, body) = seen.lock().expect("seen")[0].clone();
        assert_eq!(headers["content-encoding"], "aes128gcm");
        assert_eq!(headers["urgency"], "high");
        assert!(headers["authorization"].to_str().expect("auth").starts_with("vapid t="));
        let plain = web_push_native::decrypt(body, &ua_secret, &auth).expect("decrypt");
        let v: Value = serde_json::from_slice(&plain).expect("json");
        assert_eq!(v, json!({"title": "Robe", "body": "▼ 90c", "id": 3, "icon": "inv_robe", "silent": false, "requireInteraction": true}));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn summary_parsing() {
        let v = json!({"result": {"snapshot": "2026-12-08T10:00:00Z", "items": {"5": {"price": 10, "quantity": 2, "recentMedian": 12}, "x": {}}}});
        let (snap, rows) = summary_rows(&v);
        assert_eq!(snap, "2026-12-08T10:00:00Z");
        assert_eq!(rows.get(&5), Some(&(10, 2, Some(12))));
        assert_eq!(rows.len(), 1);
    }
}
