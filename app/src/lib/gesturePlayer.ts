// Plays the gesture clips (gestureClips.json, made by scripts/pose-clips.ts): idle clips in random order without an
// immediate repeat, each crossfading into the next, and the thinking clip over them while the figure thinks.
// Pure, unit-tested in node (tests/gesturePlayer.test.ts).

/** A frame: directions of right upper arm, right forearm, left upper arm, left forearm (x right in the picture, y up, z to the camera). */
export type Frame = number[]
export interface Clips {
  fps: number
  idle: Frame[][]
  thinking: Frame[][]
}

/** Seconds two clips overlap. */
export const FADE = 1.2

const smoothstep = (t: number) => t * t * (3 - 2 * t)
const mix = (a: Frame, b: Frame, k: number) => a.map((v, i) => v + (b[i] - v) * k)

/** One endless sequence over `clips` (also the recorded faces, faceClips.ts). */
export class Track {
  private cur = -1
  private next = -1
  /** Seconds into the current clip. */
  private at = 0

  private clips: Frame[][]
  private fps: number
  private rng: () => number

  constructor(clips: Frame[][], fps: number, rng: () => number) {
    this.clips = clips
    this.fps = fps
    this.rng = rng
  }

  restart() {
    this.cur = this.next = -1
    this.at = 0
  }

  private other(not: number) {
    const n = this.clips.length
    if (n < 2 || not < 0) return Math.floor(this.rng() * n)
    return (not + 1 + Math.floor(this.rng() * (n - 1))) % n
  }

  /** Between the clip's frames: the view draws more often than the clip has frames. */
  private frame(clip: number, seconds: number) {
    const f = this.clips[clip]
    const at = Math.min(f.length - 1, Math.max(0, seconds * this.fps))
    const i = Math.floor(at)
    return mix(f[i], f[Math.min(f.length - 1, i + 1)], at - i)
  }

  step(dt: number): Frame | null {
    if (!this.clips.length) return null
    if (this.cur < 0) this.cur = this.other(-1)
    this.at += dt
    const length = this.clips[this.cur].length / this.fps
    const start = length - Math.min(FADE, length / 2)
    if (this.at < start) return this.frame(this.cur, this.at)
    if (this.next < 0) this.next = this.other(this.cur)
    const into = this.at - start
    const k = Math.min(1, into / (length - start))
    const out = mix(this.frame(this.cur, this.at), this.frame(this.next, into), smoothstep(k))
    if (k >= 1) {
      this.cur = this.next
      this.next = -1
      this.at = into
    }
    return out
  }
}

export class GesturePlayer {
  private idle: Track
  private thinking: Track

  constructor(clips: Clips, rng: () => number = Math.random) {
    this.idle = new Track(clips.idle, clips.fps, rng)
    this.thinking = new Track(clips.thinking, clips.fps, rng)
  }

  /** `dt` seconds; `think` is the pose's thinking mood 0..1. Null without idle clips. */
  step(dt: number, think: number): Frame | null {
    const idle = this.idle.step(dt)
    // Full thinking gesture from two thirds of the mood's strength: a half-raised hand reads as nothing.
    const k = smoothstep(Math.min(1, Math.max(0, think * 1.5)))
    if (k < 0.001) {
      this.thinking.restart()
      return idle
    }
    const hand = this.thinking.step(dt)
    return idle && hand ? mix(idle, hand, k) : idle
  }
}
