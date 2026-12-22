//! Quest details from QuestieDB's WoW Forever database (<https://github.com/Questie/QuestieDB>, GPLv3 terms as granted
//! by the Questie team): required / recommended level, quest givers and enders with coordinates, prerequisites and
//! chains. Blizzard's quest API has none of this on Forever (zone, type and rewards only).
//!
//! The Forever release ships its data "baked" into `QuestieDB_Forever.toc` as metadata lines
//! `## X-<Type>-<id>-<field>: <base64 CBOR>` (field `S` = the scalar row, numbers = table fields; a value `~N~` means
//! N numbered parts `…-1 … -N` to concatenate). Only the lines this module reads are kept in the cache (quests, NPC and
//! object names and spawns, item names); the site publishes just the party's quests, inside each member's sealed file.
use crate::cache::Cache;
use crate::http::Http;
use base64::Engine;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::Read;

const RELEASES: &str = "https://api.github.com/repos/Questie/QuestieDB/releases/latest";
const CACHE_KEY: &str = "questie:forever:toc:v3";
/// Re-check for a new QuestieDB release after this long (a stale copy is still used when GitHub is unreachable).
pub const TTL_QUESTIE: f64 = 24.0 * 3600.0;
/// Prerequisite / follow-up quests followed from each active quest (chains are rarely longer).
const CHAIN_DEPTH: usize = 30;
/// Upper bound on the quests one character's file carries.
const MAX_QUESTS: usize = 600;
/// Spawn points kept per quest giver / ender.
const MAX_SPAWNS: usize = 3;

// questKeys (src/meta/questMeta.lua)
const Q_NAME: &str = "1";
const Q_STARTED_BY: &str = "2";
const Q_FINISHED_BY: &str = "3";
const Q_REQ_LEVEL: &str = "4";
const Q_LEVEL: &str = "5";
const Q_RACES: &str = "6";
const Q_CLASSES: &str = "7";
const Q_OBJECTIVES_TEXT: &str = "8";
const Q_OBJECTIVES: &str = "10";
const Q_SOURCE_ITEM: &str = "11";
const Q_PRE_GROUP: &str = "12";
const Q_PRE_SINGLE: &str = "13";
const Q_EXCLUSIVE: &str = "16";
const Q_ZONE: &str = "17";
const Q_REQ_SOURCE_ITEMS: &str = "21";
const Q_NEXT: &str = "22";
const Q_REP_REWARD: &str = "26";
const Q_BREADCRUMB_FOR: &str = "27";
const Q_BREADCRUMBS: &str = "28";
// npcKeys: name 1, spawns 7, zoneID 9; objectKeys: name 1, spawns 4, zoneID 5; itemKeys: name 1
const N_SPAWNS: &str = "7";
const N_ZONE: &str = "9";
const O_SPAWNS: &str = "4";
const O_ZONE: &str = "5";

#[derive(Debug, thiserror::Error)]
pub enum QuestieError {
    #[error("QuestieDB download: {0}")]
    Http(#[from] crate::http::HttpError),
    #[error("QuestieDB: {0}")]
    Format(String),
}

/// The decoded metadata store: `"<Type>-<id>-<field>"` → base64 value (parts already joined).
pub struct QuestieDb {
    meta: HashMap<String, String>,
    /// area id → name, from the comments of QuestieDB's `areaIdToUiMapId.lua` (cached as `## Z-<id>: name` lines)
    zones: HashMap<i64, String>,
    pub version: String,
    /// `quest_levels()`, built on first use
    levels: std::sync::OnceLock<Value>,
}

impl std::fmt::Debug for QuestieDb {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("QuestieDb").field("version", &self.version).field("keys", &self.meta.len()).finish()
    }
}

/// Whether a metadata key (without `X-`) is one this module reads; `Item-…-S`, `Npc-…-S|7`, `Object-…-S|4`, all of `Quest-…`.
fn wanted(key: &str) -> bool {
    let mut it = key.split('-');
    let (Some(kind), Some(id), Some(field)) = (it.next(), it.next(), it.next()) else { return false };
    if id.parse::<u64>().is_err() {
        return false;
    }
    match kind {
        "Quest" => true,
        "Npc" => field == "S" || field == N_SPAWNS,
        "Object" => field == "S" || field == O_SPAWNS,
        "Item" => field == "S",
        _ => false,
    }
}

impl QuestieDb {
    /// Parse the TOC text (or the trimmed cache copy, which keeps the same line format).
    pub fn parse(text: &str) -> QuestieDb {
        let mut raw: HashMap<&str, &str> = HashMap::new();
        let mut version = String::new();
        let mut zones = HashMap::new();
        for line in text.lines() {
            let Some(rest) = line.strip_prefix("## ") else { continue };
            let Some((k, v)) = rest.split_once(": ") else { continue };
            if k == "Version" {
                version = v.trim().to_string();
            }
            if let Some(id) = k.strip_prefix("Z-").and_then(|z| z.parse::<i64>().ok()) {
                zones.insert(id, v.trim().to_string());
            }
            if let Some(k) = k.strip_prefix("X-") {
                raw.insert(k, v.trim_end());
            }
        }
        let mut meta = HashMap::new();
        for (&k, &v) in &raw {
            // parts (`…-S-1`) are folded into their head; skip them as keys of their own
            if !wanted(k) || k.split('-').count() > 3 {
                continue;
            }
            let value = match v.strip_prefix('~').and_then(|s| s.strip_suffix('~')).and_then(|n| n.parse::<usize>().ok()) {
                Some(n) => (1..=n).filter_map(|i| raw.get(format!("{k}-{i}").as_str()).copied()).collect::<String>(),
                None => v.to_string(),
            };
            meta.insert(k.to_string(), value);
        }
        QuestieDb { meta, zones, version, levels: std::sync::OnceLock::new() }
    }

