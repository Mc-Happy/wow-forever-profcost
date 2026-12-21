//! Party character history: one compact entry per character each time its profile changes (level, talents, gear,
//! enchants, professions), plus the events that change brought (level-ups, new gear …).
//!
//! Privacy: like the character files (`unlisted.rs`), each character's log is AES-GCM sealed with the key derived from
//! its name and stored under its derived id (`charlog_state.json` = `{id: sealed}`), so neither the Actions cache nor the
//! published site (`bnet/c/{id}.h.json`) holds a name or readable data. Names live only in memory (`pending`, for the
//! Discord post of the current run). AAD is `"{id}.h"`, so a log cannot be passed off as the character file.
use profcost_core::clock;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;

/// Entries older than this are dropped (the newest one always stays: it is the baseline for the next diff).
pub const KEEP_DAYS: f64 = 180.0;
/// Skill events fire when a profession crosses a multiple of this (or reaches its cap).
pub const SKILL_STEP: i64 = 25;

/// A worn item, reduced to what the frontend needs to rebuild the gear (Blizzard field names, so `parseCharacter` reads it).
pub type GearLite = Value;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Entry {
    /// snapshot time (epoch s)
    pub t: f64,
    pub lvl: i64,
    /// talent trees of the active group: (name, spent points), most points first
    pub spec: Vec<(String, i64)>,
    /// equipped items in Blizzard's shape (`equipped_items`, trimmed)
    pub gear: Vec<GearLite>,
    /// profession -> (skill, max)
    pub prof: BTreeMap<String, (i64, i64)>,
    /// what changed against the previous entry (empty for the first sighting)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ev: Vec<Event>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "k", rename_all = "snake_case")]
pub enum Event {
    Level {
        from: i64,
        to: i64,
    },
    /// `from`/`to` = (item id, name); `None` = empty slot
    Gear {
        slot: String,
        from: Option<(i64, String)>,
        to: Option<(i64, String)>,
    },
    Enchant {
        slot: String,
        item: (i64, String),
        to: String,
    },
    Skill {
        prof: String,
        from: i64,
        to: i64,
    },
    ProfNew {
        prof: String,
        skill: i64,
    },
    Spec {
        from: String,
        to: String,
    },
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Log {
    pub v: u8,
    /// last time the character was seen (even without a change)
    pub seen: f64,
    pub entries: Vec<Entry>,
}

/// The sealed logs of every recorded character, keyed by derived id.
pub struct CharLog {
    path: Option<PathBuf>,
    sealed: Map<String, Value>,
    /// slug -> (id, key): PBKDF2 is slow on purpose, derive once per process
    keys: HashMap<String, (String, [u8; 32])>,
    /// events of this process (display name, events) - memory only, for the Discord post
    pub pending: Vec<(String, Vec<Event>)>,
    dirty: bool,
}

const ITEM_KEEP: [&str; 9] = ["item", "slot", "name", "quality", "inventory_type", "item_subclass", "item_class", "stats", "enchantments"];

/// Trim one `equipped_items` element: ids, names and display strings only (no links / media / tooltips).
fn gear_lite(it: &Value) -> GearLite {
    let mut o = Map::new();
    for k in ITEM_KEEP {
        let Some(v) = it.get(k) else { continue };
        let v = match k {
            "item" => json!({"id": v["id"]}),
            "slot" | "quality" | "inventory_type" => json!({"type": v["type"], "name": v["name"]}),
            "item_subclass" | "item_class" => json!({"name": v["name"]}),
            "stats" => Value::Array(
                v.as_array()
                    .into_iter()
                    .flatten()
                    .map(|s| json!({"display": {"display_string": s["display"]["display_string"]}}))
                    .collect(),
            ),
            "enchantments" => Value::Array(
                v.as_array()
                    .into_iter()
                    .flatten()
                    .map(|e| {
                        let mut x = json!({
                            "enchantment_id": e["enchantment_id"],
                            "display_string": e["display_string"],
                            "enchantment_slot": {"type": e["enchantment_slot"]["type"]},
                        });
                        if e["source_item"].is_object() {
                            x["source_item"] = json!({"id": e["source_item"]["id"], "name": e["source_item"]["name"]});
                        }
                        x
                    })
                    .collect(),
            ),
            _ => v.clone(),
        };
        o.insert(k.into(), v);
    }
    Value::Object(o)
}

/// The entry for a `/bnet/character` bundle (without events).
pub fn snapshot(bundle: &Value, t: f64) -> Option<Entry> {
    let lvl = bundle["profile"]["level"].as_i64()?;
    let groups = bundle["specializations"]["specialization_groups"].as_array();
    let group = groups.and_then(|g| g.iter().find(|x| x["is_active"] == true).or_else(|| g.first()));
    let mut spec: Vec<(String, i64)> = group
        .and_then(|g| g["specializations"].as_array())
        .into_iter()
        .flatten()
        .map(|s| {
            let pts = s["spent_points"]
                .as_i64()
                .unwrap_or_else(|| s["talents"].as_array().into_iter().flatten().filter_map(|t| t["talent_rank"].as_i64()).sum());
            (s["specialization"]["name"].as_str().unwrap_or("?").to_string(), pts)
        })
        .collect();
    spec.sort_by_key(|s| std::cmp::Reverse(s.1));
    let gear = bundle["equipment"]["equipped_items"].as_array().into_iter().flatten().map(gear_lite).collect();
    let mut prof = BTreeMap::new();
    for kind in ["primaries", "secondaries"] {
        for p in bundle["professions"][kind].as_array().into_iter().flatten() {
            let tier = &p["tiers"][0];
            let skill = tier["skill_points"].as_i64().or_else(|| p["skill_points"].as_i64()).unwrap_or(0);
            let max = tier["max_skill_points"].as_i64().or_else(|| p["max_skill_points"].as_i64()).unwrap_or(0);
            prof.insert(p["profession"]["name"].as_str().unwrap_or("?").to_string(), (skill, max));
        }
    }
    Some(Entry { t, lvl, spec, gear, prof, ev: Vec::new() })
}

fn slot_of(g: &Value) -> String {
    g["slot"]["type"].as_str().unwrap_or("?").to_string()
}

fn item_of(g: &Value) -> (i64, String) {
    let id = g["item"]["id"].as_i64().unwrap_or(0);
    (id, g["name"].as_str().map_or_else(|| format!("#{id}"), str::to_string))
}

/// The permanent enchant of a worn item: (enchantment id, display string).
fn enchant_of(g: &Value) -> Option<(i64, String)> {
    g["enchantments"]
        .as_array()?
        .iter()
        .find(|e| e["enchantment_slot"]["type"].as_str().unwrap_or("PERMANENT") == "PERMANENT")
        .map(|e| (e["enchantment_id"].as_i64().unwrap_or(0), e["display_string"].as_str().unwrap_or("").to_string()))
}

/// What changed from `a` to `b`. Talent points spent inside the same main tree are not news; a new main tree is.
pub fn diff(a: &Entry, b: &Entry) -> Vec<Event> {
    let mut ev = Vec::new();
    if b.lvl != a.lvl {
        ev.push(Event::Level { from: a.lvl, to: b.lvl });
    }
    let main = |e: &Entry| e.spec.first().filter(|s| s.1 > 0).map(|s| s.0.clone());
    if let (Some(x), Some(y)) = (main(a), main(b))
        && x != y
    {
        ev.push(Event::Spec { from: x, to: y });
    }
    let by_slot = |e: &Entry| -> BTreeMap<String, Value> { e.gear.iter().map(|g| (slot_of(g), g.clone())).collect() };
    let (ga, gb) = (by_slot(a), by_slot(b));
    let slots: std::collections::BTreeSet<&String> = ga.keys().chain(gb.keys()).collect();
    for s in slots {
        let (x, y) = (ga.get(s), gb.get(s));
        let (ix, iy) = (x.map(item_of), y.map(item_of));
        if ix.as_ref().map(|i| i.0) != iy.as_ref().map(|i| i.0) {
            // a shirt / tabard swap is not gear progress
            if !matches!(s.as_str(), "SHIRT" | "TABARD") {
                ev.push(Event::Gear { slot: s.clone(), from: ix, to: iy });
            }
        } else if let (Some(y), Some(iy)) = (y, iy)
            && let Some((eid, text)) = enchant_of(y)
            && x.and_then(enchant_of).map(|e| e.0) != Some(eid)
        {
            ev.push(Event::Enchant { slot: s.clone(), item: iy, to: text });
        }
    }
    for (name, &(skill, max)) in &b.prof {
        match a.prof.get(name) {
            None => ev.push(Event::ProfNew { prof: name.clone(), skill }),
            Some(&(old, _)) if skill > old && (skill / SKILL_STEP > old / SKILL_STEP || (max > 0 && skill >= max)) => {
                ev.push(Event::Skill { prof: name.clone(), from: old, to: skill });
            }
            _ => {}
        }
    }
    ev
}

/// Whether `b` differs from `a` in anything an entry stores (time and events aside).
fn changed(a: &Entry, b: &Entry) -> bool {
    a.lvl != b.lvl || a.spec != b.spec || a.gear != b.gear || a.prof != b.prof
}

/// Add a snapshot to a log; returns the events it brought (none for the first sighting or an unchanged profile).
pub fn push(log: &mut Log, mut e: Entry) -> Vec<Event> {
    log.v = 1;
    log.seen = log.seen.max(e.t);
    let ev = match log.entries.last() {
        None => Vec::new(),
        Some(last) if !changed(last, &e) => return Vec::new(),
        Some(last) => diff(last, &e),
    };
    e.ev = ev.clone();
    log.entries.push(e);
    let cut = log.seen - KEEP_DAYS * 86400.0;
    let n = log.entries.len();
    let mut i = 0;
    log.entries.retain(|x| {
        i += 1;
        i == n || x.t >= cut
    });
    ev
}

fn aad(id: &str) -> String {
    format!("{id}.h")
}

impl CharLog {
    pub fn new(path: Option<PathBuf>) -> CharLog {
        let sealed = path.as_deref().and_then(profcost_core::state::load::<Map<String, Value>>).unwrap_or_default();
        CharLog { path, sealed, keys: HashMap::new(), pending: Vec::new(), dirty: false }
    }

    fn derive(&mut self, slug: &str) -> (String, [u8; 32]) {
        self.keys.entry(slug.to_string()).or_insert_with(|| crate::unlisted::derive(slug)).clone()
    }

    /// The decrypted log of a character (empty when none or unreadable).
    pub fn log(&mut self, slug: &str) -> Log {
        let (id, key) = self.derive(slug);
        self.sealed
            .get(&id)
            .and_then(|f| crate::unlisted::open(&aad(&id), &key, f))
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    /// The sealed log as published (`bnet/c/{id}.h.json`), if the character has one.
    pub fn sealed(&mut self, slug: &str) -> Option<(String, Value)> {
        let (id, _) = self.derive(slug);
        self.sealed.get(&id).map(|v| (id, v.clone()))
    }

    /// Record a fresh profile bundle; events (if any) are also queued under the character's display name.
    pub fn record(&mut self, slug: &str, bundle: &Value) -> anyhow::Result<Vec<Event>> {
        let Some(entry) = snapshot(bundle, clock::now()) else { return Ok(Vec::new()) };
        let mut log = self.log(slug);
        let ev = push(&mut log, entry);
        let (id, key) = self.derive(slug);
        let body = serde_json::to_vec(&log)?;
        self.sealed.insert(id.clone(), crate::unlisted::seal(&aad(&id), &key, &body, crate::unlisted::random_nonce()?));
        self.dirty = true;
        if !ev.is_empty() {
            let p = &bundle["profile"];
            let name = format!("{} {}", p["name"].as_str().unwrap_or("?"), p["surname"].as_str().unwrap_or("")).trim().to_string();
            self.pending.push((name, ev.clone()));
        }
        Ok(ev)
    }

    pub fn save(&mut self) -> std::io::Result<()> {
        if !self.dirty {
            return Ok(());
        }
        if let Some(p) = &self.path {
            profcost_core::state::save(p, &self.sealed)?;
        }
        self.dirty = false;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bundle(lvl: i64, gear: &[(&str, i64, &str, Option<i64>)], prof: &[(&str, i64, i64)], spec: &[(&str, i64)]) -> Value {
        json!({
            "profile": {"level": lvl, "name": "Mirelle", "surname": "Hartwood"},
            "specializations": {"specialization_groups": [{"is_active": true, "specializations":
                spec.iter().map(|(n, p)| json!({"specialization": {"name": n}, "spent_points": p})).collect::<Vec<_>>()}]},
            "equipment": {"equipped_items": gear.iter().map(|(s, id, n, ench)| {
                let mut g = json!({"item": {"id": id, "key": {"href": "x"}}, "slot": {"type": s, "name": s}, "name": n,
                    "media": {"id": 1}, "quality": {"type": "RARE", "name": "Rare"}});
                if let Some(e) = ench {
                    g["enchantments"] = json!([{"enchantment_id": e, "display_string": format!("Enchanted: +{e}"),
                        "enchantment_slot": {"id": 0, "type": "PERMANENT"}}]);
                }
                g
            }).collect::<Vec<_>>()},
            "professions": {"primaries": prof.iter().map(|(n, s, m)| json!({"profession": {"name": n},
                "tiers": [{"skill_points": s, "max_skill_points": m}]})).collect::<Vec<_>>()},
        })
    }

    #[test]
    fn first_sighting_is_a_baseline() {
        let mut log = Log::default();
        let b = bundle(30, &[("HEAD", 1, "Cap", None)], &[("Alchemy", 100, 150)], &[("Frost", 20)]);
        assert!(push(&mut log, snapshot(&b, 1000.0).unwrap()).is_empty());
        assert_eq!(log.entries.len(), 1);
        // an unchanged profile adds nothing but moves `seen`
        assert!(push(&mut log, snapshot(&b, 5000.0).unwrap()).is_empty());
        assert_eq!((log.entries.len(), log.seen), (1, 5000.0));
    }

    #[test]
    fn events_for_level_gear_enchant_skill_spec() {
        let mut log = Log::default();
        let a = bundle(
            30,
            &[("HEAD", 1, "Cap", None), ("CHEST", 2, "Robe", None), ("SHIRT", 9, "Shirt", None)],
            &[("Alchemy", 120, 150)],
            &[("Frost", 20), ("Fire", 5)],
        );
        let b = bundle(
            31,
            &[("HEAD", 3, "Helm", None), ("CHEST", 2, "Robe", Some(41)), ("SHIRT", 8, "Other shirt", None)],
            &[("Alchemy", 126, 150), ("Herbalism", 1, 75)],
            &[("Fire", 22), ("Frost", 20)],
        );
        push(&mut log, snapshot(&a, 1.0).unwrap());
        let ev = push(&mut log, snapshot(&b, 2.0).unwrap());
        assert_eq!(
            ev,
            vec![
                Event::Level { from: 30, to: 31 },
                Event::Spec { from: "Frost".into(), to: "Fire".into() },
                Event::Enchant { slot: "CHEST".into(), item: (2, "Robe".into()), to: "Enchanted: +41".into() },
                Event::Gear { slot: "HEAD".into(), from: Some((1, "Cap".into())), to: Some((3, "Helm".into())) },
                Event::Skill { prof: "Alchemy".into(), from: 120, to: 126 },
                Event::ProfNew { prof: "Herbalism".into(), skill: 1 },
            ]
        );
        // small skill steps inside the same 25 are stored, not announced
        let c = bundle(
            31,
            &[("HEAD", 3, "Helm", None), ("CHEST", 2, "Robe", Some(41)), ("SHIRT", 8, "Other shirt", None)],
            &[("Alchemy", 130, 150), ("Herbalism", 1, 75)],
            &[("Fire", 22), ("Frost", 20)],
        );
        assert!(push(&mut log, snapshot(&c, 3.0).unwrap()).is_empty());
        assert_eq!(log.entries.len(), 3);
    }

    #[test]
    fn gear_lite_drops_links_and_media() {
        let b = bundle(30, &[("HEAD", 1, "Cap", Some(5))], &[], &[]);
        let e = snapshot(&b, 1.0).unwrap();
        let s = serde_json::to_string(&e.gear).unwrap();
        assert!(!s.contains("href") && !s.contains("media"));
        assert!(s.contains("\"enchantment_id\":5"));
    }

    #[test]
    fn retention_keeps_the_newest() {
        let mut log = Log::default();
        for (i, l) in [(0.0, 10), (1.0, 11)] {
            push(&mut log, snapshot(&bundle(l, &[], &[], &[]), i * 86400.0).unwrap());
        }
        push(&mut log, snapshot(&bundle(12, &[], &[], &[]), 200.0 * 86400.0).unwrap());
        assert_eq!(log.entries.iter().map(|e| e.lvl).collect::<Vec<_>>(), vec![12]);
    }

    #[test]
    fn sealed_store_round_trip_without_names() {
        let dir = std::env::temp_dir().join(format!("charlog-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("charlog_state.json");
        let mut s = CharLog::new(Some(path.clone()));
        s.record("mirelle-hartwood", &bundle(30, &[("HEAD", 1, "Cap", None)], &[], &[])).unwrap();
        let ev = s.record("mirelle-hartwood", &bundle(31, &[("HEAD", 1, "Cap", None)], &[], &[])).unwrap();
        assert_eq!(ev, vec![Event::Level { from: 30, to: 31 }]);
        assert_eq!(s.pending, vec![("Mirelle Hartwood".to_string(), ev)]);
        s.save().unwrap();
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(!raw.to_lowercase().contains("mirelle") && !raw.contains("Cap"));
        let mut again = CharLog::new(Some(path));
        assert_eq!(again.log("mirelle-hartwood").entries.len(), 2);
        let (id, file) = again.sealed("mirelle-hartwood").unwrap();
        let (_, key) = crate::unlisted::derive("mirelle-hartwood");
        // the history AAD differs from the character file's: it cannot be opened as one
        assert!(crate::unlisted::open(&id, &key, &file).is_none());
        assert!(crate::unlisted::open(&format!("{id}.h"), &key, &file).is_some());
        std::fs::remove_dir_all(dir).ok();
    }
}
