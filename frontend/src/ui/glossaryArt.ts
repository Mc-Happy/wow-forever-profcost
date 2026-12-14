// Glossary illustrations (inline SVG, 160×80), self-drawn mini diagrams. Every shape is drawn at its final position and
// animated FROM an offset/empty state, so with reduced motion the finished picture remains. Static, author-written
// markup (no data) - rendered as HTML by the help drawer and tooltips.
type Pt = [number, number]
const d = (s?: number) => (s ? ` style="animation-delay:${s}s"` : '')
/** Helpers compose attributes (`coin(.., move(..))` adds a second `class`/`style`), but HTML keeps only the first of a
 *  repeated attribute – which silently dropped `a-move` and the delays. Merge repeats into one attribute per tag. */
const mergeAttrs = (tag: string) => {
  for (const [name, sep] of [
    ['class', ' '],
    ['style', ';'],
  ] as const) {
    const re = new RegExp(` ${name}="([^"]*)"`, 'g')
    const vals = [...tag.matchAll(re)].map((m) => m[1])
    if (vals.length > 1) {
      let first = true
      tag = tag.replace(re, () => (first ? ((first = false), ` ${name}="${vals.join(sep)}"`) : ''))
    }
  }
  return tag
}
const sv = (body: string) =>
  `<svg class="ga" viewBox="0 0 160 80" aria-hidden="true" focusable="false">${body.replace(/<[a-z][^>]*>/g, mergeAttrs)}</svg>`
const t = (x: number, y: number, s: string, cls = 't-ink', anchor = 'middle', size = 8.5) =>
  `<text x="${x}" y="${y}" class="ga-t ${cls}" text-anchor="${anchor}" font-size="${size}">${s}</text>`
const r = (x: number, y: number, w: number, h: number, cls: string, extra = '') =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" class="${cls}"${extra}/>`
const pl = (pts: Pt[], cls: string, delay?: number) =>
  `<polyline points="${pts.map((p) => p.join(',')).join(' ')}" class="${cls}" pathLength="300"${d(delay)}/>`
const coin = (x: number, y: number, extra = '') =>
  `<g class="coin"${extra}><circle cx="${x}" cy="${y}" r="5" class="f-gold"/><circle cx="${x}" cy="${y}" r="2.6" class="s-coin"/></g>`
const item = (x: number, y: number, cls = 'f-blue', extra = '') =>
  `<rect x="${x}" y="${y}" width="9" height="9" rx="2" class="${cls}"${extra}/>`
const arrow = (x1: number, y1: number, x2: number, y2: number, cls = 's-muted', delay?: number) => {
  const a = Math.atan2(y2 - y1, x2 - x1)
  const h = 4
  const p1 = [x2 - h * Math.cos(a - 0.5), y2 - h * Math.sin(a - 0.5)]
  const p2 = [x2 - h * Math.cos(a + 0.5), y2 - h * Math.sin(a + 0.5)]
  return `<g class="a-fade"${d(delay)}><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${cls}"/><polyline points="${p1.join(',')} ${x2},${y2} ${p2.join(',')}" class="${cls}"/></g>`
}
const move = (dx: number, dy: number, delay?: number) =>
  ` class="a-move" style="--dx:${dx}px;--dy:${dy}px;animation-delay:${delay ?? 0}s"`
const pouch = (x: number, y: number) =>
  `<path d="M${x - 9},${y - 4} q9,-8 18,0 l3,14 q-12,6 -24,0 z" class="f-panel s-muted1"/>`
const ladder = (hl: number) =>
  [0, 1, 2, 3, 4]
    .map((i) => {
      const y = 64 - i * 12
      const w = 30 + i * 9
      return `${r(44, y, w, 9, i <= hl ? 'f-blue a-fill' : 'f-line', i <= hl ? ` style="animation-delay:${0.25 * i}s"` : '')}${t(40, y + 7.5, `${10 + i * 3}c`, 't-muted', 'end', 7.5)}`
    })
    .join('')
// prettier-ignore
const priceLine: Pt[] = [[8, 48], [22, 44], [36, 50], [50, 40], [64, 46], [78, 42], [92, 49], [106, 38], [120, 45], [134, 41], [150, 30]]

