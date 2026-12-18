<script lang="ts">
  import { notchesOf, stepVolume, VOLUME_STEP } from './volume'

  /** Volume in percent, 0-100. */
  let { value = $bindable() }: { value: number } = $props()

  // The exact position: a touchpad sends many deltas smaller than one percent, which `value` (whole percent) would lose.
  let exact = $state(100)
  $effect(() => {
    if (Math.round(exact) !== value) exact = value
  })

  function set(v: number) {
    exact = Math.min(100, Math.max(0, v))
    value = Math.round(exact)
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault()
    set(stepVolume(exact, notchesOf(e.deltaY, e.deltaMode)))
  }

  // Dragging: 120 px up or down is the whole range.
  let drag: { y: number; from: number } | null = null
  function onDown(e: PointerEvent) {
    drag = { y: e.clientY, from: exact }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  function onMove(e: PointerEvent) {
    if (drag) set(drag.from + ((drag.y - e.clientY) / 120) * 100)
  }

  function onKey(e: KeyboardEvent) {
    const to: Record<string, number> = {
      ArrowUp: exact + VOLUME_STEP,
      ArrowRight: exact + VOLUME_STEP,
      PageUp: exact + 4 * VOLUME_STEP,
      ArrowDown: exact - VOLUME_STEP,
      ArrowLeft: exact - VOLUME_STEP,
      PageDown: exact - 4 * VOLUME_STEP,
      Home: 100,
      End: 0,
    }
    if (!(e.key in to)) return
    e.preventDefault()
    set(to[e.key])
  }
</script>

<!-- The ridges move with the value, so turning the wheel looks like turning it. -->
<div
  class="vol-wheel"
  role="slider"
  tabindex="0"
  aria-label="Speech volume"
  aria-orientation="vertical"
  aria-valuemin="0"
  aria-valuemax="100"
  aria-valuenow={value}
  aria-valuetext={value ? `${value}%` : 'Muted'}
  title={`Speech volume ${value ? `${value}%` : '(muted)'}: scroll or drag up and down, or use the arrow keys`}
  style="--ridge: {(exact * 0.9).toFixed(1)}px"
  onwheel={onWheel}
  onpointerdown={onDown}
  onpointermove={onMove}
  onpointerup={() => (drag = null)}
  onpointercancel={() => (drag = null)}
  onkeydown={onKey}
>
  <span class="vol-level" aria-hidden="true" style="height: {exact}%"></span>
</div>
