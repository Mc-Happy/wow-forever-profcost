//! `config.json` + environment overrides (same keys and defaults as `proxy.py`'s `load_config`).
use secrecy::{ExposeSecret, SecretString};
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};

/// Environment variables that override secrets from config.json (GitHub Actions repository secrets).
pub const ENV_SECRETS: [(&str, &str); 3] =
    [("apiKey", "UNDERMINE_API_KEY"), ("bnetClientId", "BNET_CLIENT_ID"), ("bnetClientSecret", "BNET_CLIENT_SECRET")];

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("config.json not found - copy config.example.json to config.json and fill in your API key (or set UNDERMINE_API_KEY).")]
    Missing,
    #[error("config.json: apiKey is empty (or set UNDERMINE_API_KEY).")]
    NoApiKey,
    #[error("config.json: {0}")]
    Invalid(String),
}

/// One auction house: Undermine realm slug + Blizzard AH id + the cut it takes from sales.
#[derive(Debug, Clone, PartialEq)]
pub struct HouseCfg {
    /// Short id used in routes (`?ah=`), file names and the page (`[a-z]+`).
    pub key: String,
    pub name: String,
    /// 'A' (Alliance), 'H' (Horde) or 'N' (neutral, usable by both).
    pub side: char,
    /// Undermine realm slug (`pvp-alliance`, `pvp-neutral`, ...).
    pub realm: String,
    pub bnet_auction_house: i64,
    /// AH cut on sales (0.05 faction houses, 0.15 neutral in Classic).
    pub cut: f64,
}

impl HouseCfg {
    /// State file name for this house: the primary house keeps the historical names (`bnet_state.json`), others
    /// get the key appended (`bnet_state.neutral.json`).
    pub fn state_name(&self, base: &str, primary: bool) -> String {
        if primary { format!("{base}.json") } else { format!("{base}.{}.json", self.key) }
    }
}

/// `houses` from config.json, or the defaults built around the legacy `realm` / `bnetAuctionHouse` keys
/// (Alliance + neutral Blackwater; Horde listed but disabled). Enabled houses only, primary first.
fn houses(cfg: &Map<String, Value>, primary: &str) -> Result<Vec<HouseCfg>, ConfigError> {
    let legacy_realm = cfg.get("realm").and_then(Value::as_str).unwrap_or("pvp-alliance");
    let legacy_ah = cfg.get("bnetAuctionHouse").and_then(Value::as_i64).unwrap_or(110);
    let defaults = serde_json::json!([
        {"key": "alliance", "name": "Alliance", "side": "A", "realm": legacy_realm, "bnetAuctionHouse": legacy_ah, "cut": 0.05},
        {"key": "neutral", "name": "Blackwater", "side": "N", "realm": "pvp-neutral", "bnetAuctionHouse": 116, "cut": 0.15},
        {"key": "horde", "name": "Horde", "side": "H", "realm": "pvp-horde", "bnetAuctionHouse": 113, "cut": 0.05, "enabled": false}
    ]);
    let list = cfg.get("houses").filter(|v| v.is_array()).unwrap_or(&defaults);
    let bad = |m: String| ConfigError::Invalid(format!("houses: {m}"));
    let mut out: Vec<HouseCfg> = Vec::new();
    for h in list.as_array().into_iter().flatten() {
        let key = h.get("key").and_then(Value::as_str).unwrap_or_default().to_string();
        if key.is_empty() || key.len() > 20 || !key.chars().all(|c| c.is_ascii_lowercase()) {
            return Err(bad(format!("key {key:?} must be 1-20 lowercase letters")));
        }
        if out.iter().any(|o| o.key == key) {
            return Err(bad(format!("duplicate key {key:?}")));
        }
        if !h.get("enabled").and_then(Value::as_bool).unwrap_or(true) {
            continue;
        }
        let side = match h.get("side").and_then(Value::as_str).unwrap_or("N") {
            "A" => 'A',
            "H" => 'H',
            "N" => 'N',
            s => return Err(bad(format!("{key}: side {s:?} must be A, H or N"))),
        };
        let realm = h.get("realm").and_then(Value::as_str).unwrap_or_default().to_string();
        if realm.is_empty() || !realm.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return Err(bad(format!("{key}: realm {realm:?} is not a valid Undermine slug")));
        }
        let cut = h.get("cut").and_then(Value::as_f64).unwrap_or(0.05);
        if !(0.0..0.5).contains(&cut) {
            return Err(bad(format!("{key}: cut {cut} must be a fraction such as 0.05")));
        }
        out.push(HouseCfg {
            name: h.get("name").and_then(Value::as_str).map_or_else(|| key.clone(), str::to_string),
            key,
            side,
            realm,
            bnet_auction_house: h.get("bnetAuctionHouse").and_then(Value::as_i64).unwrap_or(0),
            cut,
        });
    }
    let Some(pos) = out.iter().position(|h| h.key == primary) else {
        return Err(bad(format!("primaryHouse {primary:?} is not an enabled house")));
    };
    let p = out.remove(pos);
    out.insert(0, p);
    Ok(out)
}

