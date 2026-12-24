// Keeps the cloth in real time: picks how much work a solver update may be from how long the updates take.
import type { Optimiser } from './cloth.ts'

export interface Setting { optimiser: Optimiser; dt: number; iterations: number }
/** `rate`: solver updates per second. Every update brings all its time steps, so the display does not depend on it. */
export interface Level extends Setting { rate: number }

const DT = 1 / 300
const levels = (optimiser: Optimiser, list: [rate: number, iterations: number][]): Level[] => list.map(([rate, iterations]) => ({ optimiser, dt: DT, rate, iterations }))
/** Best first. The time step is the same everywhere, so that a switch changes the cloth's stiffness a little and nothing else. */
export const LEVELS: Record<Optimiser, Level[]> = {
  fallback: levels('fallback', [[60, 30], [60, 20], [60, 14], [60, 10], [30, 10], [30, 7]]),
  nedo: levels('nedo', [[60, 10], [60, 6], [30, 6], [30, 5]]),
}
/** Work of a time step besides its iterations, in iterations: contacts, clipping guard, finish. */
const FIXED: Record<Optimiser, number> = { fallback: 7, nedo: 1 }

export const stepsOf = (l: Level) => Math.round(1 / (l.rate * l.dt))
const work = (l: Level) => stepsOf(l) * (l.iterations + FIXED[l.optimiser])

/** Shares of an update's time slot: above BUSY it steps down, to a level below SAFE; below EASY it steps up again. */
const BUSY = 0.85, SAFE = 0.7, EASY = 0.6
const SETTLE = 12, PATIENCE = 2, HOLD = 5, LONGEST_HOLD = 80

export class Quality {
  index: number
  private gpu = 0
  private rest = 0
  private samples = 0
  private late = 0
  private easySince = Infinity
  private hold = HOLD
  private barredUntil = 0
  readonly levels: Level[]

  constructor(list: Level[]) {
    this.levels = list
    this.index = list.length - 1
  }

  get level() { return this.levels[this.index] }

  /** How much of its slot an update on level `i` would take, going by the measured ones. */
  share(i: number) {
    return ((this.rest + (this.gpu * work(this.levels[i])) / work(this.level)) * this.levels[i].rate) / 1000
  }

  /** After an update: its GPU time and its whole time in ms, whether the display had to wait for it, and the time in s. */
  report(gpu: number, whole: number, late: boolean, now: number) {
    const a = this.samples++ ? 0.15 : 1
    this.gpu += a * (gpu - this.gpu)
    this.rest += a * (whole - gpu - this.rest)
    this.late = 0.9 * this.late + (late ? 1 : 0)
    if (this.samples < SETTLE) return
    if ((this.share(this.index) > BUSY || this.late > 2) && this.index < this.levels.length - 1) {
      // what just failed is not tried again for a while, longer every time
      this.barredUntil = now + this.hold
      this.hold = Math.min(2 * this.hold, LONGEST_HOLD)
      const next = this.levels.findIndex((_, i) => i > this.index && this.share(i) < SAFE)
      this.move(next < 0 ? this.levels.length - 1 : next)
    } else if (this.index > 0 && this.share(this.index - 1) < EASY && now > this.barredUntil) {
      this.easySince = Math.min(this.easySince, now)
      if (now - this.easySince > PATIENCE) this.move(this.index - 1)
    } else this.easySince = Infinity
  }

  /** Straight to the best level that fits; for the start. */
  settle() {
    const best = this.levels.findIndex((_, i) => this.share(i) < EASY)
    if (best >= 0) this.move(best)
  }

  private move(to: number) {
    this.gpu *= work(this.levels[to]) / work(this.level)
    this.index = to
    this.samples = 1
    this.late = 0
    this.easySince = Infinity
  }
}