    /// QuestieDB's name for an area (dungeons and sub-zones Blizzard's quest areas lack).
    pub fn zone_name(&self, id: i64) -> Option<&str> {
        self.zones.get(&id).map(String::as_str)
    }

    /// `[978] = 1446, -- Zul'Farrak -> Tanaris` → (978, "Zul'Farrak"); notes after `:` and the parent after `->` dropped.
    fn zone_names(lua: &str) -> Vec<(i64, String)> {
        let mut out = Vec::new();
        for line in lua.lines() {
            let line = line.trim();
            let Some(rest) = line.strip_prefix('[') else { continue };
            let Some((id, rest)) = rest.split_once(']') else { continue };
            let Ok(id) = id.trim().parse::<i64>() else { continue };
            let Some((_, comment)) = rest.split_once("--") else { continue };
            let name = comment.split("->").next().unwrap_or("").split(':').next().unwrap_or("").trim();
            if id > 0 && !name.is_empty() && !out.iter().any(|(i, _)| *i == id) {
                out.push((id, name.to_string()));
            }
        }
        out
    }

    /// The lines worth caching, in TOC format (about a third of the release's TOC).
    fn trim(text: &str) -> String {
        let mut out = String::new();
        for line in text.lines() {
            let Some(rest) = line.strip_prefix("## ") else { continue };
            let Some((k, _)) = rest.split_once(": ") else { continue };
            let keep = k == "Version" || k.strip_prefix("X-").is_some_and(|k| wanted(&k.split('-').take(3).collect::<Vec<_>>().join("-")));
            if keep {
                out.push_str(line);
                out.push('\n');
            }
        }
        out
    }

    fn field(&self, kind: &str, id: i64, field: &str) -> Option<Value> {
        let b64 = self.meta.get(&format!("{kind}-{id}-{field}"))?;
        let bytes = base64::engine::general_purpose::STANDARD.decode(b64.as_bytes()).ok()?;
        cbor(&bytes)
    }

    /// The scalar row merged with its table fields, as `{"<field index>": value}`.
    fn row(&self, kind: &str, id: i64, tables: &[&str]) -> Option<Map<String, Value>> {
        let Value::Object(mut row) = self.field(kind, id, "S")? else { return None };
        for f in tables {
            if let Some(v) = self.field(kind, id, f) {
                row.insert((*f).to_string(), v);
            }
        }
        Some(row)
    }

    fn quest_row(&self, id: i64) -> Option<Map<String, Value>> {
        self.row(
            "Quest",
            id,
            &[
                Q_STARTED_BY,
                Q_FINISHED_BY,
                Q_OBJECTIVES_TEXT,
                Q_OBJECTIVES,
                Q_PRE_GROUP,
                Q_PRE_SINGLE,
                Q_EXCLUSIVE,
                Q_REQ_SOURCE_ITEMS,
                Q_BREADCRUMBS,
                Q_REP_REWARD,
            ],
        )
    }

    /// Up to `MAX_SPAWNS` spawn points `[zone, x, y]` (the entity's home zone first).
    fn spawns(v: Option<&Value>, home: Option<i64>) -> Vec<Value> {
        let Some(Value::Object(zones)) = v else { return Vec::new() };
        let mut keys: Vec<&String> = zones.keys().collect();
        keys.sort_by_key(|z| (z.parse::<i64>().ok() != home, z.parse::<i64>().unwrap_or(0)));
        let mut out = Vec::new();
        for z in keys {
            let Ok(zone) = z.parse::<i64>() else { continue };
            for p in zones[z].as_array().into_iter().flatten() {
                if let (Some(x), Some(y)) = (p.get(0).and_then(Value::as_f64), p.get(1).and_then(Value::as_f64))
                    && x >= 0.0
                    && y >= 0.0
                {
                    out.push(json!([zone, round2(x), round2(y)]));
                    if out.len() >= MAX_SPAWNS {
                        return out;
                    }
                }
            }
        }
        out
    }

    /// A quest giver / ender: `{"k": "npc"|"obj"|"item", "id", "name", "at": [[zone, x, y], …]}`.
    fn actor(&self, kind: &str, id: i64) -> Value {
        let (db, spawns_f, zone_f) = match kind {
            "npc" => ("Npc", Some(N_SPAWNS), Some(N_ZONE)),
            "obj" => ("Object", Some(O_SPAWNS), Some(O_ZONE)),
            _ => ("Item", None, None),
        };
        let row = self.row(db, id, spawns_f.as_slice());
        let name = row.as_ref().and_then(|r| r.get("1")).and_then(Value::as_str).unwrap_or("?").to_string();
        let home = zone_f.and_then(|z| row.as_ref()?.get(z)?.as_i64());
        let at = spawns_f.map(|f| Self::spawns(row.as_ref().and_then(|r| r.get(f)), home)).unwrap_or_default();
        json!({"k": kind, "id": id, "name": name, "at": at})
    }

