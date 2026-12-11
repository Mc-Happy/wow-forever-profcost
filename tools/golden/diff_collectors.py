#!/usr/bin/env python3
"""Differential test: Python collectors vs the Rust port (profcost-core), on random scenarios.

    python3 tools/golden/diff_collectors.py [--seeds 200] [--kind auction|listing|market]

Each scenario runs through market.py / auction_tracker.py / tracker.py in-process (frozen clock) and through
`backend/target/debug/examples/replay` (cargo build -p profcost-core --example replay). Results, saved state files and
query outputs must be equal; numbers compare by value, and int-vs-float differences are counted separately.
"""
import argparse
import importlib.util
import json
import os
import random
import subprocess
import sys
import tempfile
import time

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
REPLAY = os.path.join(REPO, "backend", "target", "debug", "examples", "replay")
FROZEN = 1795858315.0


def load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(REPO, f"{name}.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


time.time = lambda: FROZEN
market_mod, auction_mod, tracker_mod = load("market"), load("auction_tracker"), load("tracker")


# ---------------------------------------------------------------- scenario generators
def gen_auction(rng):
    items = list(range(1, rng.randint(2, 7)))
    base = {i: rng.choice([100, 2500, 99999, 1234567]) for i in items}
    live, next_id, steps = {}, 1000, []
    ts = float(FROZEN - 16 * 86400 + rng.randint(0, 86400))
    for _ in range(rng.randint(3, 40)):
        r = rng.random()
        ts += 0 if r < 0.05 else (rng.choice([3 * 3600, 4 * 3600]) if r < 0.1 else 3600 + rng.randint(-300, 300))
        if rng.random() < 0.5:
            ts = float(int(ts))
        gone = [a for a in live if rng.random() < 0.3]
        for aid in gone:
            item, qty, price, tl, bid = live.pop(aid)
            if rng.random() < 0.3:   # cancel + relist slightly cheaper, same size
                live[next_id] = (item, qty, int(price * rng.uniform(0.88, 1.0)), 3, False)
                next_id += 1
        for aid in list(live):
            item, qty, price, tl, bid = live[aid]
            if qty > 1 and rng.random() < 0.15:
                qty -= rng.randint(1, qty - 1)
            if rng.random() < 0.02:
                qty += 1                       # glitch: more units under the same id
            tl = max(0, tl - (1 if rng.random() < 0.4 else 0))
            live[aid] = (item, qty, price, tl, bid)
        for _ in range(rng.randint(0, 8)):
            item = rng.choice(items)
            live[next_id] = (item, rng.choice([1, 1, 5, 20, 200]), max(0, int(base[item] * rng.uniform(0.8, 1.6)) - (base[item] if rng.random() < 0.03 else 0)),
                             rng.randint(0, 3), rng.random() < 0.05)
            next_id += 1
        snap = [[aid, *v] for aid, v in live.items()]
        rng.shuffle(snap)
        steps.append({"ts": ts, "auctions": snap})
    return {"kind": "auction", "steps": steps, "query": items + [999]}


def gen_listing(rng):
    items = list(range(1, rng.randint(2, 4)))
    books = {i: {} for i in items}
    steps, ts = [], float(FROZEN - 15 * 86400 + rng.randint(0, 86400))
    for _ in range(rng.randint(3, 60)):
        r = rng.random()
        ts += 0 if r < 0.04 else (3 * 3600 if r < 0.08 else 3600 + rng.randint(-200, 200))
        for i in items:
            b = books[i]
            for p in list(b):
                x = rng.random()
                if x < 0.2:
                    q = b.pop(p)
                    if rng.random() < 0.4:     # repost slightly cheaper
                        np_ = int(p * rng.uniform(0.95, 0.999))
                        b[np_] = b.get(np_, 0) + q
                elif x < 0.35:
                    b[p] = max(0, b[p] - rng.randint(1, max(1, b[p])))
                    if not b[p]:
                        del b[p]
            for _ in range(rng.randint(0, 3)):
                p = rng.choice([90, 100, 101, 102, 110, 150, 400])
                b[p] = b.get(p, 0) + rng.choice([1, 2, 5, 20])
            steps.append({"item": i, "ts": ts if rng.random() < 0.5 else float(int(ts)), "levels": [[p, q] for p, q in b.items()]})
    return {"kind": "listing", "steps": steps, "query": items + [999]}


def gen_market(rng):
    ids = list(range(10, 30))
    recipes = [{"creates": [rng.choice(ids), 1, 1], "reagents": [[rng.choice(ids), 2] for _ in range(rng.randint(1, 3))]} for _ in range(12)]
    items = {str(i): {"type": rng.choice(["other", "other", "vendor"])} for i in ids}
    catalogs = [{"recipes": recipes[:6], "items": items, "_prof": 171}, {"recipes": recipes[6:], "items": items, "_prof": "202"}]
    summary = [str(i) for i in ids if rng.random() < 0.8]
    steps = [{"op": "set_crafted", "catalogs": catalogs, "summary": summary}]
    start = int(FROZEN - 20 * 86400) // 3600 * 3600
    for i in ids:
        if rng.random() < 0.7:
            n = rng.randint(1, 400)
            t0 = start + rng.randint(0, 200) * 3600
            hourly = [{"snapshot": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t0 + k * 3600 * rng.choice([1, 1, 1, 8]))),
                       "price": rng.choice([0, None, 100, 250, 999]), "quantity": rng.choice([0, 1, 7, 40, None])} for k in range(n)]
            steps.append({"op": "backfill", "item": i, "hourly": hourly, "now": rng.choice([None, FROZEN - 3600 * rng.randint(0, 300)])})
    for k in range(rng.randint(0, 5)):
        snap = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(FROZEN - 3600 * (5 - k) + rng.choice([0, 0, -7200])))
        steps.append({"op": "snapshot", "result": {"snapshot": snap, "items": {s: {"price": rng.randint(50, 900), "quantity": rng.randint(0, 50)} for s in summary}}})
    steps.append({"op": "needs", "now": None})
    steps.append({"op": "needs", "now": FROZEN + 10 * 3600})
    return {"kind": "market", "steps": steps}


