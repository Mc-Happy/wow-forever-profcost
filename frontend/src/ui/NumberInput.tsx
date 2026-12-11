// Number field with − / + steppers (the native spin buttons are hidden in CSS). The real <input type="number"> keeps
// every prop and id (forms, tests, keyboard ↑/↓ unchanged); the buttons step it within min/max/step and fire a normal
// input event so React's onChange runs. Press and hold repeats.
import { useRef, type InputHTMLAttributes } from 'react'

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'size'> & {
  /** compact variant for table cells */
  size?: 'sm'
}

const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set

export function NumberInput({ size, className, ...props }: Props) {
  const ref = useRef<HTMLInputElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const step = (dir: 1 | -1) => {
    const el = ref.current
    if (!el || el.disabled || el.readOnly) return false
    const before = el.value
    try {
      // an empty field (placeholder "any") starts from min, or 0
      if (before === '') valueSetter?.call(el, el.min || '0')
      if (before !== '' || dir > 0) {
        if (dir > 0) el.stepUp()
        else el.stepDown()
      }
    } catch {
      return false
    }
    if (el.value === before) return false
    // stepUp/stepDown bypass React's value tracker, so a plain input event reaches onChange
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }
  const stop = () => clearTimeout(timer.current)
  const start = (dir: 1 | -1) => (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault() // keep focus where it is
    stop()
    if (!step(dir)) return
    const repeat = (wait: number) => {
      timer.current = setTimeout(() => {
        if (step(dir)) repeat(60)
      }, wait)
    }
    repeat(400)
  }
  const num = Number(props.value)
  const atMin = props.min != null && props.value !== '' && num <= Number(props.min)
  const atMax = props.max != null && props.value !== '' && num >= Number(props.max)
  return (
    <span className={`num-field${size === 'sm' ? ' sm' : ''}${props.disabled ? ' disabled' : ''}`}>
      <button
        type="button"
        className="nf-btn"
        tabIndex={-1}
        aria-hidden="true"
        disabled={props.disabled || atMin}
        onPointerDown={start(-1)}
        onPointerUp={stop}
        onPointerLeave={stop}
        onPointerCancel={stop}
      >
        <svg viewBox="0 0 10 10" width="10" height="10">
          <path d="M2 5h6" />
        </svg>
      </button>
      <input ref={ref} type="number" className={className} {...props} />
      <button
        type="button"
        className="nf-btn"
        tabIndex={-1}
        aria-hidden="true"
        disabled={props.disabled || atMax}
        onPointerDown={start(1)}
        onPointerUp={stop}
        onPointerLeave={stop}
        onPointerCancel={stop}
      >
        <svg viewBox="0 0 10 10" width="10" height="10">
          <path d="M2 5h6M5 2v6" />
        </svg>
      </button>
    </span>
  )
}
