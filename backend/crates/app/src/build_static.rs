//! `profcost build-static`: one collection round, then `site/` with one JSON file per proxy route (GitHub Pages).
//! Port of build_static.py - same file layout, manifest and leak guard.
use crate::app::{App, House};
use crate::collectors;
use crate::routes::route;
use base64::Engine;
use profcost_clients::wowhead::{self, TTL_ITEM, TTL_SPELL, TTL_WOWHEAD, TipKind, WH_BASE};
use profcost_core::{clock, py};
use regex::Regex;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Same list as PROFESSIONS in index.html.
pub const PROFESSIONS: [i64; 8] = [171, 164, 333, 202, 165, 197, 185, 129];
const FOREVER: f64 = 1e9;
const CACHE_MAX_AGE: f64 = 10.0 * 86400.0;

fn wh_url(ep: &str, q: &[(&str, String)]) -> String {
    let mut q: Vec<_> = q.to_vec();
    q.sort();
    let qs: Vec<String> = q.iter().map(|(k, v)| format!("{k}={v}")).collect();
    format!("{WH_BASE}/profession-leveling-guides/{ep}?{}", qs.join("&"))
}

fn wh_headers() -> Vec<(&'static str, String)> {
    vec![("Accept", "application/json".into()), ("X-Requested-With", "XMLHttpRequest".into())]
}

/// Professions whose recipes make enchants (Enchanting, Leatherworking, Engineering, Blacksmithing) - the Enchants tab.
const ENCHANT_PROFS: [i64; 4] = [333, 165, 202, 164];
static ENCHANT_SPELL: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
    Regex::new(r"^Enchant (?:Bracers?|Gloves|Boots|Chest|Cloak|Shield|Off-Hand|Necklace|2H Weapon|Weapon) - ").expect("re")
});
/// Same pre-filter as `ENCHANT_ITEM_NAME` in frontend/src/domain/enchantCatalog.ts.
static ENCHANT_ITEM: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
    Regex::new(
        r"(?i)armor kit|scope|accurascope|sharpening stone|weightstone|counterweight|weapon chain|shield spike|wizard oil|mana oil|spurs",
    )
    .expect("re")
});

fn character_key(slug: &str) -> String {
    format!("bnet:character:{slug}")
}

/// Tooltips the Enchants tab reads: enchant spells and likely enchant items (the characters' own gear tooltips are
/// sealed into their files, see `character_bundle`).
pub fn tip_keys(wh: &Wowhead) -> BTreeSet<(&'static str, i64)> {
    let mut out = BTreeSet::new();
    for ((ep, skill, guide), body) in wh {
        if ep != "catalog" || guide.is_some() || !ENCHANT_PROFS.contains(skill) {
            continue;
        }
        let Ok(v) = serde_json::from_slice::<Value>(body) else { continue };
        let c = &v["catalog"];
        for r in c["recipes"].as_array().into_iter().flatten() {
            let name = r["name"].as_str().unwrap_or("");
            match r["creates"].get(0).and_then(Value::as_i64) {
                None if *skill == 333 && ENCHANT_SPELL.is_match(name) => {
                    if let Some(id) = r["id"].as_i64() {
                        out.insert(("spell", id));
                    }
                }
                Some(item) => {
                    let iname = c["items"][item.to_string()]["name"].as_str().unwrap_or(name);
                    if ENCHANT_ITEM.is_match(iname) {
                        out.insert(("item", item));
                    }
                }
                None => {}
            }
        }
    }
    out
}

/// A character's worn items and the items its current enchants come from (from the cached profile). Their infos and
/// tooltips travel inside the character's encrypted file, so the open site does not reveal anyone's gear set.
fn character_gear(app: &App, slug: &str) -> BTreeSet<i64> {
    let mut out = BTreeSet::new();
    let Some(hit) = app.cache.get(&character_key(slug), FOREVER) else { return out };
    let Ok(v) = serde_json::from_slice::<Value>(&hit.body) else { return out };
    for it in v["equipment"]["equipped_items"].as_array().into_iter().flatten() {
        if let Some(id) = it["item"]["id"].as_i64() {
            out.insert(id);
        }
        for e in it["enchantments"].as_array().into_iter().flatten() {
            if let Some(id) = e["source_item"]["id"].as_i64() {
                out.insert(id);
            }
        }
    }
    out
}

