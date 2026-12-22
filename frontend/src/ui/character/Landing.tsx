// Character hub without a character: what the site does, as a directory of the tools (the hero above has the search).
import { HUBS, TABS, useApp, type Tab } from '../../state/app'
import { SheetHeader } from '../Band'

const PURPOSE: Record<Tab, [string, string]> = {
  overview: ['Character sheet', 'Load a character: paper-doll, spec, professions and detailed statistics'],
  enchants: ['Enchant plan', 'Load a character: best enchant per slot for your build, priced from the AH'],
  gear: [
    'Gear score',
    'Your gear scored 0–100 against the best pieces for your level, with upgrades and where to get them',
  ],
  estimator: ['Estimator', 'Cheapest way to level a profession in your Alchemy slot, net of resale'],
  legacy: ['Legacy points', 'Cheapest order to earn the remaining legacy-point milestones'],
  alchemy: ['Potions', 'Pick potions and quantities: shopping list, checklist and when to buy'],
  transmute: ['Transmutes', 'Profit per cast, per day and per batch for every transmute'],
  sellers: ['Sell-through', "A profession's products and materials ranked by profit per day"],
  watch: ['Watchlist', 'Follow any AH item with price alerts and notifications'],
  favor: ['Favor crates', 'Gold per favor for each crate and the cheapest plan to a target'],
  party: ['Party roster', 'Your group: roles, professions and enchant gaps per member'],
  partyCrafters: ['Party crafters', 'Who crafts what, and the enchants members can make for each other'],
  partyEnchants: ['Party enchants', "Everyone's enchant plan with one merged shopping list"],
  partyMats: ['Mats & kit', 'Consumables per role and what your gatherers can supply'],
  partyQuests: ['Party quests', 'What to quest together, where to pick it up and who still needs what'],
  partyDungeons: ['Party dungeons', "Where the party's gear upgrades drop, boss by boss, and who each drop is for"],
}

export function CharacterLanding({ loading }: { loading: boolean }) {
  return (
    <div className="landing">
      <section className="sheet landing-intro">
        <SheetHeader kicker="Start here" title={loading ? 'Loading your character…' : 'Look up your character'}>
          <ul className="sheet-points">
            <li>Search your character by first name and surname in the banner above.</li>
            <li>Level, faction and profession skills then fill in every tool.</li>
            <li>This page becomes your armory: gear, enchant upgrades, stats and professions.</li>
            <li>Every tool also works without a character.</li>
          </ul>
        </SheetHeader>
      </section>
      <div className="tool-dir">
        {HUBS.filter((h) => h.id !== 'character').map((h) => (
          <section key={h.id} className="tool-hub">
            <div className="kicker">{h.label}</div>
            <p className="small muted">{h.blurb}</p>
            {h.tools.map((t) => (
              <button
                key={t}
                type="button"
                className="tool-card"
                onClick={() => {
                  useApp.getState().set({ tab: t })
                  window.scrollTo({ top: 0 })
                }}
              >
                <b>{PURPOSE[t]?.[0] ?? TABS.find((x) => x.id === t)?.label}</b>
                <span>{PURPOSE[t]?.[1]}</span>
              </button>
            ))}
          </section>
        ))}
      </div>
    </div>
  )
}
