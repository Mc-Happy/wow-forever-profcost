//! Seed the Pages build's Actions cache with locally collected history, without private data.
//!
//! `export-seed` reads only the per-house state files (`tracker_state`, `market_state`, `bnet_state`). It removes
//! what is personal: items only your watchlist added, the items your browser tabs asked the tracker for, and the last
//! raw auction snapshot. It refuses to write if a secret, a character name or a home path is in the result, then
//! encrypts the bundle (AES-256-GCM, one-time random key written to a 0600 file, never printed).
//!
//! `import-seed` (in the seed workflow) decrypts with `STATE_SEED_KEY` and writes only file names matching a fixed
//! pattern, each of which must have the expected shape. Never `cache/`, `watch_state.json`, `vapid.json` or
//! `config.json`.
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::{Context, bail};
use regex::Regex;
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::LazyLock;

const MAGIC: &[u8] = b"profcost-seed-v1\n";
const BASES: [&str; 3] = ["tracker_state", "market_state", "bnet_state"];
/// The only file names an import may write (no paths, no other files).
static NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(tracker|market|bnet)_state(\.[a-z]{1,16})?\.json$").expect("re"));

/// Strip what is personal from one state file (see module docs). `watch` = config `watchItems` ids of that house.
pub fn sanitize(name: &str, mut v: Value, watch: &BTreeSet<i64>) -> anyhow::Result<Value> {
    let o = v.as_object_mut().with_context(|| format!("{name}: not an object"))?;
    if name.starts_with("market_state") {
        let ids =
            |k: &str| -> BTreeSet<i64> { o.get(k).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_i64).collect() };
        let keep: BTreeSet<i64> = ids("crafted").into_iter().chain(ids("materials")).chain(watch.iter().copied()).collect();
        if let Some(items) = o.get_mut("items").and_then(Value::as_object_mut) {
            items.retain(|k, _| k.parse::<i64>().is_ok_and(|i| keep.contains(&i)));
        }
    } else if name.starts_with("tracker_state") {
        o.insert("requested".into(), json!({}));
        let market: BTreeSet<String> =
            o.get("market").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_i64).map(|i| i.to_string()).collect();
        if let Some(items) = o.get_mut("items").and_then(Value::as_object_mut) {
            items.retain(|k, _| market.contains(k));
        }
    } else if name.starts_with("bnet_state") {
        o.insert("prev".into(), json!([]));
        o.insert("prevTs".into(), Value::Null);
    }
    Ok(v)
}

/// Top-level keys each kind of state file must have (import sanity check).
fn check_shape(name: &str, v: &Value) -> anyhow::Result<()> {
    let need: &[&str] = if name.starts_with("market_state") {
        &["items", "crafted", "materials"]
    } else if name.starts_with("tracker_state") {
        &["version", "items", "market"]
    } else {
        &["version", "days", "hours"]
    };
    let o = v.as_object().with_context(|| format!("{name}: not an object"))?;
    for k in need {
        if !o.contains_key(*k) {
            bail!("{name}: missing `{k}`");
        }
    }
    Ok(())
}

/// Fail if the plaintext contains a secret, a character name (any spelling, any case) or personal markers.
pub fn leak_gate(plain: &[u8], secrets: &[String], characters: &[String]) -> anyhow::Result<()> {
    let lower = plain.to_ascii_lowercase();
    let has = |hay: &[u8], n: &str| !n.is_empty() && hay.windows(n.len()).any(|w| w == n.as_bytes());
    if secrets.iter().filter(|s| s.len() >= 8).any(|s| has(plain, s)) {
        bail!("seed leak gate: a secret value is in the export");
    }
    if crate::build_static::character_needles(characters).iter().any(|n| has(&lower, n)) {
        bail!("seed leak gate: a character name is in the export");
    }
    for marker in ["@", "gmail", "/home/", "noreply"] {
        if has(&lower, marker) {
            bail!("seed leak gate: personal marker {marker:?} is in the export");
        }
    }
    Ok(())
}