/// The character bundle plus `_extras` (item infos and tooltip texts of its gear) as sealed into `bnet/c/{id}.json`.
fn character_bundle(app: &App, slug: &str, body: &[u8]) -> anyhow::Result<Vec<u8>> {
    let mut v: Value = serde_json::from_slice(body)?;
    let (mut items, mut tips) = (serde_json::Map::new(), serde_json::Map::new());
    for id in character_gear(app, slug) {
        if let Some(hit) = app.cache.get(&format!("item2:{id}"), FOREVER)
            && let Ok(j) = serde_json::from_slice::<Value>(&hit.body)
        {
            items.insert(id.to_string(), j);
        }
        if let Some(hit) = app.cache.get(&format!("tip:item:{id}"), FOREVER)
            && let Ok(j) = serde_json::from_slice::<Value>(&hit.body)
        {
            tips.insert(format!("item:{id}"), j);
        }
    }
    v["_extras"] = json!({"item": items, "tip": tips});
    Ok(serde_json::to_vec(&v)?)
}

/// Fetch the configured characters (cached 30 min by the route) so the snapshot has them.
async fn fetch_characters(app: &App) {
    for (i, slug) in app.cfg.characters.iter().enumerate() {
        let r = route(app, &format!("/bnet/character/{slug}"), "").await;
        if r.status != 200 {
            // never the name or the body (it may echo it): Actions logs are public
            tracing::warn!("character #{}: HTTP {}", i + 1, r.status);
        }
    }
}

