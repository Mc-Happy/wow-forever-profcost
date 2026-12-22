// Page shell: header (hub nav, status, view options, help), character hero, the hub's tool pills, tool panes, footer,
// overlays. Tools stay the old tab ids (`#tab=…` links keep working); hubs group them.
import { lazy, Suspense, useEffect, useState } from 'react'
import { hubOf, rememberTool, useApp, type Tab } from './state/app'
import { useCharacter } from './state/character'
import { useParty } from './state/party'
import { source } from './state/source'
import { CompanionTip } from './ui/Companion'

// secondary tabs load on first visit (smaller first download)
const AlchemyTab = lazy(() => import('./ui/alchemy/AlchemyTab').then((m) => ({ default: m.AlchemyTab })))
const FavorTab = lazy(() => import('./ui/favor/FavorTab').then((m) => ({ default: m.FavorTab })))
const OverviewTab = lazy(() => import('./ui/character/Overview').then((m) => ({ default: m.OverviewTab })))
const EnchantTab = lazy(() => import('./ui/enchants/EnchantTab').then((m) => ({ default: m.EnchantTab })))
const TransmuteTab = lazy(() => import('./ui/transmute/TransmuteTab').then((m) => ({ default: m.TransmuteTab })))
const LegacyTab = lazy(() => import('./ui/legacy/LegacyTab').then((m) => ({ default: m.LegacyTab })))
const SellersTab = lazy(() => import('./ui/sellers/SellersTab').then((m) => ({ default: m.SellersTab })))
const Roster = lazy(() => import('./ui/party/Roster').then((m) => ({ default: m.Roster })))
const PartyCrafters = lazy(() => import('./ui/party/Crafters').then((m) => ({ default: m.Crafters })))
const PartyEnchants = lazy(() => import('./ui/party/PartyEnchants').then((m) => ({ default: m.PartyEnchants })))
const PartyQuests = lazy(() => import('./ui/party/QuestsPage').then((m) => ({ default: m.QuestsPage })))
const PartyDungeons = lazy(() => import('./ui/party/Dungeons').then((m) => ({ default: m.Dungeons })))
const PartyMats = lazy(() => import('./ui/party/MatsKit').then((m) => ({ default: m.MatsKit })))
const GearTab = lazy(() => import('./ui/gear/GearTab').then((m) => ({ default: m.GearTab })))
const WatchTab = lazy(() => import('./ui/watch/WatchTab').then((m) => ({ default: m.WatchTab })))
import { initHouses, watchHouseForm } from './services/houses'
import { openWatchHash, startWatch } from './services/watch'
import { calculate } from './ui/estimator/actions'
import { useHouseReload } from './ui/useHouseReload'
import { Results } from './ui/estimator/Results'
import { Emblem } from './ui/Band'
import { CharacterHero } from './ui/shell/CharacterHero'
import { Controls, InputsSummary } from './ui/shell/Controls'
import { Drawer } from './ui/shell/Drawer'
import { openItem } from './ui/shell/ItemDrawer'
import { SiteHeader } from './ui/shell/SiteHeader'
import { refreshStatus } from './ui/shell/Status'
import { StatusToast } from './ui/shell/StatusToast'
import { ToolPills } from './ui/shell/ToolPills'
import { Tooltip } from './ui/shell/Tooltip'

declare global {
  interface Window {
    $WowheadPower?: { refreshLinks?: () => void }
    WH?: { Tooltips?: { refreshLinks?: () => void } }
  }
}

