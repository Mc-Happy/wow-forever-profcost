// Status pill (API points / static snapshot age), "Next prices in N min" pill, and the Data & API status drawer.
// Time-relative displays ("next prices in 12 min", "you are in the cheap window now") read the clock while rendering on purpose.
import { useEffect, useState } from 'react'
import type { BnetStatus, HousesJson, MarketStatus, RateStatus, TrackerStatus } from '../../api/types'
import { houseLabel, houseUrl, multiHouse, pctText, pickedHouse } from '../../domain/houses'
import { store } from '../../domain/store'
import { useApp } from '../../state/app'
import { source } from '../../state/source'
import { fmtMins, fmtTime } from '../format'
import { Tip } from '../primitives'
import { Insight, Notes } from '../blocks'

const SNAP_INTERVAL = 3600e3

/** Fetch the four status payloads (failures keep the previous values). */
export async function refreshStatus() {
  const src = source()
  const app = useApp.getState()
  try {
    // per-house status of the picked auction house; the Undermine budget is shared
    const [ah, tr, mk, bn, hs] = await Promise.all([
      src.getJSON<RateStatus>('/ah/status'),
      src.getJSON<TrackerStatus>(houseUrl('/tracker/status')).catch(() => null),
      src.getJSON<MarketStatus>(houseUrl('/market/status')).catch(() => null),
      src.getJSON<BnetStatus>(houseUrl('/bnet/status')).catch(() => null),
      multiHouse() && !src.isStatic ? src.getJSON<HousesJson>('/ah/houses').catch(() => null) : Promise.resolve(null),
    ])
    app.set({
      rate: ah.remaining ?? app.rate,
      rateInfo: ah,
      trackerStatus: tr ?? app.trackerStatus,
      marketStatus: mk ?? app.marketStatus,
      bnetStatus: bn ?? app.bnetStatus,
      ...(hs?.houses?.length ? { housesInfo: hs.houses } : {}),
    })
    if (mk) store.marketStatus = mk
  } catch {
    /* backend down */
  }
}

export function StatusPill() {
  const { rate, bnetStatus: bn, trackerStatus: tr, marketStatus: mk } = useApp()
  const src = source()
  const open = async () => {
    await refreshStatus()
    openData()
  }
  if (src.isStatic && src.builtAt) {
    const age = Date.now() - Date.parse(src.builtAt)
    return (
      <button
        type="button"
        className={`pill ${age > 3 * 3600e3 ? 'warn' : 'ok'}`}
        id="statusPill"
        data-tip-text="Static snapshot, rebuilt about hourly by GitHub Actions – click for details"
        onClick={open}
      >
        Data as of{' '}
        {new Date(src.builtAt).toLocaleString([], {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })}
      </button>
    )
  }
  const live = bn?.enabled && bn.healthy
  const err = mk?.error || (live ? null : tr?.lastSkipped) || (bn?.enabled && bn.error)
  const cls = rate == null ? '' : rate < 50 || err ? 'bad' : rate < 800 ? 'warn' : 'ok'
  return (
    <button
      type="button"
      className={`pill ${cls}`}
      id="statusPill"
      data-tip-text="API points, market data and listing tracker – click for details"
      onClick={open}
    >
      API {rate ?? '?'} / 3000{live ? ' · Blizzard live' : tr ? ` · tracker ${tr.tracked}` : ''}
    </button>
  )
}

/** AH snapshots come about hourly: the next one is expected ~1 h after the last snapshot time. */
export function SnapPill() {
  const { bnetStatus: bn, marketStatus: mk } = useApp()
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 15000)
    return () => clearInterval(t)
  }, [])
  if (source().isStatic) return null // the "Data as of" pill says it
  const live = !!(bn?.enabled && bn.healthy)
  const last = Date.parse(((live ? bn?.snapshot : null) ?? mk?.lastSnapshot ?? '') as string)
  if (!isFinite(last)) return null
  const expected = last + SNAP_INTERVAL
  const nextCheck = live && bn?.nextCheck ? bn.nextCheck * 1000 : null
  const now = Date.now()
  const left = expected - now
  let txt: string
  let cls: string
  if (left > 60e3) {
    txt = `Next prices in ${fmtMins(left)}`
    cls = 'ok'
  } else if (left > -15 * 60e3) {
    txt = 'Next prices: due now'
    cls = 'warn'
  } else {
    txt = `Next prices: late by ${fmtMins(-left)}`
    cls = left < -45 * 60e3 ? 'bad' : 'warn'
  }
  const t = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const tipText =
    `Last ${live ? 'Blizzard' : 'Undermine'} AH snapshot: ${t(last)} (${fmtMins(now - last)} ago).\n` +
    `Next expected around ${t(expected)} – snapshots come about once an hour${nextCheck ? `; the backend checks for it at ${t(Math.max(now, nextCheck))}, then every 5 min` : ''}.\n` +
    'Calculations after it arrives use the new prices (AH data is cached up to 30 min – Refresh prices on the Estimator forces it).'
  return (
    <span className={`pill snap-pill ${cls}`} id="snapPill" tabIndex={0} data-tip-text={tipText}>
      {txt}
    </span>
  )
}

