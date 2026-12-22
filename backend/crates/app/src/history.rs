//! Party character history: one compact entry per character each time its profile changes (level, talents, gear,
//! enchants, professions), plus the events that change brought (level-ups, new gear …).
//!
//! Fast-moving counters (XP, completed quests, honorable kills, last login) go to a separate `pulse` series instead, so
//! a session of questing does not add an entry every hour; the id sets behind quest / achievement / mount / reputation
//! events live once per log in `known` (a `None` there is a baseline still to take, never a burst of events).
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
/// A login after at least this many days without one is a "back after N days" event.
pub const RETURN_DAYS: f64 = 3.0;
/// Honorable-kill events fire at every multiple of this.
pub const HK_STEP: i64 = 100;
/// Quest names kept on one quests event (the count is always exact).
pub const QUEST_NAMES: usize = 8;
/// Party-record milestones: (statistic key of `extra.records`, step); an event fires when a multiple of the step is crossed.
pub const RECORD_STEPS: [(&str, i64); 7] =
    [("kills", 1000), ("kb", 1000), ("deaths", 50), ("flights", 50), ("hearths", 50), ("fish", 100), ("critters", 100)];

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
        /// "mount" when 40 is crossed, "cap" at 60
        #[serde(default, skip_serializing_if = "Option::is_none")]
        milestone: Option<String>,
    },
    /// `from`/`to` = (item id, name); `None` = empty slot
    Gear {
        slot: String,
        from: Option<(i64, String)>,
        to: Option<(i64, String)>,
        /// the character's first epic item
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        epic: bool,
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
    /// trained to a higher rank: the skill cap rose
    ProfMax {
        prof: String,
        from: i64,
        to: i64,
    },
    ProfLost {
        prof: String,
    },
    /// reputation tier changed (tier names, e.g. Friendly -> Honored)
    Rep {
        faction: String,
        from: String,
        to: String,
    },
    /// quests completed since the previous run (`names`: the first few)
    Quests {
        n: usize,
        names: Vec<String>,
    },
    Mount {
        name: String,
    },
    /// `at` = completion time (epoch s)
    Achievement {
        name: String,
        at: f64,
    },
    /// logged in again after `days` days away
    Return {
        days: i64,
    },
    /// honorable kills crossed a multiple of `HK_STEP`
    Hk {
        to: i64,
    },
    /// a boss's kill count rose (`count` = kills now; `first` = never killed before)
    Boss {
        name: String,
        dungeon: String,
        count: i64,
        first: bool,
    },
    /// 5-player dungeons entered since the previous reading
    Dungeons {
        n: i64,
    },
    Raids {
        n: i64,
    },
    /// deaths in 5-player dungeons since the previous reading
    DungeonDeaths {
        n: i64,
    },
    /// a hunter pet not seen before
    Pet {
        name: String,
        creature: String,
        level: i64,
    },
    /// a party-record statistic crossed a multiple of its `RECORD_STEPS` step (`to` = that multiple)
    Record {
        stat: String,
        to: i64,
    },
    /// joined (`joined`) or left the guild `name`
    Guild {
        name: String,
        joined: bool,
    },
}

/// The dungeon statistics of a character (`extra.dungeon` of the bundle).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct DungeonStats {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entered: Option<i64>,
    #[serde(default)]
    pub raids: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deaths: Option<i64>,
    /// (boss, dungeon, kills), sorted
    #[serde(default)]
    pub bosses: Vec<(String, String, i64)>,
}

/// One reading of the fast-moving counters (a point is added only when one of them moved or events came).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Pulse {
    pub t: f64,
    pub lvl: i64,
    /// XP into the current level
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub xp: Option<i64>,
    /// completed quests (count)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub q: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hk: Option<i64>,
    /// last login (epoch s)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub login: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ev: Vec<Event>,
}

/// What has been seen so far (sets grow only: a short API answer must not make old quests "new" again).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Known {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quests: Option<Vec<i64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ach: Option<Vec<i64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mounts: Option<Vec<i64>>,
    /// faction -> (tier, tier name)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rep: Option<BTreeMap<String, (i64, String)>>,
    /// last dungeon statistics (boss kills merged: a boss missing from one answer keeps its count)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dungeon: Option<DungeonStats>,
    /// hunter pets seen, as "name|creature"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pets: Option<Vec<String>>,
    /// highest party-record statistics seen
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub records: Option<BTreeMap<String, i64>>,
    /// current guild name ("" = none)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guild: Option<String>,
}