/// Effective configuration. Secrets are wrapped so they never show up in `Debug` output or logs.
#[derive(Debug, Clone)]
pub struct Config {
    pub data_dir: PathBuf,
    pub api_key: SecretString,
    pub region: String,
    pub realm: String,
    pub host: String,
    pub port: u16,
    pub tracker_enabled: bool,
    pub tracker_max_items: usize,
    pub tracker_reserve_points: i64,
    pub market_enabled: bool,
    pub market_backfill_per_hour: i64,
    pub market_track_min_sold_per_day: f64,
    pub market_track_max: usize,
    pub bnet_enabled: bool,
    pub bnet_client_id: Option<SecretString>,
    pub bnet_client_secret: Option<SecretString>,
    pub bnet_region: String,
    pub bnet_namespace: String,
    pub bnet_ruleset: i64,
    pub bnet_auction_house: i64,
    /// Enabled auction houses, the primary one first (it answers requests without `?ah=`).
    pub houses: Vec<HouseCfg>,
    /// Character slugs (`first-surname`) whose profiles the static build snapshots (`characters` / `PROFCOST_CHARACTERS`).
    pub characters: Vec<String>,
    /// Items whose price history is always collected and published (`watchItems`), e.g. gear followed on the Pages site.
    /// Watch keys: `"123"` (primary house) or `"123@neutral"`.
    pub watch_items: Vec<String>,
    /// Web Push for the watchlist (`pushEnabled`, default on; only `serve` sends).
    pub push_enabled: bool,
    /// VAPID contact (`pushContact`, a `mailto:` or `https:` URL push services may use to reach the operator).
    pub push_contact: String,
}

/// Character slugs from `PROFCOST_CHARACTERS` (comma-separated) or the `characters` array; invalid names are dropped.
fn characters(env: Option<String>, cfg: Option<&Value>) -> Vec<String> {
    let raw: Vec<String> = match env {
        Some(v) => v.split(',').map(str::to_string).collect(),
        None => cfg.and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default(),
    };
    let mut out: Vec<String> = Vec::new();
    for slug in raw.iter().filter_map(|c| crate::bnet::character_slug(c)) {
        if !out.contains(&slug) {
            out.push(slug);
        }
    }
    out
}

/// `watchItems`: item ids (numbers or strings, `"123@neutral"` for another house) as watch keys, deduplicated, at most 500.
fn watch_items(v: Option<&Value>) -> Vec<String> {
    use profcost_core::watch::{parse_wkey, wkey};
    let mut out: Vec<String> = Vec::new();
    for x in v.and_then(Value::as_array).into_iter().flatten() {
        let raw = x.as_i64().map(|i| i.to_string()).or_else(|| x.as_str().map(str::to_string)).unwrap_or_default();
        if let Some((id, ah)) = parse_wkey(&raw) {
            let k = wkey(id, &ah);
            if !out.contains(&k) && out.len() < 500 {
                out.push(k);
            }
        }
    }
    out
}

impl Config {
    /// Data directory: `PROFCOST_DATA_DIR`, else `default_dir` (state files, `cache/`, `config.json`).
    pub fn data_dir(default_dir: &Path) -> PathBuf {
        std::env::var_os("PROFCOST_DATA_DIR").map(PathBuf::from).unwrap_or_else(|| default_dir.to_path_buf())
    }