export function openData() {
  useApp.getState().openDrawer('Data & API status', <DataStatus />)
}

function DataStatus() {
  const { rateInfo, trackerStatus: tr, marketStatus: mk, bnetStatus: bn, rate } = useApp()
  const src = source()
  const ah = rateInfo ?? ({} as Partial<RateStatus>)
  const live = bn?.enabled && bn.healthy
  const left = rate ?? 0
  const lim = ah.limit ?? 3000
  const t = (v: number | string | null | undefined) =>
    v
      ? new Date(typeof v === 'number' ? v * 1000 : Date.parse(v)).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        })
      : '—'
  const run = async () => {
    useApp.getState().closeDrawer()
    useApp.getState().set({ tab: 'estimator' })
    window.dispatchEvent(new CustomEvent('profcost:calculate', { detail: { refresh: true } }))
  }
  const ld = bn?.lastDiff as Record<string, number> | null | undefined
  return (
    <>
      {src.isStatic ? (
        <>
          <Insight title="Static snapshot" icon="info">
            Built {fmtTime(src.builtAt)} by GitHub Actions, about hourly.
          </Insight>
          <Notes
            open
            items={[
              'Reload the page for newer data.',
              <>
                For live prices run <code>profcost serve</code> locally with your own API keys (see README).
              </>,
            ]}
          />
        </>
      ) : null}
      <h3>
        API points <Tip k="apiPoints" />
      </h3>
      <div className="meter">
        <span
          style={{
            width: `${Math.max(0, Math.min(100, (left / lim) * 100)).toFixed(0)}%`,
            background: `var(--${left < 50 ? 'bad' : left < 800 ? 'warn' : 'good'})`,
          }}
        />
      </div>
      <dl className="kv">
        <dt>Left this hour</dt>
        <dd>
          {left} / {lim} (rolling hour; safety reserve 50)
        </dd>
        <dt>History collection</dt>
        <dd>{mk ? `${mk.backfillPointsLastHour} points in the last hour (limit ${mk.backfillPerHour}/h)` : '—'}</dd>
        <dt>Listing tracker</dt>
        <dd>
          {live
            ? '0 – paused, the Blizzard feed tracks every auction'
            : tr
              ? `~${tr.tracked} points per hourly round`
              : '—'}
        </dd>
      </dl>
      <HousesInfo />
      <h3>
        Blizzard auction feed{multiHouse() ? ` – ${houseLabel(pickedHouse())}` : ''} <Tip k="exactTracking" />
      </h3>
      {bn?.enabled ? (
        <dl className="kv">
          <dt>State</dt>
          <dd>
            {live ? (
              <>
                <span className="tag good">live</span> order books and sales come from here
              </>
            ) : (
              <>
                <span className="tag warn">not live</span> Undermine is used instead{bn.error ? ` – ${bn.error}` : ''}
              </>
            )}
          </dd>
          <dt>Auction house</dt>
          <dd>
            {bn.auctionHouseName ?? 'Auction House'} #{bn.auctionHouse} (ruleset {bn.ruleset}, {bn.namespace})
          </dd>
          <dt>Last snapshot</dt>
          <dd>
            {fmtTime(bn.snapshot)} – {(bn.auctions ?? 0).toLocaleString('en-US')} auctions,{' '}
            {(bn.items ?? 0).toLocaleString('en-US')} items
          </dd>
          <dt>Exact tracking</dt>
          <dd>
            {(bn.observedHours ?? 0) > 0
              ? `${Math.round(bn.observedHours ?? 0)} h observed, ${(bn.trackedItems ?? 0).toLocaleString('en-US')} items with activity${
                  ld && !ld.baseline
                    ? ` · last hour: ${ld.sold} sold, ${ld.ambiguous} ambiguous, ${ld.expired} expired, ${ld.reposted} reposts`
                    : ''
                }`
              : 'starts with the next snapshot (the first one is the baseline)'}
          </dd>
          <dt>Next check</dt>
          <dd>{t(bn.nextCheck)}</dd>
          <dt>Access token</dt>
          <dd>{bn.tokenValidUntil ? `valid until ${t(bn.tokenValidUntil)} (renewed automatically)` : '—'}</dd>
        </dl>
      ) : (
        <p className="muted">
          {src.isStatic
            ? 'Not part of this snapshot.'
            : 'Off – add bnetClientId / bnetClientSecret to config.json and set bnetEnabled.'}
        </p>
      )}
      <h3>
        AH data <Tip k="snapshot" />
      </h3>
      <dl className="kv">
        <dt>Price snapshot used</dt>
        <dd>{fmtTime(store.prices?.snapshot)}</dd>
        <dt>Collector's last snapshot</dt>
        <dd>{fmtTime(mk?.lastSnapshot)}</dd>
      </dl>
      {src.isStatic ? null : (
        <button type="button" onClick={run}>
          Refresh prices &amp; recalculate
        </button>
      )}
      <h3>Market collector</h3>
      {mk?.enabled ? (
        <dl className="kv">
          <dt>Items followed</dt>
          <dd>
            {mk.collected ?? mk.crafted} ({mk.crafted} crafted products + {mk.materials ?? 0} materials)
          </dd>
          <dt>History collected</dt>
          <dd>
            {mk.backfilled} / {mk.collected ?? mk.crafted}
            {mk.pending ? ` – ${mk.pending} to go` : ' ✓'}
          </dd>
          <dt>Long-term data</dt>
          <dd>{mk.dailyDays ?? 0} days of daily rollups (weekly patterns after ~21)</dd>
          {mk.error ? (
            <>
              <dt>Error</dt>
              <dd style={{ color: 'var(--bad)' }}>{mk.error}</dd>
            </>
          ) : null}
        </dl>
      ) : (
        <p className="muted">Off or backend unreachable.</p>
      )}
      <h3>
        Listing tracker (Undermine fallback) <Tip k="tracked" />
      </h3>
      {live ? (
        <p className="small muted">Paused while the Blizzard feed is live; resumes automatically if it fails.</p>
      ) : null}
      {tr?.enabled ? (
        <dl className="kv">
          <dt>Items followed</dt>
          <dd>
            {tr.tracked} ({tr.market ?? 0} market sellers + your leftovers)
          </dd>
          <dt>Last round</dt>
          <dd>
            {t(tr.lastPoll)} – {tr.lastPolled} items
          </dd>
          <dt>Next round</dt>
          <dd>{t(tr.nextPoll)} or as soon as a new snapshot is out</dd>
          <dt>Median tracked time</dt>
          <dd>{Math.round(tr.medianObservedHours)} h (numbers are used after 12 h)</dd>
          {tr.lastSkipped ? (
            <>
              <dt>Note</dt>
              <dd style={{ color: 'var(--warn)' }}>{tr.lastSkipped}</dd>
            </>
          ) : null}
        </dl>
      ) : (
        <p className="muted">Off or backend unreachable.</p>
      )}
    </>
  )
}

