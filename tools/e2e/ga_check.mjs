// Glossary pictures (ui/glossaryArt.ts) layout check: every picture in the Help drawer at its end state (and mid-way),
// no shape or label outside the 160×80 frame, no label overlapping another label, no label partly covering a shape
// (a label fully inside a shape – "AH" on a panel – is fine). BASE = a running profcost serve or the static site.
import { chromium } from 'playwright'
const BASE = process.env.BASE ?? 'http://127.0.0.1:8000'
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
await page.route('**/*', (r) => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()))
await page.goto(`${BASE}/#tab=estimator`)
await page.click('#helpBtn')
await page.waitForSelector('#drawer.open .g-art svg')
await page.evaluate(() => document.fonts.ready)

const check = (when) =>
  page.evaluate((when) => {
    const anims = document.getAnimations().filter((a) => a.effect?.target?.closest?.('svg.ga'))
    for (const a of anims) {
      a.pause()
      a.currentTime = when === 'end' ? Number.MAX_SAFE_INTEGER / 2 : 350
      if (when === 'end') a.finish()
    }
    const out = []
    for (const art of document.querySelectorAll('#drawerBody .g-art')) {
      const svg = art.querySelector('svg.ga')
      if (!svg) continue
      const box = svg.getBoundingClientRect()
      const k = 160 / box.width // px → user units
      const rel = (r) => ({ x0: (r.left - box.left) * k, y0: (r.top - box.top) * k, x1: (r.right - box.left) * k, y1: (r.bottom - box.top) * k })
      const leaves = [...svg.querySelectorAll('text,rect,circle,ellipse,line,polyline,polygon,path')]
        .filter((e) => Number(getComputedStyle(e).opacity) > 0.05)
        .map((e) => ({ e, tag: e.tagName, b: rel(e.getBoundingClientRect()), label: e.textContent?.trim() }))
      const problems = []
      const tight = (b) => ({ x0: b.x0 + 0.5, y0: b.y0 + 1.6, x1: b.x1 - 0.5, y1: b.y1 - 1.2 })
      for (const l of leaves) {
        const { x0, y0, x1, y1 } = l.tag === 'text' ? tight(l.b) : l.b
        if (x0 < -0.6 || y0 < -0.6 || x1 > 160.6 || y1 > 80.6)
          problems.push(`${l.tag}${l.label ? ` "${l.label}"` : ''} outside [${[x0, y0, x1, y1].map((v) => v.toFixed(1))}]`)
      }
      const texts = leaves.filter((l) => l.tag === 'text')
      const inter = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))
      const area = (a) => (a.x1 - a.x0) * (a.y1 - a.y0)
      // (text glyph boxes include ascent/descent padding: `tight` shrinks them a little before comparing)
      for (let i = 0; i < texts.length; i++)
        for (let j = i + 1; j < texts.length; j++)
          if (inter(tight(texts[i].b), tight(texts[j].b)) > 1) problems.push(`"${texts[i].label}" overlaps "${texts[j].label}"`)
      for (const t of texts) {
        const tb = tight(t.b)
        for (const s of leaves) {
          if (s.tag === 'text' || s.e.closest('g') !== t.e.closest('g') && s.e.closest('.coin')) continue
          const ov = inter(tb, s.b)
          if (ov <= 1) continue
          // strokes: does the drawn line itself cross the label (not just its bounding box)?
          if (['line', 'polyline', 'path'].includes(s.tag) && s.e.getTotalLength && getComputedStyle(s.e).fill === 'none') {
            const ctm = s.e.getScreenCTM()
            const n = 80
            const len = s.e.getTotalLength()
            let hits = 0
            for (let i = 0; i <= n; i++) {
              const p = s.e.getPointAtLength((len * i) / n)
              const x = ((ctm.a * p.x + ctm.c * p.y + ctm.e) - box.left) * k
              const y = ((ctm.b * p.x + ctm.d * p.y + ctm.f) - box.top) * k
              if (x > tb.x0 && x < tb.x1 && y > tb.y0 && y < tb.y1) hits++
            }
            if (hits) problems.push(`"${t.label}" crossed by a ${s.tag}`)
            continue
          }
          const inside = ov >= area(tb) * 0.95 // label sits on a container (panel, bar)
          const thinLine = ['line', 'polyline', 'polygon', 'path'].includes(s.tag) && Math.min(s.b.x1 - s.b.x0, s.b.y1 - s.b.y0) < 1.5 && ov < 6
          if (!inside && !thinLine) problems.push(`"${t.label}" partly covers a ${s.tag} (${ov.toFixed(0)} u²)`)
        }
      }
      if (problems.length) out.push({ art: art.dataset.art, problems: [...new Set(problems)] })
    }
    return out
  }, when)

let bad = 0
for (const when of ['mid', 'end']) {
  const res = await check(when)
  for (const r of res) {
    // mid-way only frames matter (shapes still moving in are expected to overlap labels)
    const probs = when === 'mid' ? r.problems.filter((p) => p.includes('outside')) : r.problems
    if (!probs.length) continue
    bad++
    console.log(`${when.padEnd(3)} ${r.art}:\n   ${probs.join('\n   ')}`)
  }
}
console.log(bad ? `${bad} picture(s) with problems` : 'ALL GOOD')
await browser.close()
process.exit(bad ? 1 : 0)
