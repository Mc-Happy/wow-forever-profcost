//! HTTP layer: one shared reqwest client, an offline/replay mode, and Undermine rate-limit tracking.
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde_json::{Value, json};
use std::sync::Mutex;
use std::time::Duration;

/// Wowhead's CloudFront blocks full browser UA strings from non-browser TLS clients; this short one works.
pub const UA: &str = "Mozilla/5.0";

#[derive(Debug, thiserror::Error)]
pub enum HttpError {
    #[error("offline: {0}")]
    Offline(String),
    #[error("{0}")]
    Request(#[from] reqwest::Error),
    #[error("invalid header: {0}")]
    Header(String),
}

#[derive(Debug, Clone)]
pub struct Response {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: Vec<u8>,
}

impl Response {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).and_then(|v| v.to_str().ok())
    }
}

/// Last rate-limit figures seen on an Undermine response (`/ah/status`).
#[derive(Debug, Default, Clone)]
pub struct RateInfo {
    pub remaining: Option<i64>,
    pub limit: Option<i64>,
    pub reset: Option<String>,
    pub updated_at: Option<String>,
    pub seen_at: f64,
}

impl RateInfo {
    pub fn to_json(&self) -> Value {
        json!({"remaining": self.remaining, "limit": self.limit, "reset": self.reset, "updatedAt": self.updated_at})
    }
}

#[derive(Debug)]
pub struct Http {
    client: reqwest::Client,
    offline: bool,
    rate: Mutex<RateInfo>,
}

impl Http {
    pub fn new(offline: bool) -> Self {
        let client = reqwest::Client::builder()
            .user_agent(UA)
            .timeout(Duration::from_secs(180))
            .connect_timeout(Duration::from_secs(30))
            .build()
            .expect("reqwest client");
        Http { client, offline, rate: Mutex::new(RateInfo::default()) }
    }

    pub fn offline(&self) -> bool {
        self.offline
    }

    /// GET (or POST with a form body). Non-2xx statuses are returned, not raised (like `proxy.fetch`).
    pub async fn request(&self, url: &str, headers: &[(&str, String)], form: Option<&str>, timeout_s: u64) -> Result<Response, HttpError> {
        if self.offline {
            return Err(HttpError::Offline(url.to_string()));
        }
        let mut hm = HeaderMap::new();
        for (k, v) in headers {
            let name = HeaderName::from_bytes(k.as_bytes()).map_err(|e| HttpError::Header(e.to_string()))?;
            let mut value = HeaderValue::from_str(v).map_err(|e| HttpError::Header(e.to_string()))?;
            if k.eq_ignore_ascii_case("authorization") {
                value.set_sensitive(true);
            }
            hm.insert(name, value);
        }
        let req = match form {
            Some(body) => self.client.post(url).body(body.to_string()),
            None => self.client.get(url),
        };
        let resp = req.headers(hm).timeout(Duration::from_secs(timeout_s)).send().await?;
        let status = resp.status().as_u16();
        let headers = resp.headers().clone();
        let body = resp.bytes().await?.to_vec();
        Ok(Response { status, headers, body })
    }

    pub async fn get(&self, url: &str, headers: &[(&str, String)]) -> Result<Response, HttpError> {
        self.request(url, headers, None, 30).await
    }

    /// POST raw bytes with the given headers (Web Push). Non-2xx statuses are returned, not raised.
    pub async fn post_bytes(&self, url: &str, headers: &[(String, String)], body: Vec<u8>) -> Result<Response, HttpError> {
        if self.offline {
            return Err(HttpError::Offline(url.to_string()));
        }
        let mut hm = HeaderMap::new();
        for (k, v) in headers {
            let name = HeaderName::from_bytes(k.as_bytes()).map_err(|e| HttpError::Header(e.to_string()))?;
            let mut value = HeaderValue::from_str(v).map_err(|e| HttpError::Header(e.to_string()))?;
            if k.eq_ignore_ascii_case("authorization") {
                value.set_sensitive(true);
            }
            hm.insert(name, value);
        }
        let resp = self.client.post(url).headers(hm).body(body).timeout(Duration::from_secs(30)).send().await?;
        let status = resp.status().as_u16();
        let headers = resp.headers().clone();
        let body = resp.bytes().await?.to_vec();
        Ok(Response { status, headers, body })
    }

    /// Record Undermine's `ratelimit-*` headers (`note_rate`).
    pub fn note_rate(&self, resp: &Response) {
        let Some(remaining) = resp.header("ratelimit-remaining").and_then(|v| v.trim().parse().ok()) else { return };
        let mut r = self.rate.lock().expect("rate lock");
        r.remaining = Some(remaining);
        r.limit = resp.header("ratelimit-limit").and_then(|v| v.trim().parse().ok()).filter(|l: &i64| *l != 0);
        r.reset = resp.header("ratelimit-reset").map(str::to_string);
        r.updated_at = Some(profcost_core::py::iso(profcost_core::clock::now()));
        r.seen_at = profcost_core::clock::now();
    }

    pub fn rate(&self) -> RateInfo {
        self.rate.lock().expect("rate lock").clone()
    }

    /// Last known remaining API points; `None` if unknown or older than 10 minutes.
    pub fn points_left(&self) -> Option<i64> {
        let r = self.rate.lock().expect("rate lock");
        if r.remaining.is_none() || profcost_core::clock::now() - r.seen_at > 600.0 {
            return None;
        }
        r.remaining
    }
}
