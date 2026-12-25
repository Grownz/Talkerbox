// Keeps the cloth in step with the display: solves up to two updates ahead and hands out the two finished time steps around
// what is drawn. The motion is either known in advance (the prototype's script) or only up to `known` (cloth3d.ts): then
// what is drawn lies that much behind it, and does not wait when the solver is late.
import type { Optimiser } from './cloth.ts'
import type { GpuCloth } from './clothGpu.ts'
import { LEVELS, Quality, stepsOf, type Level } from './clothQuality.ts'

/** One finished time step; `x` is null while there is no cloth. */
export interface Timed { time: number; x: Float32Array | null }

/** How far behind the known motion is drawn, in updates: one to solve, one until its motion is known, and some room. */
const DELAY = 2.2
/** A solver this many seconds late leaves out what it has missed. */
const SKIP = 0.25

export class Pacer<M extends Timed> {
  solver: GpuCloth | null = null
  readonly quality: Record<Optimiser, Quality> = { fallback: new Quality(LEVELS.fallback), nedo: new Quality(LEVELS.nedo) }
  active: Optimiser = 'fallback'
  /** Overrides the automatic choice; only from the console. */
  fixed: Level | null = null
  ready = false
  paused = false
  /** Whether the cloth is solved, or only the body moves on. */
  cloth = true
  note = ''
  /** The time that is drawn, s. */
  shown = 0
  /** How far the body's motion is known, s. */
  known = Infinity
  solveMs = 0
  solves = 0
  stalls = 0
  /** Updates whose result was not sound. */
  broken = 0
  sound: (x: Float32Array, of: M) => boolean = (x) => x.every(Number.isFinite)
  private busy = false
  private waited = false
  /** Where the simulation is, s. */
  private made = 0
  /** Finished time steps; the first two are the ones around what is drawn. */
  private trail: M[]
  /** Moves the body on by one time step, to `time`: the packed step, and what is drawn of it. */
  private advance: (l: Level, time: number) => { step: Float32Array; moment: Omit<M, 'time' | 'x'> }
  /** Puts the cloth where the body is at `time`, as it was in `last` or at rest; with known motion also returns that state. */
  private reset: (time: number, last: M | null) => Omit<M, 'time'> | void

  constructor(start: Omit<M, 'time' | 'x'>, advance: Pacer<M>['advance'], reset: Pacer<M>['reset']) {
    this.trail = [{ ...start, time: 0, x: null } as M]
    this.advance = advance
    this.reset = reset
  }

  get level() { return this.fixed ?? this.quality[this.active].level }
  /** The time of the last finished step. */
  get end() { return this.trail[this.trail.length - 1].time }

  /** The first runs are slow, and the controller needs a measurement to start from. */
  async warmUp(solver: GpuCloth) {
    const q = this.quality.fallback
    let last: Pick<M, 'x'> & Omit<M, 'time' | 'x'> | null = null
    for (let i = 0; i < 8; i++) {
      const began = performance.now(), made = Array.from({ length: stepsOf(q.level) }, () => this.advance(q.level, this.made))
      const { milliseconds, x } = await solver.solve(made.map((m) => m.step), q.level.iterations)
      last = { ...made[made.length - 1].moment, x }
      if (i > 2) q.report(milliseconds, performance.now() - began, false, 0)
    }
    q.settle()
    this.trail = [{ ...last, time: this.made } as M]
    this.solver = solver
    this.ready = true
  }

  /** Goes on with the body's motion as it is known now; the cloth as it was last, or at rest. */
  restart(rest = false) {
    const last = this.trail[this.trail.length - 1]
    if (this.known < Infinity) {
      this.made = this.known
      this.shown = this.known - DELAY / this.level.rate
    }
    const now = this.reset(this.made, rest ? null : last)
    if (now) this.trail = [{ ...now, time: this.made } as M]
    return !!now
  }

  /** Ends the simulation. */
  fail(why: string) {
    this.solver = null
    this.note = why
  }

  /** Works ahead of the display by two updates, so that one that takes longer goes unnoticed. */
  private async simulate() {
    while (!this.busy && !this.paused && this.ready) {
      const l = this.level
      if (this.known < Infinity && this.shown - this.made > SKIP) this.restart()
      if (this.made - this.shown >= 2 / l.rate || this.made + 1 / l.rate > this.known + 1e-6) return
      const moments: M[] = []
      const steps = Array.from({ length: stepsOf(l) }, () => {
        const time = (this.made += l.dt), { step, moment } = this.advance(l, time)
        moments.push({ ...moment, time, x: null } as M)
        return step
      })
      if (this.solver && this.cloth) {
        this.busy = true
        try {
          const began = performance.now(), out = await this.solver.solve(steps, l.iterations)
          this.solves++
          this.solveMs += 0.1 * (out.milliseconds - this.solveMs)
          if (!this.fixed) this.quality[l.optimiser].report(out.milliseconds, performance.now() - began, this.waited, performance.now() / 1000)
          this.waited = false
          if (this.sound(out.x, moments[moments.length - 1])) moments.forEach((m, s) => { m.x = out.trail[s] })
          else {
            this.note = 'The cloth broke and was reset.'
            this.broken++
            if (this.restart(true)) continue
          }
        } catch (e) {
          this.fail((e as Error).message)
        } finally { this.busy = false }
      }
      // without a solver there is nothing to show of a known motion
      if (this.known < Infinity && !moments[0].x) return
      this.trail.push(...moments)
    }
  }

  /** The display moves on by `ms`: the time steps around it, and how far it is from the first to the second. */
  tick(ms: number): [M, M, number] {
    // after a long pause go on from where it was
    const s = Math.min(Math.max(ms, 0), 100) / 1000, live = this.known < Infinity
    if (!this.paused && this.ready) this.shown += s
    if (live) {
      const off = this.known - DELAY / this.level.rate - this.shown
      // gently to the delay of another level, at once after a restart
      this.shown += Math.abs(off) > SKIP ? off : Math.min(Math.max(off, -0.1 * s), 0.1 * s)
    }
    const { end } = this
    if (this.shown > end + (live ? 0.5 / this.level.rate : 0)) {
      if (!this.waited && this.ready) this.stalls++
      this.waited = true
      if (!live) this.shown = end
    }
    while (this.trail.length > 2 && this.trail[1].time <= this.shown) this.trail.shift()
    const [a, b = a] = this.trail
    void this.simulate()
    return [a, b, b.time > a.time ? Math.min(1, Math.max(0, (this.shown - a.time) / (b.time - a.time))) : 1]
  }
}
