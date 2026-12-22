//! Shared application state: config, HTTP/cache and one [`House`] per auction house (its collectors and status).
use profcost_clients::bnet::{BnetClient, HouseFeed};
use profcost_clients::cache::Cache;
use profcost_clients::config::HouseCfg;
use profcost_clients::push::Vapid;
use profcost_clients::{Config, Http};
use profcost_core::auction::AuctionTracker;
use profcost_core::listing::ListingTracker;
use profcost_core::market::MarketCollector;
use profcost_core::watch::WatchStore;
use profcost_core::{clock, py};
use secrecy::ExposeSecret;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

pub const AH_BASE: &str = "https://api.undermine.exchange/v1";
pub const TTL_AH: f64 = 30.0 * 60.0;
pub const TTL_HISTORY: f64 = 6.0 * 3600.0;
pub const BNET_FRESH_S: f64 = 2.5 * 3600.0;
/// Professions whose catalogs feed the market collector (`PROFESSIONS` in proxy.py).
pub const COLLECTOR_PROFESSIONS: [i64; 6] = [164, 165, 171, 197, 202, 333];

/// `tracker_info` in proxy.py.
#[derive(Debug, Default)]
pub struct TrackerInfo {
    pub last_poll: Option<f64>,
    pub next_poll: Option<f64>,
    pub last_polled: i64,
    pub last_new: i64,
    pub last_skipped: Option<String>,
    pub retry_ids: Vec<String>,
    pub new_snapshot: bool,
    pub new_pending: bool,
}

/// `market_info` in proxy.py (the backfill point spending lives on [`App`]: one Undermine budget for all houses).
#[derive(Debug, Default)]
pub struct MarketInfo {
    pub last_summary_check: f64,
    pub last_crafted: f64,
    pub last_sellers: f64,
    pub sellers: usize,
    pub error: Option<String>,
    pub pending: Option<usize>,
    pub sellers_complete: bool,
}

/// `bnet_info` in proxy.py.
#[derive(Debug, Default)]
pub struct BnetInfo {
    pub error: Option<String>,
    pub last_check: Option<f64>,
    pub next_check: f64,
    pub last_snapshot_at: Option<f64>,
    pub snapshots: i64,
}

/// One auction house: its Undermine realm, Blizzard feed and collector state (keyed by item id).
pub struct House {
    pub cfg: HouseCfg,
    /// Answers requests without `?ah=` and keeps the historical state file names.
    pub primary: bool,
    pub tracker: Mutex<ListingTracker>,
    pub market: Mutex<MarketCollector>,
    pub auctions: Option<Mutex<AuctionTracker>>,
    pub feed: Option<tokio::sync::Mutex<HouseFeed>>,
    pub tracker_info: Mutex<TrackerInfo>,
    pub market_info: Mutex<MarketInfo>,
    pub bnet_info: Mutex<BnetInfo>,
    /// Snapshot the watchlist was last judged on (summary snapshot | Blizzard snapshot time).
    pub watch_key: Mutex<String>,
}

impl House {
    fn new(cfg: &Config, h: &HouseCfg, primary: bool, bnet: bool) -> House {
        let path = |base: &str| Some(cfg.state_path(&h.state_name(base, primary)));
        House {
            tracker: Mutex::new(ListingTracker::new(path("tracker_state"))),
            market: Mutex::new(MarketCollector::new(path("market_state"))),
            auctions: bnet.then(|| Mutex::new(AuctionTracker::new(path("bnet_state")))),
            feed: bnet.then(|| tokio::sync::Mutex::new(HouseFeed::new(h.bnet_auction_house))),
            tracker_info: Mutex::new(TrackerInfo::default()),
            market_info: Mutex::new(MarketInfo::default()),
            bnet_info: Mutex::new(BnetInfo::default()),
            watch_key: Mutex::new(String::new()),
            cfg: h.clone(),
            primary,
        }
    }

    pub fn key(&self) -> &str {
        &self.cfg.key
    }

    /// The Blizzard feed delivered a snapshot recently: it serves books and sales stats, Undermine polling pauses.
    pub fn healthy(&self) -> bool {
        self.auctions.as_ref().is_some_and(|a| a.lock().expect("auctions").age().is_some_and(|age| age < BNET_FRESH_S))
    }
}

