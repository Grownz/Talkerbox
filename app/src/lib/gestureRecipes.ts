// Emotion gestures from recipes: timed events -> one gesture frame (gesturePlayer.ts) plus head, chest and palm, sampled
// live and laid over the recorded idle clips when a mood sets in. No LLM and no wait; every number is clamped, so a
// recipe from a model could not produce a broken pose either. Pure, unit-tested (tests/gestureRecipes.test.ts).

export type Side = 'left' | 'right'
export interface Event {
  kind: 'arm' | 'wave' | 'nod' | 'shake' | 'look' | 'bow'
  at: number
  duration: number
  side?: Side
  /** Degrees: arm forwards, away from the body, elbow, forearm towards the middle. */
  lift?: number
  spread?: number
  bend?: number
  twist?: number
  /** 0..1: palm turned to the viewer. */
  palm?: number
  cycles?: number
  amount?: number
  yaw?: number
  pitch?: number
  roll?: number
}
export interface Recipe {
  seconds: number
  events: Event[]
}
export interface Sample {
  /** Right upper arm, right forearm, left upper arm, left forearm; x right in the picture, y up, z to the viewer. */
  arms: number[]
  /** Palm to the viewer, right and left, 0..1. */
  palm: [number, number]
  /** Degrees, pose3d.ts convention: +yaw to the figure's left, +pitch down, +roll to its right. */
  head: [number, number, number]
  chest: number
}

/** The moods of emotion.ts that have a gesture; thinking has a recorded clip (gesturePlayer.ts). */
const FELT = ['joy', 'sadness', 'anger', 'surprise'] as const
/** 'greet' (a wave) is started by a spoken greeting, not by a mood. */
export const MOODS = [...FELT, 'greet'] as const
export type Mood = (typeof MOODS)[number]

const RAD = Math.PI / 180
const num = (v: unknown, def: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, typeof v === 'number' && Number.isFinite(v) ? v : def))
const smooth = (t: number) => {
  const u = Math.min(1, Math.max(0, t))
  return u * u * u * (10 + u * (-15 + 6 * u))
}
const mix = (a: number, b: number, k: number) => a + (b - a) * k
/** Two incommensurate waves: never quite repeats, -1..1. */
const drift = (t: number, seed: number) => 0.65 * Math.sin(2.1 * t + seed) + 0.35 * Math.sin(3.7 * t + seed * 2.3)

type V = [number, number, number]
/** Turns direction `a` towards `b` at an even rate; a straight mix of nearly opposite directions would whip round. */
const slerp = (a: number[], b: number[], k: number): V => {
  const dot = Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))
  const o = Math.acos(dot)
  if (Math.sin(o) < 1e-4) return unit([0, 1, 2].map((i) => mix(a[i], b[i], k)))
  const [p, q] = [Math.sin((1 - k) * o) / Math.sin(o), Math.sin(k * o) / Math.sin(o)]
  return unit([0, 1, 2].map((i) => a[i] * p + b[i] * q))
}
const rotX = ([x, y, z]: V, a: number): V => [x, y * Math.cos(a) - z * Math.sin(a), y * Math.sin(a) + z * Math.cos(a)]
const rotY = ([x, y, z]: V, a: number): V => [x * Math.cos(a) + z * Math.sin(a), y, -x * Math.sin(a) + z * Math.cos(a)]
const rotZ = ([x, y, z]: V, a: number): V => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), z]
const unit = (v: number[]): V => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / l, v[1] / l, v[2] / l]
}

/** Relaxed arm: lift, spread, bend, twist. */
const REST = [4, 9, 14, 10]
/** How far the micro motion turns each of those, degrees, during a gesture. */
const LIVE = [2.5, 1.8, 5, 4]

