// The progress bar of a 3D model import (ImportBar.svelte). The backend reports no percentages, so the bar creeps towards
// the end of the current step without reaching it, and jumps on with the next one.

export type ImportStage = 'read' | 'blender' | 'melt' | 'store' | 'portrait' | 'done'

/** Where a step ends on the bar (0..1), how long it typically takes (s) and what is said meanwhile. */
export const STAGES: Record<ImportStage, { to: number; tau: number; lines: string[] }> = {
  read: { to: 0.65, tau: 4, lines: ['Unsealing the ancient scroll…', 'Counting every last polygon…', 'Untangling the skeleton…', 'Waking the textures from their slumber…'] },
  blender: { to: 0.72, tau: 60, lines: ['Summoning the Blender spirits…', 'Baking materials in dragonfire…', 'Braiding strands of hair into ribbons…', 'Coaxing shape keys out of hiding…', 'Patience, great art takes a while…'] },
  melt: { to: 0.74, tau: 5, lines: ['Melting down the FBX ore…', 'Hammering bones into place…', 'Stitching the seams with starlight…'] },
  store: { to: 0.8, tau: 2, lines: ['Sealing the soul into its vessel…'] },
  portrait: { to: 0.96, tau: 3, lines: ['Painting a heroic portrait…', 'Finding the best angle…', 'Adding a twinkle to the eyes…'] },
  done: { to: 1, tau: 0.08, lines: ['Behold! Your character has arrived!'] },
}

/** The bar's position `dt` seconds after `p`; it never goes back. */
export const advance = (p: number, stage: ImportStage, dt: number) => p + Math.max(0, STAGES[stage].to - p) * (1 - Math.exp(-Math.max(0, dt) / STAGES[stage].tau))

/** The line shown `t` seconds into a step: they take turns. */
export const stageLine = (stage: ImportStage, t: number) => STAGES[stage].lines[Math.floor(Math.max(0, t) / 2.6) % STAGES[stage].lines.length]
