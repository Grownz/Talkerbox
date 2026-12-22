// The background image of the avatar (transparent mode): one image for all characters, placed per character
// (`background` in rig.json). Pure helpers; BackgroundLayer.svelte draws it as a CSS layer behind the figure.

export interface Background {
  /** Percent of the size at which the image just covers the view. */
  scale: number
  /** Shift to the right and down, percent of the view's width and height; scaled along, so zooming keeps the centre. */
  x: number
  y: number
}

/** Same ranges in src-tauri/src/rig.rs, which clamps as well. */
export const BG_LIMITS = {
  scale: [25, 400],
  x: [-150, 150],
  y: [-150, 150],
} as const satisfies Record<keyof Background, readonly [number, number]>

export const BG_DEFAULT: Readonly<Background> = { scale: 100, x: 0, y: 0 }

/** Any stored value (or none) as a placement in range, to a tenth of a percent. */
export function normBackground(raw?: Partial<Background> | null): Background {
  const out = { ...BG_DEFAULT }
  for (const k of Object.keys(BG_LIMITS) as (keyof Background)[]) {
    const v = raw?.[k]
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.round(Math.min(BG_LIMITS[k][1], Math.max(BG_LIMITS[k][0], v)) * 10) / 10
  }
  return out
}

/** What goes into rig.json: nothing for the default placement. */
export const storedBackground = (b: Background): Background | undefined => ((Object.keys(BG_DEFAULT) as (keyof Background)[]).every((k) => b[k] === BG_DEFAULT[k]) ? undefined : { ...b })

/** The placement after dragging `from` by `dx`, `dy` px in a view of `w` x `h` px: the image follows the pointer. */
export const dragBackground = (from: Background, dx: number, dy: number, w: number, h: number): Background =>
  normBackground({ scale: from.scale, x: from.x + (dx / (w || 1)) * (1e4 / from.scale), y: from.y + (dy / (h || 1)) * (1e4 / from.scale) })

/** The placement after turning the wheel by `deltaY` over the preview. */
export const zoomBackground = (b: Background, deltaY: number): Background => normBackground({ ...b, scale: b.scale * Math.exp(-deltaY * 0.001) })

/** CSS of the image (width / height = `ratio`) in a layer that is a size container and as large as the view. */
export const backgroundCss = (b: Background, ratio: number) =>
  `width:max(100cqw,${100 * ratio}cqh);transform:translate(-50%,-50%) scale(${b.scale / 100}) translate(${b.x}cqw,${b.y}cqh)`

/** The image to show, if any: only the transparent background has one; the other modes keep the choice. */
export const shownBackground = (bg: string, image: string | null): string | null => (bg === 'transparent' ? image : null)