# ---------------------------------------------------------------- python side
def run_python(sc):
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "state.json")
        res = []
        if sc["kind"] == "auction":
            t = auction_mod.AuctionTracker(path)
            for s in sc["steps"]:
                res.append(t.observe(s["ts"], [tuple(a) for a in s["auctions"]]))
            t.save()
            t2 = auction_mod.AuctionTracker(path)
            return {"results": res, "state": json.load(open(path)), "stats": [t2.stats(i) for i in sc["query"]],
                    "books": [t2.book(i) for i in sc["query"]], "status": t.status(), "observedHours": t2.observed_hours()}
        if sc["kind"] == "listing":
            t = tracker_mod.ListingTracker(path)
            for s in sc["steps"]:
                res.append(t.observe(s["item"], s["ts"], {p: q for p, q in s["levels"]}))
            t.register([1, 2, 3], now=1000.0)
            t.set_market([5, 4, 1])
            t.save()
            t2 = tracker_mod.ListingTracker(path)
            return {"results": res, "state": json.load(open(path)), "stats": [t2.stats(i) for i in sc["query"]],
                    "tracked": t2.tracked_ids(2, 7, now=2000.0, market_max=2)}
        m = market_mod.MarketCollector(path)
        for s in sc["steps"]:
            op = s["op"]
            if op == "set_crafted":
                res.append(list(m.set_crafted(s["catalogs"], {k: {} for k in s["summary"]})))
            elif op == "backfill":
                res.append(m.add_backfill(s["item"], s["hourly"], now=s["now"]))
            elif op == "snapshot":
                res.append(m.append_snapshot(s["result"]))
            elif op == "needs":
                res.append(m.needs_backfill(now=s["now"]))
        m.save()
        m2 = market_mod.MarketCollector(path)
        coll = m2.collected
        return {"results": res, "state": json.load(open(path)), "series": [m2.series(i) for i in coll],
                "compact": [m2.compact(i) for i in coll], "spd": [m2.sold_per_day(i) for i in coll],
                "sellers": m2.sellers(0.0, 3), "status": m2.status(), "ids": m2.ids()}


def run_rust(sc):
    p = subprocess.run([REPLAY], input=json.dumps(sc), capture_output=True, text=True,
                       env={**os.environ, "PROFCOST_FROZEN_NOW": repr(FROZEN)})
    if p.returncode:
        raise RuntimeError(p.stderr[-2000:])
    return json.loads(p.stdout)


# ---------------------------------------------------------------- compare
ULP_TOL = 1e-12   # tracker.py iterates a set of price strings (hash-randomised order): float sums can differ in the last bit


def compare(a, b, path="$", out=None, types=None, tol=0.0, near=None):
    out = [] if out is None else out
    types = [] if types is None else types
    near = [] if near is None else near
    if isinstance(a, bool) or isinstance(b, bool):
        if a is not b:
            out.append(f"{path}: {a!r} != {b!r}")
    elif isinstance(a, (int, float)) and isinstance(b, (int, float)):
        if float(a) != float(b):
            if tol and abs(float(a) - float(b)) <= tol * max(abs(float(a)), abs(float(b))):
                near.append(path)
            else:
                out.append(f"{path}: {a!r} != {b!r}")
        elif type(a) is not type(b):
            types.append(f"{path}: {type(a).__name__} vs {type(b).__name__}")
    elif isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b), key=str):
            if k not in a or k not in b:
                out.append(f"{path}.{k}: missing on {'python' if k not in a else 'rust'} side")
            else:
                compare(a[k], b[k], f"{path}.{k}", out, types, tol, near)
    elif isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)):
        if len(a) != len(b):
            out.append(f"{path}: length {len(a)} != {len(b)}")
        for i, (x, y) in enumerate(zip(a, b)):
            compare(x, y, f"{path}[{i}]", out, types, tol, near)
    elif a != b:
        out.append(f"{path}: {str(a)[:80]!r} != {str(b)[:80]!r}")
    return out, types, near


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seeds", type=int, default=200)
    ap.add_argument("--kind", choices=["auction", "listing", "market"])
    args = ap.parse_args()
    gens = {"auction": gen_auction, "listing": gen_listing, "market": gen_market}
    failed = 0
    for kind, gen in gens.items():
        if args.kind and kind != args.kind:
            continue
        bad, type_diffs, near_n = 0, set(), 0
        for seed in range(args.seeds):
            sc = gen(random.Random(seed))
            py_out = json.loads(json.dumps(run_python(sc)))   # tuples -> lists, like the state file
            diffs, types, near = compare(py_out, run_rust(sc), tol=ULP_TOL if kind == "listing" else 0.0)
            near_n += bool(near)
            type_diffs.update(t.split("[")[0] + " " + t.split(": ", 1)[1] for t in types)
            if diffs:
                bad += 1
                if bad <= 3:
                    print(f"  {kind} seed {seed}: {len(diffs)} diffs, e.g.", *diffs[:5], sep="\n    ")
        failed += bad
        print(f"{kind:8} {args.seeds - bad}/{args.seeds} scenarios match"
              + (f" ({near_n} only within {ULP_TOL:g} relative - Python set order)" if near_n else "")
              + (f"; int/float type differences at: {sorted(type_diffs)[:6]}" if type_diffs else ""))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
