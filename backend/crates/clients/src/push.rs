//! Web Push (RFC 8030 / 8291 / 8292): this server's VAPID key pair (`vapid.json` in the data directory, created on
//! first use, never published) and delivery of one encrypted message to one browser subscription.
use crate::http::{Http, HttpError};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use profcost_core::watch::{Message, Subscription};
use std::path::Path;
use std::time::Duration;
use web_push_native::jwt_simple::algorithms::{ECDSAP256PublicKeyLike as _, ES256KeyPair};
use web_push_native::{Auth, WebPushBuilder, p256};

/// How long a push service may hold a message for an offline browser (prices go stale).
pub const TTL: Duration = Duration::from_secs(4 * 3600);
pub const DEFAULT_CONTACT: &str = "mailto:profcost@localhost";

#[derive(Debug, thiserror::Error)]
pub enum PushError {
    #[error("vapid.json: {0}")]
    Key(String),
    #[error("subscription: {0}")]
    Subscription(String),
    #[error("encrypting: {0}")]
    Encrypt(String),
    #[error(transparent)]
    Http(#[from] HttpError),
}

/// A push request ready to send: (url, headers, encrypted body).
pub type PushRequest = (String, Vec<(String, String)>, Vec<u8>);

pub struct Vapid {
    kp: ES256KeyPair,
    /// uncompressed public key, base64url: the browser's `applicationServerKey`
    pub public_key: String,
    contact: String,
}

impl std::fmt::Debug for Vapid {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Vapid").field("public_key", &self.public_key).finish_non_exhaustive()
    }
}

impl Vapid {
    fn from_pair(kp: ES256KeyPair, contact: &str) -> Vapid {
        let public_key = B64.encode(kp.public_key().public_key().to_bytes_uncompressed());
        let contact = if contact.starts_with("mailto:") || contact.starts_with("https://") { contact } else { DEFAULT_CONTACT };
        Vapid { kp, public_key, contact: contact.to_string() }
    }

    /// Load the key pair from `path`, or create it (file readable by the owner only).
    pub fn load_or_create(path: &Path, contact: &str) -> Result<Vapid, PushError> {
        if let Ok(raw) = std::fs::read(path) {
            let v: serde_json::Value = serde_json::from_slice(&raw).map_err(|e| PushError::Key(e.to_string()))?;
            let pk = v["privateKey"].as_str().ok_or_else(|| PushError::Key("privateKey missing".into()))?;
            let bytes = B64.decode(pk.trim_end_matches('=')).map_err(|e| PushError::Key(e.to_string()))?;
            let kp = ES256KeyPair::from_bytes(&bytes).map_err(|e| PushError::Key(e.to_string()))?;
            return Ok(Vapid::from_pair(kp, contact));
        }
        let kp = ES256KeyPair::generate();
        let v = Vapid::from_pair(kp, contact);
        let body = serde_json::json!({"privateKey": B64.encode(v.kp.to_bytes()), "publicKey": v.public_key});
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| PushError::Key(e.to_string()))?;
        }
        std::fs::write(path, serde_json::to_vec_pretty(&body).expect("json")).map_err(|e| PushError::Key(e.to_string()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
        tracing::info!("web push: created a VAPID key pair in {}", path.display());
        Ok(v)
    }

    /// The encrypted, signed request for one message: (url, headers, body).
    pub fn request(&self, sub: &Subscription, payload: &[u8]) -> Result<PushRequest, PushError> {
        let bad = |e: String| PushError::Subscription(e);
        let ua_public =
            p256::PublicKey::from_sec1_bytes(&B64.decode(sub.keys.p256dh.trim_end_matches('=')).map_err(|e| bad(e.to_string()))?)
                .map_err(|e| bad(e.to_string()))?;
        let auth = B64.decode(sub.keys.auth.trim_end_matches('=')).map_err(|e| bad(e.to_string()))?;
        let auth: Auth = auth.as_slice().try_into().map_err(|_| bad("auth secret must be 16 bytes".into()))?;
        let endpoint: http::Uri = sub.endpoint.parse().map_err(|e: http::uri::InvalidUri| bad(e.to_string()))?;
        let req = WebPushBuilder::new(endpoint, ua_public, auth)
            .with_valid_duration(TTL)
            .with_vapid(&self.kp, &self.contact)
            .build(payload.to_vec())
            .map_err(|e| PushError::Encrypt(e.to_string()))?;
        let headers = req
            .headers()
            .iter()
            .filter(|(k, _)| k.as_str() != "content-length")
            .filter_map(|(k, v)| v.to_str().ok().map(|v| (k.as_str().to_string(), v.to_string())))
            .chain([("Urgency".to_string(), "high".to_string())])
            .collect();
        Ok((sub.endpoint.clone(), headers, req.into_body()))
    }
}

