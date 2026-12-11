// Site header: brand row (status pills, view options, help) and the hub navigation split by the emblem.
import { HUBS, hubOf, hubTool, useApp, type Hub } from '../../state/app'
import { ls } from '../../state/storage'
import { Emblem } from '../Band'
import { HelpBody } from './HelpDrawer'
import { SnapPill, StatusPill } from './Status'

function ViewMenu() {
  const { exactPrices, compact, set } = useApp()
  return (
    <details className="menu" id="viewMenu">
      <summary className="icon-btn" aria-label="View options" data-tip-text="View options">
        ⚙
      </summary>
      <div className="menu-pop" role="menu">
        <div className="menu-head">View</div>
        <button
          type="button"
          className="menu-item"
          role="menuitemcheckbox"
          aria-pressed={exactPrices}
          onClick={() => {
            ls.set('profcost.exactPrices', exactPrices ? '0' : '1')
            set({ exactPrices: !exactPrices })
          }}
        >
          <span className="mi-check" />
          <span>
            <b>Exact prices</b>
            <br />
            <span className="small muted">gold, silver and copper instead of the two largest coins</span>
          </span>
        </button>
        <button
          type="button"
          className="menu-item"
          role="menuitemcheckbox"
          aria-pressed={compact}
          onClick={() => {
            ls.set('profcost.density', compact ? 'comfortable' : 'compact')
            set({ compact: !compact })
          }}
        >
          <span className="mi-check" />
          <span>
            <b>Compact</b>
            <br />
            <span className="small muted">smaller rows and text so more fits on screen</span>
          </span>
        </button>
      </div>
    </details>
  )
}

function HubLink({ id, label, active }: { id: Hub; label: string; active: boolean }) {
  return (
    <button
      type="button"
      className="hub-link"
      aria-current={active ? 'page' : undefined}
      data-hub={id}
      onClick={() => useApp.getState().set({ tab: hubTool(id) })}
    >
      {label}
    </button>
  )
}

export function SiteHeader() {
  const { tab, busy } = useApp()
  const hub = hubOf(tab)
  const half = Math.ceil(HUBS.length / 2)
  return (
    <header className="site-header" id="topbar">
      <div className="brand-row">
        <div className="brand">
          <span className="brand-dia">◆</span> WOW FOREVER <span className="brand-sub">· TOOLKIT</span>
        </div>
        <div className="top-actions">
          <SnapPill />
          <StatusPill />
          <ViewMenu />
          <button
            type="button"
            className="icon-btn"
            id="helpBtn"
            data-tip-text="How the estimate works & glossary of terms"
            onClick={() => useApp.getState().openDrawer('Help & glossary', <HelpBody />)}
          >
            ?
          </button>
        </div>
      </div>
      <nav className="hub-nav" aria-label="Sections">
        <div className="hub-side left">
          {HUBS.slice(0, half).map((h) => (
            <HubLink key={h.id} id={h.id} label={h.label} active={h.id === hub} />
          ))}
        </div>
        <button
          type="button"
          className="hub-emblem"
          aria-label="Character"
          onClick={() => useApp.getState().set({ tab: 'enchants' })}
        >
          <Emblem size={30} />
        </button>
        <div className="hub-side right">
          {HUBS.slice(half).map((h) => (
            <HubLink key={h.id} id={h.id} label={h.label} active={h.id === hub} />
          ))}
        </div>
      </nav>
      <div className={`busy-bar${busy ? ' on' : ''}`} aria-hidden="true" />
    </header>
  )
}
