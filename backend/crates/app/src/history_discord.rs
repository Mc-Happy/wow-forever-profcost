//! Post the run's party events (see `history.rs`) to a Discord webhook (`DISCORD_WEBHOOK_URL`, a CI secret).
//! The URL holds the webhook's token: it is never logged, and neither are request errors (they echo the URL).
use crate::app::App;
use crate::history::Event;
use profcost_clients::Http;
use serde_json::json;

/// Discord's message limit is 2000 characters; stay below it.
const MAX_LEN: usize = 1900;

fn slot_name(s: &str) -> String {
    let s = s.replace('_', " ").to_lowercase();
    let mut c = s.chars();
    c.next().map_or_else(String::new, |f| f.to_uppercase().collect::<String>() + c.as_str())
}

fn item_link((id, name): &(i64, String)) -> String {
    format!("[{name}](<https://www.wowhead.com/forever/item={id}>)")
}

/// One line per event.
pub fn line(e: &Event) -> String {
    match e {
        Event::Level { to, .. } => format!("reached level **{to}**"),
        Event::Gear { slot, from, to: Some(to) } => {
            let was = from.as_ref().map_or_else(String::new, |f| format!(" (was {})", f.1));
            format!("new {}: {}{was}", slot_name(slot), item_link(to))
        }
        Event::Gear { slot, from: Some(f), to: None } => format!("unequipped {} ({})", slot_name(slot), f.1),
        Event::Gear { slot, .. } => format!("changed {}", slot_name(slot)),
        Event::Enchant { slot, item, to } => format!("enchanted {} ({}): {to}", slot_name(slot), item.1),
        Event::Skill { prof, from, to } => format!("{prof} {from} → **{to}**"),
        Event::ProfNew { prof, skill } => format!("learned {prof} ({skill})"),
        Event::Spec { from, to } => format!("switched talents {from} → {to}"),
    }
}

/// The messages for a batch of (character name, events), each under Discord's length limit.
pub fn messages(batch: &[(String, Vec<Event>)]) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for (name, evs) in batch {
        let mut block = format!("**{name}**\n");
        for e in evs {
            block.push_str(&format!("• {}\n", line(e)));
        }
        if !cur.is_empty() && cur.len() + block.len() > MAX_LEN {
            out.push(std::mem::take(&mut cur));
        }
        // a single oversized block is cut (keeps whole characters)
        let block: String = if block.len() > MAX_LEN { block.chars().take(MAX_LEN).collect() } else { block };
        cur.push_str(&block);
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn valid_webhook(url: &str) -> bool {
    ["https://discord.com/api/webhooks/", "https://discordapp.com/api/webhooks/", "https://ptb.discord.com/api/webhooks/"]
        .iter()
        .any(|p| url.starts_with(p))
        || cfg!(test) && url.starts_with("http://127.0.0.1:")
}

/// Send the queued events (if any) and clear the queue. Never fails the caller.
pub async fn post_pending(app: &App, url: &str) {
    let batch = std::mem::take(&mut app.charlog.lock().expect("charlog").pending);
    post(&app.http, &batch, url).await;
}

/// Post a batch; returns how many messages Discord accepted.
pub async fn post(http: &Http, batch: &[(String, Vec<Event>)], url: &str) -> usize {
    if batch.is_empty() {
        return 0;
    }
    if !valid_webhook(url) {
        tracing::warn!("discord: DISCORD_WEBHOOK_URL is not a Discord webhook URL - not posting");
        return 0;
    }
    let n = batch.iter().map(|b| b.1.len()).sum::<usize>();
    let mut ok = 0;
    for (i, content) in messages(batch).into_iter().enumerate() {
        let body = serde_json::to_vec(&json!({"content": content, "allowed_mentions": {"parse": []}})).expect("json");
        let headers = [("Content-Type".to_string(), "application/json".to_string())];
        for attempt in 0..2 {
            match http.post_bytes(url, &headers, body.clone()).await {
                Ok(r) if (200..300).contains(&r.status) => {
                    ok += 1;
                    break;
                }
                Ok(r) if r.status == 429 && attempt == 0 => {
                    let wait = r.header("retry-after").and_then(|v| v.trim().parse::<f64>().ok()).unwrap_or(2.0).min(10.0);
                    tokio::time::sleep(std::time::Duration::from_secs_f64(wait)).await;
                }
                Ok(r) => {
                    tracing::warn!("discord: message {} got HTTP {}", i + 1, r.status);
                    break;
                }
                Err(_) => {
                    tracing::warn!("discord: message {} failed (request error)", i + 1);
                    break;
                }
            }
        }
    }
    tracing::info!("discord: {ok} message(s) with {n} party events posted");
    ok
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_and_split() {
        let ev = vec![
            Event::Level { from: 30, to: 31 },
            Event::Gear { slot: "MAIN_HAND".into(), from: Some((1, "Old Sword".into())), to: Some((2, "New Sword".into())) },
            Event::Skill { prof: "Alchemy".into(), from: 120, to: 126 },
        ];
        let m = messages(&[("Mirelle Hartwood".into(), ev.clone())]);
        assert_eq!(m.len(), 1);
        assert!(m[0].starts_with("**Mirelle Hartwood**\n• reached level **31**\n"));
        assert!(m[0].contains("new Main hand: [New Sword](<https://www.wowhead.com/forever/item=2>) (was Old Sword)"));
        let many: Vec<(String, Vec<Event>)> = (0..40).map(|i| (format!("Selene Brightoak {i}"), ev.clone())).collect();
        let m = messages(&many);
        assert!(m.len() > 1 && m.iter().all(|x| x.len() <= MAX_LEN));
    }

    /// A one-shot local HTTP server: answers 204 and hands back the request it got.
    async fn mock() -> (String, tokio::task::JoinHandle<String>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://127.0.0.1:{}/api/webhooks/1/t", l.local_addr().unwrap().port());
        let h = tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let n = s.read(&mut chunk).await.unwrap();
                buf.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&buf).to_string();
                if let Some(i) = text.find("\r\n\r\n") {
                    let len: usize = text
                        .lines()
                        .find_map(|l| l.to_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap()))
                        .unwrap_or(0);
                    if buf.len() >= i + 4 + len {
                        s.write_all(b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n").await.unwrap();
                        return text[i + 4..].to_string();
                    }
                }
                if n == 0 {
                    return text;
                }
            }
        });
        (url, h)
    }

    #[tokio::test]
    async fn posts_the_payload() {
        let (url, h) = mock().await;
        let batch = vec![("Garrick Rook".to_string(), vec![Event::Level { from: 9, to: 10 }])];
        assert_eq!(post(&Http::new(false), &batch, &url).await, 1);
        let body: serde_json::Value = serde_json::from_str(&h.await.unwrap()).unwrap();
        assert_eq!(body["content"], "**Garrick Rook**\n• reached level **10**\n");
        assert_eq!(body["allowed_mentions"]["parse"], json!([]));
    }

    #[test]
    fn only_discord_urls() {
        assert!(valid_webhook("https://discord.com/api/webhooks/1/abc"));
        assert!(!valid_webhook("https://example.com/api/webhooks/1/abc"));
    }
}