    fn name_of(&self, db: &str, id: i64) -> Option<String> {
        self.field(db, id, "S")?.get("1")?.as_str().map(str::to_string)
    }

    /// `objectives` = {1: creatures, 2: objects, 3: items, 4: reputation, 5: kill credit} (a CBOR map with string keys,
    /// or an array in that order); entries are `[id, text|null, …]` (kill credit: `[[npc ids], base npc, text]`) →
    /// `[{"k": "kill"|"obj"|"item", "id", "name"}]`.
    fn goals(&self, v: Option<&Value>) -> Vec<Value> {
        let slot = |i: usize| -> Option<&Vec<Value>> {
            match v? {
                Value::Object(m) => m.get(&i.to_string())?.as_array(),
                Value::Array(a) => a.get(i - 1)?.as_array(),
                _ => None,
            }
        };
        let mut out = Vec::new();
        let mut seen = BTreeSet::new();
        for (i, kind, db) in [(1, "kill", "Npc"), (2, "obj", "Object"), (3, "item", "Item")] {
            for e in slot(i).into_iter().flatten() {
                let Some(id) = e.get(0).and_then(Value::as_i64) else { continue };
                if !seen.insert((kind, id)) {
                    continue;
                }
                let text = e.get(1).and_then(Value::as_str).filter(|t| !t.trim().is_empty());
                let name = text.map(str::to_string).or_else(|| self.name_of(db, id)).unwrap_or_else(|| "?".into());
                out.push(json!({"k": kind, "id": id, "name": name}));
            }
        }
        for e in slot(5).into_iter().flatten() {
            let Some(id) = e.get(1).and_then(Value::as_i64) else { continue };
            if !seen.insert(("kill", id)) {
                continue;
            }
            let text = e.get(2).and_then(Value::as_str).filter(|t| !t.trim().is_empty());
            let name = text.map(str::to_string).or_else(|| self.name_of("Npc", id)).unwrap_or_else(|| "?".into());
            out.push(json!({"k": "kill", "id": id, "name": name}));
        }
        out
    }

    fn item(&self, id: i64) -> Value {
        json!({"id": id, "name": self.name_of("Item", id).unwrap_or_else(|| "?".into())})
    }

    /// `startedBy` / `finishedBy` = [[npc ids], [object ids], [item ids]] → actors.
    fn actors(&self, v: Option<&Value>) -> Vec<Value> {
        let mut out = Vec::new();
        for (slot, kind) in ["npc", "obj", "item"].iter().enumerate() {
            for id in v.and_then(|v| v.get(slot)).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_i64) {
                out.push(self.actor(kind, id));
            }
        }
        out
    }

    /// One quest in the site's compact form (keys absent when QuestieDB has no value):
    /// `n` name, `rl` required level, `ql` quest level, `z` zone, `obj` objective text, `start` / `end` actors,
    /// `pre` (any one of) / `preAll` (all of) prerequisite ids, `next`, `excl` (exclusive with), `bcFor` (breadcrumb
    /// leading to), `bc` (breadcrumbs leading here), `races` / `classes` bitmasks (bit = id - 1).
    pub fn quest(&self, id: i64) -> Option<Value> {
        let r = self.quest_row(id)?;
        let ids = |k: &str| -> Option<Vec<i64>> {
            let v: Vec<i64> = r.get(k)?.as_array()?.iter().filter_map(Value::as_i64).collect();
            (!v.is_empty()).then_some(v)
        };
        let mut o = Map::new();
        o.insert("n".into(), r.get(Q_NAME).cloned().unwrap_or_else(|| json!("?")));
        for (k, f) in [
            ("rl", Q_REQ_LEVEL),
            ("ql", Q_LEVEL),
            ("z", Q_ZONE),
            ("next", Q_NEXT),
            ("bcFor", Q_BREADCRUMB_FOR),
            ("races", Q_RACES),
            ("classes", Q_CLASSES),
        ] {
            if let Some(n) = r.get(f).and_then(Value::as_i64).filter(|n| *n != 0) {
                o.insert(k.into(), n.into());
            }
        }
        if let Some(t) = r.get(Q_OBJECTIVES_TEXT).and_then(Value::as_array) {
            let text: Vec<&str> = t.iter().filter_map(Value::as_str).filter(|s| !s.trim().is_empty()).collect();
            if !text.is_empty() {
                o.insert("obj".into(), text.join(" ").into());
            }
        }
        for (k, f) in [("pre", Q_PRE_SINGLE), ("preAll", Q_PRE_GROUP), ("excl", Q_EXCLUSIVE), ("bc", Q_BREADCRUMBS)] {
            if let Some(v) = ids(f) {
                o.insert(k.into(), v.into());
            }
        }
        let start = self.actors(r.get(Q_STARTED_BY));
        if !start.is_empty() {
            o.insert("start".into(), start.into());
        }
        let end = self.actors(r.get(Q_FINISHED_BY));
        if !end.is_empty() {
            o.insert("end".into(), end.into());
        }
        let goals = self.goals(r.get(Q_OBJECTIVES));
        if !goals.is_empty() {
            o.insert("goals".into(), goals.into());
        }
        if let Some(id) = r.get(Q_SOURCE_ITEM).and_then(Value::as_i64).filter(|n| *n > 0) {
            o.insert("srcItem".into(), self.item(id));
        }
        if let Some(v) = ids(Q_REQ_SOURCE_ITEMS) {
            o.insert("reqItems".into(), v.into_iter().filter(|n| *n > 0).map(|n| self.item(n)).collect::<Vec<_>>().into());
        }
        let rep: Vec<Value> = r
            .get(Q_REP_REWARD)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|e| {
                let (f, n) = (e.get(0)?.as_i64()?, e.get(1)?.as_f64()?);
                (n != 0.0).then(|| json!([f, n.round() as i64]))
            })
            .collect();
        if !rep.is_empty() {
            o.insert("rep".into(), rep.into());
        }
        Some(Value::Object(o))
    }

    /// The active quests plus every quest of their chains (prerequisites back, follow-ups forward, breadcrumbs), as
    /// `{"<id>": quest}`; ids QuestieDB lacks are left out.
    pub fn party_quests(&self, active: &[i64]) -> Value {
        let mut out: BTreeMap<i64, Value> = BTreeMap::new();
        let mut todo: Vec<(i64, usize)> = active.iter().map(|&q| (q, 0)).collect();
        let mut seen: BTreeSet<i64> = BTreeSet::new();
        while let Some((id, depth)) = todo.pop() {
            if !seen.insert(id) || out.len() >= MAX_QUESTS {
                continue;
            }
            let Some(q) = self.quest(id) else { continue };
            if depth < CHAIN_DEPTH {
                let mut more: Vec<i64> = Vec::new();
                for k in ["pre", "preAll", "bc"] {
                    more.extend(q[k].as_array().into_iter().flatten().filter_map(Value::as_i64));
                }
                more.extend(q["next"].as_i64());
                more.extend(q["bcFor"].as_i64());
                todo.extend(more.into_iter().filter(|m| !seen.contains(m)).map(|m| (m, depth + 1)));
            }
            out.insert(id, q);
        }
        Value::Object(out.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }
}

