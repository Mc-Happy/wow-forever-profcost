//! Blizzard Battle.net API client for the WoW Forever auction houses (`bnet.py`).
//!
//! * Token: OAuth client credentials, valid 24 h; renewed an hour before expiry or right away on a 401.
//! * Routes (undocumented): ruleset index → ruleset → auctions index → the configured AH's `key.href` → items feed
//!   and its `commodities` feed. Polled with If-Modified-Since, so an unchanged snapshot costs a tiny 304.
use crate::http::{Http, HttpError, Response};
use base64::Engine;
use profcost_core::auction::Auction;
use profcost_core::{clock, py::Num};
use secrecy::{ExposeSecret, SecretString};
use serde_json::{Value, json};

pub const TOKEN_URL: &str = "https://oauth.battle.net/token";
pub const TOKEN_MARGIN: f64 = 3600.0;
pub const DISCOVER_TTL: f64 = 6.0 * 3600.0;

#[derive(Debug, thiserror::Error)]
pub enum BnetError {
    #[error("{0}")]
    Api(String),
    #[error(transparent)]
    Http(#[from] HttpError),
    #[error("bad JSON from Battle.net: {0}")]
    Json(#[from] serde_json::Error),
}

fn time_left(v: Option<&str>) -> i64 {
    match v {
        Some("SHORT") => 0,
        Some("MEDIUM") => 1,
        Some("LONG") => 2,
        Some("VERY_LONG") => 3,
        _ => 1,
    }
}

pub struct Snapshot {
    pub ts: Num,
    pub last_modified: String,
    pub auctions: Vec<Auction>,
}

pub struct BnetClient {
    client_id: SecretString,
    client_secret: SecretString,
    pub region: String,
    pub namespace: String,
    pub ruleset: i64,
    base: String,
    token: Option<SecretString>,
    pub token_expires: f64,
    pub requests: u64,
}

/// One auction house's feed (several houses share one client and its token).
#[derive(Debug, Clone, Default)]
pub struct HouseFeed {
    pub auction_house: i64,
    items_href: Option<String>,
    commodities_href: Option<String>,
    pub ah_name: Option<String>,
    discovered_at: f64,
    pub last_modified: Option<String>,
}

impl HouseFeed {
    pub fn new(auction_house: i64) -> Self {
        HouseFeed { auction_house, ..Default::default() }
    }

    pub fn discovered(&self) -> bool {
        self.items_href.is_some()
    }
}

impl std::fmt::Debug for BnetClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BnetClient").field("region", &self.region).field("namespace", &self.namespace).finish_non_exhaustive()
    }
}

impl BnetClient {
    pub fn new(client_id: SecretString, client_secret: SecretString, region: &str, namespace: &str, ruleset: i64) -> Self {
        BnetClient {
            client_id,
            client_secret,
            region: region.into(),
            namespace: namespace.into(),
            ruleset,
            base: format!("https://{region}.api.blizzard.com"),
            token: None,
            token_expires: 0.0,
            requests: 0,
        }
    }

    /// The current access token (for the static build's leak guard).
    pub fn token_value(&self) -> Option<String> {
        self.token.as_ref().map(|t| t.expose_secret().to_string())
    }

    async fn token(&mut self, http: &Http, force: bool) -> Result<String, BnetError> {
        if force || self.token.is_none() || clock::now() > self.token_expires - TOKEN_MARGIN {
            let basic = base64::engine::general_purpose::STANDARD.encode(format!(
                "{}:{}",
                self.client_id.expose_secret(),
                self.client_secret.expose_secret()
            ));
            let resp = http
                .request(
                    TOKEN_URL,
                    &[
                        ("Authorization", format!("Basic {basic}")),
                        ("Content-Type", "application/x-www-form-urlencoded".into()),
                        ("User-Agent", "profcost/1.0".into()),
                    ],
                    Some("grant_type=client_credentials"),
                    30,
                )
                .await?;
            self.requests += 1;
            if resp.status != 200 {
                return Err(BnetError::Api(format!("token request failed: HTTP {}", resp.status)));
            }
            let d: Value = serde_json::from_slice(&resp.body)?;
            let tok = d
                .get("access_token")
                .and_then(Value::as_str)
                .ok_or_else(|| BnetError::Api("token response without access_token".into()))?;
            self.token = Some(SecretString::from(tok.to_string()));
            self.token_expires = clock::now() + d.get("expires_in").and_then(Value::as_f64).unwrap_or(86399.0).trunc();
        }
        Ok(self.token.as_ref().expect("token").expose_secret().to_string())
    }

