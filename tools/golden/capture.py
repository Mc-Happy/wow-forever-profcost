#!/usr/bin/env python3
"""Golden fixtures for the Rust/React rewrite (Phase 0).

Records what the current Python code produces from a frozen input, so a port can be diffed against it.

    python3 tools/golden/capture.py snapshot   # copy state + cache into fixtures/data/input (+ frozen clock)
    python3 tools/golden/capture.py routes     # proxy route responses   -> fixtures/data/golden/routes.jsonl
    python3 tools/golden/capture.py site       # build_static --no-collect -> fixtures/data/golden/site/

"Offline + frozen" mode (used by routes/site, and mirrored by the Rust port's replay mode):
  * no network: any upstream fetch raises (the route then answers 502, which is recorded too),
  * cache entries never expire (TTL ignored),
  * time.time() returns the frozen snapshot time from input/meta.json.

fixtures/data/ holds third-party data (Wowhead, Undermine, Blizzard) and is git-ignored.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATA = os.path.join(REPO, "fixtures", "data")
INPUT = os.path.join(DATA, "input")
GOLDEN = os.path.join(DATA, "golden")
STATE_FILES = ("tracker_state.json", "market_state.json", "bnet_state.json")
# dummy secrets: offline mode never sends them, they only switch the Blizzard code path on
DUMMY_ENV = {"UNDERMINE_API_KEY": "offline-undermine-key", "BNET_CLIENT_ID": "offline-bnet-id",
             "BNET_CLIENT_SECRET": "offline-bnet-secret"}


def snapshot():
    src = os.environ.get("PROFCOST_DATA_DIR") or REPO
    shutil.rmtree(INPUT, ignore_errors=True)
    os.makedirs(INPUT)
    for f in STATE_FILES:
        shutil.copy2(os.path.join(src, f), INPUT)
    shutil.copytree(os.path.join(src, "cache"), os.path.join(INPUT, "cache"),
                    ignore=shutil.ignore_patterns("*.tmp"))
    with open(os.path.join(INPUT, "bnet_state.json"), encoding="utf-8") as f:
        prev_ts = json.load(f)["prevTs"]
    meta = {"frozenNow": int(prev_ts) + 600, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "note": "frozenNow = Blizzard snapshot + 10 min, so the feed counts as live"}
    with open(os.path.join(INPUT, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=1)
    print(f"snapshot -> {INPUT} (frozenNow {meta['frozenNow']})")


def offline_workdir():
    """A throw-away copy of the input, so capturing never mutates the fixtures."""
    tmp = tempfile.mkdtemp(prefix="golden-")
    shutil.copytree(INPUT, os.path.join(tmp, "data"))
    return tmp, os.path.join(tmp, "data")


def load_offline_proxy(data_dir):
    """Import proxy.py in offline + frozen mode. Must run in a fresh process (patches time.time globally)."""
    with open(os.path.join(INPUT, "meta.json"), encoding="utf-8") as f:
        frozen = float(json.load(f)["frozenNow"])
    time.time = lambda: frozen
    os.environ.update(DUMMY_ENV, PROFCOST_DATA_DIR=data_dir)
    sys.path.insert(0, REPO)
    import proxy as P   # noqa: E402 - after the patches on purpose

    class Offline(Exception):
        pass

    def no_network(url, headers):
        raise Offline(f"offline: {url}")

    P.fetch = no_network
    real_get = P.cache_get
    P.cache_get = lambda key, ttl: real_get(key, float("inf"))
    if P.BNET:
        P.BNET.http = lambda *a, **k: (_ for _ in ()).throw(Offline("offline: battle.net"))
    return P


def route_urls(P):
    import build_static as B
    urls = []
    for p in B.PROFESSIONS:
        urls += [f"/wh/catalog?skill={p}", f"/wh/guides?skill={p}", f"/wh/community?skill={p}"]
    wh = B.load_wowhead()
    items, spells = B.item_and_spell_ids(wh)
    urls += [f"/wh/item/{i}" for i in items] + [f"/wh/spell/{i}" for i in spells]
    urls += ["/wh/item/999999999", "/wh/catalog?skill=1"]          # misses
    urls.append("/ah/items.json")
    with P.AUCTIONS.lock:
        listed = sorted(i for i, lv in P.AUCTIONS.books.items() if lv)
    urls += [f"/ah/items/{i}/now.json" for i in listed]
    urls += [f"/ah/items/{i}/now.json" for i in (1, 2, 999999)]   # not listed: empty book
    urls += [f"/ah/items/{i}/hourly.json?local=1" for i in items]
    urls += [f"/ah/items/{i}/hourly.json" for i in items[:50]]   # non-local: series if fresh, else upstream (502 offline)
    for chunk in (items[i:i + 200] for i in range(0, len(items), 200)):
        ids = ",".join(map(str, chunk))
        urls += [f"/tracker/stats?ids={ids}", f"/market/series?ids={ids}"]
    urls += ["/market/ids", "/market/status", "/tracker/status", "/bnet/status", "/ah/status", "/nope", "/"]
    return urls


def routes():
    if "--child" not in sys.argv:   # fresh process: the clock patch must happen before anything imports time users
        tmp, data_dir = offline_workdir()
        try:
            subprocess.run([sys.executable, "-I", __file__, "routes", "--child", data_dir], check=True)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        return
    P = load_offline_proxy(sys.argv[3])
    import build_static as B
    os.makedirs(GOLDEN, exist_ok=True)
    out_path = os.path.join(GOLDEN, "routes.jsonl")
    n = 0
    with open(out_path, "w", encoding="utf-8") as out:
        for url in route_urls(P):
            h = B.Capture(url)
            h.headers = {}
            sent = {}
            h.send = lambda status, body, ctype="application/json; charset=utf-8", extra=None: sent.update(
                status=status, ctype=ctype, body=body.decode() if isinstance(body, bytes) else body,
                xcache=(extra or {}).get("X-Cache"))
            h.do_GET()
            body = sent["body"]
            rec = {"url": url, "status": sent["status"], "ctype": sent["ctype"], "xcache": sent["xcache"]}
            if url == "/":
                rec["bodySha256"] = __import__("hashlib").sha256(body.encode()).hexdigest()
            else:
                try:
                    rec["json"] = json.loads(body)
                except ValueError:
                    rec["text"] = body
            out.write(json.dumps(rec, separators=(",", ":"), sort_keys=True) + "\n")
            n += 1
    print(f"routes: {n} responses -> {out_path}")


def site():
    tmp, data_dir = offline_workdir()
    out = os.path.join(GOLDEN, "site")
    try:
        code = ("import sys; out, data = sys.argv[1], sys.argv[2]; "
                f"sys.path.insert(0,{REPO!r}); sys.path.insert(0,{os.path.dirname(os.path.abspath(__file__))!r}); "
                "import capture; capture.load_offline_proxy(data); import build_static; "
                "sys.argv = ['build_static', '--no-collect', '--out', out]; build_static.main()")
        subprocess.run([sys.executable, "-I", "-c", code, out, data_dir], check=True)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"site -> {out}")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    {"snapshot": snapshot, "routes": routes, "site": site}.get(cmd, lambda: sys.exit(__doc__))()
