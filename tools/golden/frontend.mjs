// Frontend golden outputs (Phase 0): runs the current index.html logic headless against the golden static site and
// records the computed results (not HTML) of every planner, so the React/TS port can be diffed against them.
//
//   TZ=UTC node tools/golden/frontend.mjs [scenario-prefix]
//
// Input:  fixtures/data/golden/site (python3 tools/golden/capture.py site), frozen clock from fixtures/data/input/meta.json
// Output: fixtures/data/golden/frontend/<scenario>.json
import fs from 'node:fs';
import path from 'node:path';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const SITE = path.join(REPO, 'fixtures/data/golden/site');
const OUT = path.join(REPO, 'fixtures/data/golden/frontend');
const FROZEN_MS = JSON.parse(fs.readFileSync(path.join(REPO, 'fixtures/data/input/meta.json'), 'utf8')).frozenNow * 1000;
if (process.env.TZ !== 'UTC') { console.error('run with TZ=UTC (the page uses local hours)'); process.exit(2); }

const html = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
const code = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const EXPORTS = ['state', 'run', 'planLegacy', 'loadFavorTab', 'favorPlan', 'favorRanking', 'favorValues', 'FAVOR_CRATES',
  'loadAlchemyTab', 'alchPlan', 'alchShopping', 'alchOpts', 'alchVisible', 'makeUnitCost', 'craftVsBuy', 'loadMarketTab', 'auctionatorList', 'readInputs'];

// ---------------------------------------------------------------- deterministic browser stubs
const RealDate = Date;
class FrozenDate extends RealDate {
  constructor(...a) { super(...(a.length ? a : [FROZEN_MS])); }
  static now() { return FROZEN_MS; }
}
globalThis.Date = FrozenDate;
const files = { reads: 0, missing: [] };
globalThis.fetch = async u => {
  if (u.startsWith('/') || u.includes('://')) throw new Error(`static mode must use relative URLs: ${u}`);
  const p = path.join(SITE, u);
  files.reads++;
  if (!fs.existsSync(p)) { files.missing.push(u); return new Response('not found', { status: 404 }); }
  return new Response(fs.readFileSync(p));
};
globalThis.window = globalThis;
globalThis.history = { replaceState() {} };
globalThis.location = { hash: '', href: 'http://static.invalid/' };
globalThis.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.ResizeObserver = class { observe() {} };
globalThis.requestAnimationFrame = f => setTimeout(f, 0);
globalThis.setInterval = () => 0;

