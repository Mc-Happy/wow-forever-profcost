//! `profcost`: the WoW Forever profession-cost backend (replaces proxy.py and build_static.py).
//!
//!     profcost serve                       # http://localhost:8000 - page, proxy routes, background collectors
//!     profcost build-static --out site     # one collection round + static snapshot for GitHub Pages
//!
//! Offline/replay mode (`--offline --frozen-now <ts>`): no network, cache entries never expire, frozen clock.
mod app;
mod build_static;
mod collectors;
mod history;
mod history_discord;
mod routes;
mod seed;
mod unlisted;
mod watch;

use anyhow::Context;
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderName, HeaderValue, StatusCode};
use axum::response::Response;
use clap::{Parser, Subcommand};
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Parser)]
#[command(version, about = "WoW Forever profession cost estimator - backend")]
struct Cli {
    /// State files, cache/ and config.json [env: PROFCOST_DATA_DIR] (default: --root)
    #[arg(long, global = true)]
    data_dir: Option<PathBuf>,
    /// Directory containing index.html
    #[arg(long, global = true, env = "PROFCOST_ROOT", default_value = ".")]
    root: PathBuf,
    /// Built frontend served at / and published by build-static (default: <root>/frontend/dist; missing = legacy page)
    #[arg(long, global = true, env = "PROFCOST_WEB")]
    web: Option<PathBuf>,
    /// No network; cache entries never expire (replay / golden tests)
    #[arg(long, global = true)]
    offline: bool,
    /// Freeze the clock at this Unix time (replay / golden tests) [env: PROFCOST_FROZEN_NOW]
    #[arg(long, global = true)]
    frozen_now: Option<f64>,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Serve the page and the data routes, and run the background collectors
    Serve {
        #[arg(long)]
        host: Option<String>,
        #[arg(long)]
        port: Option<u16>,
        /// Don't start the background collectors
        #[arg(long)]
        no_collectors: bool,
    },
    /// Collect once and write the static GitHub Pages snapshot
    BuildStatic {
        #[arg(long, default_value = "site")]
        out: PathBuf,
        /// Only write the site from the current state and cache
        #[arg(long)]
        no_collect: bool,
        /// Seconds this run may spend on history backfill + Wowhead prefetch
        #[arg(long, env = "BUILD_FETCH_BUDGET_S", default_value_t = 1200.0)]
        budget: f64,
    },
    /// Export the local history (state files only, personal parts removed) as an encrypted seed for the Pages cache
    ExportSeed {
        #[arg(long, default_value = "seed.bin")]
        out: PathBuf,
        /// Where the one-time 64-hex key is written (mode 0600; never printed)
        #[arg(long, default_value = "seed.key")]
        key_file: PathBuf,
    },
    /// Decrypt a seed (key in STATE_SEED_KEY) into the data dir - used by .github/workflows/seed-state.yml
    ImportSeed {
        #[arg(long = "in")]
        input: PathBuf,
    },
    /// Dev: replay the URLs of a golden routes.jsonl and print the responses in the same format
    #[command(hide = true)]
    GoldenRoutes { input: PathBuf },
}

async fn handle(State(app): State<Arc<app::App>>, req: Request) -> Response {
    let path = req.uri().path().to_string();
    let query = req.uri().query().unwrap_or("").to_string();
    let r = if req.method() == axum::http::Method::POST && path.starts_with("/push/") {
        // watchlist Web Push: the only routes with a body
        let ctype = req.headers().get("content-type").and_then(|v| v.to_str().ok()).map(str::to_string);
        match axum::body::to_bytes(req.into_body(), watch::MAX_BODY).await {
            Ok(body) => watch::post(&app, &path, ctype.as_deref(), &body).await,
            Err(_) => routes::Reply::json(413, &serde_json::json!({"error": "request too large"})),
        }
    } else {
        routes::route(&app, &path, &query).await
    };
    to_response(r)
}

fn to_response(r: routes::Reply) -> Response {
    let mut resp = Response::new(Body::from(r.body));
    *resp.status_mut() = StatusCode::from_u16(r.status).unwrap_or(StatusCode::BAD_GATEWAY);
    let h = resp.headers_mut();
    h.insert("content-type", HeaderValue::from_static(r.ctype));
    for (k, v) in r.headers {
        if let Ok(v) = HeaderValue::from_str(&v) {
            h.insert(HeaderName::from_static(lower(k)), v);
        }
    }
    resp
}

