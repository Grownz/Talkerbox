<script lang="ts">
  // The avatar's background image as a layer that fills its positioned parent, behind the figure (which comes after it
  // in the page and is positioned too). While `moving` a second layer on top takes the pointer: dragging moves the
  // image, the wheel scales it. Used by the avatar view, both editors and the Avatar card.
  import { api } from './api'
  import { BG_DEFAULT, backgroundCss, dragBackground, zoomBackground, type Background } from './background'

  let {
    name,
    place = $bindable({ ...BG_DEFAULT }),
    opacity = 1,
    moving = false,
    onColour,
    onError = (e) => console.warn('The background image could not be shown', e),
    onBegin,
    onEnd,
  }: {
    /** `avatarBgImage` of the settings; null = no layer. */
    name: string | null
    place?: Background
    opacity?: number
    moving?: boolean
    /** Average colour of the image once it is shown, '' without one. */
    onColour?: (colour: string) => void
    onError?: (e: unknown) => void
    /** A drag or a turn of the wheel starts (called again for every step) and is over. */
    onBegin?: () => void
    onEnd?: () => void
  } = $props()

  let shown = $state.raw<{ url: string; ratio: number } | null>(null)
  $effect(() => {
    if (!name) return
    const file = name
    let gone = false
    let url = ''
    ;(async () => {
      const blob = await api.avatarBackground(file)
      if (gone) return
      url = URL.createObjectURL(blob)
      const img = new Image()
      img.src = url
      await img.decode()
      if (gone) return
      shown = { url, ratio: img.naturalWidth / img.naturalHeight }
      onColour?.(average(img))
    })().catch((e) => gone || onError(e))
    return () => {
      gone = true
      shown = null
      onColour?.('')
      URL.revokeObjectURL(url)
    }
  })

  /** For the light wrap of 3D characters. */
  function average(img: HTMLImageElement) {
    const c = document.createElement('canvas')
    c.width = c.height = 1
    const ctx = c.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, 0, 0, 1, 1)
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
    return `rgb(${r}, ${g}, ${b})`
  }

  let grab = $state.raw<{ x: number; y: number; from: Background } | null>(null)
  function down(e: PointerEvent) {
    if (e.button !== 0) return
    e.preventDefault()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    grab = { x: e.clientX, y: e.clientY, from: place }
  }
  function move(e: PointerEvent) {
    if (!grab) return
    const el = e.currentTarget as HTMLElement
    onBegin?.()
    place = dragBackground(grab.from, e.clientX - grab.x, e.clientY - grab.y, el.clientWidth, el.clientHeight)
  }
  function up() {
    if (grab) onEnd?.()
    grab = null
  }
  let wheelTimer: ReturnType<typeof setTimeout> | undefined
  function wheel(e: WheelEvent) {
    e.preventDefault()
    onBegin?.()
    place = zoomBackground(place, e.deltaY)
    clearTimeout(wheelTimer)
    wheelTimer = setTimeout(() => onEnd?.(), 300)
  }
</script>

{#if shown}
  <div class="bg" aria-hidden="true" style:opacity><img src={shown.url} alt="" draggable="false" style={backgroundCss(place, shown.ratio)} /></div>
  {#if moving}
    <!-- The sliders of BackgroundControls.svelte do the same from the keyboard. -->
    <div class="grab" class:on={!!grab} role="presentation" onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} onwheel={wheel} oncontextmenu={(e) => e.preventDefault()}>
      <span>Moving the background image</span>
    </div>
  {/if}
{/if}

<style>
  .bg {
    position: absolute;
    inset: 0;
    overflow: hidden;
    border-radius: inherit;
    container-type: size;
    pointer-events: none;
  }
  img {
    position: absolute;
    left: 50%;
    top: 50%;
    max-width: none;
    height: auto;
  }
  .grab {
    position: absolute;
    inset: 0;
    z-index: 2;
    border-radius: inherit;
    outline: 2px dashed var(--acc);
    outline-offset: -2px;
    cursor: move;
    touch-action: none;
    user-select: none;
  }
  .grab span {
    position: absolute;
    top: 8px;
    left: 50%;
    transform: translateX(-50%);
    padding: 3px 10px;
    border-radius: var(--r);
    background: var(--surface);
    color: var(--text);
    font-size: var(--fs-sm);
    white-space: nowrap;
  }
</style>