/// Alliance / Horde race bits (`races` bitmask, bit = race id - 1): Human 1, Dwarf 3, Night Elf 4, Gnome 7 /
/// Orc 2, Undead 5, Tauren 6, Troll 8.
const ALLIANCE_RACES: i64 = 1 | 1 << 2 | 1 << 3 | 1 << 6;
const HORDE_RACES: i64 = 1 << 1 | 1 << 4 | 1 << 5 | 1 << 7;

/// 1 = Alliance only, 2 = Horde only, 0 = both (or unknown).
fn side_of(races: i64) -> i64 {
    match (races & ALLIANCE_RACES != 0, races & HORDE_RACES != 0) {
        (true, false) => 1,
        (false, true) => 2,
        _ => 0,
    }
}

/// One quest's level facts for the chain walk.
struct Lv {
    ql: i64,
    rl: i64,
    side: i64,
    /// any one of these first
    pre: Vec<i64>,
    /// all of these first
    pre_all: Vec<i64>,
}

impl QuestieDb {
    fn lv(&self, id: i64) -> Option<(String, Lv)> {
        let r = self.row("Quest", id, &[Q_PRE_GROUP, Q_PRE_SINGLE])?;
        let ids = |k: &str| -> Vec<i64> { r.get(k).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_i64).collect() };
        let n = |k: &str| r.get(k).and_then(Value::as_i64).unwrap_or(0);
        let name = r.get(Q_NAME)?.as_str()?.to_string();
        let rl = n(Q_REQ_LEVEL).max(0);
        // scaling quests have ql -1: fall back to the required level
        let ql = if n(Q_LEVEL) > 0 { n(Q_LEVEL) } else { rl };
        Some((name, Lv { ql, rl, side: side_of(n(Q_RACES)), pre: ids(Q_PRE_SINGLE), pre_all: ids(Q_PRE_GROUP) }))
    }

    /// Every quest by name: `{"<name>": [[id, ql, rl, chainQl, steps, side], …]}` where `chainQl` is the highest quest
    /// level on the way to it (the quest itself and its prerequisites: the easiest of "any one of", every "all of"),
    /// `steps` the quests on that way (1 = no prerequisites) and `side` 0 both / 1 Alliance / 2 Horde.
    pub fn quest_levels(&self) -> &Value {
        self.levels.get_or_init(|| self.build_levels())
    }

    fn build_levels(&self) -> Value {
        let mut ids: Vec<i64> =
            self.meta.keys().filter_map(|k| k.strip_prefix("Quest-")?.strip_suffix("-S")?.parse::<i64>().ok()).collect();
        ids.sort_unstable();
        let lvs: HashMap<i64, (String, Lv)> = ids.iter().filter_map(|&id| Some((id, self.lv(id)?))).collect();
        let mut memo: HashMap<i64, (i64, i64)> = HashMap::new();
        let mut out: BTreeMap<String, Vec<Value>> = BTreeMap::new();
        for &id in &ids {
            let Some((name, l)) = lvs.get(&id) else { continue };
            let (cq, steps) = chain(id, &lvs, &mut memo, &mut BTreeSet::new(), 0);
            out.entry(name.clone()).or_default().push(json!([id, l.ql, l.rl, cq, steps, l.side]));
        }
        json!(out)
    }
}

