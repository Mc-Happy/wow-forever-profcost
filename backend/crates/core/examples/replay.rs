//! Differential-test driver (dev only): reads a scenario as JSON on stdin, runs it through a collector and prints
//! the results + saved state as JSON. tools/golden/diff_collectors.py runs the same scenario through the Python code.
use profcost_core::py::Num;
use profcost_core::{auction, listing, market};
use serde_json::{Value, json};
use std::io::Read;

fn num(v: &Value) -> Num {
    Num::from_value(v)
}

fn main() {
    let mut raw = String::new();
    std::io::stdin().read_to_string(&mut raw).expect("stdin");
    let sc: Value = serde_json::from_str(&raw).expect("scenario json");
    let dir = std::env::temp_dir().join(format!("replay-{}", std::process::id()));
    std::fs::create_dir_all(&dir).expect("tmp dir");
    let path = dir.join("state.json");
    let mut results = Vec::new();
    let out = match sc["kind"].as_str().unwrap_or("") {
        "auction" => {
            let mut t = auction::AuctionTracker::new(Some(path.clone()));
            for s in sc["steps"].as_array().unwrap() {
                let auctions: Vec<auction::Auction> = s["auctions"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|a| auction::Auction {
                        id: a[0].as_i64().unwrap(),
                        item: a[1].as_i64().unwrap(),
                        qty: a[2].as_i64().unwrap(),
                        price: a[3].as_i64().unwrap(),
                        time_left: a[4].as_i64().unwrap(),
                        bid_only: a[5].as_bool().unwrap(),
                    })
                    .collect();
                results.push(match t.observe(num(&s["ts"]), &auctions) {
                    auction::Observed::SameSnapshot => json!("same-snapshot"),
                    auction::Observed::Baseline => json!("baseline"),
                    auction::Observed::Diff(d) => d,
                });
            }
            t.save().unwrap();
            // reload: the state file must round-trip
            let t2 = auction::AuctionTracker::new(Some(path.clone()));
            let items: Vec<i64> = sc["query"].as_array().unwrap().iter().map(|v| v.as_i64().unwrap()).collect();
            json!({"results": results, "state": serde_json::from_slice::<Value>(&std::fs::read(&path).unwrap()).unwrap(),
                   "stats": items.iter().map(|i| t2.stats(*i)).collect::<Vec<_>>(), "books": items.iter().map(|i| t2.book(*i)).collect::<Vec<_>>(),
                   "status": t.status(), "observedHours": t2.observed_hours()})
        }
        "listing" => {
            let mut t = listing::ListingTracker::new(Some(path.clone()));
            for s in sc["steps"].as_array().unwrap() {
                let levels: Vec<(i64, i64)> =
                    s["levels"].as_array().unwrap().iter().map(|l| (l[0].as_i64().unwrap(), l[1].as_i64().unwrap())).collect();
                results.push(match t.observe(s["item"].as_i64().unwrap(), num(&s["ts"]), &levels) {
                    listing::Observed::SameSnapshot => json!("same-snapshot"),
                    listing::Observed::Baseline => json!("baseline"),
                    listing::Observed::Counters(c) => json!(c),
                });
            }
            t.register(&[1, 2, 3], Some(1000.0));
            t.set_market(&[5, 4, 1]);
            t.save().unwrap();
            let t2 = listing::ListingTracker::new(Some(path.clone()));
            let items: Vec<i64> = sc["query"].as_array().unwrap().iter().map(|v| v.as_i64().unwrap()).collect();
            json!({"results": results, "state": serde_json::from_slice::<Value>(&std::fs::read(&path).unwrap()).unwrap(),
                   "stats": items.iter().map(|i| t2.stats(*i)).collect::<Vec<_>>(),
                   "tracked": t2.tracked_ids(2, 7.0, Some(2000.0), 2)})
        }
        "market" => {
            let mut m = market::MarketCollector::new(Some(path.clone()));
            for s in sc["steps"].as_array().unwrap() {
                match s["op"].as_str().unwrap() {
                    "set_crafted" => {
                        let keys = s["summary"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
                        let r = m.set_crafted(s["catalogs"].as_array().unwrap(), &keys);
                        results.push(json!([r.0, r.1]));
                    }
                    "backfill" => {
                        m.add_backfill(s["item"].as_i64().unwrap(), s["hourly"].as_array().unwrap(), s["now"].as_f64());
                        results.push(Value::Null);
                    }
                    "snapshot" => results.push(json!(m.append_snapshot(&s["result"]))),
                    "needs" => results.push(json!(m.needs_backfill(s["now"].as_f64()))),
                    _ => panic!("op"),
                }
            }
            m.save().unwrap();
            let m2 = market::MarketCollector::new(Some(path.clone()));
            let coll = m2.collected();
            json!({"results": results, "state": serde_json::from_slice::<Value>(&std::fs::read(&path).unwrap()).unwrap(),
                   "series": coll.iter().map(|i| m2.series(*i)).collect::<Vec<_>>(), "compact": coll.iter().map(|i| m2.compact(*i)).collect::<Vec<_>>(),
                   "spd": coll.iter().map(|i| m2.sold_per_day(*i)).collect::<Vec<_>>(), "sellers": m2.sellers(0.0, 3),
                   "status": m2.status(), "ids": m2.ids()})
        }
        k => panic!("unknown kind {k}"),
    };
    std::fs::remove_dir_all(&dir).ok();
    println!("{out}");
}
