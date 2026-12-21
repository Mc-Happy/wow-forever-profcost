//! Unlisted characters on the static site. A character's file is named and encrypted with values derived from its name,
//! so the published site holds no character name in readable form and cannot list its characters: a visitor who
//! types the exact name derives the same id and key in the browser (`frontend/src/api/unlisted.ts`, same scheme).
//!
//! Scheme v1:
//! - `master = PBKDF2-HMAC-SHA256(slug, SALT, ITERATIONS, 32 bytes)`. The work factor makes guessing names slow.
//! - `id = hex(HMAC-SHA256(master, "file-id"))[..32]`. The file is `bnet/c/{id}.json`.
//! - `key = HMAC-SHA256(master, "aes-key")`, used with AES-256-GCM, a random 96-bit nonce, and AAD = `id`.
//! - The file is `{"v":1,"nonce":b64,"data":b64(ciphertext||tag)}`.
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine as _;
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::Sha256;

pub const SALT: &[u8] = b"profcost/unlisted-character/v1";
pub const ITERATIONS: u32 = 600_000;

type HmacSha256 = Hmac<Sha256>;

fn hmac(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut m = HmacSha256::new_from_slice(key).expect("hmac key");
    m.update(msg);
    m.finalize().into_bytes().into()
}

/// PBKDF2-HMAC-SHA256 with a single 32-byte block (RFC 8018).
fn pbkdf2(password: &[u8], salt: &[u8], iterations: u32) -> [u8; 32] {
    let keyed = HmacSha256::new_from_slice(password).expect("hmac key");
    let mut m = keyed.clone();
    m.update(salt);
    m.update(&1u32.to_be_bytes());
    let mut u: [u8; 32] = m.finalize().into_bytes().into();
    let mut t = u;
    for _ in 1..iterations {
        let mut m = keyed.clone();
        m.update(&u);
        u = m.finalize().into_bytes().into();
        t.iter_mut().zip(u).for_each(|(a, b)| *a ^= b);
    }
    t
}

/// File id and AES key for a character slug (`first-surname`, lower case).
pub fn derive(slug: &str) -> (String, [u8; 32]) {
    let master = pbkdf2(slug.as_bytes(), SALT, ITERATIONS);
    (hex32(&hmac(&master, b"file-id")), hmac(&master, b"aes-key"))
}

fn hex32(b: &[u8; 32]) -> String {
    b[..16].iter().map(|x| format!("{x:02x}")).collect()
}

/// Encrypt a character bundle for `bnet/c/{id}.json` (`nonce` is random in production; fixed only in tests).
pub fn seal(id: &str, key: &[u8; 32], body: &[u8], nonce: [u8; 12]) -> Value {
    let c = Aes256Gcm::new_from_slice(key).expect("aes key");
    let data = c.encrypt(&Nonce::from(nonce), Payload { msg: body, aad: id.as_bytes() }).expect("aes-gcm encrypt");
    let b64 = base64::engine::general_purpose::STANDARD;
    json!({"v": 1, "nonce": b64.encode(nonce), "data": b64.encode(data)})
}

pub fn random_nonce() -> anyhow::Result<[u8; 12]> {
    let mut n = [0u8; 12];
    getrandom::fill(&mut n).map_err(|e| anyhow::anyhow!("getrandom: {e}"))?;
    Ok(n)
}

/// Decrypt a sealed file (`aad` = the id it was sealed under).
pub fn open(id: &str, key: &[u8; 32], file: &Value) -> Option<Vec<u8>> {
    let b64 = base64::engine::general_purpose::STANDARD;
    let nonce: [u8; 12] = b64.decode(file["nonce"].as_str()?).ok()?.try_into().ok()?;
    let data = b64.decode(file["data"].as_str()?).ok()?;
    Aes256Gcm::new_from_slice(key).ok()?.decrypt(&Nonce::from(nonce), Payload { msg: &data, aad: id.as_bytes() }).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pbkdf2_matches_rfc7914_vector() {
        // RFC 7914 §11: PBKDF2-HMAC-SHA256("passwd", "salt", 1, 64) - first 32 bytes
        let out = pbkdf2(b"passwd", b"salt", 1);
        assert_eq!(hex32(&out), "55ac046e56e3089fec1691c22544b605");
    }

    /// Shared test vector with `frontend/src/api/unlisted.test.ts` (fictional name).
    #[test]
    fn vector_shared_with_the_browser() {
        let (id, key) = derive("mirelle-hartwood");
        let sealed = seal(&id, &key, br#"{"slug":"mirelle-hartwood"}"#, [7u8; 12]);
        assert_eq!(id, VECTOR_ID);
        assert_eq!(sealed["data"], VECTOR_DATA);
        assert_eq!(open(&id, &key, &sealed).unwrap(), br#"{"slug":"mirelle-hartwood"}"#);
        // another name derives another id and cannot open it
        let (id2, key2) = derive("selene-brightoak");
        assert_ne!(id2, id);
        assert!(open(&id, &key2, &sealed).is_none());
    }

    const VECTOR_ID: &str = "1b970ccc04a67edd76823a9caee52dd8";
    const VECTOR_DATA: &str = "5ue1ntCl7BDltLa+oKUneij3uUNgmFp0EmEQQWqGDcWOEwGdsE20xGqPKQ==";
}