/// (highest quest level, quests) on the way to `id`; a cycle or the depth limit stops the walk there.
fn chain(
    id: i64,
    lvs: &HashMap<i64, (String, Lv)>,
    memo: &mut HashMap<i64, (i64, i64)>,
    path: &mut BTreeSet<i64>,
    depth: usize,
) -> (i64, i64) {
    if let Some(&v) = memo.get(&id) {
        return v;
    }
    let Some((_, l)) = lvs.get(&id) else { return (0, 0) };
    if depth >= CHAIN_DEPTH || !path.insert(id) {
        return (l.ql, 1);
    }
    let (mut cq, mut steps) = (l.ql, 0);
    // all of: the hardest and every quest of them
    for &p in &l.pre_all {
        let (q, s) = chain(p, lvs, memo, path, depth + 1);
        cq = cq.max(q);
        steps += s;
    }
    // any one of: the easiest known option
    let best = l.pre.iter().filter(|p| lvs.contains_key(p)).map(|&p| chain(p, lvs, memo, path, depth + 1)).min_by_key(|&(q, s)| (q, s));
    if let Some((q, s)) = best {
        cq = cq.max(q);
        steps += s;
    }
    path.remove(&id);
    let v = (cq, steps + 1);
    memo.insert(id, v);
    v
}

fn round2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

/// Minimal CBOR → JSON (what QuestieDB stores: ints, floats, strings, arrays, int-keyed maps, null/bools).
/// Byte strings become (lossy) UTF-8 text; map keys become strings.
pub fn cbor(b: &[u8]) -> Option<Value> {
    fn item(b: &[u8], i: &mut usize, depth: u8) -> Option<Value> {
        if depth > 64 {
            return None;
        }
        let ib = *b.get(*i)?;
        *i += 1;
        let (mt, ai) = (ib >> 5, ib & 31);
        let mut take = |n: usize| -> Option<&[u8]> {
            let s = b.get(*i..*i + n)?;
            *i += n;
            Some(s)
        };
        if mt == 7 {
            return match ai {
                20 => Some(Value::Bool(false)),
                21 => Some(Value::Bool(true)),
                22 | 23 => Some(Value::Null),
                25 => Some(json!(half(u16::from_be_bytes(take(2)?.try_into().ok()?)))),
                26 => Some(json!(f32::from_be_bytes(take(4)?.try_into().ok()?) as f64)),
                27 => Some(json!(f64::from_be_bytes(take(8)?.try_into().ok()?))),
                _ => None,
            };
        }
        let v: u64 = match ai {
            0..=23 => ai as u64,
            24 => take(1)?[0] as u64,
            25 => u16::from_be_bytes(take(2)?.try_into().ok()?) as u64,
            26 => u32::from_be_bytes(take(4)?.try_into().ok()?) as u64,
            27 => u64::from_be_bytes(take(8)?.try_into().ok()?),
            _ => return None,
        };
        match mt {
            0 => Some(json!(v)),
            1 => Some(json!(-1 - v as i64)),
            2 | 3 => {
                let s = take(usize::try_from(v).ok()?)?;
                Some(Value::String(String::from_utf8_lossy(s).into_owned()))
            }
            4 => {
                let mut a = Vec::new();
                for _ in 0..v {
                    a.push(item(b, i, depth + 1)?);
                }
                Some(Value::Array(a))
            }
            5 => {
                let mut m = Map::new();
                for _ in 0..v {
                    let k = item(b, i, depth + 1)?;
                    let key = match k {
                        Value::String(s) => s,
                        other => other.to_string(),
                    };
                    m.insert(key, item(b, i, depth + 1)?);
                }
                Some(Value::Object(m))
            }
            6 => item(b, i, depth + 1),
            _ => None,
        }
    }
    let mut i = 0;
    item(b, &mut i, 0)
}

/// IEEE 754 half → f64.
fn half(h: u16) -> f64 {
    let exp = (h >> 10) & 0x1f;
    let mant = (h & 0x3ff) as f64;
    let v = match exp {
        0 => mant * 2f64.powi(-24),
        31 => {
            if mant == 0.0 {
                f64::INFINITY
            } else {
                f64::NAN
            }
        }
        e => (1.0 + mant / 1024.0) * 2f64.powi(e as i32 - 15),
    };
    if h & 0x8000 != 0 { -v } else { v }
}