/// The fast-moving part of a bundle (`profile` + the `extra` block of `Bnet::character`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Extra {
    pub xp: Option<i64>,
    pub login: Option<f64>,
    pub hk: Option<i64>,
    pub quests: Option<Vec<(i64, String)>>,
    pub ach: Option<Vec<(i64, String, f64)>>,
    pub mounts: Option<Vec<(i64, String)>>,
    pub rep: Option<BTreeMap<String, (i64, String)>>,
    pub dungeon: Option<DungeonStats>,
    /// (name, creature, level)
    pub pets: Option<Vec<(String, String, i64)>>,
    pub records: Option<BTreeMap<String, i64>>,
    /// the profile's guild name ("" = none); `None` when the bundle has no profile
    pub guild: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Log {
    pub v: u8,
    /// last time the character was seen (even without a change)
    pub seen: f64,
    pub entries: Vec<Entry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pulse: Vec<Pulse>,
    #[serde(default)]
    pub known: Known,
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

/// The pulse readings and id sets of a bundle.
pub fn extra(bundle: &Value) -> Extra {
    let x = &bundle["extra"];
    let pairs = |v: &Value| -> Option<Vec<(i64, String)>> {
        Some(v.as_array()?.iter().filter_map(|p| Some((p[0].as_i64()?, p[1].as_str().unwrap_or("?").to_string()))).collect())
    };
    Extra {
        xp: bundle["profile"]["experience"].as_i64(),
        login: bundle["profile"]["last_login_timestamp"].as_f64().map(|ms| (ms / 1000.0).trunc()),
        hk: x["hk"].as_i64(),
        quests: pairs(&x["quests"]),
        ach: x["ach"].as_array().map(|a| {
            a.iter().filter_map(|p| Some((p[0].as_i64()?, p[1].as_str().unwrap_or("?").to_string(), p[2].as_f64()? / 1000.0))).collect()
        }),
        mounts: pairs(&x["mounts"]),
        rep: x["rep"].as_array().map(|a| {
            a.iter()
                .filter_map(|r| Some((r[0].as_str()?.to_string(), (r[1].as_i64()?, r[2].as_str().unwrap_or("?").to_string()))))
                .collect()
        }),
        dungeon: x["dungeon"].is_object().then(|| {
            let d = &x["dungeon"];
            let mut bosses: Vec<(String, String, i64)> = d["bosses"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|b| Some((b[0].as_str()?.to_string(), b[1].as_str()?.to_string(), b[2].as_i64()?)))
                .collect();
            bosses.sort();
            DungeonStats { entered: d["entered"].as_i64(), raids: d["raids"].as_i64().unwrap_or(0), deaths: d["deaths"].as_i64(), bosses }
        }),
        pets: x["pets"].as_array().map(|a| {
            a.iter()
                .filter_map(|p| Some((p[0].as_str()?.to_string(), p[2].as_str().unwrap_or("?").to_string(), p[1].as_i64().unwrap_or(0))))
                .collect()
        }),
        records: x["records"].as_object().map(|o| o.iter().filter_map(|(k, v)| Some((k.clone(), v.as_i64()?))).collect()),
        guild: bundle["profile"].is_object().then(|| bundle["profile"]["guild"]["name"].as_str().unwrap_or("").to_string()),
    }
}

/// Dungeon events from the previous statistics to the new ones; returns them and the merged statistics.
fn dungeon_events(old: &DungeonStats, new: &DungeonStats) -> (Vec<Event>, DungeonStats) {
    let mut ev = Vec::new();
    let rose = |a: Option<i64>, b: Option<i64>| match (a, b) {
        (Some(a), Some(b)) if b > a => b - a,
        _ => 0,
    };
    let n = rose(old.entered, new.entered);
    if n > 0 {
        ev.push(Event::Dungeons { n });
    }
    if new.raids > old.raids {
        ev.push(Event::Raids { n: new.raids - old.raids });
    }
    let mut bosses: BTreeMap<(String, String), i64> = old.bosses.iter().map(|(b, d, k)| ((b.clone(), d.clone()), *k)).collect();
    for (b, d, k) in &new.bosses {
        let before = bosses.get(&(b.clone(), d.clone())).copied().unwrap_or(0);
        if *k > before {
            ev.push(Event::Boss { name: b.clone(), dungeon: d.clone(), count: *k, first: before == 0 });
            bosses.insert((b.clone(), d.clone()), *k);
        }
    }
    let n = rose(old.deaths, new.deaths);
    if n > 0 {
        ev.push(Event::DungeonDeaths { n });
    }
    let merged = DungeonStats {
        entered: new.entered.or(old.entered),
        raids: new.raids.max(old.raids),
        deaths: new.deaths.or(old.deaths),
        bosses: bosses.into_iter().map(|((b, d), k)| (b, d, k)).collect(),
    };
    (ev, merged)
}

fn is_epic(g: &Value) -> bool {
    matches!(g["quality"]["type"].as_str(), Some("EPIC" | "LEGENDARY"))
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
        let milestone = if b.lvl >= 60 && a.lvl < 60 {
            Some("cap".to_string())
        } else if b.lvl >= 40 && a.lvl < 40 {
            Some("mount".to_string())
        } else {
            None
        };
        ev.push(Event::Level { from: a.lvl, to: b.lvl, milestone });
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
                ev.push(Event::Gear { slot: s.clone(), from: ix, to: iy, epic: false });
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
            Some(&(old, old_max)) => {
                if max > old_max && old_max > 0 {
                    ev.push(Event::ProfMax { prof: name.clone(), from: old_max, to: max });
                }
                if skill > old && (skill / SKILL_STEP > old / SKILL_STEP || (max > 0 && skill >= max)) {
                    ev.push(Event::Skill { prof: name.clone(), from: old, to: skill });
                }
            }
        }
    }
    for name in a.prof.keys().filter(|n| !b.prof.contains_key(*n)) {
        ev.push(Event::ProfLost { prof: name.clone() });
    }
    ev
}