pub fn seal(plain: &[u8], key: &[u8; 32], nonce: [u8; 12]) -> Vec<u8> {
    let c = Aes256Gcm::new_from_slice(key).expect("key");
    let mut out = MAGIC.to_vec();
    out.extend_from_slice(&nonce);
    out.extend(c.encrypt(&Nonce::from(nonce), Payload { msg: plain, aad: MAGIC }).expect("encrypt"));
    out
}

pub fn open(file: &[u8], key: &[u8; 32]) -> anyhow::Result<Vec<u8>> {
    let rest = file.strip_prefix(MAGIC).context("not a profcost seed file")?;
    if rest.len() < 12 + 16 {
        bail!("seed file truncated");
    }
    let (nonce, data) = rest.split_at(12);
    let nonce: [u8; 12] = nonce.try_into().expect("12");
    Aes256Gcm::new_from_slice(key)
        .expect("key")
        .decrypt(&Nonce::from(nonce), Payload { msg: data, aad: MAGIC })
        .map_err(|_| anyhow::anyhow!("seed: wrong key or corrupted file"))
}

fn parse_key(hex: &str) -> anyhow::Result<[u8; 32]> {
    let hex = hex.trim();
    if hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        bail!("STATE_SEED_KEY must be 64 hex characters");
    }
    let mut k = [0u8; 32];
    for (i, b) in k.iter_mut().enumerate() {
        *b = u8::from_str_radix(&hex[2 * i..2 * i + 2], 16)?;
    }
    Ok(k)
}

/// Build the sanitised bundle `{file name: value}` from the data dir (houses from the config).
pub fn bundle(cfg: &profcost_clients::Config) -> anyhow::Result<Value> {
    let primary = cfg.houses[0].key.clone();
    let store = profcost_core::watch::WatchStore::new(None, cfg.watch_items.clone());
    let mut out = Map::new();
    for (i, h) in cfg.houses.iter().enumerate() {
        let watch: BTreeSet<i64> = store.ids_for(&h.key, &primary).into_iter().collect();
        for base in BASES {
            let name = h.state_name(base, i == 0);
            let path = cfg.state_path(&name);
            let Ok(bytes) = std::fs::read(&path) else { continue };
            let v: Value = serde_json::from_slice(&bytes).with_context(|| name.clone())?;
            out.insert(name.clone(), sanitize(&name, v, &watch)?);
        }
    }
    if out.is_empty() {
        bail!("no state files found in the data dir");
    }
    Ok(Value::Object(out))
}

pub fn export(cfg: &profcost_clients::Config, out: &Path, key_file: &Path) -> anyhow::Result<()> {
    let b = bundle(cfg)?;
    for name in b.as_object().expect("object").keys() {
        if !NAME.is_match(name) {
            bail!("unexpected file in the export: {name}");
        }
    }
    let plain = serde_json::to_vec(&b)?;
    leak_gate(&plain, &cfg.secret_values(), &cfg.characters)?;
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).map_err(|e| anyhow::anyhow!("getrandom: {e}"))?;
    let hex: String = key.iter().map(|x| format!("{x:02x}")).collect();
    write_private(key_file, hex.as_bytes())?;
    std::fs::write(out, seal(&plain, &key, crate::unlisted::random_nonce()?))?;
    let names: Vec<&String> = b.as_object().expect("object").keys().collect();
    tracing::info!(
        "seed: {} files, {:.1} MB plaintext -> {} (key in {})",
        names.len(),
        plain.len() as f64 / 1e6,
        out.display(),
        key_file.display()
    );
    Ok(())
}

#[cfg(unix)]
fn write_private(p: &Path, data: &[u8]) -> anyhow::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(p)?;
    f.write_all(data)?;
    Ok(())
}

#[cfg(not(unix))]
fn write_private(p: &Path, data: &[u8]) -> anyhow::Result<()> {
    Ok(std::fs::write(p, data)?)
}