/// The bytes of the first ZIP entry whose name ends with `suffix` (stored or deflated).
pub fn unzip_entry(zip: &[u8], suffix: &str) -> Result<Vec<u8>, QuestieError> {
    let bad = |m: &str| QuestieError::Format(m.to_string());
    let u16_at = |p: usize| zip.get(p..p + 2).map(|s| u16::from_le_bytes([s[0], s[1]]) as usize);
    let u32_at = |p: usize| zip.get(p..p + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]) as usize);
    // end of central directory: last "PK\x05\x06"
    let eocd =
        (0..zip.len().saturating_sub(21)).rev().find(|&p| zip[p..].starts_with(b"PK\x05\x06")).ok_or_else(|| bad("no zip directory"))?;
    let count = u16_at(eocd + 10).ok_or_else(|| bad("zip directory"))?;
    let mut p = u32_at(eocd + 16).ok_or_else(|| bad("zip directory"))?;
    for _ in 0..count {
        if !zip.get(p..).is_some_and(|s| s.starts_with(b"PK\x01\x02")) {
            return Err(bad("zip entry"));
        }
        let method = u16_at(p + 10).ok_or_else(|| bad("zip entry"))?;
        let csize = u32_at(p + 20).ok_or_else(|| bad("zip entry"))?;
        let (nlen, xlen, clen) = (u16_at(p + 28), u16_at(p + 30), u16_at(p + 32));
        let (Some(nlen), Some(xlen), Some(clen)) = (nlen, xlen, clen) else { return Err(bad("zip entry")) };
        let local = u32_at(p + 42).ok_or_else(|| bad("zip entry"))?;
        let name = String::from_utf8_lossy(zip.get(p + 46..p + 46 + nlen).ok_or_else(|| bad("zip entry"))?);
        if name.ends_with(suffix) {
            let (ln, lx) = (u16_at(local + 26), u16_at(local + 28));
            let (Some(ln), Some(lx)) = (ln, lx) else { return Err(bad("zip local header")) };
            let start = local + 30 + ln + lx;
            let data = zip.get(start..start + csize).ok_or_else(|| bad("zip data"))?;
            return match method {
                0 => Ok(data.to_vec()),
                8 => {
                    let mut out = Vec::new();
                    flate2::read::DeflateDecoder::new(data).read_to_end(&mut out).map_err(|e| QuestieError::Format(e.to_string()))?;
                    Ok(out)
                }
                m => Err(QuestieError::Format(format!("zip method {m}"))),
            };
        }
        p += 46 + nlen + xlen + clen;
    }
    Err(bad("no QuestieDB_Forever.toc in the release"))
}

/// The QuestieDB Forever database: from the cache when fresh, else the latest GitHub release (falling back to a stale
/// cached copy when GitHub fails). `None` when neither is available.
pub async fn load(cache: &Cache, http: &Http) -> Option<QuestieDb> {
    if let Some(hit) = cache.get(CACHE_KEY, TTL_QUESTIE) {
        return Some(QuestieDb::parse(&String::from_utf8_lossy(&hit.body)));
    }
    match download(http).await {
        Ok(trimmed) => {
            let _ = cache.put(CACHE_KEY, trimmed.as_bytes(), 200);
            Some(QuestieDb::parse(&trimmed))
        }
        Err(e) => {
            tracing::warn!("{e}");
            let hit = cache.get(CACHE_KEY, f64::INFINITY)?;
            Some(QuestieDb::parse(&String::from_utf8_lossy(&hit.body)))
        }
    }
}