export default function App() {
  const { tab, inputsCollapsed, compact, dataVersion, runs } = useApp()
  const src = source()
  // the Estimator's results follow the auction house picker (recalculated in the background)
  useHouseReload(() => calculate(false, true), !!runs)
  useHouseReload(refreshStatus, true) // status pills / data drawer show the picked house
  // the URL and the hub's remembered tool follow the open tool (whoever switched it)
  useEffect(() => {
    const h = new URLSearchParams(location.hash.slice(1))
    h.set('tab', tab)
    h.delete('hub')
    history.replaceState(null, '', `#${h}`)
    rememberTool(tab)
    document.body.dataset.hub = hubOf(tab)
  }, [tab])
  useEffect(() => {
    document.body.classList.toggle('compact', compact)
  }, [compact])
  useEffect(() => {
    void initHouses().then(refreshStatus)
    if (useCharacter.getState().name) void useCharacter.getState().load() // the saved character
    void useParty.getState().loadAll() // party members (hero switch, party crafters in the Enchants tab)
    const stopHouses = watchHouseForm()
    const t = setInterval(refreshStatus, 60000)
    startWatch() // watchlist checks + notifications run whichever tab is open
    openWatchHash(location.hash)
    // item links open the item drawer (a modified click opens Wowhead as usual)
    const click = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.('a[data-item]') as HTMLAnchorElement | null
      // defaultPrevented: a component used the click itself (a Gear tab paper-doll icon opens its upgrade card)
      if (!a || e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return
      e.preventDefault()
      void openItem(Number(a.dataset.item))
    }
    const calc = (e: Event) => void calculate(!!(e as CustomEvent).detail?.refresh)
    // ⚙ view menu: close on outside click
    const menuClick = (e: MouseEvent) => {
      const vm = document.getElementById('viewMenu') as HTMLDetailsElement | null
      if (vm?.open && !vm.contains(e.target as Node)) vm.open = false
    }
    document.addEventListener('click', click)
    document.addEventListener('click', menuClick)
    window.addEventListener('profcost:calculate', calc)
    return () => {
      stopHouses()
      clearInterval(t)
      document.removeEventListener('click', click)
      document.removeEventListener('click', menuClick)
      window.removeEventListener('profcost:calculate', calc)
    }
  }, [])
  // sticky offsets follow the (wrapping) header height
  useEffect(() => {
    const hdr = document.getElementById('topbar')
    if (!hdr) return
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty('--hdr-h', `${hdr.offsetHeight}px`))
    ro.observe(hdr)
    return () => ro.disconnect()
  }, [])
  // Wowhead tooltips: re-scan links after every render that can add some
  useEffect(() => {
    window.$WowheadPower?.refreshLinks?.()
    window.WH?.Tooltips?.refreshLinks?.()
  })
  // a tab stays mounted once visited, so its state survives switching tabs
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set([tab]))
  if (!visited.has(tab)) setVisited(new Set([...visited, tab])) // adjust state while rendering (no effect needed)
  const pane = (t: Tab, node: React.ReactNode) =>
    visited.has(t) ? <Suspense fallback={<p className="muted">Loading…</p>}>{node}</Suspense> : null
  const collapsed = tab === 'estimator' && inputsCollapsed && !!runs
  return (
    <>
      <SiteHeader />
      <StatusToast />
      <CharacterHero />
      <ToolPills />
      <main>
        {collapsed ? <InputsSummary /> : <Controls />}
        <div className="tabpane" id="tab-estimator" hidden={tab !== 'estimator'}>
          <div className="est-layout">
            <Results />
          </div>
        </div>
        <div className="tabpane" id="tab-legacy" hidden={tab !== 'legacy'}>
          {pane('legacy', <LegacyTab />)}
        </div>
        <div className="tabpane" id="tab-sellers" hidden={tab !== 'sellers'}>
          {pane('sellers', <SellersTab />)}
        </div>
        <div className="tabpane" id="tab-alchemy" hidden={tab !== 'alchemy'}>
          {pane('alchemy', <AlchemyTab />)}
        </div>
        <div className="tabpane" id="tab-favor" hidden={tab !== 'favor'}>
          {pane('favor', <FavorTab />)}
        </div>
        <div className="tabpane" id="tab-overview" hidden={tab !== 'overview'}>
          {pane('overview', <OverviewTab />)}
        </div>
        <div className="tabpane" id="tab-enchants" hidden={tab !== 'enchants'}>
          {pane('enchants', <EnchantTab />)}
        </div>
        <div className="tabpane" id="tab-gear" hidden={tab !== 'gear'}>
          {pane('gear', <GearTab />)}
        </div>
        <div className="tabpane" id="tab-transmute" hidden={tab !== 'transmute'}>
          {pane('transmute', <TransmuteTab />)}
        </div>
        <div className="tabpane" id="tab-watch" hidden={tab !== 'watch'}>
          {pane('watch', <WatchTab />)}
        </div>
        <div className="tabpane" id="tab-party" hidden={tab !== 'party'}>
          {pane('party', <Roster />)}
        </div>
        <div className="tabpane" id="tab-partyCrafters" hidden={tab !== 'partyCrafters'}>
          {pane('partyCrafters', <PartyCrafters />)}
        </div>
        <div className="tabpane" id="tab-partyEnchants" hidden={tab !== 'partyEnchants'}>
          {pane('partyEnchants', <PartyEnchants />)}
        </div>
        <div className="tabpane" id="tab-partyMats" hidden={tab !== 'partyMats'}>
          {pane('partyMats', <PartyMats />)}
        </div>
        <div className="tabpane" id="tab-partyQuests" hidden={tab !== 'partyQuests'}>
          {pane('partyQuests', <PartyQuests />)}
        </div>
        <div className="tabpane" id="tab-partyDungeons" hidden={tab !== 'partyDungeons'}>
          {pane('partyDungeons', <PartyDungeons />)}
        </div>
      </main>
      <footer className="site-foot small muted" data-version={dataVersion}>
        <Emblem size={36} />
        <div>
          <p>
            A community-made, unofficial toolkit for <b>WoW Forever</b>.
          </p>
          Item and recipe data:{' '}
          <a href="https://www.wowhead.com/forever" rel="noopener">
            Wowhead
          </a>{' '}
          · Prices:{' '}
          <a href="https://undermine.exchange" rel="noopener">
            Undermine Exchange
          </a>{' '}
          and the Blizzard Battle.net API · World of Warcraft is a trademark of Blizzard Entertainment, Inc. This fan
          tool is not affiliated with or endorsed by Blizzard.
          {src.isStatic && src.builtAt ? (
            <span> · Static snapshot built {new Date(src.builtAt).toLocaleString()}.</span>
          ) : null}
        </div>
      </footer>
      <Drawer />
      <Tooltip />
      <CompanionTip />
    </>
  )
}