    /// GET with the bearer token; one retry with a fresh token on 401.
    pub async fn get(&mut self, http: &Http, url: &str, if_modified_since: Option<&str>) -> Result<Response, BnetError> {
        let url = if url.contains("namespace=") {
            url.to_string()
        } else {
            format!("{url}{}namespace={}", if url.contains('?') { "&" } else { "?" }, self.namespace)
        };
        let mut last = None;
        for attempt in 0..2 {
            let tok = self.token(http, attempt == 1).await?;
            let mut hdrs = vec![("Authorization", format!("Bearer {tok}")), ("User-Agent", "profcost/1.0".to_string())];
            if let Some(ims) = if_modified_since {
                hdrs.push(("If-Modified-Since", ims.to_string()));
            }
            let resp = http.request(&url, &hdrs, None, 180).await?;
            self.requests += 1;
            if resp.status != 401 {
                return Ok(resp);
            }
            last = Some(resp);
        }
        Ok(last.expect("two attempts"))
    }

    async fn get_json(&mut self, http: &Http, url: &str) -> Result<Value, BnetError> {
        let resp = self.get(http, url, None).await?;
        if resp.status != 200 {
            let path = url.split('?').next().unwrap_or(url).splitn(4, '/').nth(3).map(|p| format!("/{p}")).unwrap_or_default();
            return Err(BnetError::Api(format!("HTTP {} for {path}", resp.status)));
        }
        Ok(serde_json::from_slice(&resp.body)?)
    }

