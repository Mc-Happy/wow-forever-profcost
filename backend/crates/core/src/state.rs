//! Loading / saving collector state files (same files and JSON layout as the Python collectors).
use serde::{Serialize, de::DeserializeOwned};
use std::path::Path;

/// Read a state file; a missing or unreadable file yields `None` (Python: start empty on OSError/ValueError).
pub fn load<T: DeserializeOwned>(path: &Path) -> Option<T> {
    let raw = std::fs::read(path).ok()?;
    serde_json::from_slice(&raw).ok()
}

/// Write atomically: `<path>.tmp` then rename, like `os.replace` in the Python code.
pub fn save<T: Serialize>(path: &Path, value: &T) -> std::io::Result<()> {
    let data = serde_json::to_vec(value).map_err(std::io::Error::other)?;
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    std::fs::write(&tmp, data)?;
    std::fs::rename(&tmp, path)
}
