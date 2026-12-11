//! Wall clock with an optional frozen value (offline/replay mode, golden tests).
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

static FROZEN: OnceLock<Option<f64>> = OnceLock::new();

/// Freeze the clock for the rest of the process (first call wins). Also read from `PROFCOST_FROZEN_NOW`.
pub fn freeze(at: f64) {
    let _ = FROZEN.set(Some(at));
}

/// Seconds since the Unix epoch, like Python's `time.time()`.
pub fn now() -> f64 {
    let frozen = FROZEN.get_or_init(|| std::env::var("PROFCOST_FROZEN_NOW").ok().and_then(|v| v.parse().ok()));
    frozen.unwrap_or_else(|| SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0))
}

pub fn is_frozen() -> bool {
    now();
    matches!(FROZEN.get(), Some(Some(_)))
}