    /// Every auction house of the configured ruleset: (id, English name).
    pub async fn list_houses(&mut self, http: &Http) -> Result<Vec<(i64, Option<String>)>, BnetError> {
        let auc_idx = self.auctions_index(http).await?;
        Ok(auc_idx
            .get("auctions")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|x| (x.get("id").and_then(Value::as_i64).unwrap_or(-1), name_of(x.get("name"))))
            .collect())
    }

    async fn auctions_index(&mut self, http: &Http) -> Result<Value, BnetError> {
        let base = self.base.clone();
        let idx = self.get_json(http, &format!("{base}/data/wow/ruleset/index")).await?;
        let id_of = |v: &Value| v.get("id").and_then(Value::as_i64).unwrap_or(-1);
        let rs = idx
            .get("rulesets")
            .and_then(Value::as_array)
            .and_then(|a| a.iter().find(|r| id_of(r) == self.ruleset))
            .cloned()
            .ok_or_else(|| BnetError::Api(format!("ruleset {} not found", self.ruleset)))?;
        let ruleset = self.get_json(http, &href(&rs, "key").ok_or_else(|| BnetError::Api("ruleset without key".into()))?).await?;
        self.get_json(http, &href(&ruleset, "auctions").ok_or_else(|| BnetError::Api("ruleset without auctions".into()))?).await
    }

    pub async fn discover(&mut self, http: &Http, feed: &mut HouseFeed, force: bool) -> Result<(), BnetError> {
        if !force && feed.items_href.is_some() && clock::now() - feed.discovered_at < DISCOVER_TTL {
            return Ok(());
        }
        let auc_idx = self.auctions_index(http).await?;
        let ah = auc_idx
            .get("auctions")
            .and_then(Value::as_array)
            .and_then(|a| a.iter().find(|x| x.get("id").and_then(Value::as_i64) == Some(feed.auction_house)))
            .cloned()
            .ok_or_else(|| BnetError::Api(format!("auction house {} not in ruleset {}", feed.auction_house, self.ruleset)))?;
        feed.items_href = href(&ah, "key");
        feed.ah_name = name_of(ah.get("name"));
        feed.commodities_href = None; // read from the items feed itself
        feed.discovered_at = clock::now();
        Ok(())
    }

    /// Items feed → auctions (unit price = buyout // quantity; no buyout = bid only).
    pub fn parse_items(d: &Value) -> Vec<Auction> {
        let int = |v: Option<&Value>| v.and_then(|x| x.as_i64().or_else(|| x.as_f64().map(|f| f as i64)));
        d.get("auctions")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|a| {
                let q = int(a.get("quantity")).filter(|q| *q != 0).unwrap_or(1);
                let buy = int(a.get("buyout")).filter(|b| *b != 0);
                Some(Auction {
                    id: int(a.get("id"))?,
                    item: int(a.get("item").and_then(|i| i.get("id")))?,
                    qty: q,
                    price: buy.map_or(0, |b| b.div_euclid(q)),
                    time_left: time_left(a.get("time_left").and_then(Value::as_str)),
                    bid_only: buy.is_none(),
                })
            })
            .collect()
    }

    pub fn parse_commodities(d: &Value) -> Vec<Auction> {
        let int = |v: Option<&Value>| v.and_then(|x| x.as_i64().or_else(|| x.as_f64().map(|f| f as i64)));
        d.get("auctions")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|a| {
                Some(Auction {
                    id: int(a.get("id"))?,
                    item: int(a.get("item").and_then(|i| i.get("id")))?,
                    qty: int(a.get("quantity")).filter(|q| *q != 0).unwrap_or(1),
                    price: int(a.get("unit_price")).unwrap_or(0),
                    time_left: time_left(a.get("time_left").and_then(Value::as_str)),
                    bid_only: false,
                })
            })
            .collect()
    }

    /// `None` when the snapshot hasn't changed (304).
    pub async fn fetch_snapshot(&mut self, http: &Http, feed: &mut HouseFeed) -> Result<Option<Snapshot>, BnetError> {
        self.discover(http, feed, false).await?;
        let href = feed.items_href.clone().expect("discovered");
        let lm_req = feed.last_modified.clone();
        let mut resp = self.get(http, &href, lm_req.as_deref()).await?;
        if resp.status == 304 {
            return Ok(None);
        }
        if resp.status == 404 {
            self.discover(http, feed, true).await?; // routes are undocumented and may move
            let href = feed.items_href.clone().expect("discovered");
            resp = self.get(http, &href, None).await?;
        }
        if resp.status != 200 {
            return Err(BnetError::Api(format!("auctions feed: HTTP {}", resp.status)));
        }
        let lm = resp.header("Last-Modified").map(str::to_string);
        let d: Value = serde_json::from_slice(&resp.body)?;
        drop(resp);
        let mut auctions = Self::parse_items(&d);
        if let Some(h) = d.get("commodities").and_then(|c| c.get("href")).and_then(Value::as_str) {
            feed.commodities_href = Some(h.to_string());
        }
        drop(d);
        if let Some(ch) = feed.commodities_href.clone() {
            let cr = self.get(http, &ch, None).await?;
            if cr.status != 200 {
                return Err(BnetError::Api(format!("commodities feed: HTTP {}", cr.status)));
            }
            auctions.extend(Self::parse_commodities(&serde_json::from_slice(&cr.body)?));
        }
        let ts = lm
            .as_deref()
            .and_then(|s| httpdate::parse_http_date(s).ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| Num::F(d.as_secs_f64()))
            .unwrap_or_else(|| Num::F(clock::now()));
        let last_modified =
            lm.unwrap_or_else(|| httpdate::fmt_http_date(std::time::UNIX_EPOCH + std::time::Duration::from_secs_f64(ts.f())));
        feed.last_modified = Some(last_modified.clone());
        Ok(Some(Snapshot { ts, last_modified, auctions }))
    }

    /// A WoW Forever character by slug (`first-surname`, no realm): profile plus equipment, statistics, specializations and
    /// professions in one object. `None` when Blizzard has no public profile (never logged out above level 10, or a typo).
    pub async fn character(&mut self, http: &Http, slug: &str) -> Result<Option<Value>, BnetError> {
        let ns = format!("profile-forever-{}", self.region);
        let base = format!("{}/profile/wow/character/{}", self.base, crate::wowhead::urlencode(slug));
        let url = |sub: &str| format!("{base}{sub}?namespace={ns}&locale=en_GB");
        let resp = self.get(http, &url(""), None).await?;
        match resp.status {
            200 => {}
            404 => return Ok(None),
            s => return Err(BnetError::Api(format!("HTTP {s} for the character profile"))),
        }
        let mut out =
            json!({"slug": slug, "fetchedAt": clock::now().trunc() as i64, "profile": serde_json::from_slice::<Value>(&resp.body)?});
        for (key, sub) in [
            ("equipment", "/equipment"),
            ("statistics", "/statistics"),
            ("specializations", "/specializations"),
            ("professions", "/professions"),
        ] {
            let r = self.get(http, &url(sub), None).await?;
            out[key] = match r.status {
                200 => serde_json::from_slice(&r.body)?,
                404 => Value::Null,
                s => return Err(BnetError::Api(format!("HTTP {s} for the character {key}"))),
            };
        }
        // portrait renders: optional (not every namespace serves them), never an error
        let r = self.get(http, &url("/character-media"), None).await?;
        out["media"] = if r.status == 200 { serde_json::from_slice(&r.body).unwrap_or(Value::Null) } else { Value::Null };
        // history extras (reputations, quests, mounts, honor, achievements, dungeon statistics): optional, trimmed by `extra_of`
        let mut raw = serde_json::Map::new();
        for (key, sub) in [
            ("reputations", "/reputations"),
            ("quests", "/quests/completed"),
            ("mounts", "/collections/mounts"),
            ("pvp", "/pvp-summary"),
            ("achievements", "/achievements"),
            ("stats", "/achievements/statistics"),
            ("pets", "/hunter-pets"),
            ("active", "/quests"),
        ] {
            let r = self.get(http, &url(sub), None).await?;
            if r.status == 200
                && let Ok(v) = serde_json::from_slice::<Value>(&r.body)
            {
                raw.insert(key.into(), v);
            }
        }
        // the guild's own record (member count); the roster is never read: it lists other players
        if let Some(g) = out["profile"]["guild"]["slug"].as_str().map(crate::wowhead::urlencode) {
            let r = self.get(http, &format!("{}/data/wow/guild/{g}?namespace={ns}&locale=en_GB", self.base), None).await?;
            if r.status == 200
                && let Ok(v) = serde_json::from_slice::<Value>(&r.body)
            {
                raw.insert("guild".into(), v);
            }
        }
        out["extra"] = extra_of(&Value::Object(raw));
        Ok(Some(out))
    }

    /// Forever quest areas (zones, dungeons, cities): `{"<area id>": name}` from the static namespace. QuestieDB's zone
    /// ids are the same area ids.
    pub async fn quest_areas(&mut self, http: &Http) -> Result<Value, BnetError> {
        self.static_names(http, "quest/area/index", "areas").await
    }

    /// Reputation faction names (`{id: name}`) from the static Forever namespace.
    pub async fn reputation_factions(&mut self, http: &Http) -> Result<Value, BnetError> {
        self.static_names(http, "reputation-faction/index", "factions").await
    }

    /// A static-namespace index (`/data/wow/{path}`) as `{id: name}` from its `list` array.
    async fn static_names(&mut self, http: &Http, path: &str, list: &str) -> Result<Value, BnetError> {
        let url = format!("{}/data/wow/{path}?namespace=static-forever-{}&locale=en_GB", self.base, self.region);
        let r = self.get(http, &url, None).await?;
        if r.status != 200 {
            return Err(BnetError::Api(format!("HTTP {} for {path}", r.status)));
        }
        let v: Value = serde_json::from_slice(&r.body)?;
        Ok(Value::Object(
            v[list].as_array().into_iter().flatten().filter_map(|a| Some((a["id"].as_i64()?.to_string(), a["name"].clone()))).collect(),
        ))
    }

    pub fn status(&self, feed: &HouseFeed) -> Value {
        json!({"region": self.region, "namespace": self.namespace, "ruleset": self.ruleset, "auctionHouse": feed.auction_house,
               "auctionHouseName": feed.ah_name, "tokenValidUntil": if self.token.is_some() { Some(self.token_expires.trunc() as i64) } else { None },
               "discovered": feed.items_href.is_some(), "lastModified": feed.last_modified, "requests": self.requests})
    }
}

