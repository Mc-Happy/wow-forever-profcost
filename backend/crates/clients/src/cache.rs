//! Disk cache shared with the Python proxy: `cache/<sha1(key)>.body` + `.meta` (`{"status", "ts", "key"}`).
use serde_json::{Value, json};
use sha1::{Digest, Sha1};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct Cache {
    dir: PathBuf,
    /// Offline/replay mode: entries never expire.
    pub ignore_ttl: bool,
}

/// A cache hit: the body and its write time (epoch seconds).
#[derive(Debug, Clone)]
pub struct Hit {
    pub body: Vec<u8>,
    pub ts: f64,
}

impl Cache {
    pub fn new(dir: impl Into<PathBuf>, ignore_ttl: bool) -> Self {
        let dir = dir.into();
        let _ = std::fs::create_dir_all(&dir);
        Cache { dir, ignore_ttl }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn paths(&self, key: &str) -> (PathBuf, PathBuf) {
        let h = hex::encode(Sha1::digest(key.as_bytes()));
        (self.dir.join(format!("{h}.body")), self.dir.join(format!("{h}.meta")))
    }

    /// The entry if it is younger than `ttl` seconds.
    pub fn get(&self, key: &str, ttl: f64) -> Option<Hit> {
        let (body_p, meta_p) = self.paths(key);
        let meta: Value = serde_json::from_slice(&std::fs::read(meta_p).ok()?).ok()?;
        let ts = meta.get("ts")?.as_f64()?;
        if !self.ignore_ttl && profcost_core::clock::now() - ts > ttl {
            return None;
        }
        Some(Hit { body: std::fs::read(body_p).ok()?, ts })
    }

    pub fn put(&self, key: &str, body: &[u8], status: u16) -> std::io::Result<()> {
        let (body_p, meta_p) = self.paths(key);
        let mut tmp = body_p.clone().into_os_string();
        tmp.push(".tmp");
        std::fs::write(&tmp, body)?;
        std::fs::rename(&tmp, &body_p)?;
        let meta = json!({"status": status, "ts": profcost_core::clock::now(), "key": key});
        std::fs::write(meta_p, serde_json::to_vec(&meta).map_err(std::io::Error::other)?)
    }

    /// Forget an entry (both files); missing files are fine.
    pub fn remove(&self, key: &str) {
        let (body_p, meta_p) = self.paths(key);
        let _ = std::fs::remove_file(body_p);
        let _ = std::fs::remove_file(meta_p);
    }

    /// Delete files older than `max_age` seconds (keeps the Actions cache small). Returns how many were removed.
    pub fn prune(&self, max_age: f64) -> usize {
        let now = std::time::SystemTime::now();
        let Ok(entries) = std::fs::read_dir(&self.dir) else { return 0 };
        entries
            .flatten()
            .filter(|e| {
                e.metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|m| now.duration_since(m).ok())
                    .is_some_and(|age| age.as_secs_f64() > max_age)
            })
            .filter(|e| std::fs::remove_file(e.path()).is_ok())
            .count()
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn same_file_names_as_python() {
        // hashlib.sha1(b"item2:3358").hexdigest()
        let c = super::Cache::new(std::env::temp_dir().join("profcost-cache-test"), false);
        let (b, _) = c.paths("item2:3358");
        assert_eq!(b.file_name().unwrap().to_str().unwrap(), "000c8102d508646d9a587ab3f07be1de88067304.body");
    }
}
