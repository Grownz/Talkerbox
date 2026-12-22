// Graphics settings of the 3D characters (Avatar card, "Graphics"), shared by the avatar window, the docked view and
// the model editor: choices, presets, checking and the render resolution. No three.js here, so it is unit-tested in
// node (tests/graphics3d.test.ts); vrmPuppet.ts and post3d.ts apply the settings.
import { pixelRatio } from './view3d.ts'

/** Choices with their labels, the first one is off (or today's look). The Rust side (config.rs) accepts the same values. */
export const CHOICES = {
  anisotropy: { 1: 'Standard', 4: '4x', 8: '8x', 16: '16x' },
  supersampling: { 100: 'Off (1x)', 150: '1.5x', 200: '2x' },
  shadowMap: { 1024: 'Standard (1024)', 2048: 'Fine (2048)', 4096: 'Very fine (4096)' },
  toneMapping: { none: 'None', neutral: 'Neutral', agx: 'AgX', aces: 'ACES' },
  environment: { room: 'Room', studio: 'Studio', sunset: 'Sunset', neon: 'Neon' },
  aa: { none: 'Standard', fxaa: 'FXAA (fast)', smaa: 'SMAA (fine)' },
  look: { none: 'None', warm: 'Warm', film: 'Film', pastel: 'Pastel' },
} as const
/** [min, max] of the sliders, percent. */
export const GRAPHICS_LIMITS = { exposure: [25, 200], sharpen: [0, 100], bloom: [0, 100], lightWrap: [0, 100], ambientOcclusion: [0, 100], contactShadows: [0, 100], skinGlow: [0, 100], hairHighlight: [0, 100] } as const

export type ToneMapping = keyof typeof CHOICES.toneMapping
export type Environment = keyof typeof CHOICES.environment
export type ColourLook = keyof typeof CHOICES.look

export interface Graphics {
  /** Texture filtering for surfaces seen at an angle: samples per texel (1 = off). */
  anisotropy: number
  /** Percent of the normal resolution the picture is rendered at before it is scaled down. */
  supersampling: number
  /** Side (px) of the key light's shadow map. */
  shadowMap: number
  toneMapping: ToneMapping
  /** Percent; only with a tone mapping. */
  exposure: number
  /** Surroundings that light and reflect in PBR materials (not in MToon ones of VRM models). */
  environment: Environment
  /** Edge smoothing in the finished picture, on top of the multisampling that is always on. */
  aa: keyof typeof CHOICES.aa
  /** Percent. */
  sharpen: number
  look: ColourLook
  /** Percent: glow around bright areas. */
  bloom: number
  /** The figure's shadow on the floor from the key light instead of the round one under the feet. */
  groundShadow: boolean
  /** Models with PBR materials are drawn with the toon material of VRM models and outlines (toon3d.ts). */
  animeLook: boolean
  /** Percent: the colour of the avatar background on the figure's edges. */
  lightWrap: number
  /** Percent: darker creases (screen3d.ts). */
  ambientOcclusion: number
  /** Percent: short shadows of what rests on the figure (screen3d.ts). */
  contactShadows: number
  /** The key light's shadow gets softer with the distance to what throws it (pcss3d.ts). */
  hardeningShadows: boolean
  /** Percent: warm light at the edge between light and shade on skin (skinHair3d.ts). */
  skinGlow: number
  /** Percent: a bright ring on hair (skinHair3d.ts). */
  hairHighlight: number
}
export const PRESETS = ['off', 'low', 'medium', 'high', 'custom'] as const
export type Preset = (typeof PRESETS)[number]
/** What is stored (Settings.avatarGraphics): the preset, and the values "Custom" uses. */
export interface GraphicsSettings extends Graphics {
  preset: Preset
}

/** Exactly the plain renderer: no extra pass and no extra cost. */
export const GRAPHICS_OFF: Graphics = { anisotropy: 1, supersampling: 100, shadowMap: 1024, toneMapping: 'none', exposure: 100, environment: 'room', aa: 'none', sharpen: 0, look: 'none', bloom: 0, groundShadow: false, animeLook: false, lightWrap: 0, ambientOcclusion: 0, contactShadows: 0, hardeningShadows: false, skinGlow: 0, hairHighlight: 0 }
/** The presets raise the quality and leave the colours, the light and the style alone. */
export const PRESET_GRAPHICS: Record<Exclude<Preset, 'custom'>, Graphics> = {
  off: GRAPHICS_OFF,
  low: { ...GRAPHICS_OFF, anisotropy: 4, shadowMap: 2048 },
  medium: { ...GRAPHICS_OFF, anisotropy: 8, shadowMap: 2048, aa: 'smaa', sharpen: 20 },
  high: { ...GRAPHICS_OFF, anisotropy: 16, supersampling: 150, shadowMap: 4096, aa: 'smaa', sharpen: 20, bloom: 25, groundShadow: true, ambientOcclusion: 50, contactShadows: 40, hardeningShadows: true },
}
const KEYS = Object.keys(GRAPHICS_OFF) as (keyof Graphics)[]