async fn download(http: &Http) -> Result<String, QuestieError> {
    let r = http.get(RELEASES, &[("Accept", "application/vnd.github+json".into())]).await?;
    if r.status != 200 {
        return Err(QuestieError::Format(format!("HTTP {} for the release list", r.status)));
    }
    let rel: Value = serde_json::from_slice(&r.body).map_err(|e| QuestieError::Format(e.to_string()))?;
    let url = rel["assets"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|a| a["name"].as_str().is_some_and(|n| n.ends_with("-Forever.zip")))
        .and_then(|a| a["browser_download_url"].as_str())
        .ok_or_else(|| QuestieError::Format("no Forever asset in the latest release".into()))?;
    let z = http.get(url, &[]).await?;
    if z.status != 200 {
        return Err(QuestieError::Format(format!("HTTP {} for the release asset", z.status)));
    }
    let toc = unzip_entry(&z.body, "QuestieDB_Forever.toc")?;
    let mut trimmed = QuestieDb::trim(&String::from_utf8_lossy(&toc));
    // zone names (optional: the quest data works without them)
    if let Ok(lua) = unzip_entry(&z.body, "Zones/areaIdToUiMapId.lua") {
        for (id, name) in QuestieDb::zone_names(&String::from_utf8_lossy(&lua)) {
            trimmed.push_str(&format!("## Z-{id}: {name}\n"));
        }
    }
    tracing::info!("QuestieDB {} loaded ({} kB kept)", rel["tag_name"].as_str().unwrap_or("?"), trimmed.len() / 1024);
    Ok(trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn b64(v: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(v)
    }

    #[test]
    fn decodes_cbor() {
        // {1: "Saltwater Savages", 4: 36, 5: 41}
        let row = [
            0xa3, 0x01, 0x71, b'S', b'a', b'l', b't', b'w', b'a', b't', b'e', b'r', b' ', b'S', b'a', b'v', b'a', b'g', b'e', b's', 0x04,
            0x18, 36, 0x05, 0x18, 41,
        ];
        assert_eq!(cbor(&row), Some(json!({"1": "Saltwater Savages", "4": 36, "5": 41})));
        // [[79.45 as f32]], half 1.5, -5, null
        let mut f = vec![0x84, 0x81, 0xfa];
        f.extend(79.45f32.to_be_bytes());
        f.extend([0xf9, 0x3e, 0x00, 0x24, 0xf6]);
        let v = cbor(&f).unwrap();
        assert!((v[0][0].as_f64().unwrap() - 79.45).abs() < 1e-4);
        assert_eq!(v[1], json!(1.5));
        assert_eq!(v[2], json!(-5));
        assert_eq!(v[3], Value::Null);
        assert_eq!(cbor(&[0x82, 0x01]), None);
    }

    /// A tiny TOC in the release's format: quest 2 needs quest 1, quest 1 leads to 2, NPC 7 gives both.
    fn toc() -> String {
        let cb = |v: &Value| -> Vec<u8> {
            // encode the small subset used here
            fn enc(v: &Value, out: &mut Vec<u8>) {
                let head = |out: &mut Vec<u8>, mt: u8, n: u64| {
                    if n < 24 {
                        out.push(mt << 5 | n as u8);
                    } else {
                        out.push(mt << 5 | 26);
                        out.extend((n as u32).to_be_bytes());
                    }
                };
                match v {
                    Value::Number(n) if n.is_u64() => head(out, 0, n.as_u64().unwrap()),
                    Value::Number(n) => {
                        out.push(0xfb);
                        out.extend(n.as_f64().unwrap().to_be_bytes());
                    }
                    Value::String(s) => {
                        head(out, 3, s.len() as u64);
                        out.extend(s.as_bytes());
                    }
                    Value::Array(a) => {
                        head(out, 4, a.len() as u64);
                        a.iter().for_each(|x| enc(x, out));
                    }
                    Value::Object(m) => {
                        head(out, 5, m.len() as u64);
                        for (k, x) in m {
                            head(out, 0, k.parse().unwrap());
                            enc(x, out);
                        }
                    }
                    _ => out.push(0xf6),
                }
            }
            let mut out = Vec::new();
            enc(v, &mut out);
            out
        };
        let line = |k: &str, v: Value| format!("## X-{k}: {}\n", b64(&cb(&v)));
        let s1 = b64(&cb(&json!({"1": "First", "4": 10, "5": 12, "17": 40, "22": 2})));
        let (a, b) = s1.split_at(6);
        let mut t = String::from("## Interface: 16001\n## Version: 1.1.16\n");
        // quest 1's scalar row split into two parts
        t += &format!("## X-Quest-1-S: ~2~\n## X-Quest-1-S-1: {a}\n## X-Quest-1-S-2: {b}\n");
        t += &line("Quest-1-2", json!([[7]]));
        // objectives as a map {1: creatures, 3: items}; reputation reward
        t += &line("Quest-1-10", json!({"1": [[7, "Gryan slain", 0]], "3": [[5, null, 0]]}));
        t += &line("Quest-1-26", json!([[72, 250.0], [76, 0]]));
        t += &line("Quest-2-S", json!({"1": "Second", "4": 11, "5": 13, "11": 5, "17": 40}));
        // objectives as an array (objects in slot 2), required source items
        t += &line("Quest-2-10", json!([null, [[9, null, 0]]]));
        t += &line("Quest-2-21", json!([5]));
        t += &line("Quest-2-2", json!([[7], [9]]));
        t += &line("Quest-2-13", json!([1]));
        t += &line("Npc-7-S", json!({"1": "Gryan", "9": 40}));
        t += &line("Npc-7-7", json!({"40": [[56.33, 47.52], [10.0, 10.0]], "12": [[1.0, 2.0]]}));
        t += &line("Object-9-S", json!({"1": "WANTED!"}));
        t += &line("Item-5-S", json!({"1": "Scarab Shell"}));
        t += &line("Item-5-3", json!([1, 2]));
        t
    }

    #[test]
    fn quests_and_chains() {
        let db = QuestieDb::parse(&toc());
        assert_eq!(db.version, "1.1.16");
        let q1 = db.quest(1).unwrap();
        assert_eq!(q1["n"], "First");
        assert_eq!((q1["rl"].as_i64(), q1["ql"].as_i64(), q1["z"].as_i64(), q1["next"].as_i64()), (Some(10), Some(12), Some(40), Some(2)));
        assert_eq!(
            q1["start"],
            json!([{"k": "npc", "id": 7, "name": "Gryan", "at": [[40, 56.33, 47.52], [40, 10.0, 10.0], [12, 1.0, 2.0]]}])
        );
        assert_eq!(q1["goals"], json!([{"k": "kill", "id": 7, "name": "Gryan slain"}, {"k": "item", "id": 5, "name": "Scarab Shell"}]));
        assert_eq!(q1["rep"], json!([[72, 250]]));
        let q2 = db.quest(2).unwrap();
        assert_eq!(q2["goals"], json!([{"k": "obj", "id": 9, "name": "WANTED!"}]));
        assert_eq!(q2["srcItem"], json!({"id": 5, "name": "Scarab Shell"}));
        assert_eq!(q2["reqItems"], json!([{"id": 5, "name": "Scarab Shell"}]));
        assert_eq!(q2["pre"], json!([1]));
        assert_eq!(q2["start"][1], json!({"k": "obj", "id": 9, "name": "WANTED!", "at": []}));
        // from the active quest 2 the chain reaches quest 1; unknown ids are dropped
        let p = db.party_quests(&[2, 99]);
        assert_eq!(p.as_object().unwrap().keys().collect::<Vec<_>>(), vec!["1", "2"]);
        // the cache copy keeps what is read and drops the rest (item tables)
        let trimmed = QuestieDb::trim(&toc());
        assert!(trimmed.contains("X-Quest-1-S-2") && trimmed.contains("X-Item-5-S") && !trimmed.contains("X-Item-5-3"));
        assert_eq!(QuestieDb::parse(&trimmed).quest(2), db.quest(2));
    }

    #[test]
    fn quest_levels_follow_chains() {
        let db = QuestieDb::parse(&toc());
        // quest 2 (ql 13) needs quest 1 (ql 12): chain level 13, two steps
        let v = db.quest_levels();
        assert_eq!(v["First"], json!([[1, 12, 10, 12, 1, 0]]));
        assert_eq!(v["Second"], json!([[2, 13, 11, 13, 2, 0]]));
        assert_eq!((side_of(77), side_of(178), side_of(255), side_of(0)), (1, 2, 0, 0));
        // any-one-of takes the easiest, all-of the hardest; a cycle stops
        let lv = |ql: i64, pre: Vec<i64>, pre_all: Vec<i64>| (String::new(), Lv { ql, rl: 0, side: 0, pre, pre_all });
        let lvs: HashMap<i64, (String, Lv)> = [
            (10, lv(30, vec![], vec![])),
            (11, lv(20, vec![], vec![])),
            (12, lv(25, vec![10, 11], vec![])),
            (13, lv(22, vec![], vec![10, 11])),
            (14, lv(5, vec![15], vec![])),
            (15, lv(6, vec![14], vec![])),
        ]
        .into_iter()
        .collect();
        let mut memo = HashMap::new();
        assert_eq!(chain(12, &lvs, &mut memo, &mut BTreeSet::new(), 0), (25, 2));
        assert_eq!(chain(13, &lvs, &mut memo, &mut BTreeSet::new(), 0), (30, 3));
        assert_eq!(chain(14, &lvs, &mut memo, &mut BTreeSet::new(), 0).0, 6);
    }

    #[test]
    fn zone_names_from_comments() {
        let lua = "    [0] = 0, -- Existing fail-safe\n    [2257] = 0, -- Deeprun Tram: retain existing display suppression\n    [978] = 1446, -- Zul'Farrak -> Tanaris\n    [978] = 1, -- dup\n";
        assert_eq!(QuestieDb::zone_names(lua), vec![(2257, "Deeprun Tram".to_string()), (978, "Zul'Farrak".to_string())]);
        let db = QuestieDb::parse("## Z-978: Zul'Farrak\n");
        assert_eq!(db.zone_name(978), Some("Zul'Farrak"));
    }

    #[test]
    fn unzips_stored_and_deflated() {
        use std::io::Write;
        let body = b"## Version: 1\n".repeat(20);
        let mut enc = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        enc.write_all(&body).unwrap();
        let deflated = enc.finish().unwrap();
        let mut zip = Vec::new();
        let mut central = Vec::new();
        for (name, method, data) in [("QuestieDB/README.md", 0u16, b"hi".to_vec()), ("QuestieDB/QuestieDB_Forever.toc", 8, deflated)] {
            let off = zip.len() as u32;
            zip.extend(b"PK\x03\x04");
            zip.extend([0u8; 4]);
            zip.extend(method.to_le_bytes());
            zip.extend([0u8; 8]);
            zip.extend((data.len() as u32).to_le_bytes());
            zip.extend([0u8; 4]);
            zip.extend((name.len() as u16).to_le_bytes());
            zip.extend(0u16.to_le_bytes());
            zip.extend(name.as_bytes());
            zip.extend(&data);
            central.extend(b"PK\x01\x02");
            central.extend([0u8; 6]);
            central.extend(method.to_le_bytes());
            central.extend([0u8; 8]);
            central.extend((data.len() as u32).to_le_bytes());
            central.extend([0u8; 4]);
            central.extend((name.len() as u16).to_le_bytes());
            central.extend([0u8; 12]);
            central.extend(off.to_le_bytes());
            central.extend(name.as_bytes());
        }
        let cd = zip.len() as u32;
        zip.extend(&central);
        zip.extend(b"PK\x05\x06");
        zip.extend([0u8; 6]);
        zip.extend(2u16.to_le_bytes());
        zip.extend((central.len() as u32).to_le_bytes());
        zip.extend(cd.to_le_bytes());
        zip.extend([0u8; 2]);
        assert_eq!(unzip_entry(&zip, "QuestieDB_Forever.toc").unwrap(), body);
        assert_eq!(unzip_entry(&zip, "README.md").unwrap(), b"hi");
        assert!(unzip_entry(&zip, "nope.toc").is_err());
    }
}