async fn prefetch_tips(app: &App, keys: &BTreeSet<(&'static str, i64)>, deadline: f64) {
    let todo: Vec<_> = keys
        .iter()
        .filter(|(k, i)| app.cache.get(&format!("tip:{k}:{i}"), if *k == "spell" { TTL_SPELL } else { TTL_ITEM }).is_none())
        .collect();
    let mut done = 0;
    for (k, i) in &todo {
        if clock::now() > deadline {
            break;
        }
        match wowhead::tooltip_text(&app.cache, &app.http, TipKind::parse(k).expect("kind"), *i, false).await {
            Ok(_) => done += 1,
            Err(e) => tracing::warn!("tip {k} {i}: {e}"),
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    tracing::info!("wowhead tooltips: fetched {done}, {} left for later runs", todo.len() - done);
}

/// (endpoint, skill, guide) -> body
type Wowhead = Vec<((String, i64, Option<i64>), Vec<u8>)>;

/// This hour's auction data (one tick per collector).
pub async fn collect(app: &App) {
    if app.bnet.is_some() {
        collectors::bnet_tick(app, false).await;
    } else {
        tracing::warn!("Blizzard API not configured - order books and sales stats will be missing");
    }
    collectors::market_tick(app, false).await;
}

/// Price-history backfill with whatever budget is left (it can always use more on a cold cache).
pub async fn backfill(app: &App, deadline: f64) {
    while clock::now() < deadline {
        let mut done = 0;
        for h in &app.houses {
            done += collectors::market_backfill(app, h).await; // primary first: it gets the budget before the others
        }
        if done == 0 {
            break;
        }
    }
    for h in &app.houses {
        let pending = h.market_info.lock().expect("mi").pending.unwrap_or(0);
        tracing::info!("market[{}]: {pending} items still waiting for history backfill", h.key());
    }
}

pub async fn load_wowhead(app: &App) -> Wowhead {
    let mut out: Wowhead = Vec::new();
    for p in PROFESSIONS {
        for ep in ["catalog", "guides", "community"] {
            let url = wh_url(ep, &[("skill", p.to_string())]);
            let st = collectors::get_cached_json(app, &url, &wh_headers(), TTL_WOWHEAD, false).await.map(|r| r.0);
            match app.cache.get(&url, FOREVER) {
                Some(hit) => out.push(((ep.into(), p, None), hit.body)),
                None => tracing::warn!("wowhead {ep} {p}: {st:?}"),
            }
        }
        for ep in ["guides", "community"] {
            let Some(body) = out.iter().find(|(k, _)| k.0 == ep && k.1 == p && k.2.is_none()).map(|x| x.1.clone()) else { continue };
            let guides = serde_json::from_slice::<Value>(&body).ok().and_then(|v| v["guides"].as_array().cloned()).unwrap_or_default();
            for g in guides {
                let Some(gid) = g["id"].as_i64() else { continue };
                if truthy(&g["steps"]) || out.iter().any(|(k, _)| k.0 == ep && k.1 == p && k.2 == Some(gid)) {
                    continue;
                }
                let url = wh_url("guides", &[("skill", p.to_string()), ("guide", gid.to_string())]);
                let _ = collectors::get_cached_json(app, &url, &wh_headers(), TTL_WOWHEAD, false).await;
                if let Some(hit) = app.cache.get(&url, FOREVER) {
                    out.push((("guides".into(), p, Some(gid)), hit.body));
                }
                if !app.http.offline() {
                    tokio::time::sleep(Duration::from_millis(300)).await;
                }
            }
        }
    }
    out
}

fn truthy(v: &Value) -> bool {
    !matches!(v, Value::Null | Value::Bool(false)) && v.as_array().is_none_or(|a| !a.is_empty()) && v.as_str().is_none_or(|s| !s.is_empty())
}

/// Crate and fill item ids of the Merchant favor tab: frontend/src/domain/favor-data.json (shared with the frontend),
/// or - for the legacy single-file page - its FAVOR_ITEMS constants.
pub fn favor_ids(root: &Path, html: &str) -> BTreeSet<i64> {
    if let Ok(raw) = std::fs::read(root.join("frontend/src/domain/favor-data.json"))
        && let Ok(d) = serde_json::from_slice::<Value>(&raw)
    {
        let mut ids: BTreeSet<i64> = d["items"].as_object().into_iter().flatten().filter_map(|(k, _)| k.parse().ok()).collect();
        for c in d["crates"].as_array().into_iter().flatten() {
            ids.extend(c.get(0).and_then(Value::as_i64));
            ids.extend(c.get(5).and_then(Value::as_array).into_iter().flatten().filter_map(|o| o.get(0).and_then(Value::as_i64)));
        }
        return ids;
    }
    favor_ids_legacy(html)
}

fn favor_ids_legacy(html: &str) -> BTreeSet<i64> {
    let block = Regex::new(r"(?s)const FAVOR_ITEMS = \{(.*?)const FAVOR_TIERS").expect("re");
    let num = Regex::new(r"\b(\d{3,6})\b").expect("re");
    block
        .captures(html)
        .map(|c| num.captures_iter(&c[1]).filter_map(|m| m[1].parse().ok()).filter(|i| *i >= 500).collect())
        .unwrap_or_default()
}

pub fn item_and_spell_ids(app: &App, wh: &Wowhead, html: &str) -> (Vec<i64>, Vec<i64>) {
    let (mut items, mut spells) = (BTreeSet::new(), BTreeSet::new());
    for ((ep, _, _), body) in wh {
        if ep != "catalog" {
            continue;
        }
        let Ok(v) = serde_json::from_slice::<Value>(body) else { continue };
        let c = &v["catalog"];
        items.extend(c["items"].as_object().into_iter().flatten().filter_map(|(k, _)| k.parse::<i64>().ok()));
        for t in c["tools"].as_object().into_iter().flatten().map(|x| x.1) {
            items.extend(t["items"].as_array().into_iter().flatten().filter_map(Value::as_i64));
        }
        for r in c["recipes"].as_array().into_iter().flatten() {
            if let Some(id) = r["id"].as_i64() {
                spells.insert(id);
            }
            if let Some(out) = r["creates"].get(0).and_then(Value::as_i64) {
                items.insert(out);
            }
            if let Some(ri) = r["recipeItem"].as_i64().filter(|i| *i != 0) {
                items.insert(ri);
            }
            items.extend(r["reagents"].as_array().into_iter().flatten().filter_map(|rg| rg.get(0).and_then(Value::as_i64)));
        }
    }
    items.extend(favor_ids(&app.root, html));
    for h in &app.houses {
        items.extend(h.market.lock().expect("market").collected());
    }
    (items.into_iter().collect(), spells.into_iter().collect())
}

async fn prefetch(app: &App, kind: &str, ids: &[i64], deadline: f64) {
    let (key, ttl) = if kind == "item" { ("item2:", TTL_ITEM) } else { ("spell:", TTL_SPELL) };
    let todo: Vec<i64> = ids.iter().copied().filter(|i| app.cache.get(&format!("{key}{i}"), ttl).is_none()).collect();
    let mut done = 0;
    for i in &todo {
        if clock::now() > deadline {
            break;
        }
        let r = if kind == "item" {
            wowhead::item_info(&app.cache, &app.http, *i, false).await
        } else {
            wowhead::spell_info(&app.cache, &app.http, *i, false).await
        };
        match r {
            Ok(_) => done += 1,
            Err(e) => tracing::warn!("{kind} {i}: {e}"),
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    tracing::info!("wowhead {kind}s: fetched {done}, {} left for later runs", todo.len() - done);
}

struct Site {
    root: PathBuf,
    files: usize,
    bytes: usize,
}

impl Site {
    fn write_bytes(&mut self, rel: &str, body: &[u8]) -> std::io::Result<()> {
        let p = self.root.join(rel);
        if let Some(d) = p.parent() {
            std::fs::create_dir_all(d)?;
        }
        std::fs::write(&p, body)?;
        self.files += 1;
        self.bytes += body.len();
        Ok(())
    }
    fn write(&mut self, rel: &str, v: &Value) -> std::io::Result<()> {
        self.write_bytes(rel, &serde_json::to_vec(v).expect("json"))
    }
}

/// Copy the frontend build (assets, favicon, …) into the site; index.html is written separately.
fn copy_tree(base: &Path, s: &mut Site, dir: &Path) -> anyhow::Result<()> {
    for e in std::fs::read_dir(dir)?.flatten() {
        let p = e.path();
        if p.is_dir() {
            copy_tree(base, s, &p)?;
        } else if p != base.join("index.html") {
            let rel = p.strip_prefix(base)?.to_string_lossy().replace('\\', "/");
            s.write_bytes(&rel, &std::fs::read(&p)?)?;
        }
    }
    Ok(())
}

/// CSP for the published page: only our inline scripts (by hash), Wowhead's tooltip script and its assets.
pub fn csp_meta(html: &str) -> String {
    let re = Regex::new(r#"(?s)<script(?:\s+type="module")?>(.*?)</script>"#).expect("re");
    let hashes: Vec<String> = re
        .captures_iter(html)
        .map(|c| format!("'sha256-{}'", base64::engine::general_purpose::STANDARD.encode(Sha256::digest(c[1].as_bytes()))))
        .collect();
    let policy = [
        "default-src 'self'".to_string(),
        format!("script-src 'self' {} https://wow.zamimg.com https://nether.wowhead.com", hashes.join(" ")),
        "style-src 'self' 'unsafe-inline' https://wow.zamimg.com".into(),
        // character avatars (Blizzard character-media renders)
        "img-src 'self' data: https://wow.zamimg.com https://*.wowhead.com https://render.worldofwarcraft.com".into(),
        "font-src 'self' https://wow.zamimg.com".into(),
        // GearQuest Forever tables: the visitor's browser reads them from the addon's GitHub (never copied here)
        "connect-src 'self' https://nether.wowhead.com https://*.wowhead.com https://raw.githubusercontent.com".into(),
        "object-src 'none'".into(),
        "base-uri 'none'".into(),
        "form-action 'none'".into(),
    ]
    .join("; ");
    format!(r#"<meta http-equiv="Content-Security-Policy" content="{policy}">"#)
}

/// Status payloads: drop anything that is not plain public state (defence in depth - none of these hold secrets).
fn strip_status(v: Value) -> Value {
    let re = Regex::new(r"(?i)secret|key|auth|token").expect("re");
    match v {
        Value::Object(o) => Value::Object(o.into_iter().filter(|(k, _)| k == "tokenValidUntil" || !re.is_match(k)).collect()),
        other => other,
    }
}

async fn build_site(app: &App, out: &Path, wh: &Wowhead, html: &str, items: &[i64], spells: &[i64], built_at: &str) -> anyhow::Result<()> {
    let mut tmp = out.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    let _ = std::fs::remove_dir_all(&tmp);
    let mut s = Site { root: tmp.clone(), files: 0, bytes: 0 };
    let mut manifest = json!({"builtAt": built_at, "nowTs": null, "now": [], "series": [], "item": [], "spell": [], "guide": []});
    let push = |m: &mut Value, k: &str, v: Value| m[k].as_array_mut().expect("array").push(v);

    // pages: the snapshot marker + a CSP with the hashes of their inline scripts
    let page = |html: &str| {
        let head = format!("<meta charset=\"UTF-8\">\n<meta name=\"static-build\" content=\"{built_at}\">\n{}", csp_meta(html));
        html.replacen("<meta charset=\"UTF-8\">", &head, 1)
    };
    match &app.web {
        Some(web) => {
            // the React build is the site; the legacy single-file page stays available at legacy.html
            copy_tree(web, &mut s, web)?;
            s.write_bytes("index.html", page(&std::fs::read_to_string(web.join("index.html"))?).as_bytes())?;
            s.write_bytes("legacy.html", page(html).as_bytes())?;
        }
        None => s.write_bytes("index.html", page(html).as_bytes())?,
    }
    s.write_bytes(".nojekyll", b"")?;

    for ((ep, skill, guide), body) in wh {
        match guide {
            None => s.write_bytes(&format!("wh/{ep}/{skill}.json"), body)?,
            Some(g) => {
                s.write_bytes(&format!("wh/guides/{skill}/{g}.json"), body)?;
                push(&mut manifest, "guide", json!(format!("{skill}/{g}")));
            }
        }
    }
    for (kind, ids, key) in [("item", items, "item2:"), ("spell", spells, "spell:")] {
        for i in ids {
            if let Some(hit) = app.cache.get(&format!("{key}{i}"), FOREVER) {
                s.write_bytes(&format!("wh/{kind}/{i}.json"), &hit.body)?;
                push(&mut manifest, kind, json!(i));
            }
        }
    }

    // Enchants tab: characters are unlisted - named and encrypted by their name (see unlisted.rs), never in the manifest
    let mut n_chars = 0;
    for slug in &app.cfg.characters {
        if let Some(hit) = app.cache.get(&character_key(slug), FOREVER) {
            let (id, key) = crate::unlisted::derive(slug);
            let bundle = character_bundle(app, slug, &hit.body)?;
            let sealed = crate::unlisted::seal(&id, &key, &bundle, crate::unlisted::random_nonce()?);
            s.write_bytes(&format!("bnet/c/{id}.json"), &serde_json::to_vec(&sealed)?)?;
            // its change log (sealed the same way, AAD "{id}.h"; see history.rs)
            if let Some((hid, log)) = app.charlog.lock().expect("charlog").sealed(slug) {
                s.write_bytes(&format!("bnet/c/{hid}.h.json"), &serde_json::to_vec(&log)?)?;
            }
            n_chars += 1;
        }
    }
    tracing::info!("{n_chars} of {} unlisted characters published", app.cfg.characters.len());
    // tooltip texts (manifest key only when present, so older layouts stay identical)
    let mut tips = Vec::new();
    for (k, i) in tip_keys(wh) {
        if let Some(hit) = app.cache.get(&format!("tip:{k}:{i}"), FOREVER) {
            s.write_bytes(&format!("wh/tip/{k}/{i}.json"), &hit.body)?;
            tips.push(json!(format!("{k}:{i}")));
        }
    }
    if !tips.is_empty() {
        manifest["tip"] = Value::Array(tips);
    }
    // QuestieDB quest levels (Gear tab hints); a missing database just leaves the hints out
    let ql = route(app, "/questie/levels", "").await;
    if ql.status == 200 {
        s.write_bytes("questie/levels.json", &ql.body)?;
    } else {
        tracing::warn!("questie/levels: HTTP {} - Gear tab level hints not published this run", ql.status);
    }

    for h in &app.houses {
        match write_house(app, h, &mut s, items).await {
            Ok(part) if h.primary => {
                for k in ["nowTs", "now", "series"] {
                    manifest[k] = part[k].clone();
                }
            }
            Ok(part) => {
                let houses = manifest.as_object_mut().expect("manifest").entry("houses").or_insert_with(|| json!({}));
                houses[h.key()] = part;
            }
            Err(e) if h.primary => return Err(e),
            // another house failing never blocks the hourly site
            Err(e) => tracing::warn!("auction house {}: {e} - not published this run", h.key()),
        }
    }
    if let Some(Value::Object(by_key)) = manifest.get("houses").cloned() {
        // the picker's list: primary first, then the published houses (manifest key only with 2+ houses, so a
        // single-house site keeps the old layout)
        let list: Vec<Value> = app
            .houses
            .iter()
            .filter(|h| h.primary || by_key.contains_key(h.key()))
            .map(|h| json!({"key": h.cfg.key, "name": h.cfg.name, "side": h.cfg.side.to_string(), "cut": h.cfg.cut}))
            .collect();
        manifest["houses"] = json!({"primary": app.primary().key(), "list": list, "byKey": by_key});
    }
    s.write("manifest.json", &manifest)?;

    let _ = std::fs::remove_dir_all(out);
    std::fs::rename(&tmp, out)?;
    tracing::info!("site: {} files, {:.1} MB -> {}", s.files, s.bytes as f64 / 1e6, out.display());
    Ok(())
}

/// One house's AH files: the primary house at the historical paths, others under `h/<key>/`. Returns its manifest
/// part `{nowTs, now, series}`.
async fn write_house(app: &App, h: &House, s: &mut Site, items: &[i64]) -> anyhow::Result<Value> {
    let pre = if h.primary { String::new() } else { format!("h/{}/", h.key()) };
    let qs = if h.primary { String::new() } else { format!("ah={}", h.key()) };
    let mut part = json!({"nowTs": null, "now": [], "series": []});
    let push = |m: &mut Value, k: &str, v: Value| m[k].as_array_mut().expect("array").push(v);
    let r = route(app, "/ah/items.json", &qs).await;
    anyhow::ensure!(r.status == 200, "realm summary (items.json): HTTP {} - not deploying a site without prices", r.status);
    s.write_bytes(&format!("{pre}ah/items.json"), &r.body)?;
    if h.healthy() {
        let a = h.auctions.as_ref().expect("auctions").lock().expect("auctions");
        part["nowTs"] = a.book(0).map(|b| b["result"]["lastUpdated"].clone()).unwrap_or(Value::Null);
        // every item listed in the full AH snapshot, so "not in the manifest" really means "no listings"
        let mut listed: Vec<i64> = a.books.iter().filter(|(_, lv)| !lv.is_empty()).map(|(i, _)| *i).collect();
        listed.sort_unstable();
        for i in listed {
            s.write(&format!("{pre}ah/now/{i}.json"), &a.book(i).expect("book"))?;
            push(&mut part, "now", json!(i));
        }
    } else {
        tracing::warn!("{}: no fresh Blizzard snapshot - order books (now.json) not published this run", h.key());
    }
    {
        let m = h.market.lock().expect("market");
        for i in items {
            if let Some(ser) = m.compact(*i) {
                s.write(&format!("{pre}market/series/{i}.json"), &ser)?;
                push(&mut part, "series", json!(i));
            }
        }
    }
    let use_bnet = h.auctions.as_ref().is_some_and(|a| a.lock().expect("auctions").observed_hours() > 0.0);
    let mut stats = serde_json::Map::new();
    for i in items {
        let v = if use_bnet { h.auctions.as_ref().and_then(|a| a.lock().expect("auctions").stats(*i)) } else { None }
            .or_else(|| h.tracker.lock().expect("tracker").stats(*i));
        if let Some(v) = v {
            stats.insert(i.to_string(), v);
        }
    }
    s.write(&format!("{pre}tracker/stats.json"), &Value::Object(stats))?;
    s.write_bytes(&format!("{pre}market/ids.json"), &route(app, "/market/ids", &qs).await.body)?;
    for name in ["ah", "tracker", "market", "bnet"] {
        // /ah/status is the shared Undermine budget: published once
        if name == "ah" && !h.primary {
            continue;
        }
        let r = route(app, &format!("/{name}/status"), &qs).await;
        let v = if r.status == 200 { strip_status(serde_json::from_slice(&r.body)?) } else { json!({"enabled": false}) };
        s.write(&format!("{pre}status/{name}.json"), &v)?;
    }
    Ok(part)
}

/// Byte patterns of GearQuest Forever's generated Lua tables (All Rights Reserved: the site must never carry them; the
/// browser loads them from the addon's GitHub). Chosen to appear in the data rows, not in our own code.
const GEARQUEST_MARKERS: [&str; 2] = ["sourceType=\"", "suffixRange=\""];

/// Files under `out` that contain GearQuest table rows (relative paths).
pub fn gearquest_files(out: &Path) -> anyhow::Result<Vec<String>> {
    let mut bad = Vec::new();
    let mut stack = vec![out.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for e in std::fs::read_dir(&dir)?.flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else {
                let data = std::fs::read(&p)?;
                if GEARQUEST_MARKERS.iter().any(|n| data.windows(n.len()).any(|w| w == n.as_bytes())) {
                    bad.push(p.strip_prefix(out).unwrap_or(&p).display().to_string());
                }
            }
        }
    }
    Ok(bad)
}

/// Fail (and delete the site) if any file contains a secret value, the Blizzard access token or GearQuest data.
pub async fn leak_guard(app: &App, out: &Path) -> anyhow::Result<()> {
    let gq = gearquest_files(out)?;
    if !gq.is_empty() {
        let _ = std::fs::remove_dir_all(out);
        anyhow::bail!("LEAK GUARD: GearQuest addon data found in {} file(s) (e.g. {}) - site deleted, not deploying", gq.len(), gq[0]);
    }
    let mut needles: Vec<String> = app.cfg.secret_values();
    if let Some(b) = &app.bnet
        && let Some(t) = b.lock().await.token_value()
    {
        needles.push(t);
    }
    needles.retain(|v| v.len() >= 8 && !v.starts_with("PASTE_") && !v.starts_with("YOUR_"));
    let names = character_needles(&app.cfg.characters);
    let mut bad = Vec::new();
    let mut stack = vec![out.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for e in std::fs::read_dir(&dir)?.flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else {
                let data = std::fs::read(&p)?;
                let lower = data.to_ascii_lowercase();
                if needles.iter().any(|n| data.windows(n.len()).any(|w| w == n.as_bytes()))
                    || names.iter().any(|n| lower.windows(n.len()).any(|w| w == n.as_bytes()))
                {
                    bad.push(p.strip_prefix(out).unwrap_or(&p).display().to_string());
                }
            }
        }
    }
    if !bad.is_empty() {
        let _ = std::fs::remove_dir_all(out);
        anyhow::bail!(
            "LEAK GUARD: a secret value or character name was found in {} file(s) (e.g. {}) - site deleted, not deploying",
            bad.len(),
            bad[0]
        );
    }
    tracing::info!("leak guard: {} secret values and {} character names checked, none found", needles.len(), app.cfg.characters.len());
    Ok(())
}

/// Lower-case spellings of the configured character names the published site must not contain
/// (`first-surname`, `first surname`, `firstsurname`).
pub fn character_needles(slugs: &[String]) -> Vec<String> {
    slugs.iter().flat_map(|s| [s.clone(), s.replace('-', " "), s.replace('-', "")]).collect()
}

pub async fn run(app: &App, out: &Path, no_collect: bool, budget_s: f64) -> anyhow::Result<()> {
    let start = clock::now();
    let deadline = start + budget_s;
    // published history: config `watchItems` only - what local Web Push subscribers follow stays private
    for h in &app.houses {
        let ids: Vec<i64> = profcost_core::watch::WatchStore::new(None, app.cfg.watch_items.clone()).ids_for(h.key(), app.primary().key());
        h.market.lock().expect("market").extra = ids;
    }
    if !no_collect {
        collect(app).await;
    }
    let html = std::fs::read_to_string(app.root.join("index.html"))?;
    let wh = load_wowhead(app).await;
    let (items, spells) = item_and_spell_ids(app, &wh, &html);
    tracing::info!("{} items, {} recipes referenced", items.len(), spells.len());
    if !no_collect {
        fetch_characters(app).await;
        // the characters' gear first (few items), so the budget never starves the paper-doll icons
        let gear: BTreeSet<i64> = app.cfg.characters.iter().flat_map(|s| character_gear(app, s)).collect();
        prefetch(app, "item", &gear.iter().copied().collect::<Vec<_>>(), deadline).await;
        prefetch_tips(app, &gear.iter().map(|&i| ("item", i)).collect(), deadline).await;
        // Wowhead data the tabs need before more history: at most half the budget, small and essential sets first.
        // (Backfill used to run first and, on a cold Actions cache, took the whole budget every run - the Enchants
        // tab then had no enchant tooltips or spell data.)
        let wh_deadline = (start + budget_s / 2.0).min(deadline);
        prefetch_tips(app, &tip_keys(&wh), wh_deadline).await;
        prefetch(app, "spell", &spells, wh_deadline).await;
        prefetch(app, "item", &items, wh_deadline).await;
        backfill(app, deadline).await;
        app.save_all();
        let n = app.cache.prune(CACHE_MAX_AGE);
        if n > 0 {
            tracing::info!("cache: pruned {n} old files");
        }
    }
    let built_at = py::iso(clock::now());
    let built = build_site(app, out, &wh, &html, &items, &spells, &built_at).await;
    // characters' profiles must not travel in the saved Actions cache either (it is refetched every run)
    for slug in &app.cfg.characters {
        app.cache.remove(&character_key(slug));
    }
    built?;
    leak_guard(app, out).await?;
    // party news of this run (level-ups, new gear …) to Discord, when the CI secret is set
    if let Ok(url) = std::env::var("DISCORD_WEBHOOK_URL")
        && !url.trim().is_empty()
    {
        crate::history_discord::post_pending(app, url.trim()).await;
    }
    tracing::info!("done in {:.0} s", clock::now() - start);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gearquest_rows_are_caught() {
        let dir = std::env::temp_dir().join(format!("profcost-gq-guard-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("assets")).unwrap();
        std::fs::write(dir.join("index.html"), "<p>gear score</p>").unwrap();
        std::fs::write(dir.join("assets/app.js"), "const re = /ItemFacts$/i; x.sourceType").unwrap();
        assert!(gearquest_files(&dir).unwrap().is_empty());
        std::fs::write(dir.join("assets/data.lua"), "[1]={name=\"X\",sourceType=\"vendor\"},").unwrap();
        assert_eq!(gearquest_files(&dir).unwrap(), vec!["assets/data.lua".to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn csp_allows_the_addon_repository() {
        assert!(
            csp_meta("<html></html>")
                .contains("connect-src 'self' https://nether.wowhead.com https://*.wowhead.com https://raw.githubusercontent.com")
        );
    }
    #[test]
    fn character_names_are_guarded_in_every_spelling() {
        let n = character_needles(&["mirelle-hartwood".to_string()]);
        assert_eq!(n, vec!["mirelle-hartwood", "mirelle hartwood", "mirellehartwood"]);
    }

    #[test]
    fn csp_allows_character_avatars() {
        assert!(csp_meta("<html></html>").contains("https://render.worldofwarcraft.com"));
    }
}
