// Renderer for a saved character in the avatar window: the shared renderer (rigRender.ts) on a canvas that fits the
// window (contain, centred, crisp on HiDPI). Textures are cut once per load; each frame only transforms and blits.
// Without a mask the whole image is shown; without parts it only sways, and bobs with the speech when there is no mouth.
import type { Puppet } from './demoPuppet'
import { headAndChest, type Rig } from './rig'
import { fullBody } from './view3d'
import { SoftBodies } from './softMesh'
import { drawRig, rigSprites, type Pose, type RigSprites } from './rigRender'

/** Long side of the cached textures: enough for a large HiDPI window, far below an 8192 px import. */
const MAX_SIDE = 2048

export class RigPuppet implements Puppet {
  private canvas = document.createElement('canvas')
  private ctx: CanvasRenderingContext2D
  private sprites: RigSprites
  private w: number
  private h: number
  private bob: boolean
  private soft: SoftBodies
  private bust: ReturnType<typeof headAndChest>
  private ro: ResizeObserver

  /** `img` must already be decoded (see PuppetView), so a broken image never replaces the current figure. */
  constructor(
    private host: HTMLElement,
    private rig: Rig,
    private img: HTMLImageElement,
    fill: ImageBitmap | null = null,
  ) {
    // Real decoded size, so the 0..1 coordinates match what the editors showed.
    const iw = img.naturalWidth || rig.image.width
    const ih = img.naturalHeight || rig.image.height
    const s = Math.min(1, MAX_SIDE / Math.max(iw, ih))
    this.w = Math.max(1, Math.round(iw * s))
    this.h = Math.max(1, Math.round(ih * s))
    this.sprites = rigSprites(rig, img, this.w, this.h, fill)
    this.soft = new SoftBodies(rig, this.w, this.h)
    this.bust = headAndChest(rig, this.w, this.h)
    this.bob = !rig.parts.some((p) => p.role === 'mouth')
    this.ctx = this.canvas.getContext('2d')!
    this.canvas.setAttribute('role', 'img')
    this.canvas.setAttribute('aria-label', rig.name)
    this.canvas.style.cssText = 'width:100%;height:100%;display:block'
    host.replaceChildren(this.canvas)
    this.ro = new ResizeObserver(() => this.resize())
    this.ro.observe(host)
    this.resize()
  }

  /** What the last frame drew, so a resize can paint it again at once (see `resize`). */
  private shown: { pose: Pose; bob: number; swing: ReturnType<SoftBodies['step']> } | null = null

  private resize() {
    const dpr = devicePixelRatio || 1
    this.canvas.width = Math.max(1, Math.round(this.host.clientWidth * dpr))
    this.canvas.height = Math.max(1, Math.round(this.host.clientHeight * dpr))
    // Setting the size clears the canvas, and the next frame can be 33-66 ms away when docked (throttled): without this
    // the blank canvas is painted in between and the figure flickers while the window is being resized.
    if (this.shown) this.paint(this.shown.pose, this.shown.bob, this.shown.swing)
  }

  frame(pose: Pose) {
    // Moving the window to a screen with another scale changes devicePixelRatio without a resize.
    if (this.canvas.width !== Math.max(1, Math.round(this.host.clientWidth * (devicePixelRatio || 1)))) this.resize()
    const { h } = this
    const bob = ((this.bob ? -pose.mouth * 0.015 : 0) + pose.lift) * h
    const swing = this.soft.step(performance.now(), pose, bob)
    this.shown = { pose, bob, swing }
    this.paint(pose, bob, swing)
  }

  private paint(pose: Pose, bob: number, swing: ReturnType<SoftBodies['step']>) {
    const { canvas, ctx, w, h } = this
    // The whole picture in a tall view, else head and chest (as for 3D characters). Contain, with a little room for the
    // sway (about the bottom centre) and the bob.
    const v = (!fullBody(canvas.width, canvas.height) && this.bust) || { x: 0, y: 0, w, h }
    const z = Math.min(canvas.width / (v.w * 1.04), canvas.height / (v.h * 1.03))
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.imageSmoothingQuality = 'high'
    ctx.setTransform(z, 0, 0, z, canvas.width / 2 - (v.x + v.w / 2) * z, canvas.height / 2 - (v.y + v.h / 2) * z + bob * z)
    drawRig(ctx, this.rig, this.img, w, h, pose, this.sprites, null, swing)
  }

  nudge(sx: number, sy: number) {
    this.soft.nudge(sx, sy)
  }

  destroy() {
    this.ro.disconnect()
  }
}
