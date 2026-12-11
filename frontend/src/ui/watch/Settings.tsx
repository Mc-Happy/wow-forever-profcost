// Watchlist settings: notifications (this tab / Web Push), check interval, default thresholds, cooldown, quiet hours,
// price basis, and export / import of the list.
import { useEffect, useRef, useState } from 'react'
import { notifyPermission, requestNotify, showNotification } from '../../services/notify'
import { disablePush, enablePush, pushKey, pushSupported, testPush, type PushKey } from '../../services/push'
import { source } from '../../state/source'
import { exportWatch, importWatch, useWatch, type Delivery, type WatchSettings } from '../../state/watch'
import { NumberInput } from '../NumberInput'

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
const fromHhmm = (s: string) => {
  const [h, m] = s.split(':').map(Number)
  return Number.isFinite(h) && Number.isFinite(m) ? Math.max(0, Math.min(1439, h * 60 + m)) : 0
}

function Sw({
  checked,
  onChange,
  children,
  tip,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  children: React.ReactNode
  tip?: string
}) {
  return (
    <label className="switch" data-tip-text={tip}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="sw" />
      {children}
    </label>
  )
}

function PushRow() {
  const push = useWatch((s) => s.push)
  const [key, setKey] = useState<PushKey | null>(null)
  const [busy, setBusy] = useState(false)
  const ok = pushSupported()
  useEffect(() => {
    if (ok) pushKey().then(setKey, () => setKey({ publicKey: null, enabled: false }))
  }, [ok])
  if (source().isStatic)
    return (
      <span className="small muted">
        Web Push (notifications while the browser is closed) needs your own <code>profcost serve</code>; this GitHub
        Pages copy can only notify while a tab is open.
      </span>
    )
  if (!ok)
    return (
      <span className="small muted">
        This browser can&apos;t receive Web Push here – it needs https or http://localhost.
      </span>
    )
  const run = async (f: () => Promise<void>) => {
    setBusy(true)
    try {
      await f()
    } finally {
      setBusy(false)
    }
  }
  return (
    <span className="small">
      {push.endpoint ? (
        <>
          <span className="tag good">Push on</span> the backend notifies this browser even when the page is closed.{' '}
          <button type="button" className="secondary small-btn" disabled={busy} onClick={() => run(testPush)}>
            Send test push
          </button>{' '}
          <button type="button" className="secondary small-btn" disabled={busy} onClick={() => run(disablePush)}>
            Turn off
          </button>
        </>
      ) : key && !key.enabled ? (
        <span className="muted">Web Push is turned off on the backend (pushEnabled in config.json).</span>
      ) : (
        <>
          <button type="button" className="small-btn" disabled={busy || !key} onClick={() => run(enablePush)}>
            Enable push
          </button>{' '}
          <span className="muted">so the backend can notify you while the page is closed (it must keep running).</span>
        </>
      )}
      {push.error ? <div className="tag bad">{push.error}</div> : null}
    </span>
  )
}

