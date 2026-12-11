//! Wowhead (WoW Forever data): item XML → item info, spell tooltip → cast time. Both cached on disk.
use crate::cache::Cache;
use crate::http::{Http, HttpError};
use regex::Regex;
use serde_json::{Value, json};
use std::sync::LazyLock;

pub const WH_BASE: &str = "https://www.wowhead.com/forever";
pub const TOOLTIP_BASE: &str = "https://nether.wowhead.com/tooltip/spell";
pub const TOOLTIP_ROOT: &str = "https://nether.wowhead.com/tooltip";
pub const TTL_WOWHEAD: f64 = 24.0 * 3600.0;
pub const TTL_ITEM: f64 = 7.0 * 24.0 * 3600.0;
pub const TTL_SPELL: f64 = 30.0 * 24.0 * 3600.0;
pub const ENDPOINTS: [&str; 3] = ["catalog", "guides", "community"];

macro_rules! re {
    ($name:ident, $pat:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($pat).expect("valid regex"));
    };
}
re!(NAME, r"<name><!\[CDATA\[(.*?)\]\]></name>");
re!(QUALITY, r#"<quality id="(\d+)""#);
re!(SELL, r#"(?s)whtt-sellprice">Sell Price:(.*?)</div>"#);
re!(MONEY, r#"class="money(gold|silver|copper)">(\d+)<"#);
re!(JSON, r"(?s)<json><!\[CDATA\[(.*?)\]\]></json>");
re!(REQ_JSON, r#""reqlevel":(\d+)"#);
re!(REQ_TEXT, r"Requires Level (?:<!--rlvl-->)?(\d+)");
re!(ICON, r"<icon[^>]*>([^<]+)</icon>");
re!(SUBCLASS, r#"<subclass id="(-?\d+)"><!\[CDATA\[(.*?)\]\]>"#);
re!(USE, r#"(?s)class="q2">Use: (.*?)</span>"#);
re!(BR, r"<br\s*/?>");
re!(TAG, r"<[^>]+>");
re!(SPACES, r"\s+");
re!(CAST, r"([\d.]+) sec cast");
re!(INSTANT, r">Instant<|<br />Instant");
re!(BLOCK, r"(?i)<br\s*/?>|</(?:div|td|tr|table|li|p)>");
re!(LINE_SPACES, r"[ \t\u{a0}]+");

/// Port of `proxy.parse_item_xml`.
pub fn parse_item_xml(item_id: i64, xml: &[u8]) -> Value {
    let text = String::from_utf8_lossy(xml);
    let cap = |re: &Regex, s: &str| re.captures(s).map(|c| c.get(1).map_or("", |m| m.as_str()).to_string());
    let name = cap(&NAME, &text);
    let quality = cap(&QUALITY, &text).and_then(|q| q.parse::<i64>().ok());
    let mut sell = 0i64;
    if let Some(block) = cap(&SELL, &text) {
        for c in MONEY.captures_iter(&block) {
            let amount: i64 = c[2].parse().unwrap_or(0);
            sell += amount
                * match &c[1] {
                    "gold" => 10000,
                    "silver" => 100,
                    _ => 1,
                };
        }
    }
    // the item's own JSON block (recipe tooltips embed other items' data in the tooltip HTML)
    let req = cap(&JSON, &text).and_then(|js| cap(&REQ_JSON, &js)).or_else(|| cap(&REQ_TEXT, &text)).and_then(|r| r.parse::<i64>().ok());
    let icon = cap(&ICON, &text).map(|i| i.trim().to_string());
    let sub = SUBCLASS.captures(&text).map(|c| (c[1].parse::<i64>().ok(), c[2].to_string()));
    let use_text = cap(&USE, &text).map(|u| {
        let u = BR.replace_all(&u, " ");
        let u = TAG.replace_all(&u, "");
        SPACES.replace_all(&u, " ").trim().to_string()
    });
    let head = text.split("</table>").next().unwrap_or("");
    json!({
        "id": item_id,
        "name": name,
        "reqLevel": req,
        "icon": icon,
        "subclass": sub.as_ref().and_then(|s| s.0),
        "subclassName": sub.as_ref().map(|s| s.1.clone()),
        "use": use_text,
        "quality": quality,
        "sell": sell,
        // recipe tooltips embed the crafted item's tooltip after the first table; only inspect the item itself
        "bop": head.contains("Binds when picked up"),
        "found": name.is_some(),
    })
}

/// Cast time from a Wowhead spell tooltip (`get_spell_info`).
pub fn parse_spell_tooltip(spell_id: i64, body: &[u8]) -> Value {
    let tip = serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|v| v.get("tooltip").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();
    let cast = CAST.captures(&tip).and_then(|c| c[1].parse::<f64>().ok());
    let instant = INSTANT.is_match(&tip);
    let cast_sec = match (cast, instant) {
        (Some(c), _) => Some(c),
        (None, true) => Some(0.0),
        _ => None,
    };
    json!({"id": spell_id, "castSec": cast_sec.and_then(serde_json::Number::from_f64), "instant": instant, "found": cast.is_some() || instant})
}

/// Result of a cached lookup: upstream status, the JSON body (on 200) and whether it came from the cache.
pub struct Lookup {
    pub status: u16,
    pub body: Option<Vec<u8>>,
    pub hit: bool,
}

pub async fn item_info(cache: &Cache, http: &Http, item_id: i64, refresh: bool) -> Result<Lookup, HttpError> {
    let key = format!("item2:{item_id}"); // v2: + reqLevel, icon, subclass, use
    if !refresh && let Some(h) = cache.get(&key, TTL_ITEM) {
        return Ok(Lookup { status: 200, body: Some(h.body), hit: true });
    }
    let resp = http.get(&format!("{WH_BASE}/item={item_id}&xml"), &[("Accept", "application/xml".into())]).await?;
    if resp.status != 200 {
        return Ok(Lookup { status: resp.status, body: None, hit: false });
    }
    let data = serde_json::to_vec(&parse_item_xml(item_id, &resp.body)).expect("json");
    let _ = cache.put(&key, &data, 200);
    Ok(Lookup { status: 200, body: Some(data), hit: false })
}

pub async fn spell_info(cache: &Cache, http: &Http, spell_id: i64, refresh: bool) -> Result<Lookup, HttpError> {
    let key = format!("spell:{spell_id}");
    if !refresh && let Some(h) = cache.get(&key, TTL_SPELL) {
        return Ok(Lookup { status: 200, body: Some(h.body), hit: true });
    }
    let resp = http.get(&format!("{TOOLTIP_BASE}/{spell_id}?dataEnv=16&locale=0"), &[("Accept", "application/json".into())]).await?;
    if resp.status != 200 {
        return Ok(Lookup { status: resp.status, body: None, hit: false });
    }
    let data = serde_json::to_vec(&parse_spell_tooltip(spell_id, &resp.body)).expect("json");
    let _ = cache.put(&key, &data, 200);
    Ok(Lookup { status: 200, body: Some(data), hit: false })
}

/// Kind of a Wowhead tooltip.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TipKind {
    Spell,
    Item,
}

impl TipKind {
    pub fn parse(s: &str) -> Option<TipKind> {
        match s {
            "spell" => Some(TipKind::Spell),
            "item" => Some(TipKind::Item),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            TipKind::Spell => "spell",
            TipKind::Item => "item",
        }
    }
}

fn decode_entities(s: &str) -> String {
    s.replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#039;", "'")
        .replace("&amp;", "&")
}

/// Plain text of a Wowhead tooltip (`tooltip` + `tooltip2` HTML): one line per `<br>` / block, tags stripped.
pub fn parse_tooltip_text(kind: TipKind, id: i64, body: &[u8]) -> Value {
    let v: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let html = ["tooltip", "tooltip2"].iter().filter_map(|k| v.get(*k).and_then(Value::as_str)).collect::<Vec<_>>().join("<br>");
    let html = BLOCK.replace_all(&html, "\n");
    let plain = decode_entities(&TAG.replace_all(&html, " "));
    let lines: Vec<String> = plain.lines().map(|l| LINE_SPACES.replace_all(l, " ").trim().to_string()).filter(|l| !l.is_empty()).collect();
    let name = v.get("name").and_then(Value::as_str);
    json!({"id": id, "kind": kind.as_str(), "name": name, "text": lines.join("\n"), "found": name.is_some()})
}

/// Tooltip text of a spell or item (`/wh/tip/{kind}/{id}`), cached like the other Wowhead lookups.
pub async fn tooltip_text(cache: &Cache, http: &Http, kind: TipKind, id: i64, refresh: bool) -> Result<Lookup, HttpError> {
    let key = format!("tip:{}:{id}", kind.as_str());
    let ttl = if kind == TipKind::Spell { TTL_SPELL } else { TTL_ITEM };
    if !refresh && let Some(h) = cache.get(&key, ttl) {
        return Ok(Lookup { status: 200, body: Some(h.body), hit: true });
    }
    let url = format!("{TOOLTIP_ROOT}/{}/{id}?dataEnv=16&locale=0", kind.as_str());
    let resp = http.get(&url, &[("Accept", "application/json".into())]).await?;
    if resp.status != 200 {
        return Ok(Lookup { status: resp.status, body: None, hit: false });
    }
    let data = serde_json::to_vec(&parse_tooltip_text(kind, id, &resp.body)).expect("json");
    let _ = cache.put(&key, &data, 200);
    Ok(Lookup { status: 200, body: Some(data), hit: false })
}

/// Item hits of Wowhead's name search (`search/suggestions-template`): `[{id, name, quality, icon}]`, best first.
/// Other result types (spells, NPCs, quests…) are dropped. The format is parsed defensively (type 3 or typeName "Item").
pub fn parse_search(body: &[u8]) -> Value {
    let v: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let items: Vec<Value> = v["results"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| r["type"].as_i64() == Some(3) || r["typeName"].as_str() == Some("Item"))
        .filter_map(|r| {
            let id = r["id"].as_i64().or_else(|| r["id"].as_str().and_then(|s| s.parse().ok())).filter(|i| *i > 0)?;
            let name = r["name"].as_str().map(|n| n.trim_start_matches(|c: char| c.is_ascii_digit()).to_string())?;
            let icon = r["icon"].as_str().filter(|i| i.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
            Some(json!({"id": id, "name": name, "quality": r["quality"].as_i64(), "icon": icon}))
        })
        .take(25)
        .collect();
    Value::Array(items)
}

/// `/wh/search?q=`: Wowhead's name search, items only, cached for a day per query.
pub async fn search(cache: &Cache, http: &Http, query: &str, refresh: bool) -> Result<Lookup, HttpError> {
    let q: String = query.trim().to_lowercase().chars().take(60).collect();
    let key = format!("search:{q}");
    if !refresh && let Some(h) = cache.get(&key, TTL_WOWHEAD) {
        return Ok(Lookup { status: 200, body: Some(h.body), hit: true });
    }
    let url = format!("{WH_BASE}/search/suggestions-template?q={}", urlencode(&q));
    let resp = http.get(&url, &[("Accept", "application/json".into()), ("X-Requested-With", "XMLHttpRequest".into())]).await?;
    if resp.status != 200 {
        return Ok(Lookup { status: resp.status, body: None, hit: false });
    }
    let data = serde_json::to_vec(&parse_search(&resp.body)).expect("json");
    let _ = cache.put(&key, &data, 200);
    Ok(Lookup { status: 200, body: Some(data), hit: false })
}

/// Guide/catalog URL with the query keys sorted (the proxy's cache key format).
pub fn guide_url(endpoint: &str, query: &[(String, String)]) -> String {
    let mut q: Vec<&(String, String)> = query.iter().collect();
    q.sort();
    let qs: Vec<String> = q.iter().map(|(k, v)| format!("{}={}", urlencode(k), urlencode(v))).collect();
    let base = format!("{WH_BASE}/profession-leveling-guides/{endpoint}");
    if qs.is_empty() { base } else { format!("{base}?{}", qs.join("&")) }
}

/// `urllib.parse.quote_plus` (what `urlencode` uses for values).
pub fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'_' | b'.' | b'-' | b'~' => out.push(b as char),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_keeps_items_only() {
        // shape of Wowhead's suggestions-template answer (recorded from the classic site; not re-checked for Forever)
        let body = br#"{"search":"robe of","results":[
            {"type":3,"id":14152,"name":"Robe of the Archmage","typeName":"Item","icon":"inv_chest_cloth_38","quality":4,"popularity":12},
            {"type":6,"id":18404,"name":"Robe of the Archmage","typeName":"Spell","icon":"x"},
            {"type":3,"id":"2580","name":"Robe of Power","typeName":"Item","icon":"inv_chest_cloth_07","quality":2},
            {"typeName":"Item","id":0,"name":"bad"}
        ]}"#;
        assert_eq!(
            parse_search(body),
            json!([
                {"id": 14152, "name": "Robe of the Archmage", "quality": 4, "icon": "inv_chest_cloth_38"},
                {"id": 2580, "name": "Robe of Power", "quality": 2, "icon": "inv_chest_cloth_07"}
            ])
        );
        assert_eq!(parse_search(b"<html>"), json!([]));
    }

    #[test]
    fn spell_tooltip_text() {
        let tip = r#"<table><tr><td><a class="whtt-name" href="/forever/spell=7418/x"><b class="whtt-name">Enchant Bracer - Inferior Stamina</b></a><br />5 sec cast</td></tr></table><table><tr><td><span class="wowhead-tooltip-requirements">Requires Bracers</span><br />Tools:<br /><div class="indent q1"><a href="/forever/items?filter=91;373;0">Runed Copper Rod</a></div>Reagents:<br /><div class="indent q1"><a href="/forever/item=247786/mote-of-magic">Mote of Magic</a></div><div class="q">Permanently enchant bracers to increase the Stamina of the wearer by 2.</div></td></tr></table>"#;
        let body = serde_json::to_vec(&json!({"name": "Enchant Bracer - Inferior Stamina", "tooltip": tip, "tooltip2": ""})).unwrap();
        let v = parse_tooltip_text(TipKind::Spell, 7418, &body);
        assert_eq!(v["kind"], "spell");
        assert_eq!(v["found"], true);
        assert_eq!(
            v["text"],
            "Enchant Bracer - Inferior Stamina\n5 sec cast\nRequires Bracers\nTools:\nRuned Copper Rod\nReagents:\nMote of Magic\n\
             Permanently enchant bracers to increase the Stamina of the wearer by 2."
        );
    }

    #[test]
    fn item_tooltip_text() {
        let tip = r#"<table><tr><td><!--nstart--><b class="q3">Core Armor Kit</b><!--nend--><span class="q whtt-extra whtt-ilvl"><br>Item Level <!--ilvl-->60</span></td></tr></table><table><tr><td>Requires Level <!--rlvl-->50<br><br><span id="useText1" class="q2">Use: <a href="/forever/spell=22725/core-armor-kit" class="q2">Permanently increase the defense value of an item worn on the chest, legs, hands or feet by 3. Only usable on items level 45 and above.</a></span><br><div class="whtt-extra whtt-maxstack">Max Stack: 10</div><div class="whtt-sellprice">Sell Price: <span class="moneysilver">50</span></div></td></tr></table>"#;
        let body = serde_json::to_vec(&json!({"name": "Core Armor Kit", "tooltip": tip})).unwrap();
        let v = parse_tooltip_text(TipKind::Item, 18251, &body);
        let text = v["text"].as_str().unwrap();
        assert!(text.contains("\nItem Level 60\n"), "{text}");
        assert!(text.contains("\nRequires Level 50\n"), "{text}");
        assert!(text.contains("\nUse: Permanently increase the defense value of an item worn on the chest, legs, hands or feet by 3. Only usable on items level 45 and above.\n"), "{text}");
    }

    #[test]
    fn missing_tooltip() {
        let v = parse_tooltip_text(TipKind::Item, 1, b"{}");
        assert_eq!(v["found"], false);
        assert_eq!(v["text"], "");
        assert_eq!(TipKind::parse("spell"), Some(TipKind::Spell));
        assert_eq!(TipKind::parse("npc"), None);
    }
}