/// Decrypt a seed file and write its state files into `dir`. Returns the file names written.
pub fn import(file: &Path, key_hex: &str, dir: &Path) -> anyhow::Result<Vec<String>> {
    let plain = open(&std::fs::read(file)?, &parse_key(key_hex)?)?;
    let b: Value = serde_json::from_slice(&plain)?;
    let files = b.as_object().context("seed: not an object")?;
    for (name, v) in files {
        if !NAME.is_match(name) {
            bail!("seed: refusing file name {name:?}");
        }
        check_shape(name, v)?;
    }
    let mut written = Vec::new();
    for (name, v) in files {
        let tmp = dir.join(format!("{name}.tmp"));
        std::fs::write(&tmp, serde_json::to_vec(v)?)?;
        std::fs::rename(&tmp, dir.join(name))?;
        written.push(name.clone());
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_drops_personal_bits() {
        let m = sanitize(
            "market_state.json",
            json!({"items": {"1": {}, "2": {}, "99": {}, "77": {}}, "crafted": [1], "materials": [2]}),
            &BTreeSet::from([77]),
        )
        .unwrap();
        assert_eq!(m["items"].as_object().unwrap().keys().collect::<Vec<_>>(), vec!["1", "2", "77"]); // 99 = watchlist-only
        let t = sanitize(
            "tracker_state.json",
            json!({"version": 3, "requested": {"5": 1.0}, "market": [1], "items": {"1": {}, "5": {}}}),
            &BTreeSet::new(),
        )
        .unwrap();
        assert_eq!(t["requested"], json!({}));
        assert_eq!(t["items"].as_object().unwrap().keys().collect::<Vec<_>>(), vec!["1"]);
        let b = sanitize(
            "bnet_state.neutral.json",
            json!({"version": 1, "prev": [[1, 2]], "prevTs": 5.0, "days": {}, "hours": {}}),
            &BTreeSet::new(),
        )
        .unwrap();
        assert_eq!((b["prev"].clone(), b["prevTs"].clone()), (json!([]), Value::Null));
    }

    #[test]
    fn leak_gate_trips() {
        let secrets = vec!["s3cr3t-value-123".to_string()];
        let chars = vec!["mirelle-hartwood".to_string()];
        assert!(leak_gate(br#"{"a":1}"#, &secrets, &chars).is_ok());
        assert!(leak_gate(b"x s3cr3t-value-123 x", &secrets, &chars).is_err());
        assert!(leak_gate(b"by Mirelle Hartwood", &secrets, &chars).is_err());
        assert!(leak_gate(b"me@example.org", &secrets, &chars).is_err());
        assert!(leak_gate(b"/home/someone/x", &secrets, &chars).is_err());
    }

    #[test]
    fn roundtrip_and_refusals() {
        let dir = std::env::temp_dir().join(format!("seedtest-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let key = [9u8; 32];
        let hex: String = key.iter().map(|x| format!("{x:02x}")).collect();
        let good = json!({"market_state.json": {"items": {}, "crafted": [], "materials": []}});
        let f = dir.join("seed.bin");
        std::fs::write(&f, seal(&serde_json::to_vec(&good).unwrap(), &key, [1; 12])).unwrap();
        assert_eq!(import(&f, &hex, &dir).unwrap(), vec!["market_state.json"]);
        assert!(dir.join("market_state.json").is_file());
        // wrong key
        assert!(import(&f, &"ab".repeat(32), &dir).is_err());
        // a name outside the allow list (path traversal, other files)
        for bad in ["../x.json", "vapid.json", "watch_state.json", "cache/a.body"] {
            std::fs::write(&f, seal(&serde_json::to_vec(&json!({ bad: {} })).unwrap(), &key, [1; 12])).unwrap();
            assert!(import(&f, &hex, &dir).is_err(), "{bad}");
        }
        // wrong shape
        std::fs::write(&f, seal(&serde_json::to_vec(&json!({"bnet_state.json": {"x": 1}})).unwrap(), &key, [1; 12])).unwrap();
        assert!(import(&f, &hex, &dir).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