// defaults of every form control, as the browser would have them (value / checked / selected option)
const DEFAULTS = {};
for (const m of html.matchAll(/<input\b[^>]*>/g)) {
  const tag = m[0], id = tag.match(/\bid="([^"]+)"/)?.[1];
  if (!id) continue;
  DEFAULTS[id] = /type="checkbox"/.test(tag) ? /\bchecked\b/.test(tag) : (tag.match(/\bvalue="([^"]*)"/)?.[1] ?? '');
}
for (const m of html.matchAll(/<select\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
  const opts = [...m[2].matchAll(/<option\b[^>]*value="([^"]*)"[^>]*>/g)];
  const sel = opts.find(o => /\bselected\b/.test(o[0])) ?? opts[0];
  if (sel) DEFAULTS[m[1]] = sel[1];
}

let els, store;
function freshDom(scenarioInputs) {
  const inputs = { ...DEFAULTS, ...scenarioInputs };
  els = {}; store = {};
  const mk = id => els[id] ??= {
    id, value: '', checked: false, innerHTML: '', textContent: '', className: '', disabled: false, hidden: false, open: false,
    options: [], dataset: {}, style: { setProperty() {} }, addEventListener() {}, insertAdjacentHTML(_, h) { this.innerHTML += h; },
    querySelectorAll: () => [], querySelector: () => null, closest: () => null, setAttribute() {}, removeAttribute() {}, focus() {},
    scrollIntoView() {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  };
  for (const [id, v] of Object.entries(inputs)) typeof v === 'boolean' ? (mk(id).checked = v) : (mk(id).value = String(v));
  globalThis.document = {
    getElementById: mk, querySelectorAll: () => [], addEventListener() {}, body: mk('body'), documentElement: mk('html'),
    querySelector: q => (q.includes('static-build') ? { content: html.match(/name="static-build" content="([^"]+)"/)[1] } : null),
  };
  globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
}

let seq = 0;
async function loadPage(inputs) {
  freshDom(inputs);
  const mod = code.replace(/\ninit\(\);/, '\n').replace(/window\.profcost = .*/, `globalThis.__pc = { ${EXPORTS.join(', ')} };`)
    + `\n// instance ${++seq}`;   // unique source -> fresh module state per scenario
  await import('data:text/javascript;base64,' + Buffer.from(mod).toString('base64'));
  return globalThis.__pc;
}

// ---------------------------------------------------------------- serialisation helpers
const ids = (m, f) => [...m].map(f);
const totals = t => ({ ah: t.ah, vendor: t.vendor, fixed: t.fixed, income: t.income, net: t.net, noPrice: t.noPrice, thin: t.thin, unknownRecipes: t.unknownRecipes });
function runSummary(rn) {
  const mode = m => ({
    totals: totals(rn.cost[m].totals),
    steps: rn.res[m].steps.map(s => ({ from: s.from, to: s.to, recipe: s.recipe.id, crafts: s.crafts[m], warnings: s.warnings,
      mats: s.mats.map(x => [x.id, x.qty, x.crafted ?? 0, x.fromInv ?? 0]) })),
    extraCrafts: ids(rn.res[m].extraCrafts, ([id, n]) => [id, n]),
    leftovers: rn.cost[m].left.map(l => [l.id, l.qty, l.total, !!l.kept]),
    recipes: rn.cost[m].recipes.map(x => [x.r.id, x.how, x.cost, !!x.unknown]),
  });
  return { profId: rn.profId, plan: { name: rn.plan.name, from: rn.plan.from, to: rn.plan.to }, warnings: rn.plan.warnings.map(w => w.text),
    typical: mode('typical'), safe: mode('safe') };
}

const BASE = { profession: 202, skillFrom: 1, skillTo: 300, level: 60, faction: 'A', guide: 'cheapest', timeValue: 0, overtime: 0,
  sellMode: 'ahFirst', window: 24, relevel: false };
const PROFS = [171, 164, 333, 202, 165, 197, 185, 129];

async function estimator(inputs) {
  const P = await loadPage({ ...BASE, ...inputs });
  P.state.compare = false;   // alternative-plan comparison is a separate scenario
  await P.run(false);
  return { status: els.status?.textContent ?? '', runs: (P.state.lastRun ?? []).map(runSummary),
    auctionator: (P.state.lastRun ?? []).map(rn => P.auctionatorList(rn, 'typical')) };
}

const SCENARIOS = {
  ...Object.fromEntries(PROFS.map(p => [`estimator-${p}`, () => estimator({ profession: p })])),
  'estimator-202-official': () => estimator({ profession: 202, guide: 'official' }),
  'estimator-164-official': () => estimator({ profession: 164, guide: 'official' }),
  'estimator-202-vendor': () => estimator({ profession: 202, sellMode: 'vendor' }),
  'estimator-202-ahonly': () => estimator({ profession: 202, sellMode: 'ahOnly', window: 48 }),
  'estimator-197-time': () => estimator({ profession: 197, timeValue: 50000 }),
  'estimator-165-relevel': () => estimator({ profession: 165, relevel: true }),
  'estimator-333-lvl28': () => estimator({ profession: 333, level: 28, skillFrom: 50, skillTo: 225 }),
  async legacy() {
    const P = await loadPage({ ...BASE, level: 28 });
    await P.planLegacy(false);
    const L = P.state.legacy;
    const entry = e => ({ profId: e.profId, from: e.from, to: e.to, pts: e.pts, net: e.net, crafts: e.crafts, rankCost: e.rankCost });
    return { relevel: L.relevel ? totals(L.relevel.cost.typical.totals) : null, entries: L.entries.map(entry),
      locked: L.locked.map(e => ({ ...entry(e), extraPts: e.extraPts, extraNet: e.extraNet })) };
  },
  async favor() {
    const P = await loadPage({ ...BASE, level: 28 });
    await P.loadFavorTab(false);
    const out = {};
    for (const locked of [false, true]) {
      const o = { level: 28, bonus: 3, locked };
      out[`ranking-locked-${locked}`] = P.favorRanking(o).map(r => ({ id: r.c.id, ok: r.ok, per: r.s?.per ?? null, fill: r.s?.fill ?? null, depth: r.depth ?? null }));
      for (const t of [1000, 1800, 6000]) {
        const p = P.favorPlan(t, o);
        out[`plan-${t}-locked-${locked}`] = JSON.parse(JSON.stringify(p, (k, v) => (v instanceof Map ? [...v] : v instanceof Set ? [...v] : v)));
      }
    }
    return out;
  },
  async alchemy() {
    const P = await loadPage({ ...BASE, profession: 171, level: 60 });
    await P.loadAlchemyTab();
    const A = P.state.alch, ctx = P.readInputs(), o = P.alchOpts(), cat = A.cat, unitCost = P.makeUnitCost(cat, ctx);
    const vis = P.alchVisible(ctx, o);
    const sel = new Map(vis.map(x => [x.r.id, 20]));
    const ser = v => JSON.parse(JSON.stringify(v, (k, x) => (x instanceof Map ? [...x] : x instanceof Set ? [...x] : k === 'r' || k === 'cat' ? undefined : x)));
    return { visible: vis.map(x => [x.r.id, x.out, x.tier ?? null]),
      craftVsBuy: vis.map(x => [x.r.id, ser(P.craftVsBuy(cat, x.r, unitCost))]),
      plan: ser(P.alchPlan(cat, ctx, sel, o)), shopping: ser(P.alchShopping(cat, ctx, sel, o)) };
  },
  async market() {
    const out = {};
    for (const prof of [202, 197]) {
      const P = await loadPage({ ...BASE, mkProf: prof, mkFrom: 1, mkTo: 300 });
      await P.loadMarketTab();
      out[prof] = { coverage: P.state.marketCoverage, rawHist: P.state.rawHist.size, tracked: P.state.tracked.size,
        history: [...P.state.history].sort(([a], [b]) => a - b).slice(0, 400) };
    }
    return out;
  },
};

// ---------------------------------------------------------------- main
fs.mkdirSync(OUT, { recursive: true });
const only = process.argv[2] ?? '';
let failed = 0;
for (const [name, fn] of Object.entries(SCENARIOS)) {
  if (!name.startsWith(only)) continue;
  const t0 = RealDate.now(), before = files.reads;
  try {
    const res = await fn();
    fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(res, null, 1));
    console.log(`${name.padEnd(26)} ok   ${String(RealDate.now() - t0).padStart(6)} ms  ${files.reads - before} files`);
  } catch (e) {
    failed++;
    console.log(`${name.padEnd(26)} FAIL ${e.stack.split('\n').slice(0, 3).join(' | ')}`);
  }
}
if (files.missing.length) console.log('missing files:', [...new Set(files.missing)].slice(0, 10));
process.exit(failed ? 1 : 0);