/// The history extras in compact form; a key is absent when its endpoint was not served (or empty for titles-like gaps):
/// `rep` = [[faction, tier, tier name]], `quests` / `mounts` = [[id, name]], `hk`, `ach` = [[id, name, completed ms]],
/// `dungeon` = see [`dungeon_of`], `pets` = [[name, level, creature, active]], `active` = quests in progress [[id, name]],
/// `guild` = {name, members}, `records` = see [`RECORDS`].
pub fn extra_of(raw: &Value) -> Value {
    let mut o = serde_json::Map::new();
    let pair = |x: &Value| json!([x["id"], x["name"]]);
    if let Some(a) = raw["reputations"]["reputations"].as_array() {
        o.insert("rep".into(), a.iter().map(|r| json!([r["faction"]["name"], r["standing"]["tier"], r["standing"]["name"]])).collect());
    }
    if let Some(a) = raw["quests"]["quests"].as_array() {
        o.insert("quests".into(), a.iter().map(pair).collect());
    }
    if let Some(a) = raw["mounts"]["mounts"].as_array() {
        o.insert("mounts".into(), a.iter().map(|m| pair(&m["mount"])).collect());
    }
    if let Some(hk) = raw["pvp"]["honorable_kills"].as_i64() {
        o.insert("hk".into(), hk.into());
    }
    if let Some(a) = raw["achievements"]["achievements"].as_array() {
        o.insert(
            "ach".into(),
            a.iter()
                .filter(|x| x["completed_timestamp"].is_number())
                .map(|x| json!([x["achievement"]["id"], x["achievement"]["name"], x["completed_timestamp"]]))
                .collect(),
        );
    }
    if let Some(cats) = raw["stats"]["categories"].as_array() {
        o.insert("dungeon".into(), dungeon_of(cats));
        o.insert("records".into(), records_of(cats));
    }
    if let Some(a) = raw["pets"]["hunter_pets"].as_array() {
        o.insert(
            "pets".into(),
            a.iter().map(|p| json!([p["name"], p["level"], p["creature"]["name"], p["is_active"].as_bool().unwrap_or(false)])).collect(),
        );
    }
    if let Some(a) = raw["active"]["in_progress"].as_array() {
        o.insert("active".into(), a.iter().map(pair).collect());
    }
    if raw["guild"]["name"].is_string() {
        o.insert("guild".into(), json!({"name": raw["guild"]["name"], "members": raw["guild"]["member_count"]}));
    }
    Value::Object(o)
}