export function WatchSettingsPanel() {
  const s = useWatch((x) => x.settings)
  const setS = useWatch((x) => x.setSettings)
  const [perm, setPerm] = useState(notifyPermission())
  const [msg, setMsg] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const d = s.defaults
  const setD = (patch: Partial<WatchSettings['defaults']>) => setS({ defaults: { ...d, ...patch } })
  const pushOk = pushSupported()
  return (
    <section className="block panel-head watch-settings" aria-label="Watchlist settings">
      <div className="ph-row">
        <span className="ph-label">Notify</span>
        <div className="ph-fields">
          <Sw
            checked={s.notify && perm === 'granted'}
            onChange={async (v) => {
              if (v) {
                const ok = await requestNotify()
                setPerm(notifyPermission())
                setS({ notify: ok })
                if (!ok) setMsg('Notifications are blocked for this site – allow them in the browser’s site settings.')
                else setMsg('')
              } else setS({ notify: false })
            }}
          >
            System notifications
          </Sw>
          <button
            type="button"
            className="secondary small-btn"
            disabled={perm !== 'granted'}
            onClick={() =>
              void showNotification('Watchlist test', 'Price alerts will look like this. Click to open the Watchlist.')
            }
          >
            Test notification
          </button>
          {perm === 'unsupported' ? <span className="small muted">this browser has no notifications</span> : null}
          {perm === 'denied' ? <span className="tag bad">blocked in the browser settings</span> : null}
          {msg ? <span className="small muted">{msg}</span> : null}
        </div>
      </div>
      <div className="ph-row">
        <span className="ph-label">Delivery</span>
        <div className="ph-fields">
          {(
            [
              [
                'tab',
                'From this tab',
                'Works everywhere, as long as a tab with this page is open (it may be in the background)',
              ],
              ['push', 'Web Push', 'The backend sends them; this tab stays quiet while push is on'],
              ['both', 'Both', 'Tab and push (you may get some alerts twice)'],
            ] as [Delivery, string, string][]
          ).map(([v, label, tip]) => (
            <label key={v} className="fchip" data-tip-text={tip}>
              <input
                type="radio"
                name="watchDeliver"
                checked={s.deliver === v}
                disabled={v !== 'tab' && !pushOk}
                onChange={() => setS({ deliver: v })}
              />
              {label}
            </label>
          ))}
          <PushRow />
        </div>
      </div>
      <div className="ph-row">
        <span className="ph-label">Defaults</span>
        <div className="ph-fields">
          <label data-tip-text="Notify when an item falls this much from its high since the last alert. Empty = off">
            Drop ≥{' '}
            <NumberInput
              className="w-num"
              min={1}
              max={95}
              value={d.dropPct ?? ''}
              placeholder="off"
              onChange={(e) => setD({ dropPct: e.target.value === '' ? null : Math.max(1, Number(e.target.value)) })}
            />
            %
          </label>
          <label data-tip-text="Notify when an item is this far below its usual (14-day median) price. Empty = off">
            Under usual ≥{' '}
            <NumberInput
              className="w-num"
              min={1}
              max={95}
              value={d.belowUsualPct ?? ''}
              placeholder="off"
              onChange={(e) =>
                setD({ belowUsualPct: e.target.value === '' ? null : Math.max(1, Number(e.target.value)) })
              }
            />
            %
          </label>
          <Sw checked={d.rise} onChange={(v) => setD({ rise: v })} tip="Also notify when a price rises by the drop %">
            Rises too
          </Sw>
          <Sw
            checked={d.restock}
            onChange={(v) => setD({ restock: v })}
            tip="Notify when a sold-out item is listed again"
          >
            Restock
          </Sw>
          <Sw checked={d.anyChange} onChange={(v) => setD({ anyChange: v })} tip="Every price change (can be noisy)">
            Any change
          </Sw>
        </div>
      </div>
      <div className="ph-row">
        <span className="ph-label">Timing</span>
        <div className="ph-fields">
          <label data-tip-text="How often the page looks for a new AH snapshot (they come about once an hour)">
            Check every{' '}
            <select value={s.pollMin} onChange={(e) => setS({ pollMin: Number(e.target.value) })}>
              {[2, 5, 10, 15, 30, 60].map((m) => (
                <option key={m} value={m}>
                  {m} min
                </option>
              ))}
            </select>
          </label>
          <label data-tip-text="No repeat alert for the same item within this time – unless its price drops a further step (the drop %)">
            Cooldown{' '}
            <select value={s.cooldownH} onChange={(e) => setS({ cooldownH: Number(e.target.value) })}>
              {[0, 1, 3, 6, 12, 24].map((h) => (
                <option key={h} value={h}>
                  {h ? `${h} h` : 'none'}
                </option>
              ))}
            </select>
          </label>
          <label data-tip-text="Alerts in this window are held and sent as one summary afterwards. Same start and end = off">
            Quiet hours{' '}
            <input
              type="time"
              value={hhmm(s.quietStart)}
              onChange={(e) => setS({ quietStart: fromHhmm(e.target.value) })}
            />
            {' – '}
            <input
              type="time"
              value={hhmm(s.quietEnd)}
              onChange={(e) => setS({ quietEnd: fromHhmm(e.target.value) })}
            />
          </label>
          <Sw checked={s.silent} onChange={(v) => setS({ silent: v })}>
            Silent
          </Sw>
          <Sw
            checked={s.requireInteraction}
            onChange={(v) => setS({ requireInteraction: v })}
            tip="Keep notifications on screen until you click or dismiss them"
          >
            Keep until clicked
          </Sw>
        </div>
      </div>
      <div className="ph-row">
        <span className="ph-label">Price</span>
        <div className="ph-fields">
          <label data-tip-text="Fewer units listed than this counts as sold out (ignores a lone listing)">
            Min. listed{' '}
            <NumberInput
              className="w-num"
              min={1}
              max={1000}
              value={s.minQty}
              onChange={(e) => setS({ minQty: Math.max(1, Math.round(Number(e.target.value) || 1)) })}
            />
          </label>
          <label data-tip-text="The lowest buyout, or the average of the cheapest N units – steadier when one cheap listing comes and goes. Reads each item's order book on every new snapshot">
            Price basis{' '}
            <select value={s.basisUnits} onChange={(e) => setS({ basisUnits: Number(e.target.value) })}>
              <option value={1}>lowest buyout</option>
              {[5, 10, 20, 50].map((n) => (
                <option key={n} value={n}>
                  cheapest {n} units (avg)
                </option>
              ))}
            </select>
          </label>
          {s.basisUnits > 1 && !source().isStatic ? (
            <span className="small muted">
              order books are free with the Blizzard feed, else 1 Undermine point per item per snapshot
            </span>
          ) : null}
        </div>
      </div>
      <div className="ph-row">
        <span className="ph-label">List</span>
        <div className="ph-fields">
          <button
            type="button"
            className="secondary small-btn"
            onClick={() => {
              const a = document.createElement('a')
              a.href = URL.createObjectURL(new Blob([exportWatch()], { type: 'application/json' }))
              a.download = 'profcost-watchlist.json'
              a.click()
              URL.revokeObjectURL(a.href)
            }}
          >
            Export
          </button>
          <button type="button" className="secondary small-btn" onClick={() => file.current?.click()}>
            Import…
          </button>
          <input
            ref={file}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (!f) return
              try {
                setMsg(`Imported ${importWatch(await f.text())} new items.`)
              } catch {
                setMsg('That file is not a watchlist export.')
              }
            }}
          />
          <span className="small muted">
            move the list between this site and another copy (e.g. GitHub Pages ↔ local)
          </span>
        </div>
      </div>
    </section>
  )
}
