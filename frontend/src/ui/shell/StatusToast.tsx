// Progress / error messages as a floating pill under the header (clear of the centre emblem): a spinner while busy,
// a dismissable red variant for errors. Ids #progress / #status are kept for tests and old selectors.
import { useEffect, useState } from 'react'
import { useApp } from '../../state/app'

export function StatusToast() {
  const { status, busy, setStatus } = useApp()
  // keep the last text during the exit animation
  const [shown, setShown] = useState(status)
  const [leaving, setLeaving] = useState(false)
  const visible = !!status.msg
  if (visible && (shown.msg !== status.msg || shown.error !== status.error || leaving)) {
    setShown(status)
    setLeaving(false)
  }
  if (!visible && shown.msg && !leaving) setLeaving(true)
  useEffect(() => {
    if (!leaving) return
    const t = setTimeout(() => {
      setShown({ msg: '', error: false })
      setLeaving(false)
    }, 220)
    return () => clearTimeout(t)
  }, [leaving])
  return (
    <div id="progress" aria-live="polite">
      {shown.msg ? (
        <div
          id="status"
          className={`status-pill${shown.error ? ' error' : ''}${leaving ? ' leaving' : ''}`}
          role={shown.error ? 'alert' : 'status'}
        >
          {shown.error ? (
            <span className="st-icon" aria-hidden="true">
              !
            </span>
          ) : busy ? (
            <span className="spinner" aria-hidden="true" />
          ) : null}
          <span className="st-msg">{shown.msg}</span>
          {shown.error ? (
            <button type="button" className="st-close" aria-label="Dismiss" onClick={() => setStatus('')}>
              ✕
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