/** `t` seconds into the recipe; `clock` runs on across recipes and drives the micro motion. */
export function sample(recipe: Recipe, t: number, clock: number): Sample {
  const seconds = num(recipe?.seconds, 4, 0.5, 20)
  const events = Array.isArray(recipe?.events) ? recipe.events.slice(0, 16).filter((e) => e !== null && typeof e === 'object') : []
  const arm = [[...REST], [...REST]]
  const active = [0, 0]
  const waves: { i: number; w: number; swing: number }[] = []
  const palm: [number, number] = [0, 0]
  const head: V = [0, 0, 0]
  let chest = 0
  for (const e of events) {
    const at = num(e?.at, 0, 0, seconds)
    const span = num(e?.duration, 1.5, 0.3, seconds)
    const u = (t - at) / span
    if (!(u > 0 && u < 1)) continue
    const w = smooth((t - at) / Math.min(0.75, span * 0.4)) * smooth((at + span - t) / Math.min(0.9, span * 0.4))
    const i = e.side === 'left' ? 1 : 0
    if (e.kind === 'arm' || e.kind === 'wave') {
      const wave = e.kind === 'wave'
      const target = [
        num(e.lift, wave ? 20 : 25, -20, 100),
        num(e.spread, wave ? 40 : 14, -5, 70),
        num(e.bend, wave ? 110 : 60, 0, 130),
        num(e.twist, wave ? 0 : 20, -45, 60),
      ]
      arm[i] = arm[i].map((v, k) => mix(v, target[k], w))
      active[i] = Math.max(active[i], w)
      palm[i] = mix(palm[i], num(e.palm, wave ? 1 : 0, 0, 1), w)
      if (wave) waves.push({ i, w, swing: Math.sin(2 * Math.PI * num(e.cycles, 3, 1, 5) * u) })
    } else if (e.kind === 'nod' || e.kind === 'shake') {
      const swing = Math.sin(2 * Math.PI * num(e.cycles, 2, 1, 3) * u) * num(e.amount, 9, 0, 20) * w
      head[e.kind === 'nod' ? 1 : 0] += swing
    } else if (e.kind === 'look') {
      head[0] += num(e.yaw, 0, -35, 35) * w
      head[1] += num(e.pitch, 0, -20, 30) * w
      head[2] += num(e.roll, 0, -15, 15) * w
    } else if (e.kind === 'bow') chest += num(e.amount, 8, -8, 20) * w
  }

  const arms = [0, 1].flatMap((i) => {
    const s = i ? 1 : -1
    const live = 0.7 + 0.3 * active[i]
    const [lift, spread, bend, twist] = arm[i].map((v, k) => (v + LIVE[k] * live * drift(clock, i * 2.1 + k * 1.3)) * RAD)
    const turn = (v: V) => rotX(rotZ(v, s * spread), -lift)
    const upper = turn([0, -1, 0])
    let fore = turn(rotY(rotX([0, -1, 0], -bend), -s * twist))
    for (const wave of waves)
      if (wave.i === i) {
        // The forearm stands up and swings sideways about that.
        const a = 0.25 + 0.4 * wave.swing
        const up = unit([s * Math.sin(a), Math.cos(a), 0.3])
        fore = slerp(fore, up, wave.w)
      }
    return [...upper, ...fore]
  })
  head[0] += 1.6 * drift(clock * 0.45, 5)
  head[1] += 1.1 * drift(clock * 0.6, 8)
  chest += 0.6 * drift(clock * 0.7, 2)
  return { arms, palm, head, chest }
}

/** A recipe for a mood with random variation; `strength` 0..1 as in emotion.ts. No LLM and no wait. */
export function compose(mood: Mood, strength = 0.7, rng: () => number = Math.random): Recipe {
  const k = 0.6 + 0.4 * num(strength, 0.7, 0, 1)
  const r = (lo: number, hi: number) => lo + (hi - lo) * rng()
  const side: Side = rng() < 0.6 ? 'right' : 'left'
  const other: Side = side === 'right' ? 'left' : 'right'
  const arm = (s: Side, at: number, duration: number, lift: number, spread: number, bend: number, twist: number, palm = 0): Event =>
    ({ kind: 'arm', side: s, at, duration, lift: lift * k * r(0.8, 1.2), spread: spread * k * r(0.8, 1.2), bend: bend * r(0.85, 1.15), twist: twist + r(-8, 8), palm })
  const look = (at: number, duration: number, yaw: number, pitch = 0, roll = 0): Event => ({ kind: 'look', at, duration, yaw, pitch, roll })
  const nod = (at: number, amount: number): Event => ({ kind: 'nod', at, duration: r(0.9, 1.4), amount: amount * k, cycles: 2 })
  switch (mood) {
    case 'joy':
      // Two strokes that overlap, so the arms never settle into one pose.
      return { seconds: 4.6, events: [arm(side, 0.1, 2.4, 40, 30, 90, 20, 0.6), arm(other, 0.35, 2.4, 30, 25, 80, 20, 0.6),
        arm(side, 1.9, 2.5, 25, 40, 70, -10, 0.8), arm(other, 2.2, 2.2, 15, 20, 45, 10), nod(0.6, 10), look(1.8, 2, r(-10, 10), -6, r(-9, 9))] }
    case 'sadness':
      return { seconds: 6, events: [{ kind: 'bow', at: 0.2, duration: 5.6, amount: 10 * k }, look(0.4, 5.2, r(-18, 18), 22 * k, r(-6, 6)),
        arm(side, 1.2, 3.6, 18, 4, 40, 40), { kind: 'shake', at: 2.6, duration: 2, amount: 6, cycles: 1 }] }
    case 'anger':
      return { seconds: 3.8, events: [arm(side, 0.1, 1.5, 45, 20, 85, -5), arm(side, 1.2, 1.4, 30, 30, 40, -15), arm(side, 2.2, 1.5, 45, 20, 75, -5),
        arm(other, 0.5, 2.8, 12, 30, 45, 0), { kind: 'shake', at: 0.6, duration: 1.6, amount: 11 * k, cycles: 2 }, { kind: 'bow', at: 0.3, duration: 3, amount: 7 }] }
    case 'surprise':
      return { seconds: 3.2, events: [arm(side, 0, 2.6, 28, 42, 85, -5, 0.8), arm(other, 0.05, 2.5, 24, 42, 80, -5, 0.8),
        look(0, 2.6, r(-8, 8), -12 * k), { kind: 'bow', at: 0, duration: 1.8, amount: -6 }] }
    default:
      return { seconds: 4, events: [{ kind: 'wave', side: 'right', at: 0.1, duration: 3.5, cycles: 3 }, nod(0.6, 8), look(0.2, 3.4, 0, -3, r(-8, -4))] }
  }
}