/// The party-records statistics: (key, exact statistic name).
pub const RECORDS: [(&str, &str); 17] = [
    ("kills", "Total kills"),
    ("critters", "Critters killed"),
    ("kb", "Total Killing Blows"),
    ("deaths", "Total deaths"),
    ("fall", "Deaths from falling"),
    ("pvpDeaths", "Total deaths from other players"),
    ("flights", "Flight paths taken"),
    ("hearths", "Number of times hearthed"),
    ("hpots", "Health potions consumed"),
    ("mpots", "Mana potions consumed"),
    ("elixirs", "Elixirs consumed"),
    ("food", "Food eaten"),
    ("drinks", "Beverages consumed"),
    ("bandages", "Bandages used"),
    ("fish", "Fish caught"),
    ("abandoned", "Quests abandoned"),
    ("camped", "Times camped"),
];

/// {key: quantity} for the [`RECORDS`] statistics the character has (absent ones are left out).
fn records_of(cats: &[Value]) -> Value {
    let mut all = Vec::new();
    stats_flat(cats, &mut all);
    let mut o = serde_json::Map::new();
    for (k, n) in RECORDS {
        if let Some(q) = all.iter().find(|s| s.0.eq_ignore_ascii_case(n)).map(|s| s.1) {
            o.insert(k.into(), q.into());
        }
    }
    Value::Object(o)
}

