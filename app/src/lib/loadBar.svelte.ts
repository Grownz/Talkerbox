// State of the loading bar in the chat's model field (Ollama starting, or a model being loaded).
import { loadPercent } from './loadProgress'

/** Loads that finish sooner than this (a model that is already in memory) show no bar at all. */
const SHOW_AFTER_MS = 300
/** The bar stays at 100 % this long before it disappears. */
const HOLD_MS = 400

export class LoadBar {
  active = $state(false)
  pct = $state(0)
  label = $state('')
  private kind = ''
  private t0 = 0
  private expected = 0
  private timer: ReturnType<typeof setInterval> | undefined
  private hold: ReturnType<typeof setTimeout> | undefined
  /** How long each kind of load took last time (this session): the next one is estimated from it. */
  private learned = new Map<string, number>()

  /** Starts a load; `kind` identifies it for the learned duration, `fallbackMs` is the guess for the first time. */
  start(kind: string, label: string, fallbackMs: number) {
    this.stop()
    this.kind = kind
    this.label = label
    this.expected = this.learned.get(kind) ?? fallbackMs
    this.t0 = performance.now()
    this.timer = setInterval(() => {
      const elapsed = performance.now() - this.t0
      if (elapsed < SHOW_AFTER_MS) return
      this.active = true
      this.pct = loadPercent(elapsed, this.expected)
    }, 100)
  }

  /** The load is done: remembers how long it took, shows 100 % briefly. */
  finish() {
    if (!this.timer) return
    const elapsed = performance.now() - this.t0
    clearInterval(this.timer)
    this.timer = undefined
    if (elapsed < SHOW_AFTER_MS) return this.stop()
    this.learned.set(this.kind, elapsed)
    this.pct = 100
    this.active = true
    this.hold = setTimeout(() => this.stop(), HOLD_MS)
  }

  /** Hides the bar at once (cancelled, failed, or replaced by another load). */
  stop() {
    clearInterval(this.timer)
    clearTimeout(this.hold)
    this.timer = this.hold = undefined
    this.active = false
  }
}
