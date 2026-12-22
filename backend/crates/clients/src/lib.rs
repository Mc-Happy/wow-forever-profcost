//! Upstream clients and shared infrastructure: configuration, the on-disk cache (shared with the Python proxy),
//! the HTTP layer (with an offline/replay mode), Undermine rate-limit tracking, Wowhead parsing and Battle.net.
pub mod bnet;
pub mod cache;
pub mod config;
pub mod http;
pub mod push;
pub mod questie;
pub mod wowhead;

pub use config::Config;
pub use http::{Http, HttpError, Response};
