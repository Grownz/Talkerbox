// Ollama and models report no loading progress, so the bar is an estimate from the time elapsed so far.

/**
 * Percent shown after `elapsedMs` of a load that is expected to take `expectedMs`: linear up to 90 % at the expected
 * time, then slowly towards (never reaching) 100 %, so a load that takes longer than expected still moves.
 */
export function loadPercent(elapsedMs: number, expectedMs: number): number {
  const t = Math.max(0, elapsedMs) / Math.max(1, expectedMs)
  return Math.round(t <= 1 ? 90 * t : 90 + 9 * (1 - Math.exp(1 - t)))
}