/// What the push service said.
#[derive(Debug, PartialEq, Eq)]
pub enum Delivery {
    Sent,
    /// 404 / 410: the browser unsubscribed - forget it
    Gone,
    Failed(u16),
}

pub async fn send(http: &Http, vapid: &Vapid, sub: &Subscription, msg: &Message) -> Result<Delivery, PushError> {
    let payload = serde_json::to_vec(msg).expect("json");
    let (url, headers, body) = vapid.request(sub, &payload)?;
    let resp = http.post_bytes(&url, &headers, body).await?;
    Ok(match resp.status {
        200..=299 => Delivery::Sent,
        404 | 410 => Delivery::Gone,
        s => {
            tracing::warn!(
                "web push: {} answered HTTP {s}: {}",
                host(&url),
                String::from_utf8_lossy(&resp.body).chars().take(200).collect::<String>()
            );
            Delivery::Failed(s)
        }
    })
}

/// Host of an endpoint, for logs (the full URL is a capability - keep it out of logs).
pub fn host(url: &str) -> &str {
    url.split("://").nth(1).and_then(|r| r.split('/').next()).unwrap_or("?")
}

#[cfg(test)]
mod tests {
    use super::*;
    use profcost_core::watch::PushKeys;

    #[test]
    fn keys_persist_and_requests_decrypt() {
        let dir = std::env::temp_dir().join(format!("profcost-vapid-{}", std::process::id()));
        let path = dir.join("vapid.json");
        let a = Vapid::load_or_create(&path, "mailto:me@example.com").expect("create");
        let b = Vapid::load_or_create(&path, "mailto:me@example.com").expect("load");
        assert_eq!(a.public_key, b.public_key);
        assert_eq!(B64.decode(&a.public_key).expect("b64").len(), 65);

        // a browser's key pair (fixed test scalar) + auth secret
        use p256::elliptic_curve::sec1::ToSec1Point as _;
        let ua_secret = p256::SecretKey::from_slice(&[0x11; 32]).expect("scalar");
        let ua_public = ua_secret.public_key();
        let auth: Auth = [7u8; 16];
        let sub = Subscription {
            endpoint: "https://push.example/send/abc".into(),
            keys: PushKeys { p256dh: B64.encode(ua_public.as_affine().to_sec1_point(false).as_bytes()), auth: B64.encode(auth) },
        };
        let (url, headers, body) = a.request(&sub, br#"{"title":"t"}"#).expect("request");
        assert_eq!(url, "https://push.example/send/abc");
        let h = |k: &str| headers.iter().find(|(n, _)| n.eq_ignore_ascii_case(k)).map(|x| x.1.clone());
        assert_eq!(h("content-encoding").as_deref(), Some("aes128gcm"));
        assert!(h("authorization").expect("vapid").starts_with("vapid t="));
        assert!(h("authorization").expect("vapid").contains(&format!("k={}", a.public_key)));
        assert_eq!(h("ttl").as_deref(), Some("14400"));
        let plain = web_push_native::decrypt(body, &ua_secret, &auth).expect("decrypt");
        assert_eq!(plain, br#"{"title":"t"}"#);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn host_only() {
        assert_eq!(host("https://fcm.googleapis.com/fcm/send/xyz"), "fcm.googleapis.com");
    }
}
