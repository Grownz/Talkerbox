<script lang="ts">
  // The avatar: plays mouth envelopes and shapes from the main window on its own rAF clock; poseGen.ts turns them
  // into mouth, blink, sway and gestures. Runs in the avatar window (with its own title bar) and, `docked`, in the
  // main window's sidebar, where `listen` is the in-page bus (avatar.svelte.ts) instead of Tauri events.
  import { listen as tauriListen } from '@tauri-apps/api/event'
  import { getCurrentWindow } from '@tauri-apps/api/window'
  import { onMount } from 'svelte'
  import { api, errText } from './api'
  import { puppetClose, type AvatarOptions, type AvatarVoices } from './avatar.svelte'
  import { normBackground, shownBackground } from './background'
  import BackgroundLayer from './BackgroundLayer.svelte'
  import { EnvelopeQueue, type AvatarSentence } from './avatarQueue'
  import { DemoPuppet, type Puppet } from './demoPuppet'
  import { defaultGraphics, graphicsOf, needsPost } from './graphics3d'
  import Icon from './Icon.svelte'
  import { buildKey, normLook3d } from './look3d'
  import { MoveImpulse } from './moveImpulse'
  import { PoseGen } from './poseGen'
  import { RigPuppet } from './rigPuppet'
  import { DOCKED_FPS, FpsMeter, FrameBudget, MAX_FPS, notice3d, paused } from './view3d'
  import VoicePicker from './VoicePicker.svelte'
  import type { VrmPuppet as Vrm } from './vrmPuppet'

  type Listen = <T>(event: string, cb: (e: { payload: T }) => void) => Promise<() => void>
  let {
    docked = false,
    listen = tauriListen,
    ready = () => void api.puppetReady(),
  }: { docked?: boolean; listen?: Listen; ready?: () => void } = $props()

  let opts = $state<AvatarOptions>({ bg: 'normal', image: null, opacity: 100, expression: 100, moods: {}, stiffness: 100, damping: 100, graphics: defaultGraphics(), showFps: false, cloth: true, character: null, rev: 0 })
  let host: HTMLDivElement
  // Why a 3D character is shown as the demo figure (no WebGL, software rendering, broken model); '' otherwise.
  let notice = $state('')
  let fps = $state<number | null>(null)

  // The background image: where it lies behind the shown character, and its average colour once it is shown ('' = none).
  let place = $state.raw(normBackground())
  let imageColour = $state('')
  let regraph = () => {}
  $effect(() => {
    void imageColour
    regraph()
  })

  // Transparent mode: the window itself is transparent, so html/body must not paint the theme background.
  $effect(() => {
    if (docked) return
    const clear = opts.bg === 'transparent'
    document.documentElement.style.background = clear ? 'transparent' : ''
    document.body.style.background = clear ? 'transparent' : ''
  })

  // Title bar: always shown on an opaque window; with a see-through background it fades out and comes back while
  // the pointer is over the window (or a bar button has keyboard focus).
  const autoHide = $derived(opts.bg === 'transparent' && opts.opacity < 100)
  let hover = $state(false)
  // The opacity slider: while it is dragged the bar stays shown and echoes of older values do not move it back.
  let sliding = $state(false)
  let pinned = $state(false)
  // The voice menu (window only): the chat's list and choice, sent by the main window; the bar stays shown while open.
  let voiceMenu = $state<AvatarVoices>({ voices: [], details: [], packNames: {}, value: null })
  let voiceOpen = $state(false)
  let hideTimer: ReturnType<typeof setTimeout> | undefined
  const enter = () => {
    clearTimeout(hideTimer)
    hover = true
  }
  const leave = () => {
    clearTimeout(hideTimer)
    hideTimer = setTimeout(() => (hover = false), 600)
  }
  const drag = (e: MouseEvent) => {
    if (e.button === 0 && !(e.target as Element).closest('button, input, [role="listbox"]')) void getCurrentWindow().startDragging()
  }
  // Errors cannot be shown in this window; the console is the only place for them.
  const report = (what: string) => (e: unknown) => console.warn(`${what} failed: ${errText(e)}`)

  const setOpacity = (e: Event) => {
    opts.opacity = +(e.currentTarget as HTMLInputElement).value
    api.puppetSetOpacity(opts.opacity).catch(report('Setting the opacity'))
  }
  const setVoice = (id: string | null) => {
    if (!id) return
    voiceMenu.value = id
    api.puppetSetVoice(id).catch(report('Choosing the voice'))
  }
  const togglePin = () => {
    const on = !pinned
    api.puppetSetOnTop(on).then(() => (pinned = on), report('Pinning'))
  }

  onMount(() => {
    api.puppetOnTop().then((on) => (pinned = on), report('Reading the pin state'))
    let puppet: Puppet = new DemoPuppet(host)
    let shown = 'demo'
    let imageUrl = ''
    let loading = 0
    /** The load (`loading`) under way for a canvas with antialiasing. */
    let refit = 0
    /** The shown 3D character and what it was built from: a saved edit of the rest is applied to it without a reload. */
    let live: { id: string; key: string; puppet: Vrm } | null = null
    // Docked, the green screen is not shown: the theme's background is behind the figure.
    const graphics = () => {
      const g = graphicsOf(opts.graphics)
      puppet.graphics?.(g, opts.bg === 'green' && !docked ? '#00ff00' : imageColour)
      // Its canvas has no antialiasing and now needs it: loaded again, once.
      if (live && !live.puppet.fits(g) && refit !== loading) {
        void show(opts.character)
        refit = loading
      }
    }
    regraph = graphics
    // Swaps to the saved character, or back to the demo figure when there is none or it cannot be loaded.
    async function show(id: string | null) {
      const token = ++loading
      let next: Puppet | null = null
      let next3d: typeof live = null
      let url = ''
      let fill: ImageBitmap | null = null
      let why = ''
      let at = normBackground()
      if (id) {
        let is3d = false
        try {
          const rig = await api.avatarLoad(id)
          is3d = rig.engine === '3d'
          at = normBackground(rig.background)
          if (is3d) {
            // A separate chunk (three.js, three-vrm), loaded only now.
            const { loadVrm, release, VrmPuppet } = await import('./vrmPuppet')
            const look = normLook3d(rig.look3d)
            const key = buildKey(look)
            if (token !== loading) return
            const g = graphicsOf(opts.graphics)
            if (live?.id === id && live.key === key && live.puppet.fits(g)) {
              place = at
              return live.puppet.setLook(look)
            }
            const v = await loadVrm(() => api.avatarModel(id), look, !needsPost(g))
            if (token === loading) next3d = { id, key, puppet: (next = new VrmPuppet(host, v, docked, rig.name, look, false, graphicsOf(opts.graphics))) }
            else release(v.renderer, v.scene)
          } else {
            url = URL.createObjectURL(await api.avatarImage(rig))
            const img = new Image()
            img.src = url
            await img.decode()
            // The AI fill under moved parts; without it (or if it cannot be read) the classic fill is used.
            fill = rig.fill?.mode === 'ai' && rig.fill.image ? await api.avatarFill(id).then(createImageBitmap, () => null) : null
            if (token === loading) next = new RigPuppet(host, rig, img, fill)
          }
        } catch (e) {
          if (is3d) why = notice3d(e)
          console.warn(`Avatar character '${id}' could not be shown; using the demo figure`, e)
        }
      }
      // Superseded (a newer call, or unmounted) or failed: free the image (up to 20 MB) and the fill now.
      if (token !== loading || !next) {
        URL.revokeObjectURL(url)
        fill?.close()
        if (token !== loading) return
      }
      notice = why
      place = next ? at : normBackground()
      puppet.destroy?.()
      puppet = next ?? new DemoPuppet(host)
      live = next3d
      refit = 0
      puppet.springs?.(opts.stiffness, opts.damping)
      puppet.clothes?.(opts.cloth)
      graphics()
      URL.revokeObjectURL(imageUrl)
      imageUrl = next ? url : ''
    }

    const queue = new EnvelopeQueue()
    const now = () => performance.timeOrigin + performance.now()
    const still = matchMedia('(prefers-reduced-motion: reduce)')
    const gen = new PoseGen(Math.random, performance.now())
    // The added face animations: read on the first options and again when the list changes. The 3D code is a
    // separate chunk, so it is only loaded when there is something to hand over.
    let animRev: number | null = null
    const animations = () =>
      api.faceAnimList().then(async (files) => {
        const { setAdded } = await import('./faceClips')
        const bad = setAdded(files)
        if (bad.length) console.warn(`Face animations that could not be read: ${bad.join(', ')}`)
      }, report('Reading the face animations'))
    let raf = 0
    const budget = new FrameBudget(docked ? DOCKED_FPS : MAX_FPS)
    const meter = new FpsMeter()
    function frame(t: number) {
      const m = queue.sample(now())
      // Docked, the figure shares the main window's thread with the chat and draws at DOCKED_FPS. The window has its
      // own process and runs at up to MAX_FPS (a 3D character keeps to that itself).
      if ((!docked && live) || budget.due(t)) {
        // Reduced motion: no sway and no gestures; the mouth and blinking still follow.
        if (puppet.frame(gen.step(t, m.level, still.matches, m), still.matches ? 0 : t) !== false) fps = meter.tick(t) ?? fps
      }
      raf = requestAnimationFrame(frame)
    }
    // No drawing while the window is hidden or minimised, or the figure has no room (docked in a short sidebar); the
    // envelope queue keeps its own clock. WebView2 does not always report a minimised window as hidden (wry does not
    // hide the webview), so the Rust side tells us too (for the main window through `app://minimized`).
    let minimized = false
    const run = () => {
      cancelAnimationFrame(raf)
      raf = paused(document.hidden, minimized, host.clientWidth, host.clientHeight) ? 0 : requestAnimationFrame(frame)
    }
    document.addEventListener('visibilitychange', run)
    const ro = new ResizeObserver(run)
    ro.observe(host)
    run()
    // Dragging the window pushes the soft parts (hair, ears, ...): they lag when it speeds up and swing on when it stops.
    // Not when docked (no window of its own) and not with reduced motion.
    const moved = new MoveImpulse()
    const unmove = docked
      ? null
      : getCurrentWindow().onMoved(({ payload: p }) => {
          if (still.matches) return
          const push = moved.move(p.x, p.y, performance.now(), window.innerHeight * devicePixelRatio)
          if (push) puppet.nudge?.(...push)
        })
    unmove?.catch(report('Following the window'))
    const off = [
      listen<AvatarSentence>('avatar://sentence', (e) => {
        // Delivery latency between the windows; the envelope itself is timed by startMs, not by arrival.
        if (e.payload.sentMs) host.dataset.latencyMs = (now() - e.payload.sentMs).toFixed(1)
        queue.push(e.payload)
        // Not drawing (hidden or minimised): nothing samples the queue, so drop finished sentences here.
        if (!raf) queue.sample(now())
      }),
      listen<{ source?: string } | null>('avatar://stop', (e) => queue.clear(e.payload?.source)),
      listen<AvatarVoices>('avatar://voices', (e) => (voiceMenu = e.payload)),
      listen<boolean>('avatar://minimized', (e) => {
        minimized = e.payload
        run()
      }),
      listen<AvatarOptions>('avatar://options', (e) => {
        opts = sliding ? { ...e.payload, opacity: opts.opacity } : e.payload
        gen.setExpression(opts.expression, opts.moods)
        puppet.springs?.(opts.stiffness, opts.damping)
        puppet.clothes?.(opts.cloth)
        graphics()
        if (animRev !== (opts.animRev ?? 0)) {
          animRev = opts.animRev ?? 0
          void animations()
        }
        // A saved edit (new rev) reloads the same character.
        const key = opts.character ? `${opts.character}#${opts.rev ?? 0}` : 'demo'
        if (key !== shown) {
          shown = key
          void show(opts.character ?? null)
        }
      }),
      // A reloaded main window asks whether the avatar window is open.
      listen('avatar://ping', ready),
    ]
    // Ask the main window for options once the listeners are registered.
    void Promise.all(off).then(ready)
    return () => {
      loading++ // a load still in flight frees its result instead of showing it
      cancelAnimationFrame(raf)
      clearTimeout(hideTimer)
      ro.disconnect()
      document.removeEventListener('visibilitychange', run)
      puppet.destroy?.()
      URL.revokeObjectURL(imageUrl)
      off.forEach((p) => void p.then((u) => u()))
      void unmove?.then((u) => u(), () => {})
    }
  })