fn lower(k: &'static str) -> &'static str {
    match k {
        "X-Cache" => "x-cache",
        "X-Fetched-At" => "x-fetched-at",
        "X-RateLimit-Remaining" => "x-ratelimit-remaining",
        "X-RateLimit-Cost" => "x-ratelimit-cost",
        "Retry-After" => "retry-after",
        _ => "cache-control",
    }
}

fn hex(b: &[u8]) -> serde_json::Value {
    serde_json::Value::String(b.iter().map(|x| format!("{x:02x}")).collect())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt().with_target(false).init();
    let cli = Cli::parse();
    if let Some(t) = cli.frozen_now {
        profcost_core::clock::freeze(t);
    }
    let root = cli.root.canonicalize().with_context(|| format!("--root {}", cli.root.display()))?;
    let data_dir = cli.data_dir.unwrap_or_else(|| profcost_clients::Config::data_dir(&root));
    if let Cmd::ImportSeed { input } = &cli.cmd {
        // no config needed (the seed workflow has no API keys)
        let key = std::env::var("STATE_SEED_KEY").context("STATE_SEED_KEY is not set")?;
        let names = seed::import(input, &key, &data_dir)?;
        tracing::info!("seed: wrote {} state files", names.len());
        return Ok(());
    }
    let cfg = profcost_clients::Config::load(&data_dir)?;
    let web = Some(cli.web.clone().unwrap_or_else(|| root.join("frontend").join("dist")));
    match cli.cmd {
        Cmd::Serve { host, port, no_collectors } => {
            let host = host.unwrap_or_else(|| cfg.host.clone());
            let port = port.unwrap_or(cfg.port);
            let app = Arc::new(app::App::new(cfg, root, web, cli.offline));
            if !no_collectors && !cli.offline {
                collectors::spawn_loops(app.clone());
            }
            let router = axum::Router::new()
                .fallback(handle)
                .with_state(app.clone())
                .layer(tower_http::compression::CompressionLayer::new().gzip(true))
                .layer(tower_http::trace::TraceLayer::new_for_http());
            let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await?;
            let houses: Vec<String> = app
                .houses
                .iter()
                .map(|h| format!("{} = {}/{} + Blizzard #{}", h.key(), app.cfg.region, h.cfg.realm, h.cfg.bnet_auction_house))
                .collect();
            tracing::info!("Serving on http://localhost:{port}  (AH: {})", houses.join(", "));
            axum::serve(listener, router)
                .with_graceful_shutdown(async {
                    let _ = tokio::signal::ctrl_c().await;
                })
                .await?;
            app.save_all();
        }
        Cmd::GoldenRoutes { input } => {
            use sha2::Digest;
            use std::io::Write;
            let app = app::App::new(cfg, root, web, cli.offline);
            let mut stdout = std::io::BufWriter::new(std::io::stdout().lock());
            for line in std::fs::read_to_string(input)?.lines() {
                let url = serde_json::from_str::<serde_json::Value>(line)?["url"].as_str().unwrap_or("").to_string();
                let (path, query) = url.split_once('?').unwrap_or((&url, ""));
                let r = routes::route(&app, path, query).await;
                let mut rec = serde_json::json!({"url": url, "status": r.status, "ctype": r.ctype, "xcache": r.x_cache()});
                if url == "/" {
                    rec["bodySha256"] = hex(&sha2::Sha256::digest(&r.body));
                } else {
                    match serde_json::from_slice::<serde_json::Value>(&r.body) {
                        Ok(v) => rec["json"] = v,
                        Err(_) => rec["text"] = String::from_utf8_lossy(&r.body).into(),
                    }
                }
                writeln!(stdout, "{rec}")?;
            }
        }
        Cmd::ExportSeed { out, key_file } => seed::export(&cfg, &out, &key_file)?,
        Cmd::ImportSeed { .. } => unreachable!("handled before the config is loaded"),
        Cmd::BuildStatic { out, no_collect, budget } => {
            let app = app::App::new(cfg, root, web, cli.offline);
            build_static::run(&app, &out, no_collect, budget).await?;
        }
    }
    Ok(())
}
