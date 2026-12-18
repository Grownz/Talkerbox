// Speech output volume: the percent the wheel shows, and the gain it stands for.

export const VOLUME_STEP = 5

/** Whole percent within 0-100; anything else (a hand-edited file) becomes full volume. */
export function clampVolume(v: number): number {
  return Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : 100
}

/** Gain for a percent. Squared, because loudness is heard roughly logarithmically: half the wheel is about -12 dB. */
export function gainOf(percent: number): number {
  const p = clampVolume(percent) / 100
  return p * p
}

/** Wheel notches for a wheel event: a mouse notch is 100 px (or 3 lines), a touchpad sends many small pixel deltas. */
export function notchesOf(deltaY: number, deltaMode: number): number {
  return deltaMode === 1 ? -deltaY / 3 : -deltaY / 100
}

/** The volume after `notches` wheel notches (up is positive). Not rounded: a touchpad's small deltas must add up. */
export function stepVolume(percent: number, notches: number): number {
  return Math.min(100, Math.max(0, percent + notches * VOLUME_STEP))
}
