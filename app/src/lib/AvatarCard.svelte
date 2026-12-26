<script lang="ts" module>
  import { Speaker } from './speaker'
  // One speaker for the test button, shared by every mount of the card (one AudioContext). Its own avatar source id,
  // so stopping it never clears the mouth of a reply the chat speaker is reading out, and the other way round.
  const testSpeaker = new Speaker('test')
  const SAMPLE = 'Hello! This is how your avatar looks while it speaks.'
  // Mood detector downloads outlive the card (switching pages keeps them running and shown).
  const gemmaJob = new Job()
  const encoderJob = new Job()
</script>

<script lang="ts">
  // Avatar page cards: avatar window switch with its background options, the saved characters and the smart select model.
  import { ask, open, save } from '@tauri-apps/plugin-dialog'
  import { getCurrentWebview } from '@tauri-apps/api/webview'
  import { onMount } from 'svelte'
  import { insideRect, isBlend, sortDrop, type DropKind } from './dropImport'
  import { BONE_LABELS } from './humanoidMap'
  import { api, errText, formatBytes, progressText, type BlenderStatus, type Settings } from './api'
  import { avatar, avatarShown, puppetOpen, sendToPuppet, toggleAvatar } from './avatar.svelte'
  import { shownBackground } from './background'
  import BackgroundLayer from './BackgroundLayer.svelte'
  import Btn from './Btn.svelte'
  import type { AvatarSentence } from './avatarQueue'
  import { MOODS, type Mood } from './emotion'
  import { testEnvelope } from './envelope'
  import { testVisemes } from './viseme'
  import { fit } from './fit'
  import GraphicsMenu from './GraphicsMenu.svelte'
  import Icon from './Icon.svelte'
  import ImportBar from './ImportBar.svelte'
  import type { ImportStage } from './importBar'
  import { Job } from './job.svelte'
  import JobStatus from './JobStatus.svelte'
  import MaskEditor from './MaskEditor.svelte'
  import Model3dEditor from './Model3dEditor.svelte'
  import { formatText, licenceRows, licenceWarnings, needsRightsConfirm, rightsQuestion, type ModelManifest } from './model3d'
  import PartEditor from './PartEditor.svelte'
  import { maskOutline, type Rig } from './rig'
  import { normLook3d } from './look3d'
  import { MAX_SPRING_PCT, MIN_DAMPING_PCT } from './view3d'

  let { settings = $bindable(), onError }: { settings: Settings; onError: (msg: string) => void } = $props()

  let characters = $state<Rig[]>([])
  let thumbs = $state<Record<string, string>>({})
  // Manifests of the 3D characters (licence and statistics), and the one whose licence panel is open.
  let models = $state<Record<string, ModelManifest>>({})
  let infoOpen = $state<string | null>(null)
  let importing = $state(false)
  /** A .blend file is being converted by Blender (up to minutes with baking). */
  let converting = $state(false)
  /** The step of the running 3D model import; null while none runs. */
  let stage = $state<ImportStage | null>(null)
  /** After an import: essential bones the model lacks (they can be chosen in Edit model, Bones). */
  let notice = $state('')
  let blender = $state<BlenderStatus | null>(null)
  const blenderRefresh = () => api.blenderStatus().then((s) => (blender = s), (e) => onError(errText(e)))
  let editing = $state<Rig | null>(null)
  let editingParts = $state<Rig | null>(null)
  let editingModel = $state<Rig | null>(null)

  // The thumbnail shows the cut-out: the image keeps its aspect ratio, so the 0..1 mask maps onto its own box.
  const clip = (c: Rig) => {
    const o = maskOutline(c)
    return o ? `polygon(${o.map(([x, y]) => `${(x * 100).toFixed(2)}% ${(y * 100).toFixed(2)}%`).join(',')})` : undefined
  }

  // The global spring sliders apply to the shown 3D character; a VRM model without spring bones and swing zones has nothing to move.
  const active3d = $derived(characters.find((c) => c.id === settings.avatarActive && c.engine === '3d'))
  /** The active character's own spring values (Edit model), which win over the global sliders. */
  const ownSprings = $derived(normLook3d(active3d?.look3d).springs)
  const noSprings = $derived(!!active3d && models[active3d.id]?.format === 'vrm' && models[active3d.id].stats.springChains === 0 && !active3d.look3d?.zones?.length)

  /** Not a VRM and no zones: only bones with telling names swing (swing3d.ts), which is known once the model is loaded. */
  const maybeStiff = $derived(!!active3d && !!models[active3d.id] && models[active3d.id].format !== 'vrm' && !active3d.look3d?.zones?.length)

  const facts3d = (m: ModelManifest | undefined) =>
    m ? `${formatText(m)} · ${formatBytes(m.bytes)} · ${m.stats.triangles.toLocaleString('en')} triangles` : '3D model'

  const facts = (c: Rig) =>
    `${c.image.width} x ${c.image.height} px · ${maskOutline(c) ? 'Cut out' : 'No mask'} · ${
      c.parts.length ? `${c.parts.length} ${c.parts.length === 1 ? 'part' : 'parts'}` : 'No parts yet: the figure only sways'
    }`

  async function maskSaved() {
    await refresh()
    avatar.rev++ // the avatar window reloads the character
  }

  // shortcut: thumbnails decode the full image (max 20 MB each); store a small preview if lists get long.
  // Keyed by id and change time, so a new image (a rendered 3D preview, an edit) is loaded again.
  const thumbKey = (c: Rig) => `${c.id}:${c.updatedAt}`
  let refreshing = 0
  async function refresh() {
    const token = ++refreshing
    const old = thumbs
    const next: Record<string, string> = {}
    try {
      const list = await api.avatarList()
      if (token === refreshing) characters = list
      const infos: Record<string, ModelManifest> = {}
      for (const c of list) if (c.engine === '3d') await api.avatarModelInfo(c.id).then((m) => (infos[c.id] = m), (e) => onError(`${c.name}: ${errText(e)}`))
      if (token === refreshing) models = infos
      for (const c of list) next[thumbKey(c)] = old[thumbKey(c)] ?? URL.createObjectURL(await api.avatarImage(c))
      if (token !== refreshing) throw null // a newer refresh (or unmount) owns the thumbnails
      for (const [k, url] of Object.entries(old)) if (!next[k]) URL.revokeObjectURL(url)
      thumbs = next
      if (settings.avatarActive && !characters.some((c) => c.id === settings.avatarActive)) settings.avatarActive = null
    } catch (e) {
      // Free the thumbnails this call made (each up to 20 MB); the ones it reused stay with `old`.
      for (const [k, url] of Object.entries(next)) if (old[k] !== url) URL.revokeObjectURL(url)
      if (e !== null) onError(`Loading characters failed: ${errText(e)}`)
    }
  }

  // Smart select model (mask editor): installed state and size on disk; refreshed when a mask editor closes.
  let sam = $state<{ installed: boolean; bytes: number } | null>(null)
  let samBusy = $state(false)
  const samRefresh = () => api.samStatus().then((s) => (sam = s), (e) => onError(errText(e)))
  async function samRemove() {
    if (!sam) return
    const ok = await ask(`Delete the smart select model and runtime (${formatBytes(sam.bytes)})? Using smart select again needs a new download of about 60 MB.`, {
      title: 'Remove smart select model',
      kind: 'warning',
      okLabel: 'Remove',
      cancelLabel: 'Keep',
    })
    if (!ok) return
    samBusy = true
    try {
      await api.samRemove()
    } catch (e) {
      onError(`Removing the smart select model failed: ${errText(e)}`)
    } finally {
      samBusy = false
      await samRefresh()
    }
  }

  // Mood detection: what is installed (Gemma 4 in Ollama, the encoder files) decides what can be chosen.
  const GEMMA = 'gemma4:e4b'
  let emo = $state<Awaited<ReturnType<typeof api.emotionStatus>> | null>(null)
  const gemmaInfo = $derived(
    !emo
      ? 'Checking…'
      : !emo.ollama
        ? 'Ollama is not running; start it on the Models page'
        : emo.gemma
          ? `Installed (${GEMMA}); most accurate, also shows thinking`
          : 'Not installed (6.6 GB); most accurate, also shows thinking',
  )
  const encoderInfo = $derived(
    !emo
      ? 'Checking…'
      : `${emo.encoderInstalled ? `Installed (${formatBytes(emo.encoderBytes)})` : `Not installed (${formatBytes(emo.encoderSize)})`}; on the CPU in the speech engine, no Ollama needed`,
  )
  const emoRefresh = () => api.emotionStatus().then((s) => (emo = s), (e) => onError(errText(e)))
  async function downloadGemma() {
    await gemmaJob.run((id, p) => api.pullModel(id, GEMMA, p), 'Gemma 4 downloaded; choose it above.')
    await emoRefresh()
  }
  async function downloadEncoder() {
    await encoderJob.run((id, p) => api.emotionDownloadEncoder(id, p), 'Encoder downloaded; choose it above.')
    await emoRefresh()
  }
  async function removeEncoder() {
    if (!emo) return
    const ok = await ask(`Delete the emotion encoder files (${formatBytes(emo.encoderBytes)})? Using it again needs a new download.`, {
      title: 'Remove emotion encoder',
      kind: 'warning',
      okLabel: 'Remove',
      cancelLabel: 'Keep',
    })
    if (!ok) return
    try {
      await api.emotionRemoveEncoder()
      if (settings.avatarEmotion === 'encoder') settings.avatarEmotion = 'lexicon'
    } catch (e) {
      onError(`Removing the emotion encoder failed: ${errText(e)}`)
    } finally {
      await emoRefresh()
    }
  }

  onMount(() => {
    void refresh()
    void samRefresh()
    void emoRefresh()
    void blenderRefresh()
    return () => {
      refreshing++
      Object.values(thumbs).forEach((u) => URL.revokeObjectURL(u))
    }
  })

  /** Adds each file as a new character (the last one becomes the active one). A failed file is reported; the rest go on. With a .blend file among them it asks first; no imports nothing. */
  async function addFiles(files: { path: string; kind: DropKind }[]) {
    importing = true
    notice = ''
    try {
      if (
        files.some((f) => f.kind === 'model' && isBlend(f.path)) &&
        !(await ask('Only import .blend files from sources you trust: Blender opens the file and can read files and network paths linked in it.', {
          title: 'Import Blender file',
          kind: 'warning',
          okLabel: 'Import',
          cancelLabel: 'Cancel',
        }))
      )
        return
      for (const { path, kind } of files) {
        if (kind === 'animation') {
          await addAnimation(path)
          continue
        }
        try {
          converting = kind === 'model' && isBlend(path)
          if (kind === 'model') stage = converting ? 'blender' : 'read'
          const rig = await (kind === 'image' ? api.avatarImportImage(path) : kind === 'model' ? api.avatarImportModel(path, (s) => (stage = s)) : api.avatarImportPackage(path))
          converting = false
          await refresh()
          settings.avatarActive = rig.id
          if (rig.engine === '3d' && models[rig.id]?.thumbnail === false) {
            stage = 'portrait'
            await renderThumbnail(rig)
          }
          if (stage) {
            // A moment to see the full bar.
            stage = 'done'
            await new Promise((r) => setTimeout(r, 900))
          }
        } catch (e) {
          onError(`Import failed: ${errText(e)}`)
        } finally {
          converting = false
          stage = null
        }
      }
    } finally {
      importing = false
    }
  }

  /**
   * Renders a preview image for a 3D character that has none (GLB, FBX, MMD, Blender, a VRM without one) and tells
   * which essential bones were not recognised and what the conversion could not translate; on any failure the placeholder stays, silently.
   */
  async function renderThumbnail(c: Rig) {
    try {
      const { modelThumbnail } = await import('./vrmPuppet')
      const r = await modelThumbnail(() => api.avatarModel(c.id), normLook3d(c.look3d))
      const notes: string[] = []
      const missing = r?.missingBones ?? []
      if (missing.length)
        notes.push(`${c.name}: no bone was recognised for the ${missing.map((b) => BONE_LABELS[b] ?? b).join(', ')} (neither the bone names nor the skeleton's shape show ${missing.length === 1 ? 'it' : 'them'}), so ${missing.length === 1 ? 'this part does' : 'these parts do'} not move. Choose the joints in Edit model under Bones.`)
      const plain = models[c.id]?.untranslatedMaterials ?? []
      if (plain.length)
        notes.push(`${c.name}: ${plain.length === 1 ? 'one material' : `${plain.length} materials`} could not be translated and ${plain.length === 1 ? 'is' : 'are'} shown plain: ${plain.join(', ')}.`)
      notes.push(...(models[c.id]?.conversionNotices ?? []).map((n) => `${c.name}: ${n}`))
      if (notes.length) notice = notes.join(' ')
      if (!r?.png) return
      await api.avatarSetThumbnail(c.id, r.png)
      await refresh()
    } catch {
      // The import itself succeeded; a missing preview is no error worth reporting.
    }
  }

  async function chooseBlender() {
    const path = await open({ title: 'Select blender.exe', filters: [{ name: 'Blender', extensions: ['exe'] }] })
    if (typeof path === 'string') await api.setBlenderPath(path).then((s) => (blender = s), (e) => onError(errText(e)))
  }

  async function importImage() {
    const path = await open({ title: 'Choose a character image', filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
    if (typeof path === 'string') await addFiles([{ path, kind: 'image' }])
  }

  let bgBusy = $state(false)
  async function chooseBackground() {
    const path = await open({ title: 'Choose a background image', filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
    if (typeof path !== 'string') return
    bgBusy = true
    try {
      settings.avatarBgImage = await api.avatarBackgroundImport(path)
    } catch (e) {
      onError(`The background image could not be added: ${errText(e)}`)
    } finally {
      bgBusy = false
    }
  }
  async function removeBackground() {
    bgBusy = true
    try {
      await api.avatarBackgroundRemove()
      settings.avatarBgImage = null
    } catch (e) {
      onError(`Removing the background image failed: ${errText(e)}`)
    } finally {
      bgBusy = false
    }
  }

  async function importModel() {
    const path = await open({
      title: 'Choose a 3D model',
      filters: [{ name: '3D models (VRM, GLB, FBX, Blender, MMD as .pmx; or a .zip)', extensions: ['vrm', 'glb', 'fbx', 'blend', 'pmx', 'zip'] }],
    })
    if (typeof path === 'string') await addFiles([{ path, kind: 'model' }])
  }

  /** Badge text and tooltip by model format (VRM: '3D'). */
  const BADGES: Partial<Record<string, [string, string]>> = { glb: ['GLB', '3D model (rigged glTF, GLB)'], pmx: ['MMD', '3D model (MMD, converted from PMX at import)'], fbx: ['FBX', '3D model (FBX, converted to glTF at import)'], blend: ['BLEND', '3D model (Blender file, converted to glTF by Blender at import)'] }
  const PACKAGE = [{ name: 'Talkerbox character', extensions: ['tbavatar'] }]
  async function importPackage() {
    const path = await open({ title: 'Choose a character file', filters: PACKAGE })
    if (typeof path === 'string') await addFiles([{ path, kind: 'package' }])
  }

  // Files dropped on the Characters card are imported like the two buttons do it. The window reports the drop with
  // physical coordinates, so the card is found by position; nothing happens while an editor covers the page.
  let charsCard = $state<HTMLElement>()
  let dropOver = $state(false)
  const overCard = (pos: { x: number; y: number }) => !!charsCard && !editing && !editingParts && !editingModel && insideRect(pos, charsCard.getBoundingClientRect(), devicePixelRatio)
  onMount(() => {
    const un = getCurrentWebview().onDragDropEvent(({ payload: p }) => {
      if (p.type === 'leave') dropOver = false
      else if (p.type === 'enter' || p.type === 'over') dropOver = overCard(p.position)
      else if (p.type === 'drop') {
        dropOver = false
        if (!overCard(p.position) || importing) return
        const { files, skipped } = sortDrop(p.paths)
        if (skipped.length) onError(`Not imported (use PNG, JPEG or WebP images, .vrm, .glb, .fbx, .blend or .pmx models, a .zip with a .pmx or .fbx model, .tbavatar files, or .json face animations): ${skipped.join(', ')}`)
        if (files.length) void addFiles(files)
      }
    })
    un.catch((e) => onError(`Drag and drop is not available: ${errText(e)}`))
    return () => void un.then((f) => f()).catch(() => {})
  })
  async function exportCharacter(c: Rig) {
    // A 3D model whose licence does not clearly allow sharing it is only exported after the user said yes.
    let acknowledged = false
    if (c.engine === '3d') {
      const m = models[c.id] ?? (await api.avatarModelInfo(c.id).catch((e) => void onError(`Export failed: ${errText(e)}`)))
      if (!m) return
      if (needsRightsConfirm(m.meta)) {
        acknowledged = await ask(rightsQuestion(c.name, m.meta), { title: 'Model licence', kind: 'warning', okLabel: 'Yes, export', cancelLabel: 'No' })
        if (!acknowledged) return
      }
    }
    const path = await save({ title: `Export ${c.name}`, defaultPath: `${c.name}.tbavatar`, filters: PACKAGE })
    if (!path) return
    try {
      await api.avatarExport(c.id, path, acknowledged)
    } catch (e) {
      onError(`Export failed: ${errText(e)}`)
    }
  }

  let testing = $state(false)
  /** Speaks a sample sentence (or, without running speech, plays a silent loudness pattern) so the avatar moves. */
  async function testSpeech() {
    testSpeaker.unlock() // within the click, so audio may play
    testing = true
    try {
      if (!avatarShown()) {
        await puppetOpen(settings.avatarBg === 'transparent')
        for (let i = 0; i < 50 && !avatar.open; i++) await new Promise((r) => setTimeout(r, 100))
      }
      const tts = await api.ttsStatus().catch(() => null)
      if (tts?.running && settings.voice) {
        testSpeaker.onError = onError
        testSpeaker.onSpeaking = (on) => void api.sttMute(on).catch(() => {})
        testSpeaker.stop()
        testSpeaker.voice = settings.voice
        testSpeaker.speed = settings.ttsSpeed
        testSpeaker.volume = settings.ttsVolume
        testSpeaker.detector = settings.avatarEmotion
        testSpeaker.feed(SAMPLE)
        testSpeaker.flush()
      } else {
        const envelope = testEnvelope(3000)
        const msg: AvatarSentence = {
          startMs: performance.timeOrigin + performance.now() + 100,
          hopMs: 20,
          envelope,
          ...testVisemes(envelope.length),
          source: 'test',
        }
        sendToPuppet('avatar://sentence', msg)
      }
    } catch (e) {
      onError(`Test failed: ${errText(e)}`)
    } finally {
      testing = false
    }
  }

  // Face animations on top of the built-in ones: .json files of the capture tool (also dropped on the Characters card).
  let animations = $state<{ name: string; emotions: string }[]>([])
  async function listAnimations() {
    const files = await api.faceAnimList()
    const { parseAnimations, CATEGORIES } = await import('./faceClips')
    animations = files.map(({ name, data }) => {
      try {
        const own = parseAnimations(JSON.parse(data))
        return { name, emotions: CATEGORIES.filter((c) => own[c].length).map((c) => `${c} ${own[c].length}`).join(', ') }
      } catch (e) {
        return { name, emotions: `not usable: ${errText(e)}` }
      }
    })
  }
  onMount(() => void listAnimations().catch((e) => onError(`Reading the face animations failed: ${errText(e)}`)))
  async function addAnimation(path: string) {
    try {
      await api.faceAnimAdd(path)
      await listAnimations()
      avatar.animRev++
    } catch (e) {
      onError(`Adding the animation failed: ${errText(e)}`)
    }
  }
  async function chooseAnimations() {
    const paths = await open({ title: 'Choose face animations', multiple: true, filters: [{ name: 'Face animations', extensions: ['json'] }] })
    for (const path of paths ?? []) await addAnimation(path)
  }
  async function removeAnimation(name: string) {
    try {
      await api.faceAnimRemove(name)
      await listAnimations()
      avatar.animRev++
    } catch (e) {
      onError(`Removing the animation failed: ${errText(e)}`)
    }
  }

  const MOOD_LABELS: Record<Mood, string> = { joy: 'Joy', sadness: 'Sadness', anger: 'Anger', surprise: 'Surprise', thinking: 'Thinking' }
  function resetExpression() {
    settings.avatarExpression = 100
    settings.avatarMoods = { joy: 100, sadness: 100, anger: 100, surprise: 100, thinking: 100 }
  }

  async function rename(c: Rig, input: HTMLInputElement) {
    if (input.value.trim() === c.name) return
    try {
      await api.avatarRename(c.id, input.value)
      await refresh()
    } catch (e) {
      input.value = c.name
      onError(`Rename failed: ${errText(e)}`)
    }
  }

  async function remove(c: Rig) {
    if (!(await ask(`Delete the character "${c.name}" and its copied ${c.engine === '3d' ? 'model' : 'image'}? This cannot be undone.`, { title: 'Delete character', kind: 'warning' })))
      return
    try {
      await api.avatarDelete(c.id)
      if (settings.avatarActive === c.id) settings.avatarActive = null
      await refresh()
    } catch (e) {
      onError(`Delete failed: ${errText(e)}`)
    }
  }
</script>

<div class="card">
  <div class="card-h"><h2>Avatar</h2></div>
  <div class="top">
    <div class="window">
      <button
        type="button"
        class="switch"
        role="switch"
        aria-checked={avatarShown()}
        aria-label="Avatar window"
        title={avatar.docked
          ? 'Hide the avatar docked in the sidebar'
          : avatar.open
            ? 'Close the avatar window'
            : 'Open a window with a figure that moves its mouth while replies are spoken'}
        onclick={() => toggleAvatar(settings.avatarBg).catch((e) => onError(errText(e)))}
        ><span class="track"></span><span class="swl">Avatar window</span></button
      >
      <GraphicsMenu
        bind:value={settings.avatarGraphics}
        bind:fps={settings.avatarShowFps}
        bind:cloth={settings.avatarCloth}
        note={active3d ? '' : `These settings only change 3D characters. ${characters.find((c) => c.id === settings.avatarActive)?.name ?? 'The demo figure'} is a 2D character.`}
      />
    </div>
    <button
      type="button"
      class="sm"
      disabled={testing}
      title="Speak a short sample sentence with the selected voice so you can watch the avatar without chatting (opens the avatar window; without speech running it plays a silent mouth test)"
      onclick={testSpeech}><Icon name="play" />Test speech</button
    >
  </div>
  <div class="row">
    <label class="field">
      <span class="label">Background</span>
      <span class="select-wrap">
        <select bind:value={settings.avatarBg} title="Window background; switching to or from Transparent reopens the avatar window">
          <option value="normal">Normal (theme)</option>
          <option value="green">Green screen (#00ff00)</option>
          <option value="transparent">Transparent</option>
        </select><Icon name="chev-down" />
      </span>
    </label>
    <label
      class="field"
      title={settings.avatarBg === 'transparent' ? 'How opaque the window background or the background image is; the figure stays solid' : 'How opaque the figure is'}
    >
      <span class="label">{settings.avatarBg === 'transparent' ? 'Background opacity' : 'Figure opacity'}</span>
      <span class="range">
        <input type="range" min="0" max="100" step="1" bind:value={settings.avatarOpacity} />
        <output>{settings.avatarOpacity}%</output>
      </span>
    </label>
  </div>
  {#if settings.avatarBg === 'transparent'}
    <div class="bgimg" role="group" aria-labelledby="bg-h">
      <span class="label" id="bg-h">Background image</span>
      {#if settings.avatarBgImage}
        <span class="bgthumb"><BackgroundLayer name={settings.avatarBgImage} onError={(e) => onError(`The background image could not be shown: ${errText(e)}`)} /></span>
      {/if}
      <button
        type="button"
        class="sm"
        disabled={bgBusy}
        title="Show a picture behind the avatar, the same one for every character (PNG, JPEG or WebP, max 20 MB, 8192 px per side; it is copied into the app data folder)"
        onclick={chooseBackground}><Icon name="folder" />{settings.avatarBgImage ? 'Replace image…' : 'Choose image…'}</button
      >
      {#if settings.avatarBgImage}
        <button type="button" class="sm" disabled={bgBusy} title="Remove the background image (Talkerbox deletes its copy; your file stays)" onclick={removeBackground}><Icon name="trash" />Remove</button>
        <p class="help">
          Size and position are set per character, in Edit model or Edit parts.
          {#if settings.avatarOpacity === 0}At 0 % background opacity the image cannot be seen in the avatar window.{/if}
        </p>
      {/if}
    </div>
  {/if}
  <div class="row expr">
    <label class="field" title="How strongly the face shows the mood of what is said (smile, frown, raised brows); 0 turns it off. Mouth, blinking and gestures are not affected.">
      <span class="label">Expression</span>
      <span class="range">
        <input type="range" min="0" max="100" step="1" bind:value={settings.avatarExpression} />
        <output>{settings.avatarExpression ? `${settings.avatarExpression}%` : 'Off'}</output>
      </span>
    </label>
    <button type="button" class="sm" title="Set the expression and every emotion back to 100 %" onclick={resetExpression}>Reset</button>
  </div>
  <details>
    <summary class="label">Per-emotion intensity</summary>
    <div class="row">
      {#each MOODS as m (m)}
        <label class="field">
          <span class="label">{MOOD_LABELS[m]}</span>
          <span class="range">
            <input type="range" min="0" max="100" step="1" bind:value={settings.avatarMoods[m]} disabled={!settings.avatarExpression} />
            <output>{settings.avatarMoods[m]}%</output>
          </span>
        </label>
      {/each}
    </div>
  </details>
  <details>
    <summary class="label">Face animations{animations.length ? ` (${animations.length} added)` : ''}</summary>
    <p class="help">
      3D characters with ARKit or OpenXR face shapes, and VRoid models, play recorded faces for each mood. Add your own .json
      files here (or drop them on Characters); files with the emotion <code>idle</code> play while nothing is said.
    </p>
    <button type="button" class="sm" onclick={chooseAnimations}>Add animations…</button>
    {#each animations as a (a.name)}
      <div class="row">
        <span>{a.name} · {a.emotions}</span>
        <button type="button" class="sm" title="Remove this file (Talkerbox deletes its copy; your file stays)" onclick={() => removeAnimation(a.name)}><Icon name="trash" />Remove</button>
      </div>
    {/each}
  </details>
  <fieldset class="mood" disabled={!settings.avatarExpression}>
    <legend class="label" id="mood-h">Mood detection</legend>
    <div class="list" role="radiogroup" aria-labelledby="mood-h">
      <label class="item" title="Looks for mood words, emoji and punctuation in German and English; instant, no download">
        <input type="radio" name="avatar-emotion" value="lexicon" bind:group={settings.avatarEmotion} />
        <span class="txt"><span class="n">Word list</span><span class="s">Built in</span></span>
      </label>
      <div class="item">
        <input
          type="radio"
          name="avatar-emotion"
          value="gemma"
          bind:group={settings.avatarEmotion}
          disabled={!emo?.gemma}
          aria-label="Gemma 4 (Ollama)"
          title={emo?.gemma ? 'Ask Gemma 4 in Ollama for the mood of each sentence' : 'Download Gemma 4 first'}
        />
        <span class="txt"><span class="n">Gemma 4 (Ollama)</span><span class="s" title={gemmaInfo}>{gemmaInfo}</span></span>
        {#if gemmaJob.busy}
          <Btn icon="x" label="Cancel" class="sm" title="Stop the download; Ollama resumes it next time" onclick={() => gemmaJob.cancel()} />
        {:else if emo?.ollama && !emo.gemma}
          <Btn icon="download" label="Download (6.6 GB)" short="Download" class="sm" title={`Pull ${GEMMA} into Ollama`} onclick={downloadGemma} />
        {/if}
      </div>
      <div class="item">
        <input
          type="radio"
          name="avatar-emotion"
          value="encoder"
          bind:group={settings.avatarEmotion}
          disabled={!emo?.encoderInstalled}
          aria-label="Encoder (local)"
          title={emo?.encoderInstalled ? 'Classify each sentence with the encoder in the speech engine' : 'Download the encoder first'}
        />
        <span class="txt"><span class="n">Encoder (local)</span><span class="s" title={encoderInfo}>{encoderInfo}</span></span>
        {#if encoderJob.busy}
          <Btn icon="x" label="Cancel" class="sm" title="Stop the download; it resumes next time" onclick={() => encoderJob.cancel()} />
        {:else if emo && !emo.encoderInstalled}
          <Btn
            icon="download"
            label={`Download (${formatBytes(emo.encoderSize)})`}
            short="Download"
            class="sm"
            title="Download multilingual-basic-emotions-base (Apache-2.0) from Hugging Face; every file is checked against a fixed checksum"
            onclick={downloadEncoder}
          />
        {/if}
        {#if emo?.encoderBytes && !encoderJob.busy}
          <button
            type="button"
            class="icon-only ghost danger"
            title="Delete the encoder files (asks first)"
            aria-label="Remove the emotion encoder"
            onclick={removeEncoder}><Icon name="trash" /></button
          >
        {/if}
      </div>
    </div>
    <JobStatus job={gemmaJob} text={progressText(gemmaJob.progress)} />
    <JobStatus job={encoderJob} text={progressText(encoderJob.progress)} />
  </fieldset>
  {#if active3d}
    <div class="row expr">
      <label class="field" title="How firmly hair and clothes of 3D characters without values of their own spring back into shape; 100 % is the model's own setting">
        <span class="label">Hair and clothes: stiffness</span>
        <span class="range">
          <input type="range" min="0" max={MAX_SPRING_PCT} step="5" bind:value={settings.avatar3dStiffness} disabled={noSprings} />
          <output>{settings.avatar3dStiffness}%</output>
        </span>
      </label>
      <label class="field" title="How soon hair and clothes of 3D characters without values of their own stop swinging; 100 % is the model's own setting, 10 % (the lowest) lets them swing long">
        <span class="label">Hair and clothes: damping</span>
        <span class="range">
          <input type="range" min={MIN_DAMPING_PCT} max={MAX_SPRING_PCT} step="5" bind:value={settings.avatar3dDamping} disabled={noSprings} />
          <output>{settings.avatar3dDamping}%</output>
        </span>
      </label>
      <button
        type="button"
        class="sm"
        disabled={noSprings}
        title="Set stiffness and damping back to the model's own settings (100 %)"
        onclick={() => (settings.avatar3dStiffness = settings.avatar3dDamping = 100)}>Reset</button
      >
    </div>
    {#if noSprings}<p class="help">This model has no spring bones: its hair and clothes do not move. Edit model can make parts swing.</p>
    {:else if ownSprings}<p class="help">
        {active3d.name} has its own values ({ownSprings.stiffness}% stiffness, {ownSprings.damping}% damping, set in Edit model): these sliders change the other 3D characters.
      </p>
    {:else if maybeStiff}<p class="help">Nothing swings on {active3d?.name}? Edit model can make hair, ears, tail and bust swing (Swinging parts).</p>{/if}
  {/if}
  <p class="help">
    Mood detection reads each sentence while it is being synthesised; whenever the chosen detector has no answer by
    the time the sentence plays (Ollama or speech not running, model missing), the word list decides. Gemma 4 needs
    about 7 GB of VRAM next to the chat model; with too little, Ollama swaps models and replies get slow.
    Transparency can only be set when the window is created, so switching to or from Transparent reopens it. Below 100 %
    opacity a transparent window's title bar shows only while the pointer is over it. The dock button in the title bar
    moves the avatar into the sidebar (on the sidebar background, or the background image); double-click it there to get the window back.
  </p>
</div>

<div class="card" class:drop={dropOver} bind:this={charsCard}>
  <div class="card-h">
    <h2 id="chars-h">Characters</h2>
    <div class="fit" use:fit>
      <Btn
        icon="plus"
        label={importing ? 'Importing…' : 'Import image…'}
        short="Import…"
        title="Add a character from a PNG, JPEG or WebP image (max 20 MB, 8192 px per side); the image is copied into the app data folder"
        disabled={importing}
        onclick={importImage}
      />
      <Btn
        icon="arrow-down"
        label="Import character…"
        short="Load…"
        title="Add a character exported from Talkerbox (.tbavatar): image, mask, parts, physics and fill come along. It becomes a new character; nothing existing is replaced."
        disabled={importing}
        onclick={importPackage}
      />
      <Btn
        icon="cube"
        label={converting ? 'Converting with Blender…' : 'Import 3D model…'}
        short="3D…"
        title="Add a character from a 3D model: VRM (.vrm, VRM 0.x or 1.0), a rigged glTF model (.glb), a rigged binary FBX model (.fbx, FBX 2011 or newer), a rigged Blender file (.blend, needs Blender 2.80 or newer installed) or an MMD model (.pmx), each with its texture folder or as a .zip holding one, max 200 MB; compressed models are not supported. The model is copied into the app data folder (MMD, FBX and Blender models converted to glTF) and its licence is shown."
        disabled={importing}
        onclick={importModel}
      />
    </div>
  </div>
  {#if stage}<ImportBar {stage} />{/if}
  {#if converting}<p class="help" role="status">Blender is converting the file in the background{settings.blenderBake ? '; baking complex materials can take a few minutes' : '; this can take a minute'}.</p>{/if}
  {#if notice}
    <p class="notice" role="status">
      <Icon name="alert" /><span>{notice}</span>
      <button type="button" class="icon-only ghost" title="Hide this notice" aria-label="Hide this notice" onclick={() => (notice = '')}><Icon name="x" /></button>
    </p>
  {/if}
  <div class="list" role="radiogroup" aria-labelledby="chars-h">
    <label class="item" title="Show the built-in demo figure in the avatar window">
      <input type="radio" name="avatar-character" value={null} bind:group={settings.avatarActive} />
      <span class="ic"><Icon name="user" /></span>
      <span class="txt"><span class="n">Demo figure</span><span class="s">Built in</span></span>
    </label>
    {#each characters as c (c.id)}
      <div class="item">
        <input
          type="radio"
          name="avatar-character"
          value={c.id}
          bind:group={settings.avatarActive}
          aria-label={`Show ${c.name} in the avatar window`}
          title={`Show ${c.name} in the avatar window`}
        />
        {#if thumbs[thumbKey(c)]}<span class="thumb"><img src={thumbs[thumbKey(c)]} alt="" style:clip-path={clip(c)} /></span>{:else}<span class="ic"><Icon name="user" /></span>{/if}
        <span class="txt">
          <input
            class="cname"
            value={c.name}
            maxlength="80"
            aria-label={`Name of ${c.name}`}
            title="Rename: type a new name, then press Enter or leave the field"
            onchange={(e) => rename(c, e.currentTarget)}
            onkeydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
          {#if c.engine === '3d'}
            <span class="s"
              ><span class="badge" title={BADGES[models[c.id]?.format]?.[1] ?? '3D model (VRM)'}>{BADGES[models[c.id]?.format]?.[0] ?? '3D'}</span>
              <span title={facts3d(models[c.id])}>{facts3d(models[c.id])}</span></span
            >
          {:else}
            <span class="s"
              ><span
                class="badge"
                title={c.kind === 'fullbody'
                  ? 'Full body: has arm or leg parts, which gesture while it speaks'
                  : 'Portrait: no arm or leg parts (add some with Edit parts for a full-body figure)'}>{c.kind === 'fullbody' ? 'Full body' : 'Portrait'}</span
              >
              <span title={facts(c)}>{facts(c)}</span></span
            >
          {/if}
        </span>
        {#if c.engine === '3d'}
          <Btn
            icon="info"
            label="Licence"
            class="sm"
            title={`Show who made ${c.name} and what its licence allows`}
            aria-expanded={infoOpen === c.id}
            disabled={!models[c.id]}
            onclick={() => (infoOpen = infoOpen === c.id ? null : c.id)}
          />
          <Btn
            icon="cube"
            label="Edit model"
            short="Model"
            class="sm"
            title={`Choose which expressions of ${c.name} show the mouth shapes and moods, and set light, outline, shadow, camera and collision size`}
            onclick={() => (editingModel = c)}
          />
        {:else}
        <div class="fit" use:fit>
          <Btn
            icon="scissors"
            label="Edit mask"
            short="Mask"
            class="sm"
            title={`Outline ${c.name} so the avatar window shows only the figure, without the background`}
            onclick={() => (editing = c)}
          />
          <Btn
            icon="figure"
            label="Edit parts"
            short="Parts"
            class="sm"
            title={maskOutline(c)
              ? `Mark eyes, mouth, arms, hands and legs of ${c.name} so they can move`
              : `Mark eyes, mouth, arms, hands and legs of ${c.name} so they can move (edit the mask first for a clean cut-out)`}
            onclick={() => (editingParts = c)}
          />
        </div>
        {/if}
        <button
          type="button"
          class="icon-only ghost"
          title={c.engine === '3d'
            ? `Export ${c.name} with its 3D model to a .tbavatar file (asks first if its licence does not clearly allow sharing it)`
            : `Export ${c.name} with its image, mask, parts and fill to a .tbavatar file`}
          aria-label={`Export ${c.name}`}
          onclick={() => exportCharacter(c)}><Icon name="arrow-up" /></button
        >
        <button
          type="button"
          class="icon-only ghost danger"
          title={`Delete ${c.name} and its copied image (asks for confirmation)`}
          aria-label={`Delete ${c.name}`}
          onclick={() => remove(c)}><Icon name="trash" /></button
        >
      </div>
      {#if infoOpen === c.id && models[c.id]}
        {@const m = models[c.id].meta}
        <div class="lic">
          <dl>
            <dt>Name</dt><dd>{m.name ?? 'Not stated'}{m.version ? ` (version ${m.version})` : ''}</dd>
            <dt>Author</dt><dd>{m.authors.join(', ') || 'Not stated'}</dd>
            {#if m.copyrightInformation}<dt>Copyright</dt><dd>{m.copyrightInformation}</dd>{/if}
            {#if m.contactInformation}<dt>Contact</dt><dd>{m.contactInformation}</dd>{/if}
            {#if m.references.length}<dt>Based on</dt><dd>{m.references.join(', ')}</dd>{/if}
            {#if m.licenseName}<dt>Licence</dt><dd>{m.licenseName}</dd>{/if}
            {#if m.licenseUrl}<dt>Licence link</dt><dd class="url">{m.licenseUrl}</dd>{/if}
            {#if m.otherLicenseUrl}<dt>Other licence</dt><dd class="url">{m.otherLicenseUrl}</dd>{/if}
            {#if m.otherPermissionUrl}<dt>Other permissions</dt><dd class="url">{m.otherPermissionUrl}</dd>{/if}
            {#if m.generator}<dt>Made with</dt><dd>{m.generator}</dd>{/if}
            {#if m.comment}<dt>Terms of use (model comment)</dt><dd class="text">{m.comment}</dd>{/if}
            {#each licenceRows(m) as [k, v] (k)}<dt>{k}</dt><dd>{v}</dd>{/each}
            <dt>File</dt><dd>{models[c.id].originalName}</dd>
            {#if models[c.id].untranslatedMaterials?.length}<dt>Materials shown plain</dt><dd class="text">{models[c.id].untranslatedMaterials!.join('\n')}</dd>{/if}
            {#if models[c.id].conversionNotices?.length}<dt>Conversion notes</dt><dd class="text">{models[c.id].conversionNotices!.join('\n')}</dd>{/if}
            {#if models[c.id].missingTextures?.length}<dt>Missing textures</dt><dd class="text">{models[c.id].missingTextures!.join('\n')}</dd>{/if}
          </dl>
          {#each licenceWarnings(m) as w (w)}<p class="warn"><Icon name="alert" />{w}</p>{/each}
          <p class="help">Links are shown as text; copy one into your browser to read the licence.</p>
        </div>
      {/if}
    {/each}
  </div>
  <p class="help">
    Edit mask cuts the figure out of its background; without a mask the avatar window shows the whole image. Edit
    parts marks eyes, mouth and limbs: the mouth opens with the loudness of the speech, the eyes blink, and arms and
    legs gesture while it speaks. Use Test speech above to watch it. You can also drop images, .vrm, .glb, .fbx, .blend or .pmx models
    (or a .zip with a .pmx or .fbx model) or .tbavatar files on this card to add them as characters. 3D models (VRM, rigged glTF
    as .glb, or FBX, Blender and MMD, converted at import) are stored with their licence; the hair and clothes of a VRM swing with its spring bones (stiffness and damping in the Avatar card
    above, or per character in Edit model). Edit model chooses which of the model's expressions show the mouth shapes, blink and moods, and sets light,
    outline, shadow, camera, hair and clothes.
  </p>
</div>

<div class="card">
  <div class="card-h">
    <h2>Blender</h2>
    <div class="fit" use:fit>
      <Btn icon="folder" label="Choose blender.exe…" short="Choose…" title="Pick blender.exe if Blender is installed somewhere unusual" onclick={chooseBlender} />
      <Btn
        icon="refresh"
        label="Detect"
        title="Forget the chosen blender.exe and find Blender in the usual install folders and on PATH"
        disabled={!blender?.saved}
        onclick={() => api.setBlenderPath('').then((s) => (blender = s), (e) => onError(errText(e)))}
      />
      {#if blender && !blender.exe}
        <Btn icon="link" label="Get Blender" title="Open blender.org/download in the browser" onclick={() => api.openLink('https://www.blender.org/download/').catch((e) => onError(errText(e)))} />
      {/if}
    </div>
  </div>
  <p class="help">
    {#if !blender}Checking…
    {:else if blender.exe}Blender files (.blend) are converted with <span class="path">{blender.exe}</span>{blender.saved ? '' : ' (found automatically)'}. Talkerbox starts it in the background with scripts in the file switched off. Blender also reads what the file links to, so only import files you trust.
    {:else}Blender was not found. Importing .blend files needs Blender 2.80 or newer (free, blender.org); Talkerbox does not install it. Without it, export the model from Blender as glTF (.glb) or FBX and import that file.{/if}
  </p>
  <button
    type="button"
    class="switch"
    role="switch"
    aria-checked={settings.blenderBake}
    title="Renders materials that glTF cannot describe (node groups, colour ramps, mixed textures) into textures at import. Off: they are simplified to their main texture or colour, which takes seconds instead of minutes. Applies to the next import."
    onclick={() => (settings.blenderBake = !settings.blenderBake)}
    ><span class="track"></span><span class="swl">Bake complex materials (slower, closer to Blender's look)</span></button
  >
</div>

<div class="card">
  <div class="card-h">
    <h2>Smart select model</h2>
    <div class="fit" use:fit>
      <Btn
      icon="trash"
      label={samBusy ? 'Removing…' : 'Remove model…'}
      short="Remove…"
      title="Delete the smart select model and runtime from this computer (asks first; using it again needs a new download)"
      disabled={!sam?.bytes || samBusy}
        onclick={samRemove}
      />
    </div>
  </div>
  <p class="help">
    {#if !sam}Checking…
    {:else if sam.installed}Installed: MobileSAM and ONNX Runtime, {formatBytes(sam.bytes)} on disk. Used by Smart select in the mask editor; it runs offline.
    {:else if sam.bytes}Not installed; {formatBytes(sam.bytes)} of an unfinished download are on disk.
    {:else}Not installed. Smart select in the mask editor offers the download (about 60 MB).{/if}
  </p>
</div>

{#if editing}
  <MaskEditor
    rig={editing}
    onClose={() => {
      editing = null
      void samRefresh()
    }}
    onSaved={maskSaved}
  />
{/if}
{#if editingParts}
  <PartEditor rig={editingParts} image={shownBackground(settings.avatarBg, settings.avatarBgImage)} onClose={() => (editingParts = null)} onSaved={maskSaved} />
{/if}
{#if editingModel}
  <Model3dEditor rig={editingModel} {settings} onClose={() => (editingModel = null)} onSaved={maskSaved} onImage={refresh} />
{/if}

<style>
  /* A file is being dragged over the Characters card. */
  .card.drop {
    outline: 2px dashed var(--acc);
    outline-offset: -2px;
    background: color-mix(in srgb, var(--acc) 8%, var(--surface));
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
  }
  .row > .field {
    flex: 1 1 200px;
  }
  .bgimg {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .bgimg .help {
    flex: 1 1 200px;
    margin: 0;
  }
  .bgthumb {
    position: relative;
    width: 48px;
    height: 32px;
    border: 1px solid var(--border);
    border-radius: var(--r);
    background: var(--surface-2);
  }
  .expr {
    align-items: flex-end;
  }
  details .row {
    margin-top: 8px;
  }
  .mood {
    border: 0;
    padding: 0;
    margin: 0;
    min-width: 0;
    display: grid;
    gap: 6px;
  }
  details .row > .field {
    flex-basis: 140px;
  }
  summary {
    cursor: pointer;
  }
  .top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
  }
  .window {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
  }
  .card-h > .fit,
  .item > .fit {
    flex: 0 1 auto;
  }
  label.item {
    cursor: pointer;
  }
  .item > input[type='radio'] {
    flex: none;
    width: 16px;
    height: 16px;
    margin: 0;
    accent-color: var(--acc);
  }
  .thumb {
    width: 32px;
    height: 32px;
    border-radius: var(--r);
    background: var(--surface-2);
    flex: none;
    display: grid;
    place-items: center;
    overflow: hidden;
  }
  .thumb img {
    max-width: 100%;
    max-height: 100%;
    display: block;
  }
  .lic {
    padding: 4px 8px 8px 34px;
    display: grid;
    gap: 6px;
  }
  .lic dl {
    margin: 0;
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 2px 12px;
    font-size: var(--fs-sm);
  }
  .lic dt {
    color: var(--text-2);
  }
  .lic dd {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .lic .url {
    user-select: text;
  }
  /* Free text from the model (an MMD comment, missing texture paths): line breaks kept, long texts scroll. */
  .lic .text {
    white-space: pre-wrap;
    max-height: 12em;
    overflow: auto;
    user-select: text;
  }
  .lic .warn {
    margin: 0;
    display: flex;
    gap: 6px;
    align-items: flex-start;
    font-size: var(--fs-sm);
  }
  .notice {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    margin: 0 0 8px;
    font-size: var(--fs-sm);
  }
  .notice > span {
    flex: 1;
  }
  .notice > :global(.i) {
    flex: none;
    width: 16px;
    height: 16px;
    color: var(--busy);
  }
  .path {
    font-family: var(--mono, monospace);
    word-break: break-all;
  }
  .lic .warn :global(.i) {
    flex: none;
    width: 16px;
    height: 16px;
    color: var(--busy);
  }
  .cname {
    font-weight: 600;
    min-width: 0;
    padding: 2px 6px;
    margin-left: -6px;
    border-color: transparent;
    background: transparent;
  }
  .cname:hover,
  .cname:focus {
    border-color: var(--border-strong);
    background: var(--surface);
  }
</style>