/// Every statistic (name, quantity) of the categories and their sub-categories.
fn stats_flat(cats: &[Value], out: &mut Vec<(String, i64)>) {
    for c in cats {
        for s in c["statistics"].as_array().into_iter().flatten() {
            if let (Some(n), Some(q)) = (s["name"].as_str(), s["quantity"].as_f64()) {
                out.push((n.to_string(), q.round() as i64));
            }
        }
        if let Some(sub) = c["sub_categories"].as_array() {
            stats_flat(sub, out);
        }
    }
}

/// "Edwin VanCleef Kills (Deadmines)" -> ("Edwin VanCleef", "Deadmines"); the casing of "kills" varies.
pub fn boss_stat(name: &str) -> Option<(String, String)> {
    let at = name.to_ascii_lowercase().rfind(" kills (")?; // ASCII-only: byte offsets stay valid
    let dungeon = name[at + 8..].strip_suffix(')')?;
    let boss = name[..at].trim();
    (!boss.is_empty() && !dungeon.is_empty()).then(|| (boss.to_string(), dungeon.to_string()))
}

/// The dungeon part of `/achievements/statistics`: `entered` (5-player dungeons), `raids`, `deaths` (in 5-player
/// dungeons) and `bosses` = [[boss, dungeon, kills]].
fn dungeon_of(cats: &[Value]) -> Value {
    let mut all = Vec::new();
    stats_flat(cats, &mut all);
    let find = |n: &str| all.iter().find(|s| s.0.eq_ignore_ascii_case(n)).map(|s| s.1);
    let bosses: Vec<Value> = all.iter().filter_map(|(n, q)| boss_stat(n).map(|(b, d)| json!([b, d, q]))).collect();
    json!({
        "entered": find("Total 5-player dungeons entered"),
        "raids": find("Total 10-player raids entered").unwrap_or(0) + find("Total 25-player raids entered").unwrap_or(0)
            + find("Total 40-player raids entered").unwrap_or(0) + find("Total 20-player raids entered").unwrap_or(0),
        "deaths": find("Total deaths in 5-player dungeons"),
        "bosses": bosses,
    })
}

fn href(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(|x| x.get("href")).and_then(Value::as_str).map(str::to_string)
}

/// Localized name object → English (en_GB, then en_US), or a plain string.
fn name_of(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::Object(m)) => m.get("en_GB").or_else(|| m.get("en_US")).and_then(Value::as_str).map(str::to_string),
        Some(Value::String(s)) => Some(s.clone()),
        _ => None,
    }
}