/// Ids of `now` that are not in `known` (all of them are added to it). `None` known = baseline: no news.
fn grow(known: &mut Option<Vec<i64>>, now: impl IntoIterator<Item = i64>) -> Option<std::collections::BTreeSet<i64>> {
    let now: std::collections::BTreeSet<i64> = now.into_iter().collect();
    let Some(old) = known.as_ref() else {
        *known = Some(now.into_iter().collect());
        return None;
    };
    let old: std::collections::BTreeSet<i64> = old.iter().copied().collect();
    let new: std::collections::BTreeSet<i64> = now.difference(&old).copied().collect();
    if !new.is_empty() {
        *known = Some(old.union(&new).copied().collect());
    }
    Some(new)
}

/// Read the fast-moving counters of a run: returns their events and adds a pulse point when anything moved.
pub fn pulse(log: &mut Log, x: &Extra, t: f64, lvl: i64) -> Vec<Event> {
    let mut ev = Vec::new();
    let last = log.pulse.last().cloned();
    let prev_login = log.pulse.iter().rev().find_map(|p| p.login);
    if let (Some(a), Some(b)) = (prev_login, x.login)
        && b - a >= RETURN_DAYS * 86400.0
    {
        ev.push(Event::Return { days: ((b - a) / 86400.0).floor() as i64 });
    }
    if let Some(r) = &x.rep {
        if let Some(old) = &log.known.rep {
            for (f, (tier, name)) in r {
                if let Some((ot, oname)) = old.get(f)
                    && ot != tier
                {
                    ev.push(Event::Rep { faction: f.clone(), from: oname.clone(), to: name.clone() });
                }
            }
        }
        let mut merged = log.known.rep.clone().unwrap_or_default();
        merged.extend(r.iter().map(|(k, v)| (k.clone(), v.clone())));
        log.known.rep = Some(merged);
    }
    if let Some(q) = &x.quests
        && let Some(new) = grow(&mut log.known.quests, q.iter().map(|p| p.0))
        && !new.is_empty()
    {
        let names = q.iter().filter(|p| new.contains(&p.0)).take(QUEST_NAMES).map(|p| p.1.clone()).collect();
        ev.push(Event::Quests { n: new.len(), names });
    }
    if let Some(m) = &x.mounts
        && let Some(new) = grow(&mut log.known.mounts, m.iter().map(|p| p.0))
    {
        ev.extend(m.iter().filter(|p| new.contains(&p.0)).map(|p| Event::Mount { name: p.1.clone() }));
    }
    if let Some(a) = &x.ach
        && let Some(new) = grow(&mut log.known.ach, a.iter().map(|p| p.0))
    {
        let mut got: Vec<_> = a.iter().filter(|p| new.contains(&p.0)).collect();
        got.sort_by(|p, q| p.2.total_cmp(&q.2));
        ev.extend(got.into_iter().map(|p| Event::Achievement { name: p.1.clone(), at: p.2 }));
    }
    if let Some(d) = &x.dungeon {
        let merged = match &log.known.dungeon {
            None => d.clone(),
            Some(old) => {
                let (dev, merged) = dungeon_events(old, d);
                ev.extend(dev);
                merged
            }
        };
        log.known.dungeon = Some(merged);
    }
    if let Some(pets) = &x.pets {
        let keys: Vec<String> = pets.iter().map(|p| format!("{}|{}", p.0, p.1)).collect();
        match &mut log.known.pets {
            None => log.known.pets = Some(keys),
            Some(seen) => {
                for (p, k) in pets.iter().zip(keys) {
                    if !seen.contains(&k) {
                        ev.push(Event::Pet { name: p.0.clone(), creature: p.1.clone(), level: p.2 });
                        seen.push(k);
                    }
                }
            }
        }
    }
    if let Some(r) = &x.records {
        let mut merged = log.known.records.clone().unwrap_or_default();
        if let Some(old) = &log.known.records {
            for (stat, step) in RECORD_STEPS {
                if let (Some(a), Some(b)) = (old.get(stat), r.get(stat))
                    && b / step > a / step
                {
                    ev.push(Event::Record { stat: stat.to_string(), to: b / step * step });
                }
            }
        }
        for (k, v) in r {
            let e = merged.entry(k.clone()).or_insert(*v);
            *e = (*e).max(*v);
        }
        log.known.records = Some(merged);
    }
    if let Some(g) = &x.guild {
        if let Some(old) = &log.known.guild
            && old != g
        {
            if !old.is_empty() {
                ev.push(Event::Guild { name: old.clone(), joined: false });
            }
            if !g.is_empty() {
                ev.push(Event::Guild { name: g.clone(), joined: true });
            }
        }
        log.known.guild = Some(g.clone());
    }
    let hk_before = log.pulse.iter().rev().find_map(|p| p.hk);
    if let (Some(a), Some(b)) = (hk_before, x.hk)
        && b / HK_STEP > a / HK_STEP
    {
        ev.push(Event::Hk { to: b / HK_STEP * HK_STEP });
    }
    let p = Pulse { t, lvl, xp: x.xp, q: log.known.quests.as_ref().map(|q| q.len() as i64), hk: x.hk, login: x.login, ev: ev.clone() };
    let moved = match &last {
        None => true,
        Some(l) => (l.lvl, l.xp, l.q, l.hk, l.login) != (p.lvl, p.xp, p.q, p.hk, p.login),
    };
    if moved || !ev.is_empty() {
        log.pulse.push(p);
    }
    let cut = log.seen.max(t) - KEEP_DAYS * 86400.0;
    let n = log.pulse.len();
    let mut i = 0;
    log.pulse.retain(|x| {
        i += 1;
        i == n || x.t >= cut
    });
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
    let mut ev = ev;
    // the first epic item the log has seen
    if !log.entries.iter().any(|x| x.gear.iter().any(is_epic)) {
        let epic_slot = e.gear.iter().find(|g| is_epic(g)).map(slot_of);
        if let Some(Event::Gear { epic, .. }) =
            ev.iter_mut().find(|x| matches!(x, Event::Gear { slot, to: Some(_), .. } if Some(slot) == epic_slot.as_ref()))
        {
            *epic = true;
        }
    }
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
        let t = clock::now();
        let Some(entry) = snapshot(bundle, t) else { return Ok(Vec::new()) };
        let lvl = entry.lvl;
        let mut log = self.log(slug);
        let mut ev = push(&mut log, entry);
        ev.extend(pulse(&mut log, &extra(bundle), t, lvl));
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
                Event::Level { from: 30, to: 31, milestone: None },
                Event::Spec { from: "Frost".into(), to: "Fire".into() },
                Event::Enchant { slot: "CHEST".into(), item: (2, "Robe".into()), to: "Enchanted: +41".into() },
                Event::Gear { slot: "HEAD".into(), from: Some((1, "Cap".into())), to: Some((3, "Helm".into())), epic: false },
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
    fn milestones_epic_and_profession_ranks() {
        let mut log = Log::default();
        let mut a = bundle(39, &[("HEAD", 1, "Cap", None)], &[("Alchemy", 140, 150), ("Skinning", 50, 75)], &[]);
        push(&mut log, snapshot(&a, 1.0).unwrap());
        let mut b = bundle(40, &[("HEAD", 2, "Crown", None)], &[("Alchemy", 150, 225)], &[]);
        b["equipment"]["equipped_items"][0]["quality"] = json!({"type": "EPIC", "name": "Epic"});
        let ev = push(&mut log, snapshot(&b, 2.0).unwrap());
        assert_eq!(
            ev,
            vec![
                Event::Level { from: 39, to: 40, milestone: Some("mount".into()) },
                Event::Gear { slot: "HEAD".into(), from: Some((1, "Cap".into())), to: Some((2, "Crown".into())), epic: true },
                Event::ProfMax { prof: "Alchemy".into(), from: 150, to: 225 },
                Event::Skill { prof: "Alchemy".into(), from: 140, to: 150 },
                Event::ProfLost { prof: "Skinning".into() },
            ]
        );
        // the second epic is not "first" any more
        a = bundle(60, &[("HEAD", 3, "Diadem", None)], &[("Alchemy", 150, 225)], &[]);
        a["equipment"]["equipped_items"][0]["quality"] = json!({"type": "EPIC", "name": "Epic"});
        let ev = push(&mut log, snapshot(&a, 3.0).unwrap());
        assert!(matches!(&ev[0], Event::Level { milestone: Some(m), .. } if m == "cap"));
        assert!(matches!(&ev[1], Event::Gear { epic: false, .. }));
    }

    fn extra_bundle(xp: i64, login_s: i64, hk: i64, quests: &[i64], ach: &[i64], mounts: &[i64], rep: &[(&str, i64, &str)]) -> Value {
        json!({
            "profile": {"level": 30, "experience": xp, "last_login_timestamp": login_s * 1000},
            "extra": {
                "hk": hk,
                "quests": quests.iter().map(|q| json!([q, format!("Quest {q}")])).collect::<Vec<_>>(),
                "ach": ach.iter().map(|a| json!([a, format!("Ach {a}"), a * 1000])).collect::<Vec<_>>(),
                "mounts": mounts.iter().map(|m| json!([m, format!("Mount {m}")])).collect::<Vec<_>>(),
                "rep": rep.iter().map(|(f, t, n)| json!([f, t, n])).collect::<Vec<_>>(),
            },
        })
    }

    #[test]
    fn pulse_baseline_then_events() {
        let mut log = Log::default();
        let day = 86400;
        let b = extra_bundle(100, day, 95, &[1, 2], &[10], &[7], &[("Ironforge", 4, "Friendly")]);
        assert!(pulse(&mut log, &extra(&b), 1.0, 30).is_empty(), "first reading is a baseline");
        assert_eq!(log.pulse.len(), 1);
        // nothing moved: no point, no events
        assert!(pulse(&mut log, &extra(&b), 2.0, 30).is_empty());
        assert_eq!(log.pulse.len(), 1);
        // only XP moved: a point, no events
        let b = extra_bundle(500, day, 95, &[1, 2], &[10], &[7], &[("Ironforge", 4, "Friendly")]);
        assert!(pulse(&mut log, &extra(&b), 3.0, 30).is_empty());
        assert_eq!(log.pulse.len(), 2);
        // back after 4 days with quests, a mount, an achievement, a rep tier and 100 kills; a short quest list later
        // does not make quest 2 new again
        let b = extra_bundle(
            900,
            5 * day,
            104,
            &[1, 2, 3, 4],
            &[10, 12, 11],
            &[7, 8],
            &[("Ironforge", 5, "Honored"), ("Everlook", 3, "Neutral")],
        );
        let ev = pulse(&mut log, &extra(&b), 4.0, 30);
        assert_eq!(
            ev,
            vec![
                Event::Return { days: 4 },
                Event::Rep { faction: "Ironforge".into(), from: "Friendly".into(), to: "Honored".into() },
                Event::Quests { n: 2, names: vec!["Quest 3".into(), "Quest 4".into()] },
                Event::Mount { name: "Mount 8".into() },
                Event::Achievement { name: "Ach 11".into(), at: 11.0 },
                Event::Achievement { name: "Ach 12".into(), at: 12.0 },
                Event::Hk { to: 100 },
            ]
        );
        assert_eq!(log.pulse.last().unwrap().q, Some(4));
        let b = extra_bundle(900, 5 * day, 104, &[1, 3, 4], &[10, 12, 11], &[7, 8], &[("Ironforge", 5, "Honored")]);
        assert!(pulse(&mut log, &extra(&b), 5.0, 30).is_empty());
        assert_eq!(log.known.rep.as_ref().unwrap().len(), 2, "factions missing from one answer are kept");
    }

    fn dungeon_bundle(entered: i64, deaths: i64, bosses: &[(&str, &str, i64)]) -> Value {
        json!({"profile": {"level": 30}, "extra": {"dungeon": {"entered": entered, "raids": 0, "deaths": deaths,
            "bosses": bosses.iter().map(|(b, d, k)| json!([b, d, k])).collect::<Vec<_>>()}}})
    }

    #[test]
    fn dungeon_runs_bosses_and_deaths() {
        let mut log = Log::default();
        let b = dungeon_bundle(10, 3, &[("Edwin VanCleef", "Deadmines", 1)]);
        assert!(pulse(&mut log, &extra(&b), 1.0, 30).is_empty(), "first reading is a baseline");
        let b = dungeon_bundle(12, 5, &[("Edwin VanCleef", "Deadmines", 2), ("High Inquisitor Whitemane", "Scarlet Monastery", 1)]);
        assert_eq!(
            pulse(&mut log, &extra(&b), 2.0, 30),
            vec![
                Event::Dungeons { n: 2 },
                Event::Boss { name: "Edwin VanCleef".into(), dungeon: "Deadmines".into(), count: 2, first: false },
                Event::Boss { name: "High Inquisitor Whitemane".into(), dungeon: "Scarlet Monastery".into(), count: 1, first: true },
                Event::DungeonDeaths { n: 2 },
            ]
        );
        // a boss missing from one answer keeps its count: its return is not a "first" kill
        let b = dungeon_bundle(12, 5, &[("Edwin VanCleef", "Deadmines", 2)]);
        assert!(pulse(&mut log, &extra(&b), 3.0, 30).is_empty());
        let b = dungeon_bundle(12, 5, &[("Edwin VanCleef", "Deadmines", 2), ("High Inquisitor Whitemane", "Scarlet Monastery", 1)]);
        assert!(pulse(&mut log, &extra(&b), 4.0, 30).is_empty());
        // an old log (no dungeon reading yet) only takes the baseline
        let mut old = Log::default();
        assert!(pulse(&mut old, &extra(&b), 5.0, 30).is_empty());
    }

    #[test]
    fn missing_extras_never_fire() {
        // an old log (no pulse, no known sets) or a bundle without `extra` is only a baseline
        let mut log = Log::default();
        let plain = bundle(30, &[], &[], &[]);
        assert!(pulse(&mut log, &extra(&plain), 1.0, 30).is_empty());
        let b = extra_bundle(1, 86400, 500, &[1], &[1], &[1], &[("Ironforge", 4, "Friendly")]);
        assert!(pulse(&mut log, &extra(&b), 2.0, 30).is_empty());
    }

    #[test]
    fn pets_records_and_guild() {
        let b = |pets: Value, kills: i64, fish: i64, guild: Option<&str>| {
            let mut p = json!({"level": 30});
            if let Some(g) = guild {
                p["guild"] = json!({"name": g});
            }
            json!({"profile": p, "extra": {"pets": pets, "records": {"kills": kills, "fish": fish}}})
        };
        let mut log = Log::default();
        // baseline: nothing fires
        let first = b(json!([["Yogi", 45, "Ironfur Bear", true]]), 9990, 99, None);
        assert!(pulse(&mut log, &extra(&first), 1.0, 30).is_empty());
        // a new pet, kills cross 10,000 (several steps at once -> only the highest), fish cross 100 and 200; joined a guild
        let next = b(json!([["Yogi", 46, "Ironfur Bear", true], ["Sly", 41, "Moonstalker", false]]), 12500, 230, Some("G"));
        assert_eq!(
            pulse(&mut log, &extra(&next), 2.0, 30),
            vec![
                Event::Pet { name: "Sly".into(), creature: "Moonstalker".into(), level: 41 },
                Event::Record { stat: "kills".into(), to: 12000 },
                Event::Record { stat: "fish".into(), to: 200 },
                Event::Guild { name: "G".into(), joined: true },
            ]
        );
        // a short answer (lower numbers, pet missing) fires nothing and keeps the maximum; leaving the guild fires
        let short = b(json!([]), 100, 0, None);
        assert_eq!(pulse(&mut log, &extra(&short), 3.0, 30), vec![Event::Guild { name: "G".into(), joined: false }]);
        assert_eq!(log.known.records.as_ref().unwrap()["kills"], 12500);
        let back = b(json!([["Sly", 41, "Moonstalker", false]]), 12600, 230, None);
        assert!(pulse(&mut log, &extra(&back), 4.0, 30).is_empty());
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
        assert_eq!(ev, vec![Event::Level { from: 30, to: 31, milestone: None }]);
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
