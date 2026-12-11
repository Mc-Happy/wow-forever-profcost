// Estimator results: collapsible sections with a section menu (scroll-spy) - overview, about & compare, price risk,
// proven sellers, one section per run, Auctionator export.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { auctionatorList } from '../../domain/auctionator'
import { profName } from '../../domain/names'
import { provenSellers } from '../../domain/proven'
import { basketRisk } from '../../domain/risk'
import type { Mode } from '../../domain/types'
import { setPref, useApp } from '../../state/app'
import { ls } from '../../state/storage'
import { Money, timeTxt } from '../format'
import { copyText, Tip, VerdictTag } from '../primitives'
import { useSortable } from '../useSortable'
import { aboutTitle, PlanAbout } from './PlanAbout'
import { PriceRisk, riskTitle } from './PriceRisk'
import { Proven, provenTitle } from './Proven'
import { RunSection, runTitle } from './RunSection'
import { Cards, runFlags, SummaryTable } from './Summary'
import { Notes } from '../blocks'

interface Sec {
  id: string
  label: string
  title: ReactNode
  cls?: string
  navKey?: ReactNode
  key?: ReactNode
  body: ReactNode
  open?: boolean
}

const sectionOpen = (id: string, dflt = true) => {
  const v = ls.get(`profcost.sec.${id}`)
  return v == null ? dflt : v === '1'
}

function Collapsible({ sec }: { sec: Sec }) {
  return (
    <section className={`block ${sec.cls ?? ''} sec`.replace('  ', ' ')} id={`sec-${sec.id}`}>
      <details
        data-sec={sec.id}
        open={sectionOpen(sec.id, sec.open ?? true)}
        onToggle={(e) => ls.set(`profcost.sec.${sec.id}`, (e.currentTarget as HTMLDetailsElement).open ? '1' : '0')}
      >
        <summary>
          <h2>{sec.title}</h2>
          {sec.key ? <span className="sec-key">{sec.key}</span> : null}
        </summary>
        <div className="sec-body">{sec.body}</div>
      </details>
    </section>
  )
}

function SecNav({ sections }: { sections: Sec[] }) {
  const [active, setActive] = useState<string | null>(null)
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return
    const vis = new Map<string, number | null>()
    const spy = new IntersectionObserver(
      (entries) => {
        for (const en of entries) vis.set(en.target.id, en.isIntersecting ? en.boundingClientRect.top : null)
        const top = [...vis].filter(([, v]) => v != null).sort((a, b) => (a[1] as number) - (b[1] as number))[0]
        if (top) setActive(top[0])
      },
      { rootMargin: '-70px 0px -55% 0px' },
    )
    document.querySelectorAll('#results section.sec').forEach((s) => spy.observe(s))
    return () => spy.disconnect()
  }, [sections])
  const go = (id: string) => {
    const d = document.querySelector<HTMLDetailsElement>(`[data-sec="${id}"]`)
    if (d && !d.open) d.open = true
    document.getElementById(`sec-${id}`)?.scrollIntoView({
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'start',
    })
  }
  const all = (open: boolean) =>
    document.querySelectorAll<HTMLDetailsElement>('#results details[data-sec]').forEach((d) => (d.open = open))
  return (
    <nav className="secnav" id="secnav" aria-label="Sections">
      {sections.map((s) => (
        <a
          key={s.id}
          href={`#sec-${s.id}`}
          className={active === `sec-${s.id}` ? 'active' : undefined}
          onClick={(e) => {
            e.preventDefault()
            go(s.id)
          }}
        >
          <span>{s.label}</span>
          {s.navKey ? <span className="k">{s.navKey}</span> : null}
        </a>
      ))}
      <div className="navtools">
        <button type="button" className="secondary" onClick={() => all(true)}>
          Expand all
        </button>
        <button type="button" className="secondary" onClick={() => all(false)}>
          Collapse all
        </button>
      </div>
    </nav>
  )
}

function ExportSection({ m }: { m: Mode }) {
  const { runs, aucMaxPrice } = useApp()
  const ta = useRef<HTMLTextAreaElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  if (!runs) return null
  const text = runs.map((rn) => auctionatorList(rn, m, { maxPrice: aucMaxPrice })).join('\n')
  return (
    <>
      <div className="row auc-actions">
        <button type="button" ref={btn} onClick={() => copyText(text, ta.current, btn.current)}>
          Copy all shopping lists for Auctionator
        </button>
        <label className="inline">
          <input type="checkbox" checked={aucMaxPrice} onChange={(e) => setPref('aucMaxPrice', e.target.checked)} /> Max
          price = highest price used in the estimate
        </label>
      </div>
      <textarea readOnly rows={3} ref={ta} value={text} />
      <ol className="steps">
        <li>
          In game open the Auction House → <b>Auctionator</b> → <b>Shopping</b>.
        </li>
        <li>
          Press <b>Import</b>, paste, OK: each section becomes its own list.
        </li>
      </ol>
      <Notes
        open
        items={[
          <>
            AH items only, with quantities from the <b>{m}</b> estimate.
          </>,
          'Vendor materials are not included.',
        ]}
      />
    </>
  )
}