/// Normalize "First Surname" / "first-surname" to the profile slug; `None` unless it is exactly two words of letters.
pub fn character_slug(input: &str) -> Option<String> {
    let lower = input.trim().to_lowercase();
    let parts: Vec<&str> = lower.split(|c: char| c.is_whitespace() || c == '-').filter(|p| !p.is_empty()).collect();
    (parts.len() == 2 && parts.iter().all(|p| p.chars().all(char::is_alphabetic) && p.chars().count() <= 24)).then(|| parts.join("-"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extras_are_trimmed() {
        let raw = json!({
            "reputations": {"reputations": [{"faction": {"name": "Ironforge", "id": 47, "key": {"href": "x"}},
                "standing": {"raw": 5000, "value": 1000, "max": 6000, "tier": 4, "name": "Friendly"}}]},
            "quests": {"quests": [{"id": 1, "name": "A", "key": {"href": "x"}}]},
            "mounts": {"mounts": [{"mount": {"id": 9, "name": "Ram"}, "is_useable": true}]},
            "pvp": {"honorable_kills": 78, "pvp_rank": 0, "character": {"name": "Secret"}},
            "achievements": {"achievements": [
                {"id": 3, "achievement": {"id": 3, "name": "Explore Duskwood"}, "completed_timestamp": 1700000000000_i64},
                {"id": 4, "achievement": {"id": 4, "name": "Not yet"}}
            ]},
        });
        assert_eq!(
            extra_of(&raw),
            json!({"rep": [["Ironforge", 4, "Friendly"]], "quests": [[1, "A"]], "mounts": [[9, "Ram"]], "hk": 78,
                   "ach": [[3, "Explore Duskwood", 1700000000000_i64]]})
        );
        // endpoints not served: keys absent
        assert_eq!(extra_of(&json!({})), json!({}));
        let stats = json!({"stats": {"categories": [
            {"name": "Dungeons & Raids", "statistics": [
                {"name": "Total 5-player dungeons entered", "quantity": 34.0},
                {"name": "Total 10-player raids entered", "quantity": 1.0}],
             "sub_categories": [{"name": "Boss Kills", "statistics": [
                {"name": "Edwin VanCleef Kills (Deadmines)", "quantity": 2.0},
                {"name": "High Inquisitor Whitemane kills (Scarlet Monastery)", "quantity": 1.0}]}]},
            {"name": "Deaths", "sub_categories": [{"name": "Dungeons and Raids", "statistics": [
                {"name": "Total deaths in 5-player dungeons", "quantity": 16.0}]}]},
        ]}});
        assert_eq!(
            extra_of(&stats)["dungeon"],
            json!({"entered": 34, "raids": 1, "deaths": 16, "bosses": [
                ["Edwin VanCleef", "Deadmines", 2], ["High Inquisitor Whitemane", "Scarlet Monastery", 1]]})
        );
        assert_eq!(boss_stat("Bandages used"), None);
        assert_eq!(extra_of(&stats)["records"], json!({}));
        let more = json!({
            "stats": {"categories": [{"name": "Kills", "statistics": [{"name": "Total kills", "quantity": 10640.0}],
                "sub_categories": [{"name": "Travel", "statistics": [{"name": "Flight paths taken", "quantity": 209.0}]}]}]},
            "pets": {"hunter_pets": [{"name": "Yogi", "level": 45, "creature": {"name": "Ironfur Bear", "id": 1}, "is_active": true},
                {"name": "Sly", "level": 41, "creature": {"name": "Moonstalker", "id": 2}}]},
            "active": {"in_progress": [{"name": "Saltwater Savages", "id": 95118, "key": {"href": "x"}}]},
            "guild": {"name": "G", "id": 1, "member_count": 134, "roster": {"href": "x"}},
        });
        let x = extra_of(&more);
        assert_eq!(x["records"], json!({"kills": 10640, "flights": 209}));
        assert_eq!(x["pets"], json!([["Yogi", 45, "Ironfur Bear", true], ["Sly", 41, "Moonstalker", false]]));
        assert_eq!(x["active"], json!([[95118, "Saltwater Savages"]]));
        assert_eq!(x["guild"], json!({"name": "G", "members": 134}));
    }

    #[test]
    fn character_slugs() {
        assert_eq!(character_slug("Mirelle Hartwood").as_deref(), Some("mirelle-hartwood"));
        assert_eq!(character_slug("  mirelle-HARTWOOD ").as_deref(), Some("mirelle-hartwood"));
        assert_eq!(character_slug("Ädä Brïghtwood").as_deref(), Some("ädä-brïghtwood"));
        assert_eq!(character_slug("Mirelle"), None);
        assert_eq!(character_slug("a b c"), None);
        assert_eq!(character_slug("../etc passwd"), None);
        assert_eq!(character_slug("x1 y"), None);
    }

    #[test]
    fn parses_feeds_like_python() {
        let items = json!({"auctions": [
            {"id": 1, "item": {"id": 10}, "quantity": 3, "buyout": 1000, "time_left": "LONG"},
            {"id": 2, "item": {"id": 11}, "bid": 50, "time_left": "SHORT"},
            {"id": 3, "item": {"id": 12}, "buyout": 7, "time_left": "WEIRD"}]});
        let a = BnetClient::parse_items(&items);
        assert_eq!(a[0], Auction { id: 1, item: 10, qty: 3, price: 333, time_left: 2, bid_only: false });
        assert_eq!(a[1], Auction { id: 2, item: 11, qty: 1, price: 0, time_left: 0, bid_only: true });
        assert_eq!(a[2].time_left, 1);
        let c = BnetClient::parse_commodities(
            &json!({"auctions": [{"id": 9, "item": {"id": 5}, "quantity": 20, "unit_price": 12, "time_left": "VERY_LONG"}]}),
        );
        assert_eq!(c[0], Auction { id: 9, item: 5, qty: 20, price: 12, time_left: 3, bid_only: false });
    }
}