pub struct App {
    pub cfg: Config,
    /// Directory holding the legacy single-file index.html (the code root).
    pub root: PathBuf,
    /// Built frontend (frontend/dist) when present: served at / and published by build-static.
    pub web: Option<PathBuf>,
    pub http: Http,
    pub cache: Cache,
    /// Enabled auction houses, primary first.
    pub houses: Vec<House>,
    /// One Blizzard client (one token) for every house's feed.
    pub bnet: Option<tokio::sync::Mutex<BnetClient>>,
    /// Undermine points spent on history backfill (all houses share `marketBackfillPerHour`).
    pub spent: Mutex<Vec<(f64, i64)>>,
    /// Recipe spell ids for the cast-time prefetch (filled on first use).
    pub spell_ids: Mutex<Vec<i64>>,
    /// Watchlist: Web Push subscribers and `watchItems`.
    pub watch: Mutex<WatchStore>,
    /// Party character history (sealed per character, see `history.rs`).
    pub charlog: Mutex<crate::history::CharLog>,
    /// QuestieDB's Forever quest data (loaded on first use, reloaded after `TTL_QUESTIE`): (loaded at, db).
    questie: tokio::sync::Mutex<Option<(f64, std::sync::Arc<profcost_clients::questie::QuestieDb>)>>,
    /// VAPID key pair, loaded or created on first use (only `serve` touches it; never part of the static site).
    vapid: OnceLock<Option<Vapid>>,
}

impl App {
    pub fn new(cfg: Config, root: PathBuf, web: Option<PathBuf>, offline: bool) -> App {
        let web = web.filter(|w| w.join("index.html").is_file());
        let cache = Cache::new(cfg.cache_dir(), offline);
        let bnet = cfg.bnet_credentials().map(|(id, secret)| {
            tokio::sync::Mutex::new(BnetClient::new(id, secret, &cfg.bnet_region, &cfg.bnet_namespace, cfg.bnet_ruleset))
        });
        let houses = cfg.houses.iter().enumerate().map(|(i, h)| House::new(&cfg, h, i == 0, bnet.is_some())).collect();
        let app = App {
            houses,
            bnet,
            spent: Mutex::new(Vec::new()),
            http: Http::new(offline),
            cache,
            root,
            web,
            spell_ids: Mutex::new(Vec::new()),
            watch: Mutex::new(WatchStore::new(Some(cfg.state_path("watch_state.json")), cfg.watch_items.clone())),
            vapid: OnceLock::new(),
            questie: tokio::sync::Mutex::new(None),
            charlog: Mutex::new(crate::history::CharLog::new(Some(cfg.state_path("charlog_state.json")))),
            cfg,
        };
        crate::watch::sync_ids(&app);
        app
    }

    /// QuestieDB's Forever data (see `profcost_clients::questie`), `None` when it could not be loaded.
    pub async fn questie(&self) -> Option<std::sync::Arc<profcost_clients::questie::QuestieDb>> {
        let mut slot = self.questie.lock().await;
        let now = profcost_core::clock::now();
        if let Some((at, db)) = slot.as_ref()
            && now - at < profcost_clients::questie::TTL_QUESTIE
        {
            return Some(db.clone());
        }
        match profcost_clients::questie::load(&self.cache, &self.http).await {
            Some(db) => {
                let db = std::sync::Arc::new(db);
                *slot = Some((now, db.clone()));
                Some(db)
            }
            None => slot.as_ref().map(|(_, db)| db.clone()),
        }
    }

    /// The VAPID key pair when Web Push is enabled (created in the data directory on first use).
    pub fn vapid(&self) -> Option<&Vapid> {
        self.vapid
            .get_or_init(|| {
                if !self.cfg.push_enabled {
                    return None;
                }
                Vapid::load_or_create(&self.cfg.state_path("vapid.json"), &self.cfg.push_contact)
                    .inspect_err(|e| tracing::warn!("web push disabled: {e}"))
                    .ok()
            })
            .as_ref()
    }

    /// Items whose history house `h`'s market collector keeps on top of crafted items and materials.
    pub fn watch_ids(&self, h: &House) -> Vec<i64> {
        self.watch.lock().expect("watch").ids_for(h.key(), self.primary().key())
    }

    pub fn primary(&self) -> &House {
        &self.houses[0]
    }

    /// House by key; `""` = the primary house.
    pub fn house(&self, key: &str) -> Option<&House> {
        if key.is_empty() { Some(self.primary()) } else { self.houses.iter().find(|h| h.cfg.key == key) }
    }

    pub fn realm_url(&self, h: &House) -> String {
        format!("{AH_BASE}/realm/{}/{}", self.cfg.region, h.cfg.realm)
    }

    pub fn spent_last_hour(&self) -> i64 {
        let now = clock::now();
        let mut spent = self.spent.lock().expect("spent");
        spent.retain(|(t, _)| now - t < 3600.0);
        spent.iter().map(|x| x.1).sum()
    }

    pub fn ah_headers(&self) -> Vec<(&'static str, String)> {
        vec![("Authorization", format!("ApiKey {}", self.cfg.api_key.expose_secret())), ("Accept", "application/json".into())]
    }