/** Every auction house the backend collects (picked one marked), with its Blizzard feed health. */
function HousesInfo() {
  const list = useApp((s) => s.housesInfo)
  if (!multiHouse() || list.length < 2) return null
  const picked = pickedHouse().key
  return (
    <>
      <h3>
        Auction houses <Tip k="auctionHouse" />
      </h3>
      <table className="nosort small">
        <thead>
          <tr>
            <th>House</th>
            <th>Cut</th>
            <th>Blizzard / Undermine</th>
            <th>Feed</th>
            <th>Snapshot</th>
          </tr>
        </thead>
        <tbody>
          {list.map((h) => (
            <tr key={h.key} className={h.key === picked ? 'sel' : undefined}>
              <td>
                {houseLabel(h)}
                {h.key === picked ? <span className="tag">picked</span> : null}
              </td>
              <td>{pctText(h.cut)}</td>
              <td className="muted">
                {h.bnetAuctionHouse != null ? `#${h.bnetAuctionHouse}` : '—'} / {h.realm ?? '—'}
              </td>
              <td>
                {h.healthy == null ? (
                  '—'
                ) : h.healthy ? (
                  <span className="tag good">live</span>
                ) : (
                  <span className="tag warn">not live</span>
                )}
              </td>
              <td>{h.snapshot ? fmtTime(new Date(h.snapshot * 1000).toISOString()) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}
