<script lang="ts">
  // Progress of a 3D model import: a glowing bar with the current step written in it, flames and sparks at its front.
  import { onMount } from 'svelte'
  import { advance, stageLine, type ImportStage } from './importBar'

  let { stage }: { stage: ImportStage } = $props()

  /** Room around the bar for the flames (px). */
  const PAD = 18
  let canvas: HTMLCanvasElement
  let p = $state(0)
  let line = $state('')

  interface Bit {
    x: number
    y: number
    vx: number
    vy: number
    age: number
    life: number
    size: number
    spark: boolean
  }

  onMount(() => {
    const still = matchMedia('(prefers-reduced-motion: reduce)')
    const g = canvas.getContext('2d')
    let bits: Bit[] = []
    let [raf, last, since, shown] = [0, performance.now(), performance.now(), stage]
    const frame = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000))
      // The bar moves by the real time, so it does not fall behind while the main thread was busy.
      p = advance(p, stage, (now - last) / 1000)
      last = now
      if (stage !== shown) [shown, since] = [stage, now]
      line = stageLine(stage, still.matches ? 0 : (now - since) / 1000)
      raf = requestAnimationFrame(frame)
      if (!g) return
      const [w, h, k] = [canvas.clientWidth, canvas.clientHeight, devicePixelRatio]
      if (canvas.width !== Math.round(w * k) || canvas.height !== Math.round(h * k)) [canvas.width, canvas.height] = [Math.round(w * k), Math.round(h * k)]
      g.setTransform(k, 0, 0, k, 0, 0)
      g.clearRect(0, 0, w, h)
      if (still.matches) return
      const front = PAD + p * (w - 2 * PAD)
      const r = () => Math.random()
      for (let i = 0; i < 3; i++) bits.push({ x: front - r() * 5, y: h / 2 + (r() - 0.5) * (h - 2 * PAD - 8), vx: -35 - r() * 70, vy: -20 - r() * 55, age: 0, life: 0.2 + r() * 0.4, size: 3 + r() * 5, spark: false })
      if (r() < 0.7) bits.push({ x: front, y: h / 2 + (r() - 0.5) * 12, vx: -30 - r() * 130, vy: -90 + r() * 140, age: 0, life: 0.3 + r() * 0.6, size: 1 + r() * 1.3, spark: true })
      bits = bits.filter((b) => (b.age += dt) < b.life)
      g.globalCompositeOperation = 'lighter'
      for (const b of bits) {
        const t = b.age / b.life
        if (b.spark) b.vy += 220 * dt
        b.x += b.vx * dt
        b.y += b.vy * dt
        // Yellow-white at birth, orange, then a fading red.
        const colour = `hsl(${48 - 40 * t} 100% ${(b.spark ? 75 : 55) - 20 * t}% / ${(1 - t) * (b.spark ? 1 : 0.28)})`
        g.beginPath()
        if (b.spark) {
          g.strokeStyle = colour
          g.lineWidth = b.size
          g.moveTo(b.x, b.y)
          g.lineTo(b.x - b.vx * 0.03, b.y - b.vy * 0.03)
          g.stroke()
        } else {
          g.fillStyle = colour
          g.ellipse(b.x, b.y, b.size * 1.5 * (1 - t * 0.8), b.size * (1 - t * 0.8), Math.atan2(b.vy, b.vx), 0, Math.PI * 2)
          g.fill()
        }
      }
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  })
</script>

<div class="import-bar" style="--pad: {PAD}px">
  <div class="track" role="progressbar" aria-label="Importing the 3D model" aria-valuetext={line}>
    <div class="fill" style="width: {p * 100}%"></div>
    <span class="line">{line}</span>
  </div>
  <canvas bind:this={canvas} aria-hidden="true"></canvas>
</div>

<style>
  .import-bar {
    position: relative;
    margin: 4px 0;
  }
  /* Dark in both themes: the fire and the white text stand out. */
  .track {
    position: relative;
    height: 28px;
    border-radius: 14px;
    overflow: hidden;
    background: #1c1620;
    box-shadow: inset 0 0 0 1px rgb(255 140 40 / 0.35), 0 0 12px rgb(255 110 20 / 0.25);
  }
  .fill {
    height: 100%;
    background: linear-gradient(90deg, #4a0d0d, #a3200c 45%, #e8610a 85%, #ffc43d);
  }
  .line {
    /* Above the flames: the text stays readable. */
    z-index: 1;
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0 14px;
    color: #fff;
    font-weight: 600;
    font-size: 0.85rem;
    white-space: nowrap;
    overflow: hidden;
    text-shadow: 0 1px 2px #000, 0 0 6px #000;
  }
  canvas {
    position: absolute;
    left: calc(-1 * var(--pad));
    top: calc(-1 * var(--pad));
    width: calc(100% + 2 * var(--pad));
    height: calc(100% + 2 * var(--pad));
    pointer-events: none;
  }
</style>