    pub fn save_all(&self) {
        for h in &self.houses {
            for (name, r) in [
                ("market", h.market.lock().expect("market").save()),
                ("tracker", h.tracker.lock().expect("tracker").save()),
                ("blizzard", h.auctions.as_ref().map_or(Ok(()), |a| a.lock().expect("auctions").save())),
            ] {
                if let Err(e) = r {
                    tracing::warn!("saving {} {name} state failed: {e}", h.key());
                }
            }
        }
        if let Err(e) = self.watch.lock().expect("watch").save() {
            tracing::warn!("saving watch state failed: {e}");
        }
        if let Err(e) = self.charlog.lock().expect("charlog").save() {
            tracing::warn!("saving character history failed: {e}");
        }
    }

    /// `/ah/houses`: the enabled auction houses for the page's picker.
    pub fn houses_json(&self) -> Value {
        let list: Vec<Value> = self
            .houses
            .iter()
            .map(|h| {
                let snapshot = h.auctions.as_ref().and_then(|a| a.lock().expect("auctions").prev_ts.map(|t| t.f().trunc() as i64));
                json!({"key": h.cfg.key, "name": h.cfg.name, "side": h.cfg.side.to_string(), "cut": h.cfg.cut,
                       "bnetAuctionHouse": h.cfg.bnet_auction_house, "realm": h.cfg.realm, "healthy": h.healthy(),
                       "snapshot": snapshot})
            })
            .collect();
        json!({"primary": self.primary().cfg.key, "houses": list})
    }

    // ------------------------------------------------------------------ status payloads (same keys as proxy.py)
    pub fn tracker_status(&self, h: &House) -> Value {
        let tracker = h.tracker.lock().expect("tracker");
        let ids = tracker.tracked_ids(self.cfg.tracker_max_items, 7.0, None, self.cfg.market_track_max);
        let mut hours: Vec<f64> = ids
            .iter()
            .filter_map(|i| i.parse::<i64>().ok().and_then(|i| tracker.stats(i)))
            .filter_map(|s| s.get("observedHours").and_then(Value::as_f64))
            .collect();
        hours.sort_by(f64::total_cmp);
        let market_len = tracker.market.len();
        drop(tracker);
        let ti = h.tracker_info.lock().expect("tracker info");
        let healthy = h.healthy();
        let last_skipped =
            if healthy { Some("paused - the Blizzard feed tracks every auction exactly".to_string()) } else { ti.last_skipped.clone() };
        json!({"lastPoll": ti.last_poll, "nextPoll": ti.next_poll, "lastPolled": ti.last_polled, "lastNew": ti.last_new,
               "lastSkipped": last_skipped, "enabled": self.cfg.tracker_enabled, "tracked": ids.len(),
               "source": if healthy { "blizzard" } else { "undermine" }, "maxItems": self.cfg.tracker_max_items, "market": market_len,
               "medianObservedHours": hours.get(hours.len() / 2).map_or(Value::from(0), |h| py::num_f(*h))})
    }

    pub fn market_status(&self, h: &House) -> Value {
        let mut st = h.market.lock().expect("market").status();
        let now = clock::now();
        let spent: i64 = self.spent.lock().expect("spent").iter().filter(|(t, _)| now - t < 3600.0).map(|x| x.1).sum();
        let mi = h.market_info.lock().expect("market info");
        let obj = st.as_object_mut().expect("object");
        obj.insert("enabled".into(), json!(self.cfg.market_enabled));
        obj.insert("pending".into(), json!(mi.pending));
        obj.insert("trackedSellers".into(), json!(mi.sellers));
        obj.insert("backfillPointsLastHour".into(), json!(spent));
        obj.insert("backfillPerHour".into(), json!(self.cfg.market_backfill_per_hour));
        obj.insert("error".into(), json!(mi.error));
        st
    }

    pub async fn bnet_status(&self, h: &House) -> Value {
        let (Some(bnet), Some(feed)) = (&self.bnet, &h.feed) else { return json!({"enabled": false}) };
        let mut out = json!({"enabled": true, "healthy": h.healthy()});
        let o = out.as_object_mut().expect("object");
        let client = bnet.lock().await.status(&*feed.lock().await);
        for part in [client, h.auctions.as_ref().expect("auctions").lock().expect("auctions").status()] {
            o.extend(part.as_object().expect("object").clone());
        }
        let bi = h.bnet_info.lock().expect("bnet info");
        o.insert("error".into(), json!(bi.error));
        o.insert("lastCheck".into(), json!(bi.last_check));
        o.insert("nextCheck".into(), if bi.next_check == 0.0 { json!(0) } else { py::num_f(bi.next_check) });
        o.insert("lastSnapshotAt".into(), json!(bi.last_snapshot_at));
        o.insert("snapshots".into(), json!(bi.snapshots));
        out
    }
}