export function Results() {
  const { runs, viewMode: m, dataVersion, set } = useApp()
  const root = useRef<HTMLDivElement>(null)
  useSortable(root, [runs, m, dataVersion])
  if (!runs)
    return (
      <div id="results">
        <div className="empty-state">
          <h2>
            Pick a profession and press <b>Calculate</b>
          </h2>
          <ul className="empty-points">
            <li>The cheapest way to level it in your Alchemy slot</li>
            <li>Materials, recipes and training, minus what you sell afterwards</li>
            <li>Price risk, the best time to buy and recipes that sell well</li>
          </ul>
          <p className="muted small">
            Press <b>?</b> (top right) for every term.
          </p>
        </div>
      </div>
    )
  const t = (mm: Mode) => runs.reduce((a, rn) => a + rn.cost[mm].totals.net, 0)
  const risk = basketRisk(runs, m)
  const flags = runFlags(runs)
  const proven = provenSellers(runs[0])
  const opt = aboutTitle(runs[0])
  const rTitle = riskTitle(runs, m)
  const sections: Sec[] = [
    {
      id: 'overview',
      label: 'Overview',
      title: (
        <>
          Overview <Tip k="net" />
        </>
      ),
      navKey: <Money c={t('typical')} />,
      key: <Money c={t('typical')} />,
      body: (
        <>
          <Cards runs={runs} />
          {flags.length ? (
            <div className="warnings">
              <ul>
                {flags.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="mode-switch-row">
            <b>Detail tables use:</b>
            <span className="mode-switch">
              <label className="inline">
                <input
                  type="radio"
                  name="viewMode"
                  value="typical"
                  checked={m === 'typical'}
                  onChange={() => set({ viewMode: 'typical' })}
                />{' '}
                Typical crafts
              </label>
              <label className="inline">
                <input
                  type="radio"
                  name="viewMode"
                  value="safe"
                  checked={m === 'safe'}
                  onChange={() => set({ viewMode: 'safe' })}
                />{' '}
                Safe crafts
              </label>
            </span>{' '}
            <Tip k="typicalSafe" />
          </div>
          <SummaryTable runs={runs} />
        </>
      ),
    },
    {
      id: 'about',
      label: 'About & compare',
      cls: 'plan-about',
      title: (
        <>
          About this plan: {opt.label} <Tip k="plan" />
        </>
      ),
      body: <PlanAbout rn={runs[0]} />,
    },
    ...(rTitle
      ? [
          {
            id: 'risk',
            label: 'Price risk',
            cls: risk?.stats ? 'price-risk' : '',
            title: rTitle,
            navKey: risk?.verdict ? <VerdictTag r={risk} short /> : undefined,
            body: <PriceRisk runs={runs} m={m} />,
          },
        ]
      : []),
    {
      id: 'proven',
      label: 'Proven sellers',
      title: provenTitle(runs[0], proven),
      navKey: proven.length ? String(Math.min(25, proven.length)) : undefined,
      body: <Proven rn={runs[0]} rows={proven} />,
      open: false,
    },
    ...runs.map((rn, i) => ({
      id: `run${i}`,
      label: `${profName(rn.profId)}${rn.relevel ? ' re-level' : ''} ${rn.plan.from}→${rn.plan.to}`,
      title: runTitle(rn),
      navKey: <Money c={rn.cost[m].totals.net} />,
      key: (
        <>
          net <Money c={rn.cost[m].totals.net} /> ·{' '}
          {timeTxt({ sec: rn.cost[m].totals.timeSec, known: rn.cost[m].totals.timeKnown })}
        </>
      ),
      body: <RunSection rn={rn} m={m} open={i === 0} />,
    })),
    {
      id: 'export',
      label: 'Auctionator export',
      cls: 'auc-all',
      title: 'Auctionator export',
      body: <ExportSection m={m} />,
    },
  ]
  return (
    <>
      <SecNav sections={sections} />
      <div id="results" ref={root} key={`${dataVersion}-${m}`}>
        {sections.map((s) => (
          <Collapsible key={s.id} sec={s} />
        ))}
      </div>
    </>
  )
}
