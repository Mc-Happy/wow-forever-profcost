#!/usr/bin/env python3
"""Phase-1 acceptance: the Rust backend vs the Python goldens, on the same frozen input (offline mode).

    cargo build --manifest-path backend/Cargo.toml   # debug build is fine
    python3 tools/golden/compare_rust.py [routes|site]

routes: `profcost golden-routes` replays every URL of fixtures/data/golden/routes.jsonl -> compared response by response
site:   `profcost build-static --no-collect` -> compared with fixtures/data/golden/site file by file
JSON compares by value (numbers by value, int/float differences listed separately); other files byte by byte.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from capture import DUMMY_ENV, GOLDEN, INPUT, REPO   # noqa: E402
from diff_collectors import compare   # noqa: E402

BIN = os.path.join(REPO, "backend", "target", os.environ.get("PROFILE", "debug"), "profcost")


def rust(args, data_dir):
    frozen = json.load(open(os.path.join(INPUT, "meta.json")))["frozenNow"]
    env = {**os.environ, **DUMMY_ENV, "RUST_LOG": "warn"}
    cmd = [BIN, "--root", REPO, "--web", "/nonexistent-web", "--data-dir", data_dir, "--offline", "--frozen-now", str(frozen), *args]
    return subprocess.run(cmd, env=env, capture_output=True, text=True, check=True).stdout


def summarize(name, total, bad, types, examples):
    print(f"{name}: {total - bad}/{total} identical" + (f"; int/float-only differences at {len(types)} paths, e.g. {sorted(types)[:4]}" if types else ""))
    for e in examples[:8]:
        print("   ", e)
    return bad


def routes():
    with tempfile.TemporaryDirectory() as tmp:
        data = os.path.join(tmp, "data")
        shutil.copytree(INPUT, data)
        out = rust(["golden-routes", os.path.join(GOLDEN, "routes.jsonl")], data)
    got = [json.loads(l) for l in out.splitlines()]
    want = [json.loads(l) for l in open(os.path.join(GOLDEN, "routes.jsonl"))]
    assert len(got) == len(want), (len(got), len(want))
    bad, types, examples = 0, set(), []
    for w, g in zip(want, got):
        diffs, t, _ = compare(w, g)
        types.update(p.split("[")[0] for p in t)
        if diffs:
            bad += 1
            examples.append(f"{w['url'][:70]}: {diffs[0]}")
    return summarize("routes", len(want), bad, types, examples)


def site():
    golden = os.path.join(GOLDEN, "site")
    with tempfile.TemporaryDirectory() as tmp:
        data = os.path.join(tmp, "data")
        shutil.copytree(INPUT, data)
        out = os.path.join(tmp, "site")
        rust(["build-static", "--no-collect", "--out", out], data)
        files = lambda root: {os.path.relpath(os.path.join(d, f), root) for d, _, fs in os.walk(root) for f in fs}
        want, got = files(golden), files(out)
        bad, types, examples = 0, set(), []
        for f in sorted(want - got):
            bad += 1
            examples.append(f"missing in rust: {f}")
        for f in sorted(got - want):
            bad += 1
            examples.append(f"extra in rust: {f}")
        for f in sorted(want & got):
            a, b = open(os.path.join(golden, f), "rb").read(), open(os.path.join(out, f), "rb").read()
            if f.endswith(".json"):
                diffs, t, _ = compare(json.loads(a), json.loads(b))
                types.update(f"{f.split('/')[0]}:{p.split('[')[0]}" for p in t)
            else:
                diffs = [] if a == b else ["bytes differ"]
            if diffs:
                bad += 1
                examples.append(f"{f}: {diffs[0]}")
        return summarize("site", len(want | got), bad, types, examples)


if __name__ == "__main__":
    which = sys.argv[1:] or ["routes", "site"]
    failed = sum({"routes": routes, "site": site}[w]() for w in which)
    sys.exit(1 if failed else 0)