export const GA: Record<string, string> = {
  net: sv(`${r(30, 14, 26, 50, 'f-bad a-grow')}${t(43, 74, 'spend')}${r(70, 30, 26, 34, 'f-good a-grow', d(0.4))}${t(83, 74, 'income')}
      <line x1="104" y1="14" x2="104" y2="30" class="s-gold a-fade"${d(1)}/>${t(108, 25, 'net', 't-gold', 'start', 9)}<line x1="56" y1="14" x2="108" y2="14" class="s-dash a-fade"${d(1)}/><line x1="96" y1="30" x2="108" y2="30" class="s-dash a-fade"${d(1)}/>`),
  spend: sv(
    `${pouch(40, 46)}${coin(80, 40, move(-40, 4, 0))}${coin(100, 34, move(-60, 10, 0.3))}${coin(120, 46, move(-80, 0, 0.6))}${arrow(56, 46, 140, 46, 's-muted', 0.2)}${t(110, 70, 'gold leaves your bags')}`,
  ),
  income:
    sv(`${item(12, 36)}${item(24, 36)}${arrow(38, 40, 62, 40)}${r(64, 30, 26, 20, 'f-panel s-muted1')}${t(77, 43, 'AH', 't-ink', 'middle', 8)}${arrow(92, 40, 112, 40, 's-muted', 0.3)}${pouch(130, 40)}
      ${coin(130, 30, move(-30, 0, 0.6))}${t(80, 70, 'leftovers → coins')}`),
  typicalSafe: sv(`<path d="M10,66 C40,66 50,14 70,14 C90,14 100,60 150,64" class="s-blue a-draw" pathLength="300"/>
      <path d="M112,52 C125,60 135,63 150,64 L150,66 L112,66 Z" class="f-warn a-fade"${d(0.9)} opacity=".55"/>
      <line x1="70" y1="12" x2="70" y2="66" class="s-ink1 a-fade"${d(0.6)}/>${t(70, 8, 'Typical')}${t(132, 46, 'Safe 95%', 't-ink', 'middle', 8)}<line x1="8" y1="66" x2="152" y2="66" class="s-muted1"/>${t(80, 77, 'number of crafts →', 't-muted', 'middle', 7.5)}`),
  skillColors:
    sv(`${r(10, 52, 34, 10, 'f-orange')}${r(46, 52, 34, 10, 'f-yellow')}${r(82, 52, 34, 10, 'f-green')}${r(118, 52, 32, 10, 'f-grey')}
      ${pl(
        [
          [10, 16],
          [44, 16],
          [80, 16],
          [116, 34],
          [150, 48],
        ],
        's-blue a-draw',
      )}${t(27, 12, '100%')}${t(70, 34, 'chance ↓')}${t(146, 40, '0%')}${t(80, 74, 'skill-up chance per craft', 't-muted', 'middle', 7.5)}`),
  orderBook: sv(
    `${ladder(3)}${t(156, 22, 'buy 40 →', 't-ink', 'end', 8)}${t(156, 34, 'cheapest first,', 't-muted', 'end', 7.5)}${t(156, 44, 'then pricier', 't-muted', 'end', 7.5)}${arrow(116, 66, 116, 50, 's-gold', 0.4)}`,
  ),
  lowestListing: sv(
    `${ladder(-1)}${r(44, 64, 30, 9, 'f-gold a-pulse')}${arrow(110, 68, 80, 68, 's-gold', 0.2)}${t(130, 66, 'you see', 't-ink', 'middle', 8)}${t(130, 75, 'this price', 't-ink', 'middle', 8)}`,
  ),
  median:
    sv(`<line x1="8" y1="44" x2="152" y2="44" class="s-muted1"/>${[16, 28, 38, 46, 56, 64, 74].map((x, i) => `<circle cx="${x}" cy="44" r="4" class="${i === 3 ? 'f-gold a-pulse' : 'f-blue a-fade'}"${d(i * 0.1)}/>`).join('')}
      <circle cx="146" cy="44" r="4" class="f-muted a-fade"${d(0.8)}/>${t(46, 30, 'median')}${t(156, 30, 'odd one', 't-muted', 'end')}${t(156, 60, 'ignored', 't-muted', 'end')}${t(46, 64, 'half below · half above', 't-muted', 'middle', 7.5)}`),
  thin: sv(`${r(20, 50, 14, 16, 'f-blue a-grow')}${r(38, 44, 14, 22, 'f-blue a-grow', d(0.15))}${r(56, 54, 14, 12, 'f-blue a-grow', d(0.3))}
      <line x1="14" y1="22" x2="150" y2="22" class="s-dash"/>${t(118, 18, 'you need', 't-ink', 'middle', 8)}${r(78, 22, 70, 44, 'f-warn a-fade', ` opacity=".25"${d(0.7)}`)}${t(113, 48, 'missing →', 't-ink', 'middle', 8)}${t(113, 58, 'priced at median', 't-muted', 'middle', 7.5)}${t(44, 76, 'listed', 't-muted', 'middle', 7.5)}`),
  ahCut:
    sv(`<circle cx="44" cy="40" r="22" class="f-gold"/><path d="M44,40 L44,18 A22,22 0 0 1 50.8,19.1 Z" class="f-bad a-fade"${d(0.5)}/>${t(44, 50, '95%', 't-dark', 'middle', 9)}
      ${arrow(70, 34, 100, 26, 's-muted', 0.6)}${t(104, 28, 'you 95%', 't-ink', 'start')}${arrow(70, 46, 100, 54, 's-muted', 0.8)}${t(104, 58, 'AH keeps 5%', 't-ink', 'start')}`),
  deposit:
    sv(`${coin(20, 40)}${arrow(28, 40, 52, 40)}${r(54, 28, 30, 24, 'f-panel s-muted1')}${t(69, 43, 'AH', 't-ink', 'middle', 8)}
      ${arrow(86, 34, 102, 24, 's-good', 0.4)}${t(105, 25, 'sold: back ✓', 't-ink', 'start', 7.5)}${arrow(86, 46, 102, 56, 's-bad', 0.7)}${t(105, 60, 'expired: lost ✗', 't-ink', 'start', 7.5)}`),
  sellWindow:
    sv(`<line x1="10" y1="40" x2="150" y2="40" class="s-muted1"/><rect x="10" y="26" width="90" height="28" rx="3" class="f-blue a-fade" opacity=".18"/>${t(55, 20, 'sell window (24 h)')}
      ${[18, 34, 50, 66, 82].map((x, i) => item(x, 35, 'f-good a-fade', d(i * 0.15))).join('')}${item(112, 35, 'f-muted', move(-20, 0, 1))}${item(128, 35, 'f-muted', move(-30, 0, 1.1))}
      ${t(55, 66, 'sold on the AH', 't-ink', 'middle', 8)}${t(125, 66, '→ vendor', 't-ink', 'middle', 8)}`),
  sellThrough: sv(
    `${Array.from({ length: 10 }, (_, i) => item(14 + i * 13.5, 30, i < 7 ? 'f-good a-fill' : 'f-line', i < 7 ? d(0.2 + i * 0.15) : '')).join('')}${t(80, 60, '7 of 10 sell in the window = 70%', 't-ink', 'middle', 8.5)}`,
  ),
  exactTracking:
    sv(`${r(10, 14, 62, 16, 'f-panel s-muted1')}${t(41, 25, '#2081 · 9h left', 't-ink', 'middle', 7)}${r(10, 34, 62, 16, 'f-panel s-muted1')}${t(41, 45, '#2082 · 20m left', 't-ink', 'middle', 7)}
      ${r(10, 54, 62, 16, 'f-panel s-muted1')}${t(41, 65, '#2083 · 6h left', 't-ink', 'middle', 7)}${arrow(76, 22, 96, 22, 's-good', 0.4)}${t(100, 25, 'gone → sold', 't-good', 'start', 7.5)}
      ${arrow(76, 42, 96, 42, 's-muted', 0.7)}${t(100, 45, 'gone → expired?', 't-muted', 'start', 7.5)}${t(100, 65, 'still listed', 't-muted', 'start', 7.5)}<line x1="10" y1="22" x2="72" y2="22" class="s-dash a-fade"${d(1)}/>`),
  saleRate:
    sv(`${Array.from({ length: 10 }, (_, i) => item(14 + i * 13.5, 24, i < 3 ? 'f-good a-fill' : 'f-line', i < 3 ? d(0.2 + i * 0.2) : '')).join('')}
      ${t(34, 52, 'sold', 't-good', 'middle', 8)}${t(110, 52, 'expired / cancelled', 't-muted', 'middle', 8)}${t(80, 72, '3 of 10 listings sell = 30%', 't-ink', 'middle', 8.5)}`),
  marketShare:
    sv(`${[0, 1, 2, 3, 4, 5, 6, 7].map((i) => item(12 + i * 12, 30, i < 2 ? 'f-gold a-pulse' : 'f-blue', i < 2 ? d(0.3) : '')).join('')}${t(24, 22, 'yours', 't-gold', 'middle', 7.5)}${t(86, 22, 'competing near the floor', 't-muted', 'middle', 7.5)}
      ${arrow(118, 34, 146, 34, 's-muted', 0.4)}${t(140, 52, '2 of 8', 't-gold', 'middle', 9)}${t(80, 72, 'you get ~25% of the buyers', 't-ink', 'middle', 8)}`),
  soldPerDay:
    sv(`${r(12, 26, 70, 28, 'f-panel s-muted1')}${t(47, 20, 'one day')}${[0, 1, 2, 3, 4].map((i) => item(18 + i * 12, 36, 'f-blue', move(90 - i * 12, 0, i * 0.25))).join('')}
      ${arrow(86, 40, 120, 40, 's-muted', 0.2)}${t(140, 44, '×N/day', 't-gold', 'middle', 9)}${t(80, 72, 'units bought per day on this realm', 't-muted', 'middle', 7.5)}`),
  tracked:
    sv(`${[0, 1, 2, 3].map((i) => r(10, 16 + i * 12, 40 + i * 8, 8, 'f-line')).join('')}<rect x="60" y="12" width="3" height="52" class="f-gold a-sweep" style="--dx:-52px"/>
      ${t(40, 76, 'tracked: each listing', 't-ink', 'middle', 7.5)}<g opacity=".55">${r(104, 24, 40, 30, 'f-line')}</g>${t(124, 44, '?', 't-ink', 'middle', 14)}${t(124, 76, 'estimate: totals', 't-muted', 'middle', 7.5)}`),
  expired:
    sv(`${r(12, 14, 56, 22, 'f-panel s-muted1 a-fadeout')}${t(40, 28, '24 h · unsold', 't-muted', 'middle', 7.5)}${t(40, 46, 'expired', 't-ink', 'middle', 8)}
      ${r(92, 14, 56, 22, 'f-panel s-muted1')}${t(120, 28, 'yours 12s', 't-ink', 'middle', 7.5)}${r(92, 44, 56, 22, 'f-panel s-gold a-move', ' style="--dx:0px;--dy:16px"')}${t(120, 58, 'new 11s', 't-gold', 'middle', 7.5)}${t(120, 76, 'undercut', 't-ink', 'middle', 8)}`),
  incomeCertainty:
    sv(`<path d="M30,66 A50,50 0 0 1 130,66" class="s-track"/><path d="M30,66 A50,50 0 0 1 110,26" class="s-good2 a-draw" pathLength="300"/>
      <line x1="80" y1="66" x2="80" y2="26" class="s-ink2 a-rot" style="--r0:-90deg;transform-origin:80px 66px;transform:rotate(55deg)"/>${t(80, 78, '≈ 80% of the "all sells" income', 't-muted', 'middle', 7.5)}`),
  percentile:
    sv(`<rect x="8" y="34" width="144" height="18" class="f-blue" opacity=".16"/>${t(10, 27.5, 'P90', 't-muted', 'start', 7)}${t(10, 61, 'P10', 't-muted', 'start', 7)}
      ${pl(priceLine, 's-blue a-draw')}<circle cx="150" cy="30" r="4" class="f-gold a-pulse"${d(1.4)}/>${t(156, 16, 'now: 85th percentile', 't-ink', 'end', 8)}${t(70, 74, 'cheap 10% · usual · expensive 10%', 't-muted', 'middle', 7.5)}`),
  volatility: sv(`${pl(
    [
      [8, 28],
      [30, 27],
      [52, 29],
      [74, 28],
      [96, 27],
      [118, 29],
      [150, 28],
    ],
    's-blue a-draw',
  )}${t(150, 18, 'calm 5%', 't-ink', 'end', 8)}
      ${pl(
        [
          [8, 62],
          [20, 48],
          [32, 70],
          [44, 50],
          [56, 72],
          [68, 46],
          [80, 66],
          [92, 52],
          [104, 74],
          [116, 48],
          [128, 68],
          [150, 52],
        ],
        's-warn2 a-draw',
        0.4,
      )}${t(150, 44, 'jumpy 40%', 't-ink', 'end', 8)}`),
  priceRisk:
    sv(`<line x1="10" y1="40" x2="120" y2="40" class="s-muted1"/>${t(60, 36, 'median 20g', 't-muted', 'middle', 7.5)}<rect x="10" y="24" width="110" height="32" class="f-blue a-fade" opacity=".16"/>
      ${arrow(128, 40, 128, 24, 's-gold', 0.4)}${arrow(128, 40, 128, 56, 's-gold', 0.4)}${t(156, 44, '±15%', 't-gold', 'end', 9)}${t(65, 72, 'usually 17g – 23g', 't-ink', 'middle', 8)}`),
  verdict: sv(
    `${r(8, 28, 44, 22, 'f-good a-pulse', ' opacity=".9"')}${t(30, 43, 'good', 't-dark', 'middle', 8.5)}${r(58, 28, 44, 22, 'f-line')}${t(80, 43, 'normal')}${r(108, 28, 44, 22, 'f-line')}${t(130, 43, 'wait')}${t(80, 70, 'cheaper than 75% of the time', 't-muted', 'middle', 7.5)}`,
  ),
  bestTime:
    sv(`<circle cx="48" cy="40" r="28" class="f-panel s-muted1"/><path d="M48,40 L28.2,20.2 A28,28 0 0 1 48,12 Z" class="f-good a-fade"${d(0.4)}/>
      ${t(48, 9, '0', 't-muted', 'middle', 7)}${t(72, 43, '6', 't-muted', 'middle', 7)}${t(48, 66, '12', 't-muted', 'middle', 7)}${t(24, 43, '18', 't-muted', 'middle', 7)}${t(118, 36, 'cheapest', 't-ink', 'middle', 8.5)}${t(118, 48, '21–00 h', 't-gold', 'middle', 9)}`),
  trend: sv(
    `${pl(
      [
        [8, 50],
        [30, 46],
        [52, 52],
        [74, 48],
        [96, 50],
      ],
      's-muted2 a-draw',
    )}${pl(
      [
        [96, 50],
        [118, 40],
        [134, 34],
        [150, 24],
      ],
      's-gold2 a-draw',
      0.6,
    )}${arrow(126, 46, 150, 26, 's-gold', 1)}${t(70, 72, 'last 3 days vs period: +12%', 't-ink', 'middle', 8)}`,
  ),
  anomaly: sv(`${[
    [14, 48],
    [30, 44],
    [46, 50],
    [62, 46],
    [78, 48],
  ]
    .map(([x, y], i) => r(x, y, 12, 64 - y, 'f-blue a-grow', d(i * 0.08)))
    .join('')}
      ${r(116, 10, 12, 54, 'f-warn a-grow', d(0.6))}${t(122, 7, '10g?', 't-ink', 'middle', 8)}<line x1="8" y1="40" x2="152" y2="40" class="s-dash a-fade"${d(1)}/>
      ${t(50, 36, 'usual price cap', 't-muted', 'middle', 7.5)}${t(80, 76, 'one odd listing ≠ the market', 't-ink', 'middle', 8)}`),
  spike: sv(`<rect x="8" y="30" width="144" height="20" class="f-blue" opacity=".16"/>${pl(
    [
      [8, 42],
      [30, 38],
      [44, 40],
      [56, 12],
      [68, 40],
      [92, 44],
      [108, 40],
      [120, 68],
      [132, 42],
      [152, 40],
    ],
    's-blue a-draw',
  )}
      ${t(56, 9, 'spike', 't-ink', 'middle', 8)}${t(120, 78, 'bargain', 't-ink', 'middle', 8)}`),
  intermediate:
    sv(`${item(14, 34, 'f-muted')}${t(18, 56, 'ore', 't-muted', 'middle', 7.5)}${arrow(28, 38, 54, 38, 's-muted', 0.2)}${item(60, 34, 'f-gold a-pulse', d(0.4))}${t(64, 56, 'bar')}${t(64, 26, 'intermediate', 't-gold', 'middle', 7.5)}
      ${arrow(74, 38, 100, 38, 's-muted', 0.6)}${item(106, 34, 'f-blue a-fade', d(0.8))}${t(110, 56, 'item', 't-muted', 'middle', 7.5)}`),
  leftover: sv(
    `${[0, 1, 2, 3].map((i) => item(14 + i * 12, 34, 'f-blue')).join('')}${arrow(64, 34, 92, 20, 's-muted', 0.2)}${t(96, 21, 'next step', 't-muted', 'start', 7.5)}${arrow(64, 44, 92, 58, 's-gold', 0.5)}${t(96, 61, 'left over → sell', 't-ink', 'start', 8)}`,
  ),
  provenSeller: sv(
    `${item(30, 32, 'f-blue')}<polyline points="44,38 50,44 62,28" class="s-good2 a-draw" pathLength="300"/>${coin(92, 40, move(0, 18, 0.5))}${arrow(92, 58, 92, 30, 's-gold', 0.5)}${t(126, 36, 'sells', 't-ink', 'middle', 8)}${t(126, 48, '≥ 1/day', 't-gold', 'middle', 9)}${t(80, 72, 'and worth more than its mats', 't-muted', 'middle', 7.5)}`,
  ),
  legacyPoint: sv(`${r(10, 38, 140, 8, 'f-line')}${r(10, 38, 140, 8, 'f-blue a-growx')}${[
    [80, 0.5],
    [115, 0.9],
    [150, 1.3],
  ]
    .map(
      ([x, dl]) =>
        `<path d="M${x},22 l3,6 6,1 -4.5,4 1,6 -5.5,-3 -5.5,3 1,-6 -4.5,-4 6,-1 z" class="f-gold a-pop"${d(dl)}/>`,
    )
    .join('')}
      ${t(10, 58, '1', 't-muted', 'start', 7.5)}${t(80, 58, '150')}${t(115, 58, '225')}${t(150, 58, '300', 't-ink', 'end')}${t(80, 74, '1 legacy point each – kept forever', 't-muted', 'middle', 7.5)}`),
  relevel: sv(
    `<path d="M40,58 A26,26 0 1 1 66,32" class="s-gold2 a-draw" pathLength="300"/>${arrow(60, 22, 66, 32, 's-gold', 1)}${t(66, 70, 'Alchemy 225 → 1 → 225', 't-ink', 'middle', 8)}${t(118, 36, 'slot used by', 't-muted', 'middle', 7.5)}${t(118, 47, 'another profession', 't-muted', 'middle', 7.5)}`,
  ),
  apiPoints: sv(
    `${r(30, 22, 90, 30, 'f-panel s-muted1')}${r(122, 31, 5, 12, 'f-muted')}${r(33, 25, 60, 24, 'f-good a-shrink')}<line x1="40" y1="20" x2="40" y2="56" class="s-bad2"/>${t(40, 66, 'reserve 50', 't-ink', 'middle', 7.5)}${t(75, 14, '3,000 points / hour', 't-muted', 'middle', 7.5)}`,
  ),
  snapshot:
    sv(`${[0, 1, 2, 3, 4].map((i) => r(14, 14 + i * 11, 80, 7, 'f-line')).join('')}<rect x="12" y="66" width="84" height="3" class="f-gold a-sweepy" style="--dy:-56px"/>
      <circle cx="128" cy="38" r="16" class="f-panel s-muted1"/><line x1="128" y1="38" x2="128" y2="26" class="s-ink1"/><line x1="128" y1="38" x2="137" y2="38" class="s-ink1"/>${t(128, 66, 'every hour', 't-ink', 'middle', 8)}`),
  netPerPoint: sv(
    `${coin(36, 34)}${coin(46, 40)}${coin(40, 46)}${t(80, 46, '÷', 't-ink', 'middle', 16)}<path d="M118,26 l4,8 8,1.5 -6,5.5 1.5,8 -7.5,-4 -7.5,4 1.5,-8 -6,-5.5 8,-1.5 z" class="f-gold a-pop"${d(0.3)}/>${t(80, 72, 'gold per legacy point', 't-muted', 'middle', 7.5)}`,
  ),
  craftTime:
    sv(`<path d="M26,14 h28 l-12,18 v4 l12,18 h-28 l12,-18 v-4 z" class="f-panel s-muted1"/><path d="M30,50 h20 l-10,-10 z" class="f-gold a-grow"/>
      ${t(66, 26, '×', 't-muted', 'middle', 12)}${[0, 1, 2].map((i) => item(78 + i * 13, 18, 'f-blue a-fade', d(0.2 + i * 0.25))).join('')}${t(98, 44, '5 s each', 't-muted', 'middle', 7.5)}${t(80, 70, '200 crafts × 5 s ≈ 17 min', 't-ink', 'middle', 8.5)}`),
  overtime:
    sv(`<rect x="10" y="50" width="140" height="10" class="f-line"/><rect x="10" y="50" width="70" height="10" class="f-blue a-growx" style="transform-origin:10px 55px"/>
      <rect x="80" y="50" width="28" height="10" class="f-gold a-growx" style="transform-origin:80px 55px"${d(0.6)}/>${t(45, 44, 'base 50%', 't-muted', 'middle', 7.5)}${t(96, 44, '+20', 't-gold', 'middle', 8.5)}
      ${t(80, 24, '5 points of Working Overtime', 't-ink', 'middle', 8)}${t(80, 74, 'skill-up chance 50% → 70%', 't-muted', 'middle', 7.5)}`),
  alchemyChecklist:
    sv(`${[0, 1, 2].map((i) => `<rect x="18" y="${14 + i * 18}" width="11" height="11" rx="2" class="f-panel s-muted1"/>${i < 2 ? `<polyline points="${20},${20 + i * 18} ${23},${23 + i * 18} ${28},${16 + i * 18}" class="s-good2 a-draw" pathLength="300"${d(0.3 + i * 0.3)}/>` : ''}<rect x="36" y="${16 + i * 18}" width="${[60, 48, 54][i]}" height="7" class="${i < 2 ? 'f-line' : 'f-blue'}"/>`).join('')}
      ${coin(124, 26)}${t(124, 44, 'locked', 't-muted', 'middle', 7.5)}${t(80, 74, 'ticked = bought, price locked', 't-muted', 'middle', 7.5)}`),
  alchemyPreset:
    sv(`${[0, 1, 2].map((i) => `<rect x="20" y="${16 + i * 16}" width="70" height="11" rx="3" class="${i === 1 ? 'f-blue a-pop' : 'f-line'}"${i === 1 ? d(0.4) : ''}/>`).join('')}
      ${t(55, 25, 'Raid night', 't-muted', 'middle', 7)}${t(55, 41, 'Leveling', 't-ink', 'middle', 7)}${t(55, 57, 'Farming', 't-muted', 'middle', 7)}${arrow(96, 38, 124, 38, 's-muted', 0.6)}${item(132, 32, 'f-gold a-fade', d(0.8))}${t(80, 76, 'saved for later sessions', 't-muted', 'middle', 7.5)}`),
  merchantFavor:
    sv(`<rect x="16" y="22" width="34" height="28" rx="3" class="f-panel s-muted1"/><line x1="16" y1="32" x2="50" y2="32" class="s-muted1"/>${item(28, 36, 'f-blue a-pop', d(0.2))}
      ${arrow(58, 36, 86, 36, 's-muted', 0.4)}<path d="M112,20 l5,10 11,1.6 -8,7.6 2,11 -10,-5.2 -10,5.2 2,-11 -8,-7.6 11,-1.6 z" class="f-gold a-pop"${d(0.7)}/>${coin(140, 46, move(0, 8, 0.9))}${t(80, 72, 'filled crate → favor + silver', 't-muted', 'middle', 7.5)}`),
  perfBonus:
    sv(`${[0, 1, 2].map((i) => `<rect x="${22 + i * 14}" y="20" width="10" height="30" rx="2" class="${'f-gold'} a-fade"${d(0.2 + i * 0.25)}/>`).join('')}${t(43, 62, '3 ranks', 't-muted', 'middle', 7.5)}
      ${t(84, 40, '→', 't-ink', 'middle', 14)}${t(122, 32, '15%', 't-gold', 'middle', 12)}${t(122, 48, '×2 favor', 't-ink', 'middle', 8.5)}${t(80, 76, 'average favor ×1.15', 't-muted', 'middle', 7.5)}`),
  favorPlanner:
    sv(`${[0, 1, 2, 3].map((i) => r(16, 14 + i * 13, [70, 56, 44, 30][i], 8, i === 0 ? 'f-gold a-growx' : 'f-blue a-growx', ` style="transform-origin:16px ${18 + i * 13}px;animation-delay:${0.15 * i}s"`)).join('')}
      ${arrow(96, 34, 118, 34, 's-muted', 0.6)}${coin(134, 34, move(0, 6, 0.8))}${t(80, 76, 'cheapest favor first', 't-muted', 'middle', 7.5)}`),
  alchemyPlanner:
    sv(`<path d="M30,18 h14 v12 l12,22 a6,6 0 0 1 -5,8 h-28 a6,6 0 0 1 -5,-8 l12,-22 z" class="f-panel s-muted1"/><path d="M22,48 h30 l3,6 a4,4 0 0 1 -4,5 h-28 a4,4 0 0 1 -4,-5 z" class="f-blue a-grow"/>
      ${arrow(66, 40, 94, 40, 's-muted', 0.3)}${[0, 1, 2].map((i) => `<rect x="100" y="${22 + i * 12}" width="34" height="7" class="f-line a-fade"${d(0.4 + i * 0.2)}/>`).join('')}${coin(146, 40, move(0, 10, 0.9))}${t(80, 74, 'pick potions → shopping list + best time to buy', 't-muted', 'middle', 7.5)}`),
  travel:
    sv(`<path d="M14,58 C44,58 40,22 76,22 S120,46 146,30" class="s-dash a-draw" pathLength="300"/>${item(8, 50, 'f-blue')}${t(14, 74, 'trainer / AH', 't-ink', 'start', 7.5)}
      ${item(140, 22, 'f-muted')}${t(146, 14, 'vendor', 't-muted', 'middle', 7.5)}<path d="M70,14 l12,12 M82,14 l-12,12" class="s-bad2 a-pop"${d(0.6)}/>${t(110, 74, 'no trip by default', 't-muted', 'middle', 7.5)}`),
  timeValue:
    sv(`<circle cx="40" cy="38" r="20" class="f-panel s-muted1"/><line x1="40" y1="38" x2="40" y2="24" class="s-ink1"/><line x1="40" y1="38" x2="50" y2="38" class="s-ink1"/>
      ${t(76, 42, '=', 't-ink', 'middle', 14)}${coin(100, 38, move(-20, 0, 0.3))}${coin(114, 38, move(-30, 0, 0.5))}${t(130, 42, '?', 't-gold', 'start', 12)}${t(80, 72, '1 hour of crafting is worth …', 't-muted', 'middle', 7.5)}`),
  goldPerHour:
    sv(`${item(16, 30, 'f-blue')}${t(40, 38, '+', 't-ink', 'middle', 12)}${coin(56, 34)}${t(76, 38, '÷', 't-ink', 'middle', 12)}<circle cx="100" cy="34" r="10" class="f-panel s-muted1"/><line x1="100" y1="34" x2="100" y2="27" class="s-ink1"/>
      ${arrow(116, 34, 132, 34, 's-gold', 0.4)}${t(146, 38, 'g/h', 't-gold', 'middle', 9)}${t(80, 68, 'profit per craft ÷ cast time', 't-muted', 'middle', 7.5)}`),
  plan: sv(
    `${[0, 1, 2, 3].map((i) => r(14 + i * 34, 58 - i * 14, 34, 6, 'f-blue a-fade', d(i * 0.25)) + t(31 + i * 34, 52 - i * 14, ['recipe A', 'recipe B', 'recipe C', 'recipe D'][i], 't-muted', 'middle', 7)).join('')}${t(146, 76, 'skill →', 't-muted', 'end', 7.5)}`,
  ),
  // ---- auction houses ----
  auctionHouse:
    sv(`${r(14, 14, 56, 30, 'f-panel s-muted1')}${t(42, 27, 'Alliance', 't-ink', 'middle', 8)}${t(42, 38, 'cut 5%', 't-muted', 'middle', 7.5)}
      ${r(90, 14, 56, 30, 'f-panel s-gold a-pop', d(0.3))}${t(118, 27, 'Blackwater', 't-gold', 'middle', 8)}${t(118, 38, 'cut 15%', 't-muted', 'middle', 7.5)}
      ${arrow(118, 47, 118, 60, 's-gold', 0.7)}${t(80, 72, 'picked house → every tab follows', 't-muted', 'middle', 7.5)}`),
  betterAt:
    sv(`${r(14, 40, 30, 22, 'f-blue a-grow')}${t(29, 74, 'here 10s', 't-muted', 'middle', 7.5)}${r(64, 24, 30, 38, 'f-good a-grow', d(0.4))}${t(79, 74, 'other 14s', 't-ink', 'middle', 7.5)}
      <line x1="44" y1="24" x2="64" y2="24" class="s-dash a-fade"${d(1)}/><line x1="44" y1="40" x2="56" y2="40" class="s-dash a-fade"${d(1)}/>
      <line x1="52" y1="24" x2="52" y2="40" class="s-gold a-fade"${d(1)}/>${t(124, 36, '+4s / unit', 't-gold', 'middle', 9)}${t(124, 48, 'after its cut', 't-muted', 'middle', 7.5)}`),
  crossHouse:
    sv(`${r(8, 22, 44, 26, 'f-panel s-muted1')}${t(30, 33, 'house A', 't-muted', 'middle', 7.5)}${t(30, 43, 'buy 8s', 't-ink', 'middle', 8)}
      ${item(60, 30, 'f-blue', move(-36, 0, 0.2))}${arrow(72, 35, 102, 35, 's-gold', 0.5)}
      ${r(108, 22, 44, 26, 'f-panel s-gold')}${t(130, 33, 'house B', 't-muted', 'middle', 7.5)}${t(130, 43, 'nets 12s', 't-good', 'middle', 8)}
      ${t(80, 70, '+4s each × what B sells per day', 't-muted', 'middle', 7.5)}`),
  ahBest:
    sv(`${[0, 1, 2].map((i) => r(14, 14 + i * 16, 60, 9, 'f-line') + t(86, 22 + i * 16, ['A 3s', 'N 2s', 'A 5s'][i], 't-ink', 'start', 8) + `<circle cx="122" cy="${18 + i * 16}" r="4" class="${i === 1 ? 'f-gold' : 'f-blue'} a-pop"${d(0.3 + 0.3 * i)}/>`).join('')}
      ${t(132, 21, 'Alliance', 't-muted', 'start', 7)}${t(132, 37, 'Neutral', 't-muted', 'start', 7)}${t(80, 72, 'each line bought where cheapest', 't-muted', 'middle', 7.5)}`),
  profitPerDay:
    sv(`${coin(20, 34)}${t(20, 54, 'margin', 't-muted', 'middle', 7.5)}${t(40, 38, '×', 't-ink', 'middle', 12)}
      ${[0, 1, 2, 3, 4, 5].map((i) => item(52 + (i % 3) * 11, 24 + Math.floor(i / 3) * 11, 'f-blue a-pop', d(0.15 * i))).join('')}${t(68, 54, 'sold / day', 't-muted', 'middle', 7.5)}
      ${t(96, 38, '=', 't-ink', 'middle', 12)}${t(128, 38, '12s/day', 't-gold', 'middle', 10)}${t(80, 72, 'after the AH cut and materials', 't-muted', 'middle', 7.5)}`),
  youPerDay:
    sv(`${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => `<circle cx="${14 + i * 10}" cy="22" r="3.5" class="${i < 3 ? 'f-gold a-pop' : 'f-muted'}"${i < 3 ? d(0.2 * i) : ''}/>`).join('')}
      ${t(56, 12, 'buyers today', 't-muted', 'middle', 7.5)}${t(34, 40, 'your share', 't-gold', 'middle', 7.5)}${arrow(112, 22, 130, 22, 's-gold', 0.8)}${t(144, 26, '3/day', 't-ink', 'middle', 8.5)}
      ${r(14, 50, 90, 8, 'f-line')}${r(14, 50, 50, 8, 'f-blue a-growx', d(0.4))}${t(110, 57, 'max 5 posted', 't-muted', 'start', 7.5)}${t(80, 74, 'capped by the sale rate', 't-muted', 'middle', 7.5)}`),
  // ---- enchants ----
  enchantPlanner:
    sv(`${r(10, 24, 24, 24, 'f-panel s-gold')}<path d="M22,30 l2,5 5,1 -5,2 -2,5 -2,-5 -5,-2 5,-1 z" class="f-gold a-pulse"/>${arrow(38, 36, 56, 36, 's-muted', 0.2)}
      ${[0, 1, 2].map((i) => r(62, 16 + i * 16, [64, 44, 20][i], 9, 'f-blue a-growx', d(0.3 + 0.25 * i)) + t(132, 24 + i * 16, ['+12 pts', '+8', '+3'][i], i ? 't-muted' : 't-gold', 'start', 8)).join('')}
      ${t(80, 74, 'ranked by your stat weights', 't-muted', 'middle', 7.5)}`),
  totalGain:
    sv(`${[0, 1, 2].map((i) => r(14 + i * 26, 30, 20, 9, 'f-blue a-fade', d(0.2 * i)) + t(24 + i * 26, 26, ['+12', '+8', '+5'][i], 't-muted', 'middle', 7.5)).join('')}
      ${t(96, 38, '=', 't-ink', 'middle', 12)}${r(108, 30, 44, 9, 'f-good a-growx', d(0.8))}${t(130, 26, '+25 pts', 't-gold', 'middle', 8.5)}
      ${t(80, 62, 'every picked enchant’s gain', 't-muted', 'middle', 7.5)}${t(80, 73, 'over what is on the item', 't-muted', 'middle', 7.5)}`),
  // ---- transmutes ----
  transmute:
    sv(`<path d="M18,22 h10 v10 l10,18 h-30 l10,-18 z" class="f-panel s-muted1"/><path d="M12,44 h22 l4,6 h-30 z" class="f-good a-fade"/>
      ${t(23, 64, 'cost 1.2g', 't-muted', 'middle', 7.5)}${arrow(44, 38, 66, 38, 's-muted', 0.3)}${item(70, 33, 'f-gold a-pop', d(0.5))}
      ${t(75, 64, 'sells 1.8g', 't-muted', 'middle', 7.5)}${arrow(86, 38, 108, 38, 's-gold', 0.8)}${t(132, 42, '+0.6g', 't-good', 'middle', 10)}${t(80, 76, 'per cast, after the AH cut', 't-muted', 'middle', 7.5)}`),
  transmuteInput:
    sv(`${r(10, 12, 64, 42, 'f-panel s-muted1')}${t(42, 24, 'Buy', 't-ink', 'middle', 8.5)}${t(42, 36, 'AH price now', 't-muted', 'middle', 7.5)}${coin(42, 46, move(0, -6, 0.2))}
      ${r(86, 12, 64, 42, 'f-panel s-gold a-fade', d(0.4))}${t(118, 24, 'Own mats', 't-gold', 'middle', 8.5)}${t(118, 36, 'what selling earns', 't-muted', 'middle', 7.5)}${item(113, 42, 'f-blue')}
      ${t(80, 70, 'the real cost of using them', 't-muted', 'middle', 7.5)}`),
  transmuteSmelt:
    sv(`<path d="M12,40 l8,-10 h10 l6,8 -6,8 h-12 z" class="f-muted"/>${t(24, 58, 'ore 4s', 't-ink', 'middle', 8)}${arrow(40, 38, 58, 38, 's-muted', 0.2)}
      <path d="M68,46 q-6,-10 2,-18 q0,8 6,8 q2,-6 0,-10 q10,8 4,20 z" class="f-orange a-pulse"/>${arrow(84, 38, 102, 38, 's-gold', 0.5)}
      ${r(106, 32, 26, 10, 'f-grey a-pop', d(0.7))}${t(120, 58, 'bar', 't-ink', 'middle', 8)}${t(80, 74, 'cheaper of bar 6s or ore + smelt', 't-muted', 'middle', 7.5)}`),
  transmuteDetails: sv(`${pl(
    priceLine.map(([x, y]) => [x * 0.55 + 4, y * 0.6 + 4] as Pt),
    's-blue a-draw',
  )}${t(46, 46, '14-day profit / cast', 't-muted', 'middle', 7.5)}
      <circle cx="122" cy="24" r="13" class="f-panel s-muted1"/><line x1="122" y1="24" x2="122" y2="15" class="s-ink1"/><line x1="122" y1="24" x2="129" y2="27" class="s-ink1 a-fade"/>
      ${t(122, 48, 'best hours', 't-muted', 'middle', 7.5)}${r(14, 56, 60, 9, 'f-good a-growx', d(0.5))}${t(80, 64, 'batch 8 · post 1.9g', 't-ink', 'start', 7.5)}`),
  transmuteRing: sv(
    `${(['Air', 'Fire', 'Earth', 'Water'] as const)
      .map((n, i) => {
        const a = (i * Math.PI) / 2 - Math.PI / 2
        const x = 80 + Math.cos(a) * 28
        const y = 36 + Math.sin(a) * 22
        return `<circle cx="${x}" cy="${y}" r="9" class="${['f-muted', 'f-orange', 'f-good', 'f-blue'][i]} a-pop"${d(0.2 * i)}/>${t(x + (i === 3 ? -13 : 13), y + 3, n, 't-ink', i === 3 ? 'end' : 'start', 7.5)}`
      })
      .join(
        '',
      )}<circle cx="80" cy="36" r="18" class="s-dash a-fade" fill="none"${d(0.9)}/>${t(80, 39, '↻', 't-gold', 'middle', 9)}${t(80, 77, 'ranked by profit per cast', 't-muted', 'middle', 7.5)}`,
  ),
  // ---- watchlist ----
  watch: sv(`${pl(
    priceLine.map(([x, y]) => [x * 0.75 + 6, y + 4] as Pt),
    's-blue a-draw',
  )}<line x1="8" y1="46" x2="124" y2="46" class="s-dash"/>${t(10, 42, 'target 40s', 't-muted', 'start', 7.5)}
      <path d="M140,22 q0,-10 8,-10 q8,0 8,10 v8 l3,4 h-22 l3,-4 z" class="f-gold a-pulse"/><circle cx="148" cy="38" r="2.5" class="f-gold"/>
      ${t(80, 74, 'alert when the price crosses your rule', 't-muted', 'middle', 7.5)}`),
  // ---- gear (GearQuest) ----
  gqScore:
    sv(`${[90, 70, 40, 85, 60].map((v, i) => r(12 + i * 14, 62 - v * 0.44, 10, v * 0.44, 'f-blue a-grow', d(0.12 * i))).join('')}${t(43, 74, 'slots 0–100', 't-muted', 'middle', 7.5)}
      <line x1="10" y1="${62 - 69 * 0.44}" x2="82" y2="${62 - 69 * 0.44}" class="s-gold a-fade"${d(0.8)}/>${t(122, 36, '69', 't-gold', 'middle', 18)}${t(122, 52, 'average', 't-muted', 'middle', 7.5)}`),
  gqLongTerm:
    sv(`${r(10, 16, 140, 10, 'f-line')}${r(10, 16, 140, 10, 'f-good a-growx', ' opacity=".35"')}${t(12, 12, 'within 90% of the best', 't-muted', 'start', 7.5)}
      ${[0, 1, 2, 3, 4, 5].map((i) => r(14 + i * 22, 36, 18, 10, 'f-gold a-fade', d(0.15 * i))).join('')}${t(80, 58, 'L30 → L35: stays near the top', 't-ink', 'middle', 7.5)}
      ${t(80, 72, '⏳ 6 levels', 't-gold', 'middle', 9)}`),
  gqGain:
    sv(`${t(52, 42, '+42', 't-gold', 'middle', 22)}${t(52, 56, 'addon pts', 't-muted', 'middle', 7.5)}<line x1="96" y1="16" x2="96" y2="60" class="s-muted1"/>
      ${r(106, 40, 40, 8, 'f-line')}${r(106, 40, 12, 8, 'f-good a-growx', d(0.5))}${t(126, 34, 'GS +3', 't-good', 'middle', 9)}${t(126, 60, 'of 0–100', 't-muted', 'middle', 7.5)}`),
  gqAh: sv(`${[0, 1, 2].map((i) => item(12, 14 + i * 17, ['f-blue', 'f-good', 'f-muted'][i]) + coin(36, 18.5 + i * 17) + t(46, 22 + i * 17, ['9s', '30s', '2g'][i], 't-muted', 'start', 7.5) + r(76, 14 + i * 17, [60, 42, 14][i], 9, 'f-gold a-growx', d(0.25 * i))).join('')}
      ${t(80, 74, 'listed now · ranked by gain per gold', 't-muted', 'middle', 7.5)}`),
}