    pub fn load(data_dir: &Path) -> Result<Config, ConfigError> {
        let env = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
        let path = data_dir.join("config.json");
        let mut cfg: Map<String, Value> = match std::fs::read(&path) {
            Ok(raw) => serde_json::from_slice(&raw).map_err(|e| ConfigError::Invalid(e.to_string()))?,
            Err(_) if env(ENV_SECRETS[0].1).is_some() => Map::new(),
            Err(_) => return Err(ConfigError::Missing),
        };
        for (key, var) in ENV_SECRETS {
            if let Some(v) = env(var) {
                cfg.insert(key.into(), Value::String(v));
            }
        }
        if env("BNET_CLIENT_ID").is_some() && env("BNET_CLIENT_SECRET").is_some() {
            cfg.insert("bnetEnabled".into(), Value::Bool(true));
        }
        let s = |k: &str, d: &str| cfg.get(k).and_then(Value::as_str).unwrap_or(d).to_string();
        let i = |k: &str, d: i64| cfg.get(k).and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64))).unwrap_or(d);
        let f = |k: &str, d: f64| cfg.get(k).and_then(Value::as_f64).unwrap_or(d);
        let b = |k: &str, d: bool| cfg.get(k).and_then(Value::as_bool).unwrap_or(d);
        let secret = |k: &str| cfg.get(k).and_then(Value::as_str).filter(|v| !v.is_empty()).map(|v| SecretString::from(v.to_string()));
        let api_key = secret("apiKey").ok_or(ConfigError::NoApiKey)?;
        let bnet_region = s("bnetRegion", "eu");
        let houses = houses(&cfg, &s("primaryHouse", "alliance"))?;
        Ok(Config {
            data_dir: data_dir.to_path_buf(),
            api_key,
            region: s("region", "euf"),
            realm: houses[0].realm.clone(),
            host: s("host", "0.0.0.0"),
            port: u16::try_from(i("port", 8000)).map_err(|_| ConfigError::Invalid("port out of range".into()))?,
            tracker_enabled: b("trackerEnabled", true),
            tracker_max_items: i("trackerMaxItems", 100).max(0) as usize,
            tracker_reserve_points: i("trackerReservePoints", 50),
            market_enabled: b("marketEnabled", true),
            market_backfill_per_hour: i("marketBackfillPerHour", 1500),
            market_track_min_sold_per_day: f("marketTrackMinSoldPerDay", 0.5),
            market_track_max: i("marketTrackMax", 1000).max(0) as usize,
            bnet_enabled: b("bnetEnabled", false),
            bnet_client_id: secret("bnetClientId"),
            bnet_client_secret: secret("bnetClientSecret"),
            bnet_namespace: s("bnetNamespace", &format!("dynamic-forever-{bnet_region}")),
            bnet_region,
            bnet_ruleset: i("bnetRuleset", 1),
            bnet_auction_house: houses[0].bnet_auction_house,
            houses,
            characters: characters(env("PROFCOST_CHARACTERS"), cfg.get("characters")),
            watch_items: watch_items(cfg.get("watchItems")),
            push_enabled: b("pushEnabled", true),
            push_contact: s("pushContact", crate::push::DEFAULT_CONTACT),
        })
    }

    /// Blizzard credentials when the feed is enabled and both values are set.
    pub fn bnet_credentials(&self) -> Option<(SecretString, SecretString)> {
        match (self.bnet_enabled, &self.bnet_client_id, &self.bnet_client_secret) {
            (true, Some(id), Some(secret)) => Some((id.clone(), secret.clone())),
            _ => None,
        }
    }

    /// All secret values (for the static build's leak guard).
    pub fn secret_values(&self) -> Vec<String> {
        [Some(&self.api_key), self.bnet_client_id.as_ref(), self.bnet_client_secret.as_ref()]
            .into_iter()
            .flatten()
            .map(|s| s.expose_secret().to_string())
            .collect()
    }

    pub fn state_path(&self, name: &str) -> PathBuf {
        self.data_dir.join(name)
    }

    pub fn cache_dir(&self) -> PathBuf {
        self.data_dir.join("cache")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn character_list() {
        let cfg = json!(["Mirelle Hartwood", "mirelle-hartwood", "bad", 3]);
        assert_eq!(characters(None, Some(&cfg)), vec!["mirelle-hartwood"]);
        assert_eq!(characters(Some("a b, c-d".into()), Some(&cfg)), vec!["a-b", "c-d"]);
        assert!(characters(None, None).is_empty());
    }

    #[test]
    fn watch_item_keys() {
        let v = json!([12, "12", "13@neutral", " 14 ", "x", 0, "15@BAD"]);
        assert_eq!(watch_items(Some(&v)), vec!["12", "13@neutral", "14"]);
    }

    fn obj(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap_or_default()
    }

    #[test]
    fn house_defaults_follow_legacy_keys() {
        let h = houses(&obj(json!({"realm": "pvp-alliance", "bnetAuctionHouse": 110})), "alliance").unwrap();
        assert_eq!(h.iter().map(|h| h.key.as_str()).collect::<Vec<_>>(), ["alliance", "neutral"]);
        assert_eq!((h[1].realm.as_str(), h[1].bnet_auction_house, h[1].cut, h[1].side), ("pvp-neutral", 116, 0.15, 'N'));
        assert_eq!(h[0].state_name("bnet_state", true), "bnet_state.json");
        assert_eq!(h[1].state_name("bnet_state", false), "bnet_state.neutral.json");
        let h = houses(&obj(json!({})), "neutral").unwrap();
        assert_eq!(h[0].key, "neutral");
    }

    #[test]
    fn house_validation() {
        let one = |v: Value| houses(&obj(json!({ "houses": v })), "alliance");
        assert!(one(json!([{"key": "alliance", "realm": "pvp-alliance", "side": "A"}])).is_ok());
        assert!(one(json!([{"key": "Alliance", "realm": "pvp-alliance"}])).is_err());
        assert!(one(json!([{"key": "alliance", "realm": "x"}, {"key": "alliance", "realm": "y"}])).is_err());
        assert!(one(json!([{"key": "alliance", "realm": "../x"}])).is_err());
        assert!(one(json!([{"key": "alliance", "realm": "x", "enabled": false}])).is_err()); // primary disabled
        assert!(one(json!([{"key": "alliance", "realm": "x", "side": "Z"}])).is_err());
    }
}