/** Seconds a new gesture takes over from what the figure was doing, and in which it hands back to the idle clips. */
export const TAKEOVER = 0.7
export const RELEASE = 0.9
/** A mood starts its gesture above `ON` and can start it again once it has faded below `OFF`. */
const ON = 0.15
const OFF = 0.08

/** What a gesture adds to the figure: its arms (with the share per side, right and left), palms, head and chest. */
export interface Layer extends Sample {
  weight: [number, number]
}
const none = (): Layer => ({ arms: Array(12).fill(0), weight: [0, 0], palm: [0, 0], head: [0, 0, 0], chest: 0 })

export class EmotionGestures {
  private rng: () => number
  private recipe: Recipe | null = null
  private felt: (typeof FELT)[number] | null = null
  private playing: Mood | null = null
  private greeting = false
  private t = 0
  private clock = 0
  private from = none()
  private last = none()

  constructor(rng: () => number = Math.random) {
    this.rng = rng
  }

  play(mood: Mood) {
    this.playing = mood
    this.recipe = compose(mood, 0.7, this.rng)
    this.t = 0
    this.from = this.last
  }

  /**
   * `dt` seconds; `feel` holds the pose's mood weights and greeting, `base` the frame of the idle clips. Returns that frame with the
   * gesture over it, and what the gesture adds to palms, head and chest (all zero between gestures).
   */
  step(dt: number, feel: Record<(typeof FELT)[number], number> & { greet?: number }, base: number[]): Sample {
    let top: (typeof FELT)[number] | null = null
    for (const m of FELT) if (feel[m] > ON && (!top || feel[m] > feel[top])) top = m
    if (this.felt && !(feel[this.felt] >= OFF)) this.felt = null
    const greet = !!feel.greet
    if (greet && !this.greeting) this.play('greet')
    this.greeting = greet
    // A wave is finished first: most greetings are cheerful, and joy would cut it off at once.
    const waving = this.recipe && this.playing === 'greet'
    if (!waving && top && top !== this.felt) this.play((this.felt = top))
    this.t += dt
    this.clock += dt
    const out = (this.last = this.layer())
    const arms = [0, 3, 6, 9].flatMap((i) => {
      const w = out.weight[i < 6 ? 0 : 1]
      return w ? slerp(base.slice(i, i + 3), out.arms.slice(i, i + 3), w) : base.slice(i, i + 3)
    })
    return { arms, palm: out.palm, head: out.head, chest: out.chest }
  }

  private layer(): Layer {
    const recipe = this.recipe
    if (!recipe || this.t >= recipe.seconds) {
      this.recipe = null
      return none()
    }
    const s = sample(recipe, this.t, this.clock)
    const end = smooth((recipe.seconds - this.t) / RELEASE)
    // Only the arms the recipe moves; the other one stays with the idle clips.
    const to = [0, 1].map((i) => (recipe.events.some((e) => (e.kind === 'arm' || e.kind === 'wave') && (e.side === 'left' ? 1 : 0) === i) ? end : 0))
    const k = smooth(this.t / TAKEOVER)
    const from = this.from
    return {
      weight: [mix(from.weight[0], to[0], k), mix(from.weight[1], to[1], k)],
      arms: [0, 3, 6, 9].flatMap((i) => {
        const side = i < 6 ? 0 : 1
        const [a, b] = [from.arms.slice(i, i + 3), s.arms.slice(i, i + 3)]
        // An arm that only one of the two gestures moves keeps that gesture's direction while its weight fades.
        return !from.weight[side] ? b : !to[side] ? a : slerp(a, b, k)
      }),
      palm: [mix(from.palm[0], s.palm[0] * end, k), mix(from.palm[1], s.palm[1] * end, k)],
      head: s.head.map((v, i) => mix(from.head[i], v * end, k)) as V,
      chest: mix(from.chest, s.chest * end, k),
    }
  }
}