</script>

<div
  class="stage"
  class:docked
  role="presentation"
  onmouseenter={enter}
  onmouseleave={leave}
  style:background={docked
    ? 'transparent'
    : opts.bg === 'green'
      ? '#00ff00'
      : opts.bg === 'transparent'
        ? imageColour
          ? 'transparent'
          : `color-mix(in srgb, var(--win-bg) ${opts.opacity}%, transparent)`
        : 'var(--win-bg)'}
>
  {#if !docked}
    <!-- svelte-ignore a11y_no_static_element_interactions (dragging the window is mouse-only, like a native title bar) -->
    <header class="tb" class:auto={autoHide} class:show={hover || sliding || voiceOpen} onmousedown={drag}>
      <span class="tt"
        ><Icon name="figure" /><span class="tn">Avatar</span>
        {#if voiceMenu.voices.length}
          <VoicePicker
            compact
            voices={voiceMenu.voices}
            details={voiceMenu.details}
            packNames={voiceMenu.packNames}
            bind:open={voiceOpen}
            bind:value={() => voiceMenu.value, setVoice}
          />
        {/if}
      </span>
      <input
        class="op"
        type="range"
        min="0"
        max="100"
        step="1"
        value={opts.opacity}
        title="Opacity {opts.opacity}%"
        aria-label="Avatar opacity"
        oninput={setOpacity}
        onpointerdown={() => (sliding = true)}
        onpointerup={() => (sliding = false)}
        onpointercancel={() => (sliding = false)}
        onblur={() => (sliding = false)}
      />
      <div class="btns">
      <button type="button" class="tbb" title="Dock into the main window" aria-label="Dock into the main window" onclick={() => api.puppetDock().catch(report('Docking'))}
        ><Icon name="dock" /></button
      >
      <button
        type="button"
        class="tbb"
        class:on={pinned}
        title={pinned ? 'Stop keeping on top' : 'Keep on top'}
        aria-label="Always on top"
        aria-pressed={pinned}
        onclick={togglePin}><Icon name="pin" /></button
      >
      <button type="button" class="tbb" title="Minimize" aria-label="Minimize" onclick={() => getCurrentWindow().minimize().catch(report('Minimizing'))}
        ><Icon name="minus" /></button
      >
      <button type="button" class="tbb close" title="Close the avatar window" aria-label="Close" onclick={() => puppetClose().catch(report('Closing'))}
        ><Icon name="x" /></button
      >
      </div>
    </header>
  {/if}
  <BackgroundLayer name={shownBackground(opts.bg, opts.image)} {place} opacity={docked ? 1 : opts.opacity / 100} onColour={(c) => (imageColour = c)} />
  {#if notice}<p class="notice" role="status">{notice}</p>{/if}
  {#if opts.showFps && fps !== null}<span class="fps" aria-hidden="true">{fps} FPS</span>{/if}
  <div class="figure" bind:this={host} style:opacity={docked || opts.bg === 'transparent' ? 1 : opts.opacity / 100}></div>
</div>

<style>
  .stage {
    position: relative;
    height: 100%;
    padding: 8px;
  }
  /* Room for the title bar even while it is faded out, so the figure keeps its place when the opacity reaches 100 %. */
  .stage:not(.docked) {
    padding-top: 40px;
  }
  .stage.docked {
    padding: 0;
    border-radius: inherit;
  }
  /* Positioned, so it is drawn over the background image. */
  .figure {
    position: relative;
    height: 100%;
  }
  .notice {
    position: absolute;
    inset: auto 8px 8px;
    z-index: 1;
    margin: 0;
    padding: 4px 8px;
    border-radius: var(--r);
    background: color-mix(in srgb, var(--surface) 85%, transparent);
    color: var(--text-2);
    font-size: var(--fs-sm);
    text-align: center;
    pointer-events: none;
  }
  /* Top left, under the title bar where there is one. */
  .fps {
    position: absolute;
    top: 40px;
    left: 6px;
    z-index: 1;
    padding: 1px 5px;
    border-radius: var(--r);
    background: color-mix(in srgb, var(--surface) 75%, transparent);
    color: var(--text-2);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
  .docked .fps {
    top: 4px;
    left: 4px;
  }
  .tb {
    position: absolute;
    inset: 0 0 auto;
    z-index: 1;
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    height: 32px;
    padding-left: 10px;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    color: var(--text-2);
    font-size: var(--fs-sm);
    user-select: none;
    transition: opacity 0.2s var(--ease);
  }
  /* Over a see-through background: hidden until hovered, then slightly translucent so the figure shows through. */
  .tb.auto {
    opacity: 0;
    background: color-mix(in srgb, var(--surface) 88%, transparent);
  }
  .tb.auto.show,
  .tb.auto:focus-within {
    opacity: 1;
  }
  .tt {
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    overflow: hidden;
    white-space: nowrap;
    font-weight: 600;
  }
  .tt :global(.i) {
    width: 16px;
    height: 16px;
    flex: none;
  }
  /* A narrow window shortens the title first; the voice button stays. */
  .tn {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tt :global(.vp-btn) {
    width: 32px;
    height: 32px;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--text-2);
  }
  .tt :global(.vp-btn:hover),
  .tt :global(.vp-btn[aria-expanded='true']) {
    background: var(--surface-2);
    color: var(--text);
  }
  .tt :global(.vp-btn .i) {
    color: inherit;
  }
  /* The list looks as in the chat, not like the small bold title. */
  .tt :global(.voice-list) {
    font-weight: 400;
    font-size: var(--fs);
    color: var(--text);
  }
  .op {
    width: clamp(48px, 30vw, 120px);
    min-width: 0;
    margin: 0 8px;
  }
  /* Always in the right column, also when the slider in the middle is hidden. The smallest window (MIN_SIDE in avatar.rs)
     is just wide enough for the title icon, the voice button and these four buttons. */
  .btns {
    grid-column: 3;
    display: flex;
    justify-content: flex-end;
  }
  @media (max-width: 330px) {
    .op {
      display: none;
    }
  }
  .tbb.on {
    color: var(--focus);
  }
  .tbb {
    width: 40px;
    min-width: 0;
    height: 32px;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--text-2);
  }
  .tbb :global(.i) {
    width: 16px;
    height: 16px;
  }
  .tbb:hover {
    background: var(--surface-2);
    color: var(--text);
  }
  .tbb.close:hover {
    background: #c42b1c;
    color: #fff;
  }
</style>
