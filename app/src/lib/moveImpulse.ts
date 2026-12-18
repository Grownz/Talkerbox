// Turns the avatar window being dragged into a push for the soft parts: they lag behind when the window speeds up
// and swing on when it stops, like hair on a moving head. Only a change of speed pushes; a steady drag does not.
// Pure (positions and times in, push out), so it is unit-tested (tests/moveImpulse.test.ts).

/** Time constant (ms) of the speed estimate: move events are noisy (rounded pixels, uneven spacing). */
export const SPEED_TAU = 40
/** A longer pause between move events means a new drag: the speed starts again from rest. */
export const DRAG_GAP = 200
/** Push per change of speed, in part lengths per second for a speed change of one window height per second. */
export const GAIN = 1.2
/** Largest push on either axis (part lengths per second); about as strong as the editor's Nudge. */
export const MAX_PUSH = 4
const MIN_PUSH = 0.05

export class MoveImpulse {
  private at: { x: number; y: number; t: number } | null = null
  private vx = 0
  private vy = 0

  /**
   * The window is now at (`x`, `y`) physical px at time `t` ms; `size` is the window height in px (so a small and a
   * large window swing alike). Returns the push [sx, sy] for `SoftBodies.nudge`, or null when it is too small to see.
   */
  move(x: number, y: number, t: number, size: number): [number, number] | null {
    const last = this.at
    this.at = { x, y, t }
    if (!last || !(size > 0) || t - last.t > DRAG_GAP) {
      this.vx = this.vy = 0
      return null
    }
    const dt = Math.max(1, t - last.t)
    const a = 1 - Math.exp(-dt / SPEED_TAU)
    const dvx = ((x - last.x) / dt) * 1000 - this.vx
    const dvy = ((y - last.y) / dt) * 1000 - this.vy
    this.vx += dvx * a
    this.vy += dvy * a
    // The soft part stays behind, so the push goes against the change of speed.
    const k = (GAIN * a) / size
    const sx = Math.max(-MAX_PUSH, Math.min(MAX_PUSH, -dvx * k))
    const sy = Math.max(-MAX_PUSH, Math.min(MAX_PUSH, -dvy * k))
    return Math.abs(sx) < MIN_PUSH && Math.abs(sy) < MIN_PUSH ? null : [sx, sy]
  }
}
