// The pill toggle between the tools of a hub (like the armory's Character | Talents switch).
import { HUBS, hubOf, tabLabel, useApp } from '../../state/app'

export function ToolPills() {
  const { tab, set } = useApp()
  const hub = HUBS.find((h) => h.id === hubOf(tab))
  if (!hub || hub.tools.length < 2) return null
  return (
    <div className="tool-pills-wrap">
      <div className="tool-pills" role="tablist" aria-label={`${hub.label} tools`}>
        {hub.tools.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={t === tab}
            data-tool={t}
            onClick={() => set({ tab: t })}
          >
            {tabLabel(t)}
          </button>
        ))}
      </div>
    </div>
  )
}
