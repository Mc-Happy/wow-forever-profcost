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

/// One line per event; `None` for events too frequent for the channel (quests, shown on the site only).
pub fn line(e: &Event) -> Option<String> {
    Some(match e {
        Event::Level { to, milestone, .. } => match milestone.as_deref() {
            Some("mount") => format!("reached level **{to}** 🐎 mount time!"),
            Some("cap") => format!("reached level **{to}** 🏆 max level!"),
            _ => format!("reached level **{to}**"),
        },
        Event::Gear { slot, from, to: Some(to), epic } => {
            let was = from.as_ref().map_or_else(String::new, |f| format!(" (was {})", f.1));
            let first = if *epic { " 💜 first epic!" } else { "" };
            format!("new {}: {}{was}{first}", slot_name(slot), item_link(to))
        }
        Event::Gear { slot, from: Some(f), to: None, .. } => format!("unequipped {} ({})", slot_name(slot), f.1),
        Event::Gear { slot, .. } => format!("changed {}", slot_name(slot)),
        Event::Enchant { slot, item, to } => format!("enchanted {} ({}): {to}", slot_name(slot), item.1),
        Event::Skill { prof, from, to } => format!("{prof} {from} → **{to}**"),
        Event::ProfNew { prof, skill } => format!("learned {prof} ({skill})"),
        Event::Spec { from, to } => format!("switched talents {from} → {to}"),
        Event::ProfMax { prof, to, .. } => format!("trained {prof} up to {to}"),
        Event::ProfLost { prof } => format!("unlearned {prof}"),
        Event::Rep { faction, to, .. } => format!("{faction}: **{to}**"),
        Event::Quests { .. } => return None,
        Event::Mount { name } => format!("new mount: **{name}** 🐎"),
        Event::Achievement { name, .. } => format!("achievement: **{name}**"),
        Event::Return { days } => format!("is back after {days} days away 👋"),
        Event::Hk { to } => format!("{to} honorable kills ⚔"),
        Event::Boss { name, dungeon, first: true, .. } => format!("killed **{name}** ({dungeon}) ⚔ first kill!"),
        Event::Boss { name, dungeon, count, .. } => format!("killed {name} ({dungeon}) ×{count} total"),
        Event::Dungeons { n } => format!("ran {n} dungeon{}", if *n == 1 { "" } else { "s" }),
        Event::Raids { n } => format!("ran {n} raid{}", if *n == 1 { "" } else { "s" }),
        Event::DungeonDeaths { .. } => return None,
        Event::Pet { name, creature, .. } => format!("tamed **{name}** ({creature}) 🐾"),
        Event::Record { stat, to } => format!("passed **{}** {}", thousands(*to), record_label(stat)),
        Event::Guild { name, joined: true } => format!("joined <**{name}**>"),
        Event::Guild { name, .. } => format!("left <{name}>"),
    })
}

/// What a party-record statistic counts (see `RECORD_STEPS`).
fn record_label(stat: &str) -> &str {
    match stat {
        "kills" => "kills",
        "kb" => "killing blows",
        "deaths" => "deaths 💀",
        "flights" => "flights taken",
        "hearths" => "hearthstone uses",
        "fish" => "fish caught 🎣",
        "critters" => "critters killed",
        other => other,
    }
}

/// 12000 -> "12,000"
fn thousands(n: i64) -> String {
    let s = n.abs().to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    if n < 0 { format!("-{out}") } else { out }
}

/// The messages for a batch of (character name, events), each under Discord's length limit.
pub fn messages(batch: &[(String, Vec<Event>)]) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for (name, evs) in batch {
        let lines: Vec<String> = evs.iter().filter_map(line).collect();
        if lines.is_empty() {
            continue;
        }
        let mut block = format!("**{name}**\n");
        for l in lines {
            block.push_str(&format!("• {l}\n"));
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
            Event::Level { from: 30, to: 31, milestone: None },
            Event::Gear { slot: "MAIN_HAND".into(), from: Some((1, "Old Sword".into())), to: Some((2, "New Sword".into())), epic: false },
            Event::Skill { prof: "Alchemy".into(), from: 120, to: 126 },
        ];
        let m = messages(&[("Mirelle Hartwood".into(), ev.clone())]);
        assert_eq!(m.len(), 1);
        assert!(m[0].starts_with("**Mirelle Hartwood**\n• reached level **31**\n"));
        assert!(m[0].contains("new Main hand: [New Sword](<https://www.wowhead.com/forever/item=2>) (was Old Sword)"));
        // quests stay off the channel; a character with only quests gets no block
        let m = messages(&[
            ("Mirelle Hartwood".into(), vec![Event::Quests { n: 3, names: vec!["A".into()] }]),
            ("Selene Brightoak".into(), vec![Event::Level { from: 39, to: 40, milestone: Some("mount".into()) }]),
        ]);
        assert_eq!(m, vec!["**Selene Brightoak**\n• reached level **40** 🐎 mount time!\n".to_string()]);
        let boss = |first| Event::Boss { name: "Edwin VanCleef".into(), dungeon: "Deadmines".into(), count: 3, first };
        assert_eq!(line(&boss(true)).unwrap(), "killed **Edwin VanCleef** (Deadmines) ⚔ first kill!");
        assert_eq!(line(&boss(false)).unwrap(), "killed Edwin VanCleef (Deadmines) ×3 total");
        assert_eq!(line(&Event::DungeonDeaths { n: 2 }), None);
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
        let batch = vec![("Garrick Rook".to_string(), vec![Event::Level { from: 9, to: 10, milestone: None }])];
        assert_eq!(post(&Http::new(false), &batch, &url).await, 1);
        let body: serde_json::Value = serde_json::from_str(&h.await.unwrap()).unwrap();
        assert_eq!(body["content"], "**Garrick Rook**\n• reached level **10**\n");
        assert_eq!(body["allowed_mentions"]["parse"], json!([]));
    }

    #[test]
    fn pet_record_guild_lines() {
        assert_eq!(line(&Event::Record { stat: "kills".into(), to: 12000 }).unwrap(), "passed **12,000** kills");
        assert_eq!(
            line(&Event::Pet { name: "Yogi".into(), creature: "Ironfur Bear".into(), level: 45 }).unwrap(),
            "tamed **Yogi** (Ironfur Bear) 🐾"
        );
        assert_eq!(line(&Event::Guild { name: "G".into(), joined: false }).unwrap(), "left <G>");
        assert_eq!(thousands(999), "999");
        assert_eq!(thousands(1_000_000), "1,000,000");
    }

    #[test]
    fn only_discord_urls() {
        assert!(valid_webhook("https://discord.com/api/webhooks/1/abc"));
        assert!(!valid_webhook("https://example.com/api/webhooks/1/abc"));
    }
}