export const defaultGraphics = (): GraphicsSettings => ({ preset: 'off', ...GRAPHICS_OFF })

/** The values to render with: the preset's, or for "Custom" the stored ones; anything unknown falls back to off. */
export function graphicsOf(raw: Partial<GraphicsSettings> | null | undefined): Graphics {
  const preset = raw?.preset ?? 'off'
  if (preset !== 'custom') return PRESET_GRAPHICS[Object.hasOwn(PRESET_GRAPHICS, preset) ? preset : 'off']
  const out: Record<string, unknown> = { ...GRAPHICS_OFF }
  for (const k of KEYS) {
    const v = raw![k]
    if (k in CHOICES) {
      if (Object.hasOwn(CHOICES[k as keyof typeof CHOICES], v as string) && typeof v === typeof GRAPHICS_OFF[k]) out[k] = v
    } else if (typeof GRAPHICS_OFF[k] === 'boolean') {
      if (typeof v === 'boolean') out[k] = v
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      const [lo, hi] = GRAPHICS_LIMITS[k as keyof typeof GRAPHICS_LIMITS]
      out[k] = Math.min(hi, Math.max(lo, v))
    }
  }
  return out as unknown as Graphics
}

/** Chooses a preset. "Custom" brings back its own values; the first time it starts from what is shown now. */
export function choosePreset(s: GraphicsSettings, preset: Preset): GraphicsSettings {
  const untouched = KEYS.every((k) => s[k] === GRAPHICS_OFF[k])
  return { ...s, ...(preset === 'custom' && untouched ? graphicsOf(s) : {}), preset }
}
/** Changes one value: what is shown now with that change becomes "Custom". */
export const changeGraphics = (s: GraphicsSettings, change: Partial<Graphics>): GraphicsSettings => ({ ...graphicsOf(s), ...change, preset: 'custom' })

/** Whether the picture needs the post-processing passes (post3d.ts); without them it is drawn straight to the canvas. */
export const needsPost = (g: Graphics) => g.aa !== 'none' || g.sharpen > 0 || g.look !== 'none' || g.bloom > 0 || g.lightWrap > 0 || g.ambientOcclusion > 0 || g.contactShadows > 0

/** Most pixels supersampling may lead to (twice a 4K screen); the passes keep several buffers of that size. */
const MAX_PIXELS = 2 * 3840 * 2160
/**
 * Pixel ratio of the drawing buffer for a `w` x `h` CSS px view: view3d.pixelRatio times the supersampling, docked
 * still at most 1.5; supersampling stops at MAX_PIXELS, and no side gets longer than `maxSide` px (the GPU's limit).
 */
export function renderRatio(dpr: number, docked: boolean, supersampling: number, w: number, h: number, maxSide: number) {
  const base = pixelRatio(dpr, docked)
  const wanted = Math.min((base * supersampling) / 100, docked ? 1.5 : Infinity)
  return Math.min(Math.max(base, Math.min(wanted, Math.sqrt(MAX_PIXELS / (w * h)))), maxSide / Math.max(w, h))
}

/** A colour look in display colours (sRGB, 0..1): saturation, contrast around middle grey, a gain and a lift per channel. */
export interface Grade {
  saturation: number
  contrast: number
  gain: readonly [number, number, number]
  lift: readonly [number, number, number]
}
export const LOOKS: Record<ColourLook, Grade> = {
  none: { saturation: 1, contrast: 1, gain: [1, 1, 1], lift: [0, 0, 0] },
  warm: { saturation: 1.05, contrast: 1, gain: [1.05, 1, 0.9], lift: [0.01, 0, 0] },
  film: { saturation: 0.85, contrast: 1.12, gain: [1, 0.98, 0.93], lift: [0, 0.012, 0.03] },
  pastel: { saturation: 0.8, contrast: 0.85, gain: [0.95, 0.94, 0.96], lift: [0.06, 0.05, 0.07] },
}
