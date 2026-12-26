# Talkerbox (desktop app): developer documentation

Technical reference for the app in this folder: how each feature works, data formats, runtimes and checks. For what
the app does from a user's point of view, installation and the step-by-step build guide, see the
[top-level README](../README.md); for the release history, [CHANGELOG.md](../CHANGELOG.md).

Tauri v2 (Rust backend in `src-tauri/`), Svelte 5 + TypeScript frontend in `src/`, Vite, unit tests in `tests/`.
The LLM comes from a locally installed [Ollama](https://ollama.com), which Talkerbox never installs. Speech comes from the
separate TTS sidecar in `../tts-sidecar` (Kokoro ONNX or Kartoffel TinyVoca).

## Features in detail

- **Ollama discovery**: checks `http://127.0.0.1:11434/api/version` first, then looks for `ollama.exe` at the saved
  path, on `PATH`, in `%LOCALAPPDATA%\Programs\Ollama`, and in `C:\Program Files\Ollama`. If none is found, a dialog asks
  for the folder or exe. The path is checked and then saved.
- **Start/stop `ollama serve`**: click the status light in the sidebar or on the Server page (its tooltip says what a click does). Only a server
  that Talkerbox started can be stopped. When the window closes, that server is killed together with its runner
  processes. Spawned processes are also placed in a Windows job object with kill-on-close, so they die even if
  Talkerbox crashes or is killed.
- **Auto-start**: when the app opens and Ollama was found but is not running, Talkerbox starts `ollama serve` right
  away (once; a failure shows the usual error banner). If Ollama is not found, the path dialog opens instead. The
  "Start Ollama automatically" switch on the Server page turns this off (setting `ollamaAutostart`, default on).
- **Layout**: a left sidebar with Chat, Models, Speech, Avatar and Server pages, the Ollama status, the theme switch
  and, at the very bottom, an "i" button for the About & licences page. Below 1024 px window width it collapses to a
  64 px icon rail. In the Ollama box, "Log" and "Path…" share the width as a `.fit` row ("Log" becomes its icon
  first), and the status pill ends in an ellipsis (the version gives way first). Toolbar buttons shorten their labels, then become icons (tooltip and accessible name stay) when
  space runs out; text inputs shrink first (in the chat header only to a usable minimum, so "New chat" becomes "+"
  first). The voice picker keeps its flag and voice name: in a narrow header (container query) it drops the gender
  and the arrow, and a long name ends in an ellipsis. The window cannot be made smaller
  than 720 x 520.
- **About & licences**: app version (`getVersion`, allowed by `core:default`), links to the GitHub project and the MIT
  licence, and the main third-party components with licence and link (`src/lib/licences.ts`, taken from
  `THIRD_PARTY_NOTICES.md`; update both together). "Full notices" opens `THIRD_PARTY_NOTICES.md` from the install
  folder (`open_notices`, fixed path in the resource dir) and falls back to the copy on GitHub when it is missing (dev
  runs). Links open in the default browser through `open_link`, which only accepts https URLs to an allow-listed host
  (`src-tauri/src/links.rs`; a Rust test checks every link in `licences.ts` and `About.svelte` against it).
- **Updates** (`src-tauri/src/updater.rs`, `src/lib/update.svelte.ts`, notice in `App.svelte`, card on the About page): at
  startup (setting `checkUpdates`, default on) and on "Check for updates" the backend asks
  `api.github.com/repos/Grownz/Talkerbox/releases/latest` and compares the tag with its own version (numeric `x.y.z`;
  drafts and pre-releases never count). A newer release shows a notice with "Update now", "Later" and "Release notes".
  `install_update` fetches the release again (the webview supplies no URL or path), accepts only this repository's
  `releases/download/<tag>/Talkerbox_<version>_x64-setup.exe`, downloads it to `updates` in the app data dir with the
  SHA-256 GitHub reports as the asset `digest` (no digest, no update), starts it detached with `/P /R /UPDATE` (Tauri's NSIS
  switches: progress window only, restart the app afterwards, keep user data) and exits. There is no signature file, so
  this protects against corrupt or swapped downloads, not against a compromised GitHub account. The check errors of
  the startup check stay silent; the About card shows them. Release process: the installer must be uploaded as
  `Talkerbox_<version>_x64-setup.exe` to a normal (non-pre-release, non-draft) release. At startup `clean_installed`
  deletes downloaded installers in `updates` whose version is not newer than the running one (a newer or partial
  download of a newer version stays for resuming).
- **Speech model files follow the pinned checksums** (`src-tauri/src/ttsupdate.rs`, command `update_tts_files`, started
  at startup with the same `checkUpdates` switch): the default Kokoro files and, if all seven are installed, the TinyVoca
  files are hashed and every installed file that differs from its pinned SHA-256 is downloaded again from its pinned
  address (shown as a banner while it runs; nothing happens, and no network is used, when all match). So a Talkerbox
  version that pins a newer model export updates the installed files by itself. Nothing newer is adopted from upstream
  on its own (an unpinned file could not be verified). Files in a user-chosen folder and files that are not installed are
  never touched; the check is skipped while the speech engine runs. A Kokoro model saved under another file name is
  not affected.
- **Light/dark mode**: follows the Windows setting by default. The sun/moon switch at the bottom of the sidebar
  overrides it; the choice is kept in the webview's localStorage.
- **Chat**: streamed replies (`/api/chat`), model picker (`/api/tags`), history kept in memory, stop button.
- **System prompt per model** (`src/lib/systemPrompts.ts`, `src/lib/SystemPromptDialog.svelte`): the speech-bubble
  button next to the model picker (a dot when the selected model has one; disabled like the picker without Ollama or
  a model) opens a dialog with "No template" or one of three templates (`friendly-chat`, `spoken-replies`,
  `critical-thinker`; the template text is shown read-only) plus optional free text, at most 4000 characters (counter;
  longer text is refused, never cut). `composeSystem` builds the prompt: template text, a blank line, then the free
  text; free text alone without a template; nothing at all means no system message. It is composed on every send, so
  a change applies from the next message on, and passed to `chat` as `system`, never added to the in-memory history
  or the transcript. The backend (`ollama::chat_body`) puts it first as the only `system` message (system messages in
  the history are dropped) and rejects prompts over `MAX_SYSTEM_CHARS` (8200 chars). Stored per Ollama model id in
  `systemPrompts` (`{ template, text }`, a UI-owned setting): `save_settings` rejects texts over 4000 characters,
  turns unknown template ids into none and drops empty entries; a Rust test keeps the template ids in step with the
  TypeScript list.
- **Markdown replies** (`src/lib/markdown.ts`, `src/lib/Reply.svelte`): a cheap check (a line starting with `#`, `-`,
  `*`, `1.`, `>`, a fence or `|...|`, or `**bold**`, `` `code` `` or `[text](url)` anywhere; bounded spans, no
  backtracking blow-up) picks Markdown; otherwise the reply is escaped plain text with its line breaks. Rendering uses
  markdown-it 15.0.3 with `html: false` (raw HTML is never parsed, it stays escaped text; dangerous link schemes are
  not links) and `breaks: true`; links are rendered as label plus target in plain text (no `<a>`, the webview never
  navigates; `open_link` is not used, its allow-list is unchanged) and images as `[image: alt]` (no `<img>`, nothing
  is loaded, the CSP is unchanged). Code blocks get a Copy button (`navigator.clipboard`). Replies over 100 000
  characters, or anything the parser throws on, are shown as plain text. marked was tried first and dropped: its
  emphasis parsing is quadratic (8 kB of unmatched `**` took 0.5 s, 80 kB over a minute); markdown-it stays linear.
  While streaming a reply is redrawn at most every 90 ms, or every 4x its own render cost if that is longer, and
  once more when it is complete; the chat scrolls to the end after each redraw. Measured in the WebView harness on a
  Ryzen 7 7700X: a 20 kB Markdown reply parses in about 7.5 ms and takes about 33 ms to apply and lay out; streaming
  20 kB in 2500 chunks made 133 redraws in 12.8 s with no long task (> 50 ms) and at most 11 ms event-loop lag.
  `tests/markdown.test.ts` checks hostile input against a tag and attribute allow-list (script, event handlers,
  `javascript:`/`data:` links, remote and data images, nested HTML, huge and deeply nested input). TTS reads the raw
  text through `speakable` (`src/lib/sentences.ts`), which drops fences, tags, link/image targets, URLs, bullets,
  rules and Markdown markers.
- **Thinking models** (`src-tauri/src/ollama.rs`, `src/lib/Reply.svelte`): Ollama (0.40.15, Qwen3.5 4B, `think`
  omitted) streams the reasoning in `message.thinking` first (`content` is `""` meanwhile), then the answer in
  `message.content`; measured: first thinking token after 0.06-0.24 s, first answer token after 2.3-3.6 s, with
  `think: false` the first answer token after 0.07 s. The backend sends thinking over a second channel
  (`chat`'s `on_thinking`), never into the history (the stream delta is its own struct, `ChatMessage` has no thinking
  field). `<think>…</think>` at the start of `content` (older Ollama, some templates) is split off too, also when a
  tag is cut across chunks. The `think` setting (default true = model default) sends `"think": false` only when the
  model's `/api/show` `capabilities` contain `"thinking"` (cached per model until the model list reloads); Ollama
  answers `think: true` for other models with HTTP 400 "does not support thinking", so on that error the request is
  retried once without `think`. The header's Thinking button only appears for such models. The reply shows
  "Thinking… N s" with the reasoning (plain escaped text, throttled like the answer, scrolls past 14 lines) and
  collapses to "Thought for N s" once the answer starts; it is not spoken. `src-tauri/tests/fixtures/ollama-thinking-stream.ndjson`
  holds a few real chunks; `cargo test chat_real -- --ignored` with `TALKERBOX_OLLAMA` and `TALKERBOX_THINK_MODEL`
  runs against a live server. In the harness, 1700 thinking tokens/s with the reasoning expanded gave no long task and
  no slow input event while typing.
- **Models**: pull from a HuggingFace link, `hf.co/user/repo[:quant]` or a library name (`/api/pull`, with progress).
  You can also import a `.gguf` from any direct URL: it downloads with resume, is uploaded through `/api/blobs`, and is
  imported through `/api/create` with `files`. The file goes to `gguf\<first 16 hex chars of sha256(url)>\`. A retry
  after a failed import reuses the finished file, and the folder is deleted once Ollama has imported it. Every
  download's partial file is named `<file>.<url hash>.part`, so a resume never mixes data from two URLs. The view
  lists and deletes models and downloads the TTS model files.
- **Short display names**: `hf.co/owner/Repo-GGUF:Q4_K_M` is shown as `Repo Q4_K_M`. GGUF imports from HuggingFace use
  the repo id from the HF API plus the quant parsed from the file name. Other hosts use the file name without its
  extension, cut to 50 characters. Names are stored in settings, keyed by the Ollama id; the id itself never changes.
  For non-HF hosts the page title is not fetched: a direct `.gguf` link has no HTML page, and requesting it would
  download the model.
- **TTS**: the "Speak replies" checkbox starts the sidecar right away. If the start fails, the box unchecks itself and
  the reason is shown. Unchecking stops the sidecar and all speech at once. With the setting on, TTS starts
  automatically when the app opens. Replies are spoken sentence by sentence (queued, played with WebAudio), with a
  speed slider. Each finished assistant reply gets a green play button that re-reads it from the start and cancels
  any current speech. The reply being read aloud (also while it is still streaming) shows a red stop button in that
  place instead; it stops the audio, the queued sentences, the rest of a streaming reply and the avatar's mouth.
  "New chat", the composer's Stop and starting the microphone also stop speech. Sentences also end at CJK `。！？`, and any piece over 1500 characters is cut
  at the last space or comma (the sidecar rejects texts over 2000). TTS start, stop and restart run one at a time.
  Stopping closes the sidecar's stdin and waits up to 3 s before killing it: only a clean exit lets the PyInstaller
  exe delete the `_MEI*` folder it unpacks into. App exit uses the same path, and the job object stays as a safety net.
  That folder lies in `tts-tmp` in the app data folder (`TEMP`/`TMP` of the sidecar), where each start removes what killed
  sidecars left. A lock file gives `tts-tmp` to one app process; a second one, and an app data path with non-ASCII characters
  (espeak-ng cannot open its data there), use the system's temp folder.
- **Avatar window**: the "Avatar" button in the chat header or the switch on the Avatar page opens a second window
  (`puppet.html`, label `puppet`) with the selected character (or the built-in demo figure) whose mouth follows the
  loudness of the spoken reply. For every sentence the main window sends one `avatar://sentence` event with a 20 ms
  loudness envelope and the playback start time on the shared clock; the avatar window plays it on its own animation
  loop. The event also carries the mouth shape per 20 ms (viseme lip-sync, `src/lib/viseme.ts`): a small acoustic
  classifier on the decoded sentence audio (no model, no extra dependency) looks at where the voiced energy sits after
  pre-emphasis. Energy pulled up to 1.7 kHz and more reads as wide (E, I), a low first formant without it as round
  (O, U, W), a high first formant as open (A), and hiss above 3.5 kHz as teeth (F, V, S), which closes the mouth a
  little. Lip closures (P, B, M) are found too: a 30-120 ms stretch far below the vowels, right after speech, ended by
  an abrupt onset, and either voiced underneath (the hum of M, B) or released with a non-hiss burst; the event's
  optional `close` array marks them and the lips snap shut there (word gaps without a burst, longer pauses and
  fricative onsets do not count). Loudness sets how far the mouth opens, the shape how; the shape eases over about
  70 ms so neighbouring sounds blend, silence is neutral, and without shape data (older senders) the mouth follows the
  loudness only. The avatar window samples every sentence `LEAD_MS` (60 ms, `src/lib/avatarQueue.ts`) ahead of the
  shared clock, so the mouth moves slightly before the sound as real lips do; `startMs` stays the true start. The
  sentence's `source` (`chat` or `test`) keeps the two speakers apart: stopping "Test speech" never clears the mouth
  of a reply being read, and the other way round. Kokoro phoneme timing was checked and not used: the base model
  `kokoro-v1.0.onnx` has no duration output (only some pack exports have one), so it would not work for the default
  voices. `src/lib/poseGen.ts` turns this into a pose every frame: the mouth opens with the smoothed loudness,
  the eyes blink at random (lognormal gaps, mostly 2 to 6 s, about one blink in ten doubled; lids close in 65 ms and
  open in 125 ms) and when a sentence finishes (the queue counts finished sentences; never within 1 s of the last
  blink), the figure sways a little, and while it speaks the arms gesture with
  a slow noisy swing whose size follows the speech energy (each limb with its own rhythm, hands follow their arm, legs
  only shift the weight a little), easing back to rest when it is quiet. With Windows "reduce motion" there is no sway
  and no gesture; mouth and blinking still work. The figure also breathes (about 16 a minute, 0.3 % of its height)
  and bobs a little with the syllables and the energy (`pose.lift`, applied by `RigPuppet` as a vertical shift of the whole
  picture; a figure without a mouth part also keeps its older loudness bob). Characters are drawn on a canvas with the part editor's renderer
  (`src/lib/rigPuppet.ts`, `src/lib/rigRender.ts`), fitted into the window, sharp on high-DPI screens; the cut-out
  and part textures are prepared once per load, so each frame only moves them, and drawing pauses while the window is
  hidden or minimised (the Rust side reports minimising with `avatar://minimized`, because WebView2 keeps running a
  minimised webview). The window has no native frame (`decorations: false`, so the title bar can be transparent):
  `PuppetView` draws a 32 px title bar with an opacity slider in the middle (synced with the Avatar menu slider: `puppet_set_opacity` tells the main window, which sends the options back; the bar stays shown while the slider is dragged), a speech-bubble button with the chat's voice picker in compact mode (the main window pushes the voice list as `avatar://voices`; a choice goes back through `puppet_set_voice` as `avatar://voice`; the bar stays shown while the list is open) and dock, pin (always on top: `puppet_set_on_top` sets it and saves `avatarOnTop`, backend-owned like the bounds; `puppet_on_top` reads it), minimise and close (drag via `startDragging`, Tauri keeps the edges
  resizable, shadow only on opaque windows, minimum 230 x 230, the width of the title bar symbols). On a transparent background below 100 % opacity the
  bar fades out and fades in while the pointer is over the window (out 0.6 s after it leaves, also shown while a bar
  button has focus); otherwise it is always shown above the figure. **Docking**: the dock button calls `puppet_dock`,
  which emits `avatar://dock` to the main window and closes the avatar window (bounds saved as on any close). The main
  window then mounts the same `PuppetView` in the sidebar above the Ollama box (`docked`; full sidebar width, 3:4,
  at most 45 % of the window height, at least 64 px; on the 64 px icon rail it scales down with the rail, so the
  figure stays visible as a speaking indicator). On docking and on a docked start, `fitDockedWindow` (App.svelte) grows the main window so nothing is reduced: at least 1289 px inner width (`.rail` is `clamp(184px, 18vw, 232px)`, so the full 232 px needs 18vw >= 232; below 1024 px it is the icon rail), then the height the sidebar measures with the avatar at its full 3:4 size (and at least that size / 0.45 for the 45vh cap), measured again after growing because short windows use tighter spacing (about 798 px at 100 %). `growWindow` (`src/lib/dockSize.ts`, pure, tested) works in physical pixels (needs times the scale factor, frame = outer minus inner size): it never shrinks, clamps to the monitor work area and moves the window back inside it; maximised, fullscreen and minimised windows are left alone. This needs `core:window:allow-set-size` and `core:window:allow-set-position` for the main window (`capabilities/default.json`; the getters come with `core:default`). Its events come from an in-page bus (`src/lib/localBus.ts`):
  `sendToPuppet` emits to the window while it is open and to the bus while docked, with the same names and payloads,
  so lip-sync, stop, options and character switching need no window roundtrip. The docked view uses the sidebar
  background or the background image (no green screen, transparency or opacity), pauses while the main window is minimised (the Rust side
  emits `app://minimized`, forwarded to the bus) or the figure has no room, and respects reduced motion like the
  window. Double-click (or Enter) on it undocks: the docked view goes away and `puppet_open` opens the window with
  the saved bounds. `avatarDocked` (settings) is restored at start; the Avatar switch turns a docked avatar off (and
  opens the window when it is off); closing the window with its X turns the avatar off, as before. Only the parts a
  character has move: without parts the whole figure sways and bobs with the speech; if the
  image or `rig.json` cannot be loaded, the demo figure is shown. "Test speech" on the Avatar page opens the avatar
  window and speaks a sample sentence with the selected voice (without running speech it plays a silent loudness
  pattern), so you can watch the avatar without chatting. Background: theme, green screen (#00ff00) or transparent
  (only the cut-out and its parts are drawn), plus an opacity slider and the Expression sliders (see Facial
  expression below); switching to or from transparent reopens the
  window. Position and size are saved when the window closes; if that place is on a monitor that is gone, the window
  opens on the primary monitor. Closing the main window closes the avatar window too.
- **Background image** (transparent mode only): one image for all characters. `avatar_background_import` checks the picked
  file like a character image (`rig::read_image`: magic bytes, 20 MB, 8192 px per side), writes it as
  `background\background-<ms>.<ext>` and stores that name as `avatarBgImage` (backend-owned; other names are dropped on
  load), then deletes the previous file; `avatar_background_remove` deletes it. `avatar_background` returns the bytes
  and takes no argument. The name travels in `AvatarOptions.image`, so a new one makes the views load it again.
  `BackgroundLayer.svelte` draws it as a CSS layer behind the canvas (container query units, no renderer involved) in the
  avatar window, the docked view, both editor previews and the card's thumbnail; it replaces the theme fill, so what it
  does not cover stays see-through, and it has the window's background opacity (full opacity when docked). The
  placement is the optional `background` in `rig.json` (`scale` 25 to 400 % of the size that covers the view, `x` and `y`
  -150 to 150 % of the view's width and height, scaled with the image so that zooming keeps the centre; clamped in
  `background.ts` and `rig.rs`; nothing is stored for the default). The part you see depends on the shape of the view.
- **Soft parts** (role `soft`, up to 16 per character; `parts[].soft` holds `preset`, `stiffness`, `damping`, `reach`
  and `segments`, 2 to 12, absent = hair preset): `src/lib/softBody.ts` is the physics, a chain of nodes from the pivot
  to the farthest polygon point where each node is a damped spring (frequency 1.2 to 9 Hz by stiffness, tip at 55 % of
  the root's; damping ratio 0.04 to 1) that follows where the part's own motion (parent chain, sway, `pose.lift`)
  would put it, with a fixed 120 Hz step (at most 10 steps a frame, so a stall cannot replay) and the swing limited to
  `reach` times the part length. `src/lib/softMesh.ts` turns the polygon into a triangle grid (at most about 300 cells,
  only those touching the polygon) that is bent along the chain like a strip (direction per node from its neighbours),
  drawn with the lip warp's `drawMesh`; a part that swings less than 0.1 px is drawn as the plain texture, so an idle
  figure costs nothing extra. Soft parts count as moving parts for the fill. Pushes: the sway and lift of the figure,
  and `MoveImpulse` (`src/lib/moveImpulse.ts`) when the avatar window is dragged (only a change of speed pushes, not a
  steady drag; not when docked or with reduced motion). Parts that move against their neighbours (limbs, hands, soft
  parts) are cut with a faded edge 2 to 3 px wide (`featheredPart` in `rigRender.ts`) so no line or gap opens at a
  joint; the mask outline stays sharp.
- **Elbows and knees** (`parts[].joint`, a normalised point, only on `armL`, `armR`, `legL`, `legR`; absent = rigid
  limb as before): the pose angles `elbowL`, `elbowR`, `kneeL`, `kneeR` (degrees, clamped to +-150, positive clockwise
  like all angles; `bendSign` maps a flex towards the body to + for the limbs on the image's right, armL/legL, and - for
  the others) bend the lower segment about the joint. `src/lib/limbMesh.ts` turns the limb polygon into a triangle grid
  (at most 160 cells, reaching the feathered edge) and turns every grid point about the joint by a share of the bend
  that eases from 0 on the upper segment to 1 on the lower one across a zone about the limb's width (a single-joint
  dual-quaternion blend, fold-free to 150 degrees), so past the zone the lower segment turns exactly like
  `rotateAbout(bend, joint)`; `partMatrix` applies that rotation to parts hanging on the limb past the joint (the hand,
  soft parts) before the limb's own turn. Bent limbs are drawn with `drawMesh` over the limb's feathered texture; a
  straight one (bend below 0.05 degrees) stays the rigid sprite, so an idle figure costs nothing extra. The fill hole
  is the rest polygon as before. `PoseGen` flexes the elbows with the speech energy (`ELBOW_BEND`, each arm with its
  own oscillator a little behind the swing) and bends the unweighted knee with the weight shift (`KNEE_BEND`).
- **Characters** (Avatar page, below the avatar options): "Import image…" copies a PNG, JPEG or WebP (max 20 MB and
  8192 px per side, type checked by its header bytes; JPEG photos turned by their EXIF orientation are sized upright)
  into `avatars\<id>\image.<ext>` and creates
  `avatars\<id>\rig.json`. The id is generated from the file name (`[a-z0-9-]`, `-2`, `-3`, … on collision). The list
  shows a thumbnail (the cut-out once a mask exists), the kind (portrait, or full body once arm or leg parts exist)
  and the size. You can rename a character in place, delete it (with confirmation) and pick which one the avatar
  window shows (`avatarActive`; the demo figure is the fallback). The export button of a character writes a `.tbavatar`
  file (a zip with `rig.json`, the image and `fill.png` when the rig references one; `avatar_export`) and "Import
  character…" reads one as a new character (`avatar_import_package`): only those three names are read, each at most its
  size limit, the rig is validated, the image must match the rig's size and type, and the id is generated again.
  A 3D character's package also has `model3d.json` and `model.vrm` (stored uncompressed); on import the model is
  checked like a fresh import and the manifest is made again from it (only `originalName` is taken from the package).
  Packages up to `MAX_PACKAGE_3D_BYTES` (200 MB model + manifest + image + rig + 64 KB) are opened; a 2D rig keeps the
  old limit. `rig.json` stays `version: 1`: older Talkerbox versions ignore `engine` and refuse packages over their
  40 MB limit. `avatar_export` takes `acknowledgedRights`: for a 3D model whose `allowRedistribution` is not `yes` it
  refuses to export without it, and the UI asks first (Yes/No dialog with author and licence; the avatar window has no
  export permission). The package is streamed file by file into `<target>.tmp` and renamed at the end, so a 200 MB
  model is never held in memory and a failed export leaves nothing under the chosen name. Without a mask the avatar window shows the whole
  image. `rig.json` (format `version: 1`, see `src/lib/rig.ts` and `src-tauri/src/rig.rs`) holds the image size,
  the outline mask and the parts as polygons with pivots in image coordinates from 0 to 1. It is validated on every
  load and save (number ranges, point and part counts, unique ids, parent chains, file name) and written atomically.
- **3D characters** (`src-tauri/src/model3d.rs`, `src/lib/model3d.ts`): "Import 3D model…" (or a dropped `.vrm`, `.glb`, `.fbx`, `.blend`, `.pmx` or `.zip`,
  `avatar_import_model`) reads the file in Rust by path (the content decides, never the extension; the size is checked
  before anything is allocated and the read stops after the limit) and checks it before anything is stored: GLB
  header (`glTF`, version 2, declared length = file length), every chunk inside the file, the JSON chunk first,
  `asset.version` 2.x, the format (the `VRMC_vrm` (1.0) or legacy `VRM` (0.x) extension makes it `vrm`, else it is a
  plain glTF model, `glb`, see below; a `.gltf` JSON file is refused with a hint to use a self-contained `.glb`), no Draco, Meshopt or KTX2/Basis
  extension in `extensionsRequired` or `extensionsUsed` (they need a WebAssembly decoder, which the CSP does not
  allow; WebP is fine), one buffer and no `uri` on buffers or images (only the GLB's own BIN chunk; no external files,
  no `data:` URIs), every buffer view inside the buffer, every accessor (offset, stride, element size, sparse indices
  and values) inside its buffer view, every embedded image a PNG, JPEG or WebP, or an AVIF when `extensionsUsed` declares `EXT_texture_avif`
  (ISO-BMFF `ftyp` brand `avif`/`avis`, size from the largest `ispe` in `meta/iprp/ipco`, every box length checked),
  whose header size is checked (so a
  small file that decodes to a huge texture is refused before the GPU sees it), and the limits below (all
  arithmetic on lengths is checked; a fuzz test flips random bytes of a model and truncates it at every byte). Nothing
  in the model is decoded or run. The stored `originalName` is the bare file name without control characters, at
  most 255 characters. The character folder then holds `model.vrm` or `model.glb` (the original bytes), `model3d.json`
  (manifest `version: 1`: `format` (`vrm`, `glb`, `pmx`, `fbx` or `blend`), `file` (must be
  the name of its format, else the manifest is refused), `originalName`, `bytes`, `specVersion` (`1.0` / `0.x`; `glb`:
  the glTF version; `pmx`: `2.0`/`2.1`; `fbx`: `7.1` … `7.7`; `blend`: Blender's major.minor version, `?` if unknown), `stats` (the counts above plus `imageBytes`), `thumbnail`,
  `meta`, for MMD, FBX and Blender `missingTextures` and for Blender `untranslatedMaterials`, see below) and as `image.<ext>` the model's thumbnail (VRM 1.0 `thumbnailImage`, VRM 0.x `texture`; only if it passes
  the image checks) or a 1 x 1 placeholder PNG.
  **Preview image**: a model without a thumbnail of its own (plain glTF, FBX, MMD, a VRM without one) gets one
  rendered by the main window right after the import (also of a `.tbavatar` package): `vrmPuppet.modelThumbnail` loads
  the model the same way as the 3D view, in a hidden 256 x 256 px host, frames head and shoulders (`look3d.thumbLook`:
  the bust framing zoomed and panned from the top of the figure to 0.25 m below the head bone, for a 1.6 m
  figure; scaled with its height), renders one frame in
  the rest pose with a neutral face on a transparent background, encodes a PNG and frees the renderer and its GL
  context again. `avatar_set_thumbnail` (raw PNG body, header `x-id`; a main-window command, not in the avatar
  window's capability) accepts only a PNG of at most 4 MB and 1024 px per side for an existing 3D character, writes
  it as `image.png` (atomically; a former JPEG or WebP thumbnail is deleted), updates the rig's image and
  `updatedAt` and sets `thumbnail: true` in `model3d.json`; a `.tbavatar` export carries it as the character image.
  If the preview cannot be made (no WebGL, software rendering, a load error) the placeholder stays and the import
  still succeeds, without a message. "Update preview image" in Edit model stores the preview as it is shown at that
  moment (pose, camera, sliders; landmark dots left out), scaled to at most 256 px per side; the avatar window is not reloaded for it. The Characters list
  loads a thumbnail again when the character's `updatedAt` changes. `rig.json` gets `"engine": "3d"` (absent = `2d`, so older files and
  2D rigs are written unchanged) and must have no mask, parts, mouth or fill. `meta` is the licence in VRM 1.0 terms:
  texts (`name`, `version`, `authors`, `copyrightInformation`, `contactInformation`, `references`, `licenseUrl`,
  `otherLicenseUrl`, and for 0.x `licenseName`, `otherPermissionUrl`; cut to 2,000 characters) and the permissions
  `avatarPermission`, `commercialUsage`, `creditNotation`, `modification` and `allowRedistribution` /
  `allowExcessively…` / `allowAntisocialOrHateUsage` / `allowPoliticalOrReligiousUsage` (`yes`, `no` or `unknown`
  when missing or unrecognised). VRM 0.x values are mapped (`allowedUserName`, `…UssageName`; a Creative Commons
  `licenseName` sets redistribution, credit and modification, `Redistribution_Prohibited` forbids redistribution,
  `Other` leaves them unknown). `avatar_model_info` returns the manifest; the Characters card shows a 3D badge and a
  Licence panel (links as plain text, `open_link` only opens allow-listed hosts) with warnings (no author, no licence,
  credit required, sharing not allowed or not stated). The mask, part and fill editors are not offered for 3D
  characters. Limits (named constants in `model3d.rs` unless noted; each refusal names the limit):

  | Constant | Value | What |
  |---|---|---|
  | `MAX_MODEL_BYTES` | 200 MB | model file (import, `avatar_model`) |
  | `MAX_JSON_BYTES` | 16 MB | glTF JSON chunk (nesting depth: serde_json's limit of 128) |
  | `MAX_NODES` / `MAX_MESHES` | 10,000 / 2,000 | nodes, meshes |
  | `MAX_MATERIALS` / `MAX_TEXTURES` / `MAX_IMAGES` | 1,000 each | materials, textures, images |
  | `MAX_EMBEDDED_IMAGE_BYTES` | 64 MB | one embedded image as stored |
  | `rig::MAX_SIDE` | 8192 px | width and height of each embedded image (from its header) |
  | `MAX_TEXTURE_GPU_BYTES` | 1 GiB | all images together, estimated as w x h x 4 bytes x 4/3 (mipmaps) |
  | `MAX_ALLOCATED_ACCESSOR_BYTES` | 512 MB | accessors the renderer allocates fresh (no buffer view: zero-filled; sparse: copied) |
  | `MAX_TRIANGLES` | 1,000,000 | index count / 3 (strips and fans - 2); without indices the position count |
  | `MAX_JOINTS` | 4,096 | joints of the largest skin |
  | `MAX_MANIFEST_BYTES` | 256 KB | `model3d.json` |
  | `rig::MAX_PACKAGE_3D_BYTES` | model + manifest + image + rig + 64 KB | `.tbavatar` of a 3D character |
  | `look3d` ranges | see Model editor below | `LIGHT_AZIMUTH` … `COLLIDER_PCT`, `MAX_EXPRESSION_CHARS` 128 |
  | `MAX_ZONES` / `ZONE_SIZE` | 16 / 0.5..20 % | swing zones of a character, their size in percent of its height |
  | `MAX_CLOTH_PARTS` / `CLOTH_PCT` / `CLOTH_GAP` | 8 / 0..100 % / 5 % | parts moved as cloth, the heights they are held to and free from, the least way between the two |
  | `config::MAX_SPRING_PCT` / `MIN_DAMPING_PCT` | 200 % / 10 % | global spring sliders |
  | `MAX_COMMENT_CHARS` | 8,000 | MMD comment (terms of use) in `meta.comment` |
  | `pmx::MAX_VERTICES` / `MAX_MORPHS` / `MAX_MORPH_OFFSETS` | 1,000,000 / 5,000 / 4,000,000 | PMX vertices, morphs, vertex morph offsets (bones: `MAX_JOINTS`, faces: `MAX_TRIANGLES`, materials and textures: `MAX_MATERIALS`/`MAX_TEXTURES`) |
  | `pmx::MAX_TEXT_BYTES` | 256 KB | one PMX text field |
  | `pmx::MAX_ZIP_ENTRIES` | 2,000 | entries of an MMD `.zip` (the zip and all bytes read from it: `MAX_MODEL_BYTES`) |
  | `pmx::MAX_DECODE_BYTES` | 256 MB | decoder memory for one BMP/TGA/TIFF/GIF texture (`image` crate limits; sides at most `rig::MAX_SIDE`) |
  | `fbx::MIN_VERSION` / `MAX_VERSION` | 7100 / 7700 | binary FBX versions (7.1 to 7.7) |
  | `fbx::MAX_NODES` / `MAX_PROPERTIES` / `MAX_DEPTH` | 2,000,000 / 16,000,000 / 32 | FBX records, values in all records, nesting |
  | `fbx::MAX_ARRAY_ELEMENTS` / `MAX_DECODED_ARRAY_BYTES` | 32 Mi / 512 MB | values of one FBX array; all arrays once unpacked |
  | `fbx::MAX_EMBEDDED_TEXTURES` | 256 | images embedded in an FBX file (each at most 64 MB) |

  **Plain glTF models (`glb`)** must have a skin whose joints are nodes and a mesh node using a skin ("The model has
  no skeleton (skin); only rigged models can be used"); every other check and limit is the same as for VRM. They have
  no thumbnail (a preview image is rendered, see above) and no spring bones of their own (`springChains: 0`; see Swinging parts below). Their `meta` comes from
  `asset.copyright`, `asset.generator` (`meta.generator`, "Made with" in the Licence panel) and `title`, `author`
  (`artist`, `creator`), `license`, `licenseUrl` and `source` in `asset.extras` (Sketchfab), the scene's `extras`
  (Blender custom properties) or the top-level `extras`, in that order; the name falls back to the scene name (not the
  generic `Scene`) and then the file name. Permissions stay `unknown` unless `license` starts with an SPDX-like
  Creative Commons id: `CC0`/`CC0-1.0` (redistribution yes, no credit), `CC-BY[-SA][-x.y]` (yes, credit required),
  any `-NC` or `-ND` (redistribution no; ND: modification prohibited; NC: non-commercial). So exporting such a model
  asks unless the licence is CC0 or CC BY. `.tbavatar` packages carry `model.glb`; on import the model is stored under
  the name its content calls for.

  **MMD models (`pmx`, `src-tauri/src/pmx.rs`)**: three.js 0.187 no longer ships an MMD loader, so the `.pmx` is
  converted once, at import, into a binary glTF and stored as `mmd.glb`; from then on it is checked, stored, exported
  and rendered exactly like a plain glTF model (no new command or permission; the original `.pmx` is not kept).
  `model_source` (`rig.rs`) decides by content: `PK\x03\x04` is a zip, `PMX ` a model whose textures come from its
  folder; `Pmd`, `Vocaloid Motion Data` and `Vocaloid Pose Data` are refused with the reason. The parser reads PMX
  2.0/2.1 (UTF-16LE or UTF-8 texts, index sizes 1/2/4) with checked reads only: every count is checked against the
  bytes left and the caps above before anything is allocated, non-finite floats become 0, bone parent cycles are cut;
  a fuzz test truncates the fixture at every byte and flips random bytes. Conversion: 1 MMD unit = 0.08 m, z negated
  and triangle winding reversed so the model faces +z with its left at +x (as VRM 1.0); one mesh per material with
  only the vertices it uses, all sharing one skin of all bones (inverse bind matrices are translations, bones have no
  rotation); BDEF1/2/4 weights, SDEF as BDEF2, QDEF as BDEF4; vertex morphs as sparse morph targets on the meshes they
  touch, group morphs of vertex morphs expanded, bone, UV, material, flip and impulse morphs dropped; materials are
  PBR (metallic 0, roughness 1, the diffuse colour and alpha, `BLEND` when the colour or texture has alpha, double
  sided when the material says so) in the PMX draw order, which the renderer keeps (`vrmPuppet.mmdDrawOrder`: `renderOrder` by
  material, depth written also for blended ones, as MMD does); toon, sphere and edge settings are ignored. Texture paths
  (`rel_path`) must be relative and stay inside the model's folder: absolute, UNC, drive or stream (`:`) paths, `..`,
  NUL and control characters, device names (`CON`, `COM1` …) and names ending in a dot or space are refused; a folder
  path is canonicalized and must still start with the canonical model folder (no symlink escapes). A `.zip` is never
  extracted to disk: at most `MAX_ZIP_ENTRIES` entries, the zip and the sum of all bytes read at most
  `MAX_MODEL_BYTES`, each read stops at the declared size, which must match; the largest `.pmx` in it is used and
  textures are looked up by their path with `\` as `/`, ignoring case (names in a legacy code page are compared as
  bytes, so Japanese names from such zips are reported missing with a hint to unpack). PNG, JPEG, WebP and AVIF are
  embedded as they are (AVIF with `EXT_texture_avif`); BMP, TGA, TIFF and GIF are decoded with the `image` crate
  (only these decoders and the PNG encoder; `Limits` with `rig::MAX_SIDE` per side and `MAX_DECODE_BYTES`) and stored
  as PNG (alpha dropped when it is all opaque or all clear); DDS and anything else, a texture over the size limits or
  over the remaining `MAX_TEXTURE_GPU_BYTES` budget is left out and listed. The converted file carries
  `asset.extras.talkerboxPmx` (`version`, `name`, `nameEn`, `comment`, `commentEn`, `missingTextures`); `parse`
  recognises it, so the format survives a `.tbavatar` round trip. `meta.name` is the model name, `meta.comment` the
  Japanese and English comments (MMD terms of use are free text), every permission `unknown`, so exporting always
  asks; `missingTextures` (path and reason) is shown in the Licence panel and as a warning in Edit model.
  **Bones from the skeleton's shape** (`src/lib/humanoidShape.ts`): when the names do not give the essential bones
  (head, upper arms, forearms), `glbVrm` passes every joint's parent and rest-pose world position to `shapeHumanoid`
  and takes its result if it finds more of them. For each joint with at least two children and each of the six axis
  directions as up, it tries to read a figure (both legs may hang under one pelvis child; all thresholds are shares of the skeleton's height along that axis): the
  child rising highest is the spine, followed upward through the most central child (ears and hair branch sideways),
  rising at least 0.2 of the height and at least 0.7 vertical (a quadruped's spine is not); two other children reach at
  least 0.3 down, to within 0.1 of the lowest joint, on opposite sides (legs); the arms are, per side, the branch of the
  upper spine (below the top joint) reaching furthest sideways, at least 0.08 sideways and 0.2 long (tails reach less
  far). Spine, chest and upper chest are the spine joints up to the arm branch; neck and head are above it (a leaf on
  top of three or more joints is an end bone). Each arm is followed through its most lateral child; the hand is where
  the fingers fork (else the end), a first segment under 0.3 of the arm is a clavicle, the elbow is halfway along. Legs
  follow their lowest child; the foot is the first joint within 0.15 of the leg's height above its lowest point, the
  knee halfway. Left is +x (facing +z); the reading with the most confidence (per bone 0.4 to 0.9 by how clear its rule
  was) wins; none: no bones (fewer than `MIN_JOINTS` 7 joints, no fit). The editor shows the guess and its confidence
  (tooltip). `fbxConvert.placement` uses the same guess to stand up an FBX figure whose bone names say nothing.
  The renderer treats it as a `glb`: `resolveHumanoid` knows the standard Japanese bone names (センター as hips,
  上半身/上半身2, 首, 頭, 左右 肩/腕/ひじ/手首/足/ひざ/足首) and the English ones (`center`, `upper body`, `arm_L`,
  `elbow_L`, `wrist_L`, `leg_L`, `knee_L`, `ankle_L`), and `autoMap` the standard morph names (あ い う え お, まばたき,
  笑い, 悲しい/困る, 怒り, びっくり/驚き). `tests/fixtures/mmd-figure.glb` is the converted test figure, written and kept
  current by `pmx::tests::ts_fixture_is_current` (`TALKERBOX_WRITE_FIXTURES=1`) and loaded by `tests/humanoidMap.test.ts`.

  **FBX models (`fbx`, `src-tauri/src/fbx.rs`, `src/lib/fbxConvert.ts`)**: binary FBX 7.1 to 7.7 only. A self-written
  converter could only be checked against a self-written test file, so the scene graph (pre/post rotations, pivots,
  skin clusters, blend shapes) is left to three.js's FBXLoader, and Rust keeps everything that touches the disk and
  the limits. `model_source` recognises FBX by content (the binary magic; `; FBX` ASCII files are refused) and calls
  `fbx::prepare`: the node tree is walked once with checked reads (records must tile their parent exactly, null records
  close lists, at most `MAX_DEPTH` 32 levels, `MAX_NODES` 2,000,000 nodes, `MAX_PROPERTIES` 16,000,000 values,
  `MAX_EMBEDDED_TEXTURES` 256 embedded images of at most 64 MB, `MAX_ARRAY_ELEMENTS` 32 Mi values per array,
  stored arrays exactly `count * size` bytes, zlib arrays inflated with a cap of one byte more than declared and
  required to match it, `MAX_DECODED_ARRAY_BYTES` 512 MB unpacked in all; the file must end with the closing record
  and a footer FBXLoader stops at, so FBXLoader never reads bytes Rust did not check). It requires a `Skin` deformer,
  finds the base colour and normal textures of the materials (`DiffuseColor`/`NormalMap` links; a layered texture
  uses its first texture), takes embedded `Video` content or the file by its relative path, then by its bare name
  (folder: `pmx::folder_fetch`, zip: `pmx::Zipped`, the same path rules as MMD) and converts them like MMD textures
  (`pmx::use_texture`, shared GPU budget). `avatar_import_model` then returns `{ fbx: name }` and keeps the prepared
  import (one at a time); `avatar_fbx_source` hands the checked bytes to the main window (raw IPC), where `api.ts`
  loads `fbxConvert.ts` on demand: FBXLoader parses with a loading manager that returns empty textures (nothing is
  fetched or decoded; blob URLs are revoked), lights and cameras are removed, node names are restored from
  `userData.originalName` (FBXLoader drops `:` and `.`), materials become `MeshStandardMaterial` (colour, opacity,
  transparency, alpha test, side; roughness 1, no emission) whose extras name the FBX texture ids
  (`talkerboxTextures`), shared vertices are merged, vertices close to each other get averaged skin weights
  (`weldSkinWeights`: within 0.3 % of the mesh's or, if smaller, the skeleton's diagonal, at most 32 places per grid cell,
  so seams stay closed and a stray vertex or a dense mesh does not block the window), texture coordinates are flipped to glTF's v-down convention
  (GLTFExporter would flip the images instead, but Rust embeds them unflipped), morph names lose a `prefix.` when the short names stay unique,
  and a root node applies `UnitScaleFactor / 100` (metres) and the quarter turn that brings hips-to-head to +y and the
  right-to-left shoulder line to +x (`placement`). GLTFExporter writes a GLB (TRS, no animations), which goes back
  raw to `avatar_fbx_finish`: `fbx::finish` adds the textures (base colour, normal; one image per texture, AVIF with
  `EXT_texture_avif`), removes the extras, sets `asset.extras.talkerboxFbx` (`version`, `name`, `author`, `comment`,
  `generator`, `missingTextures` from the FBX header), and the result goes through `model3d::parse` and is stored
  as `fbx.glb` like any import (an empty body cancels: the converter failed). New commands `avatar_fbx_source` and
  `avatar_fbx_finish` are main-window commands (the avatar window's capability is unchanged); the original `.fbx`
  is not kept. The renderer's height normalisation and arm rest measurement apply as for any `.glb`.
  `fbx::tests` writes a binary FBX test figure (Mixamo names, arm pre-rotations, a cluster per bone, three blend
  shapes, embedded PNGs, an external TGA and BMP, centimetres, compressed arrays; a z-up 7.5 variant facing away) to
  `tests/fixtures/fbx-figure*.fbx` (`ts_fixtures_are_current`); `tests/fbxConvert.test.ts` converts them and keeps
  `tests/fixtures/fbx-figure.glb` current (both with `TALKERBOX_WRITE_FIXTURES=1`), which `fbx::tests` and
  `rig::tests` finish and import; fuzz tests truncate the FBX at every byte and flip random bytes of the FBX and of
  the converted GLB.
  **Blender files (`blend`, `src-tauri/src/blend.rs`, `blend_export.py`)**: an import or drop with a `.blend` file asks first (Blender
  reads what the file links to; no imports nothing). `model_source` recognises a `.blend` by
  content (`BLENDER` at the start, or a zstd/gzip-compressed file named `.blend`) before anything else is read, and
  `import_model` returns `Imported::Blend`. `avatar_import_model` then finds Blender (`blend::find_on_system`: the
  `blenderPath` setting, which `set_blender_path` checks like the Ollama path (a `blender.exe` or its folder; empty =
  automatic, kept by `save_settings` like other backend-owned paths); `Blender Foundation\Blender <version>` under
  Program Files and Program Files (x86), newest version first; Steam's default library; PATH; Microsoft Store installs
  are not reachable) and `rig::store_blend` runs `blend::convert`: a `.blend` of at most 1 GB, one conversion at a
  time, Blender started directly (no shell) with the fixed arguments `--background --factory-startup
  --disable-autoexec --python-exit-code 2 --python <script> -- <input> <output> bake|plain`, no window, stdin closed, stdout and
  stderr read on threads and kept to 64 kB (plus the script's own `TB_` lines, at most 128 kB in all), assigned to the app's kill-on-close job object, and stopped with its
  process tree (`kill_tree`) after `blend::TIMEOUT` (600 s). The export script is compiled in (`include_str!`) and
  written with the output to a fresh `talkerbox-blend-*` folder in the temp dir that is removed afterwards; it opens
  the file without its UI and without scripts, lists external images that are neither packed nor on disk
  (`TB_MISSING_IMAGE`), prepares the scene in memory (next paragraph; the `.blend` is never saved) and calls the glTF
  exporter (GLB, modifiers applied, skins, shape keys without normals, +y up, chosen objects only, no cameras, lights or animations, images as PNG/JPEG, no Draco, custom properties as extras for
  the licence); options an older or newer exporter does not know are dropped and the call is retried. Errors come back
  as `TB_ERROR` lines and exit code 2. The output (at most 200 MB) gets `asset.extras.talkerboxBlend` (`version`,
  `missingTextures`, `untranslatedMaterials`, and `notices` from the `TB_NOTICE` lines, `conversionNotices` in the manifest) and goes through `model3d::parse` and `store_model` like any import; a model without a skin gets
  `blend::NOT_RIGGED` instead of the generic message. Commands `blender_status` and `set_blender_path` (main window
  only) feed the Blender card on the Avatar page. The setting `blenderBake` (default on, a switch in that card) chooses the last argument. Tests use a batch file standing in for `blender.exe` (argument
  vector, output, exit codes, no output, oversize output, a hang that is killed, one conversion at a time) and the
  FBX test figure as its output; `blend::tests::blender_real` (ignored) converts `TALKERBOX_BLEND_FILE` with the
  installed Blender (`TALKERBOX_BLEND_PLAIN` set: without baking). A Rust `.blend` reader could replace `blend::convert` later without Blender.
  *Materials* (`simplify_materials`): the exporter takes the first Principled BSDF it finds in a node group, which may
  be a wet or gloss layer (a mirror-like figure), and writes white metal when it finds none. So every material whose
  output is not directly a Principled BSDF gets a new one: the base colour is the colour image found along the colour
  path (mix factors, lighting, normal maps and images not mapped by UV are skipped) with the constant colours
  multiplied onto it as the colour factor, else a constant colour; metallic 0 and roughness 0.6 unless they are plain
  values; the Normal Map image; alpha only when the shader is transparent there. A Principled BSDF at the output is
  kept, only inputs the exporter cannot follow are replaced (`tidy`), and an emission that repeats the base colour is
  removed. A material without a usable colour is printed as `TB_UNTRANSLATED`, shown in its viewport colour and listed
  on the Characters card, in the Licence panel and in Edit model. As a safety net for every plain glTF model,
  `view3d.isBareMetal` turns the glTF default (white, metalness 1, roughness 1, no maps) into metalness 0 and
  roughness 0.7 at load.
  *Baking* (`bake`, before the simplification; `faithful` skips materials that glTF can say as they are): Cycles bakes a
  surface colour through an Emission node, so `Twin` builds beside each shader its colour times opacity and its opacity:
  mixes become colour mixes, node groups get extra sockets, gloss layers are left out, glass counts as 10 % opaque,
  emission is added, and Shader to RGB (Cycles has none) returns the shader's colour as in full light. The two are baked
  on the CPU with 4 samples, one object at a time, at the size of the material's largest image (512 to 2048 px),
  into the material's own UV map moved into the 0 to 1 square (`bake_uv`; more than 5 % of the corners outside: not
  baked). A material shared by several objects shares its image. After `BAKE_SECONDS` (150 s) the rest is simplified and counted in a `TB_NOTICE`, as when
  Blender was built without Cycles.
  *Skeleton* (`follow_aims`): the exporter ignores bone constraints, so a twist or bend bone that only aims at its
  sibling is parented to the bone it follows. *Hair* (`make_hair`): strands of particle systems (viewport amount, children included) and
  of hair curves (evaluated, so Geometry Nodes count) are thinned to `MAX_HAIR_TRIANGLES` in all, each system by its
  share, and drawn as ribbons that get wider as strands are dropped and narrow to the tip; the colour comes from the hair
  shader (also melanin) or the texture under the root; a ribbon has the bone weights of the skin at its root, else follows the bone of its emitter or the head.
  *Modifiers* (`apply_modifiers`): the exporter drops shape keys when it applies modifiers, so every modifier but the armature
  is applied here once per key, for the keys that mainly move the head, at most 6 million vertices times
  keys and 60 s in all; a key that changes the vertices or faces costs the object its keys and gives a `TB_NOTICE`.
  *Objects* (`choose_objects`): the meshes of the rig, including those hidden in Blender, which are marked
  `tb_hidden` in their extras and left out when the model would exceed 500,000 triangles; bone shapes, unrigged ground
  planes and other helpers are skipped, and particle emitters that Blender does not show count as hidden. The active
  shape key mix is baked in. *Images* (`fit_images`): the largest are halved until all fit 768 MB of graphics memory;
  above 32 million pixels in total they are written as JPEG (quality 88; with alpha as PNG).
  After an import, `AvatarCard` renders the preview image (`modelThumbnail`), which also returns the essential bones
  the model lacks; they are shown as a notice on the Characters card, like the Bones section of Edit model does.
  The `look3d` ranges and defaults, the targets and the spring bounds are kept equal in Rust and TypeScript by tests
  on both sides (`model3d::tests::look3d_limits_match_the_ui`, `tests/look3d.test.ts`, `tests/view3d.test.ts`).
- **Graphics settings of the 3D view** (`Settings.avatarGraphics`, `GraphicsMenu.svelte`; choices, presets and render
  resolution in `src/lib/graphics3d.ts`, checked again in `config.rs`): without edge smoothing, sharpening, bloom, light
  wrap or a colour look the scene is drawn straight to the canvas. With one of them `src/lib/post3d.ts` draws it into a multisampled
  half-float buffer and runs three.js passes over premultiplied colours; three's FXAA and SMAA shaders are changed at run
  time to respect alpha (a test fails when an update of three.js changes those lines). `src/lib/envLight.ts` renders the
  surroundings of PBR materials. *Anime look* (`src/lib/toon3d.ts`): `VrmPuppet.setLook` swaps the materials of the
  model's own meshes (not the generated face parts) for three-vrm's `MToonMaterial` plus an outline material, as three-vrm
  builds them for VRM files, and keeps the originals to put them back. Materials with transmission stay as they are, blended ones
  without depth get no outline, and textures on another UV set than the colour texture are left out. *Ground shadow*
  (`floorShadow` in `vrmPuppet.ts`): a `ShadowMaterial` plane that samples the key light's existing shadow map with a
  blur that grows with the distance from the feet; no further render pass. *Light wrap* (`WrapPass` in `post3d.ts`)
  blurs the alpha channel and mixes the background colour (`--win-bg`, green in the avatar window with the green
  screen, or the average colour of the background image) into pixels the figure covers by more than half; alpha is not changed.
  *Further shading* (each in its own file): `src/lib/screen3d.ts` (ambient occlusion and
  contact shadows) darkens the scene by the depth buffer of the normal rendering, at half size with a blur that keeps to the
  same depth; blended surfaces that write no depth are shaded like what lies behind them. `src/lib/pcss3d.ts` (contact-hardening shadows) switches the renderer to `BasicShadowMap`, whose shadow
  function it replaces in three's shader chunk; the default type is not touched. `src/lib/skinHair3d.ts` (skin glow, hair
  highlight) finds materials by name (`materialKind`) and adds light in their shaders through `onBeforeCompile`, and
  `restore` puts the materials back. Tests check that these changes still fit the shaders of three.js and three-vrm.
- **Recorded faces (3D characters)**: `src/lib/faceClips.ts` plays `faceClips.json` (made from the capture tool's saved
  animations with `node scripts/face-clips.ts <folder>`, neutral start and end cut off) plus the files the user added
  (`faceanim.rs`, `<data dir>/animations`). A file is one animation (`emotion` joy, sadness, anger, surprise, thinking
  or idle; `channels` with OpenXR face weight names; `frames`; `head` quaternions; `fps`; optional `gain`) or
  `{ "clips": [ ... ] }`. Jaw and lip shapes are dropped, so the lip sync is untouched. `src/lib/faceRigs.ts` maps the
  weights to the model's morph targets: its own ARKit/OpenXR shapes, else a mix of the artist's morphs for known kinds
  of models (by VRoid and two other morph naming schemes); other models keep their mood expressions and only get the head movement.
- **Recorded arm gestures (3D characters)**: the arms play clips read from rendered DWPose videos instead of the
  procedural swing (which 2D characters keep), speaking or not; mouth, blink and moods run on top. Idle clips follow
  each other in random order without an immediate repeat and crossfade (`src/lib/gesturePlayer.ts`); the thinking clips
  fade in with the thinking mood. `src/lib/armPose.ts` turns each frame into upper arm, forearm and hand rotations with
  the palm towards the body. The clips come from another body, so `src/lib/armClear.ts` measures each model once at load
  from its visible skin (the torso's outline with skirts and coats, arm thickness and bone lengths) and bends every
  frame's arms out of it, forwards and sideways, with the right forearm in front of a crossed left one. Parts switched
  on in the editor count from the next load. Hair that does not swing counts as body; swinging hair (spring joints below
  the head) gives way instead.
- **Hair on clothes** (`src/lib/hairColliders.ts`): at load the visible surface below the head (clothes and skin) is
  sampled bone by bone, and the hair's spring joints collide with those points, so hair lies on shirts, sleeves, arms
  and hands. It runs on the CPU with the spring bones (under 2 ms for the whole frame of the figures tried), so there is
  no GPU path. Only the joints collide: a strand can still cut a corner between two of them, or where an arm squeezes it
  against the body.
- **FPS figure**: "Show FPS" in the Graphics menu shows the frames drawn per second in a corner of the avatar window and
  the docked view (docked, the figure draws at 30 fps by design, in its window at up to 60).
- **Auto-Rig Pro skeletons** (`src/lib/deformRig.ts`): the Blender export drops the constraints that tie this rig
  together, which left its `*_ref` helper bones mapped and the skin unmoved. At load the deform bones are joined into one
  skeleton and mapped instead, for new imports and for characters already imported. Other rigs are not touched. With reduced motion and in the model editor the arms rest. Head, legs and fingers are not
  taken from the videos. Adding clips: see "Gesture clips from pose videos" below.
- **3D view** (`src/lib/vrmPuppet.ts`, pure helpers in `src/lib/view3d.ts` and `src/lib/pose3d.ts`): PuppetView loads `vrmPuppet.ts` with a
  dynamic `import()`, so three.js 0.187.0 and @pixiv/three-vrm 3.6.1 (pinned) are separate chunks (about 790 kB,
  200 kB gzip; loose clothes have one more, see Model editor; three.js core is shared with the FBX import chunk, about 90 kB more) fetched only when a 3D character is shown; `VrmPuppet` implements the same `Puppet` interface as the 2D
  renderer and is swapped in by the same code in the avatar window and the docked view. `avatar_model` returns the
  raw model file named by the manifest (`tauri::ipc::Response`, no JSON; only for a character with `engine: 3d`, size checked against
  `MAX_MODEL_BYTES` again before reading; about 70 ms for an 11 MB model). Peak memory while a model loads is about
  three to four times its size, briefly (the Rust buffer until the IPC response is sent, the JS `ArrayBuffer`, the
  copy of the BIN chunk `GLTFLoader` makes, and the embedded images as blobs); the file buffer is not kept after
  parsing, so afterwards only the decoded meshes and textures remain. `loadVrm` first creates the WebGL renderer
  (`alpha`, `antialias` unless the passes of `post3d.ts` run, which draw the scene into their own 4x multisampled buffer; when
  they are switched off later, the model is loaded again, see `VrmPuppet.fits`; `premultipliedAlpha`, `failIfMajorPerformanceCaveat`) and refuses a software renderer
  (`WEBGL_debug_renderer_info` names SwiftShader, WARP, llvmpipe or the Basic Render Driver), then fetches and parses
  the model with `GLTFLoader` + `VRMLoaderPlugin`; textures are decoded through `TextureLoader` (`<img>`), because
  the default `ImageBitmapLoader` uses `fetch(blob:)`, which the CSP's `connect-src` blocks. On any failure everything
  is disposed and a `View3dError` (`webgl`, `software`, `load`) becomes the notice over the demo figure. AVIF
  textures (`EXT_texture_avif`) go the same way; WebView2 decodes AVIF itself (checked in Chromium with an AVIF made
  with ffmpeg; not yet on WebView2 itself). A plain glTF model (no VRM data after loading) is wrapped by `glbVrm` into
  a three-vrm `VRM`, so everything below drives both alike: `resolveHumanoid` (`src/lib/humanoidMap.ts`, pure, tested)
  maps the skeleton's original node names (from the glTF JSON: `GLTFLoader` drops `:` and `.` from object names) to
  VRM humanoid bones (namespaces such as `mixamorig:`/`mixamorig1`/`Armature|` and the prefixes `J_Bip_`, `Bip01 `,
  `DEF-` are dropped; sides from `Left`/`Right` or `L`/`R` prefixes and suffixes with any separator; limbs `arm`/
  `upperarm`/`upper_arm`, `forearm`/`lowerarm`, `hand`, `shoulder`/`clavicle`, `upleg`/`thigh`/`upperleg`,
  `leg`/`calf`/`shin`/`lowerleg`, `foot`; numbered spine segments in order spine, chest, upper chest unless chest and
  upper chest are named; Rigify `DEF-spine` … `.006` by number; numbered limb bones such as twist segments and fingers
  are ignored), and `VRMHumanoid` builds the normalized rig from the model's own rest pose. Missing head, upper or
  lower arms are listed in the editor (`ESSENTIAL_BONES`); those parts do not move. Each morph target name becomes one
  `VRMExpression` bound to every mesh that has it (`groupMorphs`), so the mapping, `autoMap`, the mood splits and
  `missingExpressionPresets` work unchanged. There is no lookAt (thinking tilts the head; the editor lists Look up),
  no spring data (see Swinging parts below; while nothing swings, a note replaces the editor's collision slider) and
  no MToon (the outline checkbox is disabled with a hint while the anime look is off). The arms are lowered by `armRestDown` (`pose3d.ts`): the shoulder-to-elbow
  direction in the front view decides how far, so T-pose, A-pose and hanging arms all end at the VRM rest angle
  (`ARM_DOWN`, about 70 degrees below horizontal) and the arm gestures keep their limits relative to it. A model
  outside 0.5-3 m tall is scaled to 1.6 m (the bust framing works in metres). Its PBR materials get a generated
  `RoomEnvironment` (PMREM, `environmentIntensity` 0.5; no HDR file) on top of the three lights; the model faces +z
  (glTF convention), there is no orientation detection. Helper bones that the source tool drives by constraints (for
  example sleeve or twist bones) are not exported to glTF and stay in their rest pose. VRM 0.x models
  are turned with `VRMUtils.rotateVRM0` (not yet tried with a real 0.x model). The arms are lowered from the T-pose
  (upper arms about 70 degrees); the rest-pose bounds (skinned, `Box3.setFromObject(…, true)`) and the head height
  frame a 25 degree camera: full body when the view is at least 1.2 times taller than wide, else head and chest.
  The full body is framed by how the skinned vertices reach as the camera sees them (`view3d.addReach`: the largest
  `y + t z` and `t z - y`, t = tan 12.5 degrees / 1.04), so the camera height and distance fit every vertex with the
  same room above and below (about 2 %), also when the feet or a tail reach far towards or away from the camera or
  the model is not centred on its feet; the width uses the bounds (with their front depth). A model made more than
  5 cm away from the origin is moved there at load, by its hips (else the middle of its bounds; `view3d.centreOffset`).
  Vertices that are not finite are left out of the bounds. Head and chest is 0.65 m
  high for a 1.6 m figure and scales with the figure's height (0.5 to 2 times), centred 0.12 m (scaled) below the
  head bone but never lower than needed to show the top of the head. The contact shadow lies at the lowest point of
  the bounds.
  Three directional lights (key, fill, rim) and an ambient light are set from the character's `look3d` (below; the
  defaults are the earlier fixed light); the shadow under the feet is a radial-gradient canvas texture on a plane
  (fine on a transparent window). The model shadows itself from the key light: a 1024 px PCF shadow map whose
  orthographic camera fits the figure's bounds (grown by 15 %) from the key light's direction, so its resolution does
  not depend on the window (`view3d.shadowFrustum`, tested); docked, a larger map of the graphics settings is halved while
  two texels per pixel remain (`dockedShadowMap`), with the same softness on the figure; the generated mouth and lid meshes neither cast nor
  receive it. `shadowStrength` darkens both shadows (three's `shadow.intensity`); with `shadow` off or a strength of 0
  no shadow map is rendered. MToon materials (three-vrm) receive it too and darken towards the model's shade colour. VRM 0.x normalized bones face -z, so their x and z rotations are
  negated (`xz`). The Pose is mapped by `src/lib/pose3d.ts` (pure, tested; no extra smoothing or emotion gain, PoseGen
  already applies both): `mouth`/`wide` (which already include the viseme hiss and lip closure) split into
  `aa` (open x (1 - |wide|)), `ih`/`ee` (wide share, `ih` barely open, `ee` open) and `ou`/`oh` (round share), adding up
  to `mouth`; `joy`/`sadness`/`anger`/`surprise` drive `happy`/`sad`/`angry`/`surprised`, scaled together to a sum
  of at most 1, and give way by up to 70 % to the open mouth. Each target drives the model expression chosen for it in
  `look3d.map` (below), by default the same-named preset or a detected equivalent; when the choice changes, the old
  splits are undone (binds, `overrideMouth` and the hidden expression restored, morphs only the split drove reset)
  and the chosen mood expressions are split again (`splitMood`/`unsplit`). Each chosen mood expression's morph binds are split
  (`splitMorph`): mouth morphs (names with mth, mouth, lip, tongue, teeth, fang, jaw, VRoid `Fcl_HA_`) move to a
  hidden expression `<expression>__mouth` (e.g. `happy__mouth`, or `Joy__mouth` for a remapped VRM 0.x name); a whole-face VRoid morph `Fcl_ALL_<X>` is replaced by its parts `Fcl_BRW_<X>` +
  `Fcl_EYE_<X>` (mood) and `Fcl_MTH_<X>` (mouth part), which VRoid sums into it (sample model: equal within 0.01 mm,
  Surprised within 1.6 mm in the middle of the mouth). The mouth part drops by 95 % while the figure speaks: a speech envelope
  (`speechEnvelope`) is 1 as soon as `mouth` is above 0.05, holds 0.2 s over the closures between syllables and then
  returns to 0 in 0.2 s, so the lips close between syllables and the mood's smile or open mouth comes back after
  speech. Moods without recognisable mouth morphs keep the whole-mood ducking. Two targets on one expression add up
  (at most 1); expressions that stop being driven are set to 0. `blink` is reduced by how much a mood already narrows the eyes (happy fully, sad/angry 40 %);
  `thinking` rolls the head up to 10 degrees, turns it 6 and lifts it 4, and raises the `vrm.lookAt` target (the
  camera) by 15 degrees, which turns the eyes with bones or the model's `lookUp` expression (without `lookAt`, the
  expression chosen for `lookUp` directly). `armL`/`armR` (degrees) raise the upper arms outward up to 50 degrees; inward past 4
  degrees they swing forward instead (up to 25), so they do not cut into the torso; `elbowL`/`elbowR` bend the lower
  arms forward (2D angle x 2, at most 70). `sway` turns the spine, `lift` moves the body (share of the figure's
  height). The feet stay planted (`src/lib/legIk.ts`, tested): `legL`/`legR` and half of `sway` move the hips sideways
  (`Pose3d.lean`), the knees roll them (`hipRoll`, taken back by the spine), `lift` and the window-drag shift move them
  up and down, and a two-bone IK per leg on the normalized bones puts each foot back at its rest position and rotation,
  the knee bending forward (or in its own plane if it is bent at rest). It is worked out from the rest pose every
  frame, so nothing drifts. The hips go at most 20 % of the leg length and only as high as both legs reach at 99.7 % of
  their length, eased over the last 1 %, so a straight knee never snaps; figures with straight legs stand about
  0.5 % of the leg length lower than their rest pose. `vrmPuppet.legRig` decides at load whether the feet can be planted: complete leg
  bones in one hierarchy (hips above legs and head), a standing figure (`canStand`), and skin that hangs on the
  leg bones (at least 30 % of the weight around each knee and ankle); twist bones between or below the leg bones (Daz, Character Creator,
  Unreal) move along. MMD models with the leg skin on "D" bones (`左足D` …) have these joined to the leg bones
  (`followLegs`: any joint outside the leg standing exactly at a leg bone), as the inherited rotation of PMX is not
  imported. Otherwise the figure moves as a whole, as before. Expression presets a model lacks are skipped;
  the model editor flags them (`missingExpressionPresets`). Breathing comes from the time. `nudge` (window drag, see
  `moveImpulse.ts`) shifts the hips (without planted feet: the model root) by 1.5 cm per unit of push, up to 10 cm, easing back with a 0.12 s time
  constant and snapping to exactly 0 below 0.01 mm (`BodyShift` in `view3d.ts`), so spring bones lag. Chains with a
  `center` node keep their Verlet tails relative to it and would move along without swinging; `holdCenterChains` moves
  their tails (the private `_currentTail`/`_prevTail` of three-vrm 3.6.1) back by each frame's shift, so they swing
  exactly like world-space chains. What the planted feet stop of a push is applied to the tails of every chain, so the
  springs react to a window drag as if the body had followed it. Spring bones run in steps of at most 1/60 s (`springSteps`, at most 4 a frame;
  three-vrm's inertia is per step, so docked at 30 fps they would swing longer). Settings `avatar3dStiffness` and
  `avatar3dDamping` (stiffness 0-200 %, damping 10-200 % so the swinging always comes to rest; default 100; clamped in
  `config.rs`, older files with a lower damping are raised on load) scale every joint's `stiffness` and `dragForce` from
  the values captured at load (`scaleSpring`: never compounding, drag kept within 0..1), live through
  `avatar://options` and `Puppet.springs`; a character's own `look3d.springs` replaces both. The import counts `stats.springChains` (VRM 1.0 `springs`, VRM 0.x bone
  group roots; absent for characters imported earlier); a VRM with 0 and
  without swing zones has the sliders disabled and the note "This model has no spring bones" on the Avatar page. Whether hair passes through clothes
  depends on the model's colliders: the sample's front strand rests on its chest collider but the shirt mesh sticks out
  beyond it, so a little shirt shows through while the head is tilted. Frames are capped at 60 fps by a frame budget
  (`FrameBudget`, also for 2D characters; docked, PuppetView's 33/66 ms throttle applies first), the pixel ratio at 2 (docked 1.5);
  nothing is drawn while the view is paused (same rule as the 2D figure). A resize renders at once (no flicker).
  `destroy` disposes geometries, materials, textures and skeletons (`VRMUtils.deepDispose`), the renderer and forces
  a context loss; a superseded load is disposed the same way. When the GPU driver resets, three.js restores the
  context and uploads everything again; the generated room light of plain glTF models is rendered again. Measured on a desktop GPU with a 10.8 MB VRM 1.0 sample
  (70k triangles, 57 spring joints): load and parse 140-290 ms, about 0.3 ms main-thread time per frame, of which the
  spring bones take about 0.16 ms per step.
- **Model editor** ("Edit model" on a 3D character, `src/lib/Model3dEditor.svelte`, pure helpers in
  `src/lib/look3d.ts`; the 2D mask, parts and fill editors are not offered for 3D characters): a live preview of the
  real 3D view (`VrmPuppet`, loaded lazily like in the avatar window) fed by its own `EnvelopeQueue` + `PoseGen`
  (Talk repeats the silent test sentence of "Test speech"; a Blink slider and one slider per mood, 0..100 % like the
  parts editor's preview, set the Pose directly; the global stiffness/damping apply unless the character has its own), and the settings stored as `look3d` in `rig.json`
  (3D characters only; absent = defaults, so older characters are unchanged; 2D rigs drop it on save):
  `map` (target `aa`/`ih`/`ee`/`oh`/`ou`/`blink`/`happy`/`sad`/`angry`/`surprised`/`lookUp` -> expression name, `""` =
  none, missing = auto; `lookUp` is only listed for models without `lookAt`), `bones` (plain glTF, MMD and FBX models:
  `BONE_TARGETS` `hips`/`spine`/`chest`/`neck`/`head`/`left|rightUpperArm`/`LowerArm`/`Hand` -> joint key, the node name
  when it is unique and not empty, else `#<n>` for the n-th joint (`humanoidShape.jointKeys`); missing = auto, an unknown
  joint is ignored, a joint chosen for one bone is taken from the bone that had it; at most `MAX_EXPRESSION_CHARS`
  characters, no control characters, checked like `map` in Rust and TypeScript; changing it reloads the preview,
  because the humanoid is built at load), `hidden` (meshes switched off under Parts / outfit, by the same kind of key;
  absent = the model's own default, its `tb_hidden` marks; written as a full list with the first change; at most
  `MAX_HIDDEN_PARTS` 1000 names of `MAX_PART_CHARS` 128 characters; hidden meshes are on no render layer, so they cost
  no draw call, shadow or texture upload, and do not count for framing, smoothing and the generated face; the generated mouth and lids are hidden with the skin around the lips), `cloth` (`parts` by the same kind of key, `hold` and `free`; absent = none; see Loose clothes below), `face` (see Face parts below), `light` (`neutral`, `warm`, `cool`,
  `dim`), `lightAzimuth` (-180..180 degrees, default 27), `lightElevation` (-30..85, default 34), `lightIntensity` and
  `ambient` (0..200 %, default 100), `outline` and `shadow` (default on; the shadow under the feet and the self-shadow), `shadowStrength` (0..100 %, default 100; both shadows),
  `framing` (`auto`, `bust`, `full`; auto = the earlier rule), `zoom` (50..200 %, default 100), `pan` (-50..50 % of
  the view height, default 0, + up) and `panX` (the same sideways, + right; also in percent of the height; outside the
  editor only the head and chest framing uses zoom, pan and panX, the whole figure always fills the view as far as it fits),
  `springs` (`stiffness` 0..200 % and `damping` 10..200 %, the limits of the global sliders; absent = follow them;
  "Use the global stiffness and damping" in Edit model), `zones` (at most `MAX_ZONES` 16 of `kind` `hair`/`ear`/`tail`/`bust`,
  `root` and `tip` in the model's own space at rest, clamped like the face landmarks, and `size` 0.5..20 percent of the
  figure's height) and `autoChains` (default on), both under Swinging parts below, `colliderRadius` (100..125 %, default 100) and `smooth` (0..90 degrees, default 60;
  plain glTF, FBX and MMD models only: `smoothNormals.creasedNormals` gives every vertex the area-weighted normal of
  all triangles at its position, so UV seams and the per-polygon vertices of FBX files no longer shade each triangle
  on its own, except across edges sharper than the angle, which stay hard; 0 = the model's own normals, which are
  kept on the geometry and restored; the normals are rewritten in place, so the slider in Edit model applies live once it rests for 0.25 s; at most about `MAX_GROUP_TRIANGLES` 256 triangles per position are averaged, so a huge fan does not block the window;
  above 1 million triangles a model keeps its own; VRM models always keep their authored normals). Auto detection (`autoMap`) tries the
  VRM 1.0 preset, then VRM 0.x names (A, I, U, E, O, Blink, Joy, Sorrow, Angry), Oculus visemes (`viseme_aa`,
  `viseme_I`, `viseme_E`, `viseme_O`, `viseme_U`) and single ARKit-style names with a clear 1:1 meaning (`jawOpen`,
  `mouthOpen`, `mouthFunnel` for oh, `mouthPucker` for ou, `eyeBlink`, `eyesClosed`, `mouthSmile`), the names of Daz (`facs_ctrl_vAA`, `facs_ctrl_EyeBlink`),
  Character Creator (`V_Open`, `Eye_Blink`), MetaHuman (`CTRL_expressions_jawOpen`) and `Fac_Mth_*`/`E_Close` sets, and VRoid morph
  targets (`Fcl_MTH_A` … `Fcl_MTH_O`, `Fcl_EYE_Close`, `Fcl_ALL_Joy`/`Sorrow`/`Angry`/`Surprised`), ignoring case and,
  last, a prefix before the last dot or colon (`Face.Fcl_MTH_A`) and a trailing number (`_01`); there are no mixes (left/right ARKit blinks stay
  unmapped). A stored name the model lacks falls back to detection. Targets that resolve to nothing get a warning
  icon and a summary line (`missingExpressionPresets`). The collider slider scales sphere and capsule collider radii
  from the values captured at load (never compounding); it is capped at 125 % because larger values lift the hair off
  the head (sample model: 125 % barely visible, 150 % the side strands stand off the head, 200 % hair detached,
  300 % hairstyle destroyed). Rust
  (`Look3d` in `model3d.rs`) clamps every value on load, save and package import (numbers into range, unknown presets
  and framings to the default, only known targets with names of at most 128 characters without control characters);
  `look3d.ts` (`normLook3d`) does the same in the UI. The settings travel with `rig.json` in `.tbavatar` packages (old
  packages without them import unchanged). Every change shows at once in the preview; Save writes `rig.json` and
  the avatar window and the docked view read the character again (`avatar.rev`): new bones, face landmarks or swinging
  parts (`look3d.buildKey`) reload the model, anything else is applied to the shown one (`setLook`). A change made while a save
  is running is kept and stays unsaved (`look3d.afterSave`). Reset camera, Reset to defaults (saved
  with Save), Cancel/Esc (asks before discarding), Ctrl+S; the mouse wheel over the preview zooms and dragging it moves the view
  (left button, except on a marker or while a click places one; the right button always). "Turn view" turns the camera
  around the figure in the preview only.
  **Swinging parts** (`src/lib/swing3d.ts`, pure and tested; bones and springs in `vrmPuppet.ts`): at load, before
  three-vrm's springs are read, two kinds of chains become spring joints in the model's `VRMSpringBoneManager`, so the
  sliders, the window drag, the planted feet and the collision size work as for a VRM. A VRM keeps exactly its own data and
  only gets the user's zones. (1) *Named bones* of plain glTF, FBX, Blender and MMD models (`chainKind`, `findChains`):
  chains below a bone named as hair, tail, ear, bust, skirt or cloth, in English or Japanese, that carry skin. Humanoid
  bones and all above them, and IK, twist, control and parent bones are never touched; a named bone with several named
  children (the hair as a whole) stays still. (2) *Zones* the user places (`zoneShape`, `addZones`). The mesh becomes a
  graph (`surfaceGraph`: vertices in cells of 0.4 % of the height, joined along triangle edges and across gaps of that
  size, because auto-rigged models are a patchwork of shells). The shortest way over it from root to tip, moved into the
  middle of an ear or tail, is the zone's line, so a curled tail gets a curled chain of 3 to 6 joints. A vertex follows
  by its distance from that line and, except for the bust, by how far it is from the way over the surface: skin that is
  near but not connected nearby (the neck behind a strand, the leg beside a tail) stays. The weight depends on the place
  only, so seams stay closed. New bones hang on the head, hips or chest and stand as their parent, so the rest pose is
  unchanged. `springOf` turns the values per kind (`SWING`: pull, brake and largest angle) into three-vrm's stiffness and
  drag; every joint adds to the swing of the one before, so past three joints each is made stiffer, or a long chain would
  never come to rest. Capsules for the head, trunk and thighs, never larger than the clearance at rest, keep hair, tails
  and skirts outside (none for ears and bust). `VrmPuppet.tint` colours the active zone's skin.
  *Bust zones* are soft bodies instead of spring joints (`src/lib/softZones.ts`; the springs in `src/lib/soft.ts` are
  ported from Booboink, MIT): each zone gets a bone for the mass, 7 cm behind the zone's end, and one for the tip in it,
  which the springs shift, turn and scale. One zone is one side: `pairSides` joins it with the zone on the other side of
  the chest bone nearest to its mirror image, and the two touch and squash each other; a zone without a counterpart swings
  on its own. The springs feel the acceleration of the place between the masses (sway, lean, bob, breathing) and the
  window drag including what the planted feet stop of it; arm gestures do not move the chest and have no effect. All
  lengths go by the figure's height, with zones below 5 % by their size too. The springs run in steps of 1/240 s; a frame
  of 0.1 s or longer, a jump of over 20 % of the height in one frame, and a held preview give no push. The stiffness (at
  least 10 %) and damping sliders and `look3d.springs` scale them as well. Bones a model brings for its bust keep swinging as spring
  joints, except for named bones on a side with a zone, which takes over there (`withoutZoned`). Layers move together:
  the finer one of skin, shirt and tie takes the zone's weights as they are interpolated on the triangle of the coarsest
  layer across from it (up to 2.5 cm away, `layerOf`), because the curved weights followed vertex by vertex would cut
  through its flat triangles; and the limit of four bones per vertex drops the model's bones, never the zone's
  (`mixWeights`, `keep`). Only meshes switched on at load count as layers. Parts on swinging bones of their own (a tie)
  can still cut into the clothes.
  **Skin under clothes** (`src/lib/skinUnder.ts`): clothes that cut into the body in the model file itself show skin at
  rest. When the shown parts change, skin with cloth between 7 mm inside and 3 mm outside of it (along the mean normal
  of the skin around, rest pose) is moved to 3 mm under that cloth. Skin goes by the materials' names, else it is the
  part that follows the most humanoid bones. Skin with no cloth over it, the head and what lies under nails and hair
  keep their place.
  **Loose clothes** (`look3d.cloth`; `src/lib/cloth3d.ts`, about 45 kB, a chunk of its own that is loaded, and a WebGPU
  device that is requested, only for a character with cloth switched on): the chosen parts hang and swing on the body.
  `clothFit.ts` closes seams, drops linings and outlines, takes what is not wholly held (`hold`, `free`: percent of the
  part's height from its top) and reduces it to at most 1500 vertices. The skin is the shown part that follows the most
  humanoid bones; `clothBody.ts` turns it into ellipsoids on them, and on the masses of bust zones. `clothGpu.ts` solves
  the cloth in compute shaders in steps of 1/300 s (`cloth.ts`: the potential and time step are reimplemented from NeDO,
  Apache-2.0, without its learned optimiser) and pushes its triangles out of the ellipsoids. Only the positions are read
  back, once per update. The garment stays the same skinned mesh: what hangs follows the solver's vertices as bones, so
  materials, outlines and shadows work as before. Skin and clothes under it are drawn 2 mm deeper.
  The solver can only use motion that has happened, so the whole figure (not the lip-sync) is drawn about 37 ms late, or
  73 ms at the lower rate; body and cloth are always of the same moment (`clothPace.ts`). `clothQuality.ts` picks 60 or
  30 updates/s and 30 to 10 iterations from the measured time. A late solver never slows the figure: it goes on and takes
  the cloth along as it is. The parts are skinned as without cloth when there is no WebGPU, the device is lost, nothing
  can hang, the cloth comes apart three times, or the solver stays behind for some seconds. That holds until the
  character is loaded again or its cloth, parts or smooth shading change; the editor and the console say why. With
  reduced motion nothing is simulated.
  Starting takes about 0.7 s of main thread once per load. Not covered: cloth against cloth, hands and head, the floor,
  morph targets of the garment. The prototype with the CPU reference and the stress tests is on the branch `feature/soft-textile`.
  "Cloth-Simulation" in the Graphics menu (`avatar_cloth`, on by default) turns it off for every character (`VrmPuppet.clothes`);
  the editor marks parts whose name sounds loose (`looksLoose`).
  **Face parts** (shown when none of the mouth shapes, blink and moods resolves to an expression of the model's own,
  or landmarks are stored): the user places `FACE_ROLES` landmarks on the model in the preview (Place arms a click,
  a raycast on the skinned meshes with the face at rest; the preview's face rests meanwhile, and the whole figure holds still while a marker is dragged or the pointer is over the preview with Place armed; markers are dots on top of the model in the editor only and can be dragged or
  hidden; after a needed one the next missing needed one is armed): `eyeL`, `eyeR`, `lipU` and `lipL` (the middle
  of the outer edge of the upper and the lower lip) are needed, `browL`/`browR` (else assumed above the eyes, as in
  2D), `mouthL`/`mouthR` (else 0.75 eye distances wide) and `mouth` (where the lips meet, else 0.45 of the way from
  the upper to the lower lip) are optional; faces stored with `mouth` but without lips still load and work (no real
  opening: the editor asks for the lips); left/right are the figure's. Each is stored
  head-bone-local at rest in the model's units (`look3d.face`, three finite numbers, clamped to +-`MAX_FACE_COORD`
  10000 in Rust and TypeScript, unknown roles dropped). At load (`loadVrm`, 3D chunk only) `src/lib/face3d.ts` builds
  a frame (x from the right eye to the left, y up from the mouth orthogonalised, z out of the face; eyes given for the
  wrong sides are swapped by the model's facing), projects every vertex onto that front plane (eyes 100 px apart,
  eye width `EYE_WIDTH` 0.45 of the eye distance) and moves it by what the 2D warps would do there: `exprWarp.ts`
  (`exprGeometry`/`exprDisplace`, the per-mood brow, tilt, pull, lid and cheek coefficients, plus the mood's
  `moodSmile`) and `mouthWarp.ts` (`mouthGeometry` with lip outlines through the corners, the lip edges and the point
  where they meet, `mouthMotion`/`displace` at face warp 0.5; aa = open 1, ih = 0.5 wide, ee = 1 wide, oh = 1 round,
  ou = 0.5 round). The blink closes the eye completely: skin up to 0.45 and down to 0.35 of the eye-to-brow distance
  (the placed brow, else 0.75 eye widths) comes straight down or up (never sideways, so the painted eye is not
  smeared) onto a lid line that sags 0.06 eye widths below the eye centre, fading out by 0.85 (the brow stays). As a
  painted eye has no lid of its own, a thin dark arc (`face3d.lidLines`, 0.1 eye widths thick in the middle, a child
  of the head bone in front of the surface) grows on that line with the blink and draws the closed lid.
  Lips part instead of stretching: `vrmPuppet.splitLips` cuts the mesh along the lip line from corner to corner.
  Every triangle near the mouth (within 1.3 half mouth widths along it and 1.3 lip thicknesses across, `face3d.lipPos`)
  belongs to the upper or the lower lip by the side of the line its centre lies on; every vertex between the corners
  that both kinds share gets a copy for the lower lip's triangles (every attribute and morph attribute copied, the
  index widened to 32 bit when needed). The cut follows the mesh edges nearest to the line (a staircase on a coarse
  mesh, wherever the line runs between vertex rows), so it is closed along the whole mouth; each vertex moves with the
  lip whose triangles use it, the lower one with the jaw, and the motion tapers to nothing at the corners, where the
  lips stay joined. Behind the opening a pocket (`face3d.mouthInterior`, 25 x 7 vertices, a child of the head bone,
  unlit vertex colours from a dark lip red at its edges to near black in the middle) starts a little behind the
  surface at the lip line (found from the face's vertices, else from the landmarks), reaches one lip thickness above
  and below it behind the lips, narrows to a point a little past each corner (tucked further back there, behind the skin) and lies up to 0.6
  half mouth widths deeper in the middle; its upper rows move with the upper lip and its lower rows with the lower lip, so through the opening it
  reads as a rounded dark cavity and while the mouth is closed (or seen from the side) the lips hide it. Teeth inside
  the head move with the same field (upper teeth with the upper lip, lower teeth with the jaw) and show in front of
  the pocket's deep middle; before the split
  they could show through the stretched skin of the lip line. A depth gate (0.3-0.7 eye distances behind the surface), a sphere behind each
  eye (the eyeball) and a radius (fade from 1.5 to `REACH` 2 eye distances from the face centre) keep ears, the back
  of the head and hair still; no vertex moves more than `MAX_SHIFT` 0.35 eye distances. `vrmPuppet.addFaceMorphs`
  appends the morph targets `tb_aa` … `tb_surprised` (after a mesh's own; zero entries for normal/colour morphs;
  geometries with absolute morphs are skipped; at most `MAX_FACE_VERTICES` 100,000 face vertices) and registers one
  expression each; morphs apply before skinning, so each head-space delta is taken back through the vertex's own
  linear blend skinning, whose linear part three probes give exactly in the load pose (the face then turns with the
  head bone it follows). `autoMap` tries the `tb_*` names last, so the mapping, warnings and Pose path work
  unchanged. A complete set of landmarks reloads the preview when it changes (on releasing a drag). Thinking stays
  head tilt and look up. Limits: quality depends on the mesh density around the face (a face with few vertices barely
  moves); a mesh without a vertex row on the lip line cannot be split and still stretches there; separate eyeballs
  larger than half an eye width may be squeezed by the blink.
- **Mask editor** ("Edit mask" on a character, `src/lib/MaskEditor.svelte`, geometry in `src/lib/maskGeometry.ts`):
  outline the figure so the avatar window shows a cut-out (it renders the image clipped to the outline, which makes
  green-screen and transparent mode useful). Tools: **Polygon** (click to add points; click the first point,
  double-click or press Enter to close; drag a point to move it, click an edge to insert one, right-click or Delete
  removes one, Backspace removes the last point while drawing; arrow keys nudge the selected point), **Brush** (paint,
  or remove with Erase; `[` and `]` change the size) and **Magic wand** (adds a region of similar colour within the
  tolerance; with Erase it removes it). Brush and wand work on a working copy with a long side of 512 px; the result
  is traced back into an outline (largest area only, holes ignored) and simplified. **Smooth** (Chaikin corner cutting
  plus Douglas-Peucker) and **Snap to contour** (moves the outline along its normals onto the strongest Sobel edge
  within up to 16 working pixels, with the movement smoothed along the outline) are non-destructive: the drawn
  outline is kept in `mask.points`, the slider values in `mask.smooth`/`mask.snap` (0..1) and the result in
  `mask.smoothed` (at most 4096 points), which is what the avatar window uses. Apply makes the result the drawn
  outline. Zoom with the wheel, pinch, `+`/`-` or the buttons, `0` fits the image; pan with Space+drag, the middle
  mouse button, two fingers or the arrow keys. The Preview menu shows the cut-out on a checkerboard, green or dark
  background. Ctrl+Z / Ctrl+Y undo and redo, Ctrl+S saves, Esc closes (asking before discarding unsaved changes),
  Revert reloads the saved mask. An open avatar window reloads the character after saving.
  - **Smart select** (`src/lib/smartSelect.ts`, `src/lib/smartSession.svelte.ts`, `src-tauri/src/sam.rs`): click the figure and MobileSAM proposes its
    outline as a green overlay. Left click adds a point on the figure, right-click or Alt+click a background point,
    a drag draws a box around the figure (the last box counts); each change updates the proposal (decoder only).
    "Add" or Enter merges the proposal into the mask, with Erase on "Remove" cuts it out; the result goes through
    the same tracing (largest area), simplification, Smooth/Snap sliders and undo as brush and wand. Backspace,
    Ctrl+Z or Undo remove the last point while points are set, Esc or "Clear points" removes them all. The image is
    encoded once when the tool is first picked (long side 1024 px; the backend keeps the embedding for that
    character), so each click only runs the small decoder, whose mask comes back at the 512 px working size.
    Measured on a Ryzen 7 7700X (8 cores): model load about 0.3 s, encoder about 0.25 s (0.53 s with 2 threads),
    decoder about 20 ms per click (33 ms with 2 threads); a typical laptop CPU should stay well under 1 s for the
    encoder and under 100 ms per click. The first use offers a one-time download of about 60 MB into `sam\` (see
    "Smart select runtime"); the model memory is freed whenever the editor closes, so the next character (or the same
    one again) loads it afresh. The trash button in the Smart select bar, or "Remove model…" in the "Smart select
    model" card on the Avatar page (which shows the size on disk), deletes the downloaded files after a confirmation;
    smart select then offers the download again.
- **Part editor** ("Edit parts" on a character, `src/lib/PartEditor.svelte`; rendering in `src/lib/rigRender.ts`):
  marks the parts that move. Choose a role and press Add, then outline the part with the same polygon interactions
  and viewing controls as the mask editor. Or press **Pick** to let Smart select outline it: click the part on the
  image (right-click or Alt+click marks what does not belong to it, a drag draws a box), watch the proposal in the
  role's colour, and press Create or Enter (Esc cancels, Backspace or Ctrl+Z removes the last point). The proposal is
  traced and simplified like the mask tools (largest area, at most 1024 points), becomes a closed part with the
  role's default pivot and parent (a hand hangs on the arm of its side), and can be undone like any edit; after a
  mouth, the editor offers "Auto-split lips". It uses the same model, download, removal and per-editor release as the
  mask editor (shared code: `src/lib/smartSession.svelte.ts`, `src/lib/SmartSelectBar.svelte`). Checked with the real
  model on a synthetic figure (one click each): eye, mouth and arm outlines overlap the drawn shapes by 0.89, 0.91 and
  0.92 IoU at the 512 px working size, with the pivots at the eye centre and the arm's top end. **Face** opens "Detect
  eyes and mouth" (`src/lib/FacePanel.svelte`, see "Face detection runtime"): the backend returns 478 MediaPipe
  landmarks and `src/lib/faceParts.ts` (pure, tested) turns them into the eye contours (16 points each), the outer lip
  contour as the mouth, both lips (outer arc plus the midline between the inner lip contours, so an open mouth in the
  picture is split between them and together they cover the mouth) and the corners (landmarks 61 and 291). The parts
  are added in one undo step with the default pivots and sampled eyelid colours; roles that already have a part keep
  it (the note says which), and the note offers Undo while the detection is still the last step. Made for photos and
  realistic paintings; see the runtime section for how it does on drawings. Roles: left/right eye, mouth, left/right arm, hand and leg (the
  character's own sides), head, body, each at most once, and any number of custom parts. Arm or leg parts make the
  character a full body figure, otherwise it is a portrait (shown as a badge). When an outline is closed it gets a
  pivot, the point it turns about, shown as a crosshair you can drag: arms, hands and legs start at the middle of their
  top end (shoulder, wrist, hip), the others at their centre. "Attached to" makes a part move with another one (a new
  hand is attached to the arm of its side); loops are not offered and are refused on save. The list sets the drawing
  order (later parts are drawn in front), and each part can be renamed, deleted or hidden on the canvas. Eyes blink
  over an eyelid colour, sampled from the image around the eye (pickable): the eye squashes toward the line 2/3 down
  its outline, so the upper lid travels 2/3 of the way and the lower lid 1/3 (the pivot plays no part). The
  mouth opens by filling an optional "Open shape" (the dark inside, drawn within the mouth) in a pickable colour,
  scaled vertically with the opening (and a little wider or narrower with the mouth shape); without it a shrunk copy
  of the mouth outline is used. **Lips** (optional, on the mouth): "Upper lip" and "Lower lip" outline each lip like
  any polygon, or "Auto-split" suggests both from the mouth outline (split along the line between its leftmost and
  rightmost point, which become the mouth corners). With both lips the mouth opens by moving them apart: the upper lip
  a little up, the lower lip further down, most in the middle and not at the corners; a wide shape pulls the corners
  out and opens less high, a round one pulls them in and pushes the lips apart. The opening between them is filled
  with the inside colour, and the face around the mouth is warped so cheeks and chin follow (`src/lib/mouthWarp.ts`,
  pure and tested): a mesh in the mouth's own frame (rows follow the line where the lips meet, so only triangles
  inside the opening are torn) whose displacement falls off smoothly to zero at a radius of about 1.5 mouth widths at
  the default "Face warp" of 60 % (0 % moves only the lips, 100 % about 2.4 widths). Each triangle is drawn with a
  canvas clip and affine transform from textures cut once per character (no WebGL); triangles overlap by under one
  device pixel and the base image is cut out slightly smaller than the never-moving mesh outline, so no seams show.
  Lips outlined the wrong way round are swapped; the editor warns when a lip reaches outside the mask or the lips are
  too small to move (the mouth then opens with the open shape). Each triangle only blits the texture pixels under it.
  The preview has a Viseme menu and the Face warp slider, and Play demo cycles the mouth shapes. **Facial expression**
  (`src/lib/exprWarp.ts`, pure and tested): the mood weights of the pose (`joy`, `sadness`, `anger`, `surprise`,
  `thinking`, from `emotion.ts` and eased by `poseGen.ts`) bend the upper face with a second never-moving mesh over
  the brows and eyes (19 x 9 vertices): handles on each brow (lift, tilt of the inner end, a pull towards the nose),
  above each eye (upper lid) and below it (cheek) with smooth falloff, amounts in fractions of the eye width, zero
  inside the eyes (they blink on their own) and towards the border; mixed moods are scaled to sum at most 1. Brows
  come from the "Left brow"/"Right brow" parts (roles `browL`/`browR`, never drawn as moving parts; Face detection
  adds them); without them a brow is assumed above each eye. The mouth corners follow through a `smile` term of the
  lip warp (0.8 joy - 0.7 sadness - 0.3 anger, also with the mouth closed; it fades below the lower lip). The base is
  cut out of both regions with one even-odd clip each; where the lip warp's region reaches up, the upper mesh adds its
  displacement and is drawn over it, so the two agree. Its texture is cut once from the base as drawn (with the fill);
  without a mood it costs nothing. The user's Expression setting (`avatarExpression`, 0-100, 0 = off) and per-emotion
  intensity (`avatarMoods`) travel with the avatar options (`AvatarOptions.expression`/`moods`) to `PuppetView`, which
  hands them to `PoseGen.setExpression`; it scales the eased moods on output (sentence strength x global x
  per-emotion), so a change shows at once and 0 gives exactly 0 (the zero-cost path above). The Rust side caps both at
  100 on load and save. The preview has a slider per mood, and Play demo cycles them. **Mood detection**
  (`avatarEmotion`: `lexicon` (default), `gemma` or `encoder`; one at a time, an unknown stored value falls back to
  `lexicon`): `Speaker.enqueue` calls `moodOf` (`emotion.ts`) per sentence, which computes the word-list mood at once
  and, for the other two, starts `emotion_classify` (`src-tauri/src/emotion.rs`) in parallel with the synthesis. When
  the synthesised sentence is scheduled, the detector's answer is used if it has arrived, otherwise the word-list mood
  (also after any error: Ollama or speech not running, model missing, garbled answer), so speech never waits for it.
  While no avatar is shown only the word list runs.
  `gemma` sends one `/api/chat` request per sentence to Ollama (`gemma4:e4b`, `stream: false`, `think: false`,
  temperature 0, `num_predict` 8, `num_ctx` 2048, `keep_alive` 5m, 30 s timeout for a cold load) with a fixed
  system prompt and few-shot example; the answer `1:<code><digit>` (codes n, j, s, a, u, t) is parsed leniently
  (`parse_gemma`), the digit 0-9 becomes the strength (0.2-0.9, 0.5 without a digit). `encoder` posts the sentence
  to the sidecar's `POST /emotion`; of the seven class probabilities the best one wins (disgust counts as anger, fear
  as surprise, below 0.35 neutral, strength = probability capped at 0.9), and a neutral answer gives way to a
  "thinking" cue of the word list (the encoder has no such class). Measured on 12 German test sentences (two per
  mood) on the development machine: Gemma 12 of 12 at 75-95 ms per sentence (warm, on the GPU), the encoder 9 of 12
  (both thinking sentences neutral, which the word list's cue turns into thinking) at 17-25 ms on the CPU, plus about
  1.7 s for loading the model on the first sentence. On the 80-sentence benchmark the word list alone scored 46 %.
  The Avatar card shows a radio per detector; Gemma and the encoder can only be chosen when installed (Gemma: listed
  by `ollama /api/tags`; `emotion_status`), with a Download button (Gemma through the usual `pull_model`, the encoder
  through `emotion_download_encoder`), Cancel, and for the encoder a trash button (`emotion_remove_encoder`).
  Real-model checks: `cargo test gemma_real -- --ignored --nocapture` (Ollama running with `gemma4:e4b`) and
  `cargo test encoder_real -- --ignored --nocapture` with `TALKERBOX_SIDECAR_PORT` set to a sidecar started with
  `--emotion-dir`. The preview (Preview
  menu) draws the character with the shared renderer: the base image within the mask, then each part cut from the
  image (part outline within the mask) and turned about its pivot, hands following their arm; sliders set mouth,
  blink and each arm or leg angle (-60 to 60 degrees), Play demo animates them. **Under moved parts** (per character,
  `rig.fill.mode`, `src/lib/fillUnder.ts`): arms, legs and everything attached to them (hands) move, so their
  polygons (union, grown by `featherPx` (0.25 % of the long side, at least 3 px; one more when filled, none for transparent) so a polygon traced slightly inside the silhouette leaves no rim of the old picture; independent of the angle, since the swept area outside the
  polygon is always covered by the moved part) are the area the base layer must not show as it is. Eyes and mouth do
  not move and are untouched. `none` keeps the original pixels (as before), `transparent` cuts the area out,
  `classic` fills it by push-pull pyramid interpolation of premultiplied RGBA (pixels outside the mask count as
  transparent, so a hole at the outline fades out instead of smearing the old background in; smooth, no texture),
  `ai` lays the stored LaMa colours over that classic fill (keeping its alpha). The base layer is computed once per
  load into a cached texture (`baseLayer` in `rigRender.ts`; at most 2048 px on the long side, so full-size images in
  the editor preview use a downscaled base): 1024 px synthetic figure about 45 ms (classic) / 22 ms (transparent),
  2048 px about 240 ms, in the WebView on a Ryzen 7 7700X. Per frame nothing is added except that moving parts are
  drawn at rest too (the base no longer shows them): one more blit per moving part. "Generate with AI"
  (`src/lib/aiFill.ts`, `AiFillPanel.svelte`) crops a square around the area (plus half its size of context),
  scales it to 512 px, paints everything outside the mask outline with the figure's own colours (`fillBackground`, so the
  picture's background does not bleed in), masks the parts (grown by 4 px) and runs LaMa (see "AI fill runtime"); the result is stored
  as `fill.png` with `fill.rect` (the image area it covers) and `fill.sig` (signature of the moving polygons: when the
  parts change, the editor asks to generate again; until then the stored colours are used where they still apply
  and the classic fill elsewhere). `fill.png` is written only on Save (`avatar_save_fill`, PNG checked, atomic),
  deleted when a saved rig no longer references it, and goes with the character folder on delete. Data: `parts[].pivot`, `parent`, `z`, optional `label` and
  `lid`, plus `mouth.interior`, `mouth.color`, and `mouth.lipUpper`/`mouth.lipLower` (both or neither),
  `mouth.corners` (two points), `mouth.warp` (0..1), `parts[].soft` (role `soft`) and `fill` (`mode`, optional `image`/`rect`/`sig`) (format stays
  `version: 1`, older files load unchanged). Undo, redo,
  Ctrl+S, Esc and Revert work as in the mask editor. The avatar window animates the saved parts (see Avatar window).
- **Speech page tabs**: Kokoro, Kartoffel TinyVoca and Speech input (Vosk), as a WAI-ARIA tablist (`role="tab"`,
  `aria-selected`, roving `tabindex`; arrow keys wrap, Home/End jump, a tab activates on focus; key handling in
  `src/lib/tabs.ts`, tested). The open tab lives in component state; until one is picked, the active engine's tab is
  shown. The language pack, featured pack, link and custom voice sections belong to the Kokoro tab.
- **Speech engines** (setting `ttsEngine`: `kokoro` or `tinyvoca`, default `kokoro`): the sidecar serves one engine,
  so the voice picker lists that engine's voices only. Each engine tab shows an "Active" badge or a "Use this engine"
  button (`set_tts_engine`, refused while the engine's files are missing); switching restarts a running sidecar with
  the other engine's arguments. A stored voice the engine does not offer is replaced by `af_heart` or `m10`
  (`pickVoice` in `src/lib/voices.ts`, tested), else the first voice. Deleting an engine's files stops the sidecar
  only when that engine is active.
- **Kartoffel TinyVoca** (`src-tauri/src/tinyvoca.rs`): the seven files of `tinyvoca::FILES` (three converted ONNX
  files from this repository's `tinyvoca-onnx-1` release, four front-end data files from the model repository at a
  fixed revision) with exact sizes and SHA-256. "Download" (`download_tinyvoca`) fetches the files that do not have
  their pinned size yet, one after another in one cancellable job; each file resumes and is checked like every other
  download, so a missing release asset shows as `Download failed: HTTP 404`. The files go to `tts\tinyvoca`, or "Use
  existing folder…" (`set_tinyvoca_dir`, setting `tinyvocaDir`) points at a folder that holds all seven files (each at
  least half its pinned size, so another upstream version also works). Files in a folder you chose are never deleted.
  Voices are shown as "Radio6 (studio)" etc., sorted alphabetically by that word within each group (the id is not shown): the model's id letter (f/m/s) does not match what is heard, so kind
  (female, male, studio) and one characterising word come from listening to every voice (`TINYVOCA_TRAITS` in
  `src/lib/voices.ts`; a test keeps it complete). The ids themselves, and so stored settings, are unchanged.
- **Extra voices**: on the Speech page, "Add model or voice from link" accepts a HuggingFace link (`/blob/` pages are turned into
  `/resolve/` links) or any direct URL to a `.pt`/`.npy`/`.npz`/`.bin` file of at most 50 MB. Files are stored in
  `tts\voices` in the local app data dir. The sidecar gets `--voices-dir` when that folder holds a voice file, and a
  running sidecar is restarted after a voice is added or deleted. The voice id is the file stem, so a link whose stem
  is not `[A-Za-z0-9_-]{1,64}` is rejected before downloading. After a pack is installed or changed, the app checks
  that the restarted sidecar lists the pack. If it does not, an error points to `logs\sidecar.log`; the files stay
  installed.
- **Language packs** (Kokoro fine-tunes for other languages): "Add model or voice from link…" picks the action from
  the file extension. Voice files are installed as above. An `.onnx` link opens a "New language pack" dialog with these
  fields:
  - pack name (suggested from the repo or file name)
  - espeak-ng language code (dropdown of common codes, free text allowed; suggested from HuggingFace repo tags
    within 5 s)
  - optional vocab JSON link
  - voice links, one per line

  Everything goes into `tts\packs\<id>\` (model max 1 GB, voices max 50 MB). `pack.json` is written last, so the
  sidecar never sees a half-installed pack, and a failed or cancelled install removes the folder. The id is a slug of
  the name with `-2`, `-3`, … added on collision. Installed packs are listed with their flag and voices, with "Add voice
  to this pack" and "Delete pack". `.pth`, `.safetensors` and `.ckpt` links are rejected: only ONNX fine-tunes are
  supported, with no conversion. The sidecar gets `--packs-dir` when at least one pack is installed and is restarted
  after every pack change.
- **Featured language packs** (`src-tauri/src/featured.rs`): one-click installs of two German Kokoro fine-tunes, both
  Apache-2.0. They install through the same pack mechanism, so they behave exactly like user-made packs.
  - **Martin (male)**, from `Godelaune/Kokoro-82M-ONNX-German-Martin`: the `kokoro-martin.onnx` model and
    `voices-martin.npz` (voice `martin`).
  - **Kerstin (female)**, from `crane-local-ai/Kokoro-82M-v1.0-German-ONNX`: the `onnx/model.onnx` model and
    `voices/df_kerstin.bin` (voice `df_kerstin`).

  File URLs and exact sizes come from the HuggingFace file trees, and every download must match its size. Kerstin's
  voice is headerless float32 (510x1x256), so the installer wraps it in an NPY header as `df_kerstin.npy`; the sidecar
  is unchanged. Her `tokenizer.json` vocab is kokoro-onnx's built-in vocab plus the `$` pad token at id 0, and every
  espeak-ng `de` phoneme of a test sentence is in it, so no vocab file is installed.
- **Fallback hint**: a voice without a pack whose language is unknown is spoken with the base model. When the sidecar
  reports this (`details[].fallback` from `/voices`, or `X-TTS-Fallback: 1` on a synthesize response), a single hint
  appears under the chat toolbar while that voice is selected. `tts_synthesize` passes the header to the webview as a
  leading flag byte before the WAV.
- **Ollama terminal**: the Log button under the status light (or Open log on the Server page) opens a read-only view of the stdout/stderr of the
  `ollama serve` that Talkerbox started. It keeps a ring buffer of the last 5000 lines and receives new lines through
  `ollama-log` events. It scrolls automatically and pauses while you are scrolled up; Clear empties it. Output of an
  externally started Ollama cannot be captured, and the view says so. Each line is parsed once when it arrives
  (`src/lib/ollamaLog.ts`, tested): Go slog lines (`time=... level=...`) get a coloured text label (ERROR, WARN,
  INFO, DEBUG) and a short HH:MM:SS.mmm time with the full timestamp as tooltip; GIN access lines with a 4xx/5xx
  status count as WARN/ERROR, and bare `Error: ...` start-up failures as ERROR; everything else is shown unchanged.
  Each line also gets a topic (Talkerbox, Start & config, GPU & memory, Model loading, Model details, Generation,
  Requests, Status checks, Other) from its slog source file, GIN method and path, or llama.cpp prefix; indented and
  other continuation lines inherit the previous line's topic. Level chips (Error, Warn, Info, Other), topic chips with
  line counts (presets Overview, Loading, All; Status checks and Model details start hidden) and a debounced,
  case-insensitive search combine to filter the view. Each run of lines hidden only by a topic shows as one
  "N lines hidden: topic" button that turns that topic on. Raw shows the original lines, and Copy puts the shown lines
  (original text) on the clipboard. These controls only change the view: nothing is ever sent to the server.
  There is no file export (it would need a save dialog and file-system permission).
- **Tokens/s**: shown at the bottom-right of each reply. While streaming it is a 3-second rolling estimate from chunk
  timestamps, measured from the first token and updated once per second. When the reply is done it shows the exact
  figure from Ollama's `eval_count / eval_duration`. The rate logic is in `src/lib/rate.ts` (tested).
- **Voice picker**: a custom accessible listbox (arrow keys, Home/End, Enter, Escape) grouped by language, with
  bundled SVG flags from [flag-icons](https://github.com/lipis/flag-icons) (MIT). A native `<select>` cannot show
  images, and Windows has no flag emoji. Voice labels look like "Heart (female)", with the raw id as tooltip. The
  language mapping lives in `src/lib/voices.ts` (Kokoro prefix letters a/b/e/f/h/i/j/p/z per Kokoro-82M VOICES.md).
  Unknown prefixes get a globe. Kartoffel TinyVoca voices (`f01`, `m10`, `s01`, language `de` from the sidecar) are
  grouped as German female, male and studio by `TINYVOCA_TRAITS` (assigned by listening, not by the id letter).
- **Speech input** (`src-tauri/src/stt.rs`, offline, in-process): the microphone button in the composer starts and
  stops listening (red while listening). Audio from the chosen recording device is captured with `cpal`, downmixed
  to mono, resampled to 16 kHz (box-filter averaging) and fed to Vosk in 100 ms chunks on its own thread, off the
  async runtime. The live transcript fills the composer (italic, read-only, red frame) through `stt://partial` and
  `stt://final` events; text typed before stays in front of it. When the transcript is non-empty and has not changed
  for the "send after silence" time (default 5 s, setting `sttIdleSecs`), Rust emits `stt://send`, stops listening
  and the text is sent like a typed message. While listening, Send (or Enter) sends at once, Discard drops the
  dictated text, and the mic button stops and leaves the text for editing. Starting to listen stops any speech
  playback so the microphone does not hear the reply; listening while a reply is generated is allowed (the text then
  waits in the composer). Errors (no microphone, access blocked by Windows privacy settings, device unplugged) are
  shown in the chat (`stt://error`). Audio is never written to disk or sent anywhere. Listening stops on app exit.
  - **Microphone menu**: right-click the mic button (or focus it and press Shift+F10 or the Menu key) to pick the
    input device from the list `cpal` reports (`stt_devices`; the Windows default is marked). The name is saved as
    `sttDevice`; "Windows default" clears it. If the saved device is missing, the default device is used and a hint
    is shown. A choice made while listening applies from the next listening session.
  - **Continuous listening**: hold the mic button (mouse, or Space/Enter while it has focus) for 5 s. A line runs
    around the button border meanwhile, and the status line says "Hold to keep listening" for screen readers; a
    shorter press is a normal click. Then the button turns blue with an infinity badge and listening goes on after
    every send: Rust sends on the usual idle timeout, or earlier once the transcript has 100 words and reaches a
    sentence end (`.!?` or `。！？`, or the end of a Vosk utterance, since the small models emit no punctuation;
    `stt::long_enough`, tested), then resets the recognizer and starts a fresh transcript. Text that arrives while a
    reply is still generating is queued and sent when it is done. Pressing the mic button again stops.
  - **No self-listening**: while a reply is read aloud (sentences queued, synthesising or playing), speech input
    drops the microphone audio (`stt_mute`) and resumes when speech is over.
  The Speech page's "Speech input" section picks the language (`sttLanguage`: German or English) and downloads the
  Vosk small models on demand from alphacephei.com (`vosk-model-small-de-0.15`, `vosk-model-small-en-us-0.15`, about
  45 MB each). The zip is downloaded with resume (max 150 MB), unpacked to a temp folder (entries escaping it are
  rejected, max 500 MB unpacked), checked for `am/final.mdl` and moved to `stt\<model>`. If the model for the chosen
  language is missing, the mic button shows a hint instead of starting. Each installed model shows its size on disk
  and a trash button: after a confirmation that names the re-download size, `stt_remove_model` deletes it. The
  language must be one of the two known models (the folder name never comes from the page), removal is refused while
  speech input is listening with that model, and the folder is first renamed to `stt\.remove-<model>`, so a file held
  open elsewhere fails the rename and leaves the model intact; a leftover is deleted on the next status refresh.
- **Settings** (`settings.json` in the app config dir, `%APPDATA%\com.talkerbox.app`): Ollama path, last model, voice,
  TTS on/off and speed, speech engine and the Kokoro and TinyVoca folders, speech input language, idle time and microphone, Ollama auto-start, avatar background and background image,
  opacity, expression strength and per-emotion intensity, mood detection, window bounds, selected character, whether the avatar is docked and the system prompt per model.

Downloads, logs and models are stored in the local app data dir (`%LOCALAPPDATA%\com.talkerbox.app`): `gguf\` (temporary),
`tts\` (Kokoro files, `voices\`, `packs\` and `tinyvoca\`), `stt\` (speech input models, removable on the Speech page), `sam\` (smart select: `onnxruntime.dll` and the two MobileSAM `.onnx` files, about 64 MB;
removable on the Avatar page), `inpaint\` (the LaMa model for the AI fill, about 93 MB; removable in the part editor),
`face\` (the two MediaPipe face models, about 5 MB; removable in the part editor),
`emotion\multilingual-basic-emotions-base\` (the mood encoder, about 676 MB; removable on the Avatar page),
`avatars\` (each character's `rig.json`, image and optional `fill.png`; 3D characters `model.vrm` and `model3d.json`), `background\` (the background image) and `logs\sidecar.log`. Ollama's output is not written to disk: it is kept in memory for the terminal view.

## Prerequisites, development and release build

Prerequisites with versions, the one-time sidecar and Vosk steps, and troubleshooting are in the
[top-level README](../README.md#build-from-source). Short form, from this folder:

```powershell
npm ci
npm run tauri dev      # Vite dev server on :1420 + Rust app with hot reload
npm run tauri build    # NSIS installer: src-tauri/target/release/bundle/nsis/Talkerbox_<version>_x64-setup.exe
```

Checks:

```powershell
npm run check                          # svelte-check + tsc
npm test                               # frontend unit tests (node --test: geometry, rig, lip-sync, smart select, ...)
npm run build                          # frontend production build
cd src-tauri; cargo clippy --all-targets; cargo test   # Rust lints (warning-free) and unit tests
```

Version numbers live in `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and
the `talkerbox` entry of `src-tauri/Cargo.lock`; a release bumps all five, plus the version in the status line of
the top-level `README.md` and the `CHANGELOG.md` section.

App icon (`src-tauri/icons/`): the sidebar logo (`.logo-tile` with the `logo` glyph from `Icon.svelte`: a #2563c9
rounded square, radius 9/32, the white glyph at 18/32 with stroke 1.75) rendered at 1024 px and turned into the
PNGs and `icon.icns` with `npx tauri icon <png>` (the Android, iOS and Windows Store files it also writes are not
kept). `icon.ico` holds 16, 20, 24, 32, 48, 64, 128 and 256 px; at 16 to 24 px it uses a simplified glyph (only the
three bars, heavier), because the outline turns to mush there. Windows caches icons: after replacing them, a dev
build may show the old icon until the exe is rebuilt (`cargo clean -p talkerbox`) or the icon cache is refreshed.
`public/favicon.svg` is the same logo.

## Gesture clips from pose videos

`scripts/pose-clips.ts` turns pose videos into `src/lib/gestureClips.json`. The videos stay out of the repository
(`.gitignore`: `DWP_*.mp4`); the JSON is committed, so a build needs neither videos nor ffmpeg.

1. Make a DWPose video (colored skeleton on black, in ComfyUI for example with the DWPose preprocessor of
   `comfyui_controlnet_aux`): one person, facing the camera, hips and both elbows in view. A close-up without elbows
   also works for a hand near the face: the arm is then solved from the right hand's position.
2. Name it `DWP_idle<anything>.mp4` or `DWP_thinking<anything>.mp4` and put it in the repository root.
3. With [ffmpeg](https://ffmpeg.org) on `PATH`, run from this folder (another folder can be given as an argument):

```powershell
node scripts/pose-clips.ts
```

The script rebuilds the whole file from all videos it finds, so keep the older videos. It reads the limbs by their
DWPose colors, bridges missed frames and smooths the detection jitter. Depth is estimated from foreshortening and
always points towards the camera: movements behind the body do not come through.

## TTS sidecar

The sidecar is bundled as a Tauri `externalBin` (`binaries/tts-sidecar`). Tauri expects this file:

```
app/src-tauri/binaries/tts-sidecar-x86_64-pc-windows-msvc.exe
```

Without the real exe, an empty placeholder with that name lets builds succeed. Talkerbox treats an empty or missing
file as unavailable and shows the paths it checked on the Speech page; everything else keeps working. To enable speech,
build `../tts-sidecar` and copy the result over the placeholder under the name above, then rebuild.

Where the app looks for the sidecar:
1. Next to `talkerbox.exe` as `tts-sidecar.exe`. Tauri puts it there at build time, and the installer puts it there
   for release builds.
2. In debug builds only, as a fallback: `src-tauri/binaries/tts-sidecar-x86_64-pc-windows-msvc.exe`. The copy in
   `target/debug` is refreshed only when the build script reruns, so it could go stale. `build.rs` now reruns whenever
   `binaries/` changes.

The sidecar is started as
`tts-sidecar.exe --port <free port> --model <*.onnx> --voices <*.bin>` (Kokoro) or
`tts-sidecar.exe --port <free port> --engine tinyvoca --tinyvoca-dir <dir>`, both with
`--emotion-dir <local app data>\emotion\multilingual-basic-emotions-base`, and with a stdin pipe that stays open. The
sidecar exits when that pipe closes, so it never outlives the app. The app waits for `GET /health`, reads
`GET /voices`, and sends `POST /synthesize` (`{"text","voice","speed"}` -> WAV) for each sentence, and with the
encoder chosen for mood detection `POST /emotion` (`{"text"}` -> `{"probs": {label: probability}}`; 503 while the
files are missing). The encoder loads on its first request, so it can be downloaded while the sidecar runs.

Kokoro files: **Speech -> Kokoro -> Text-to-speech model** shows them as installed once a `.onnx` of at least 20 MB and a
`.bin` of at least 1 MB are present (`kokoro-v1.0.onnx` and `voices-v1.0.bin` are preferred). In that state the
download buttons are hidden behind "Re-download…", and "Delete files" removes them. You can also choose "Use existing
folder…" (for example `tts-sidecar\models`). Files in a folder you chose are never deleted by the app.

## Vosk runtime (speech input)

The `vosk` crate links `libvosk.dll` (Vosk 0.3.45). `src-tauri/vosk/` must hold the four runtime DLLs and the MSVC
import library `libvosk.lib`; none of them are in git. Create them once with:

```powershell
py -3 -m venv $env:TEMP\vosk-venv
& "$env:TEMP\vosk-venv\Scripts\python.exe" -m pip install vosk==0.3.45
src-tauri\vosk\setup.ps1 -From "$env:TEMP\vosk-venv\Lib\site-packages\vosk"   # always pass -From
```

It copies `libvosk.dll`, `libstdc++-6.dll`, `libgcc_s_seh-1.dll` and `libwinpthread-1.dll` and builds `libvosk.lib`
from the DLL's `vosk_*` exports with `dumpbin`/`lib` from the MSVC Build Tools. `build.rs` adds the folder to the
linker path, links `libvosk.dll` with `/DELAYLOAD` (so the app and `cargo test` start without the DLL; the app checks
for it next to the exe before listening and otherwise shows "Speech input runtime missing") and copies the DLLs into
`target/<profile>/` for `tauri dev`. Release builds bundle them next to `talkerbox.exe` through `bundle.resources`.

End-to-end check of the Vosk link with a real recording (16-bit PCM WAV, DLLs copied to `target\debug\deps`):

```powershell
$env:TALKERBOX_VOSK_MODEL = '<model dir>'; $env:TALKERBOX_VOSK_WAV = '<file.wav>'
cargo test vosk_wav -- --ignored --nocapture
```

Licences: `libvosk.dll` Apache-2.0; `libstdc++-6.dll` and `libgcc_s_seh-1.dll` GPL-3.0 with the GCC Runtime Library
Exception; `libwinpthread-1.dll` MIT-style. The Vosk small models are Apache-2.0. See the third-party notices in the
top-level README.

## Smart select runtime

Nothing to set up at build time: `ort` 2.0.0-rc.15 is built with only the `load-dynamic` feature, so no ONNX Runtime
library is linked or bundled (the release exe grew by about 0.5 MB). The mask editor's download button runs
`sam_download`, which fetches three pinned files into `sam\` of the local app data dir with the resumable
downloader, checks each against its exact size and SHA-256 (a bad file is deleted), and can be cancelled:

- `onnxruntime-1.31.1-cp312-cp312-win_amd64.whl` from PyPI (14.9 MB). A wheel is a zip; only
  `onnxruntime/capi/onnxruntime.dll` (19 MB, the C API DLL that exports `OrtGetApiBase`) is unpacked, then the wheel
  is deleted. The official GitHub zip holds the same kind of DLL but is 83 MB because of debug symbols.
- `mobile_sam_image_encoder.onnx` (28.2 MB) and `sam_mask_decoder_single.onnx` (16.5 MB) from
  `huggingface.co/Acly/MobileSAM`, pinned to commit `0d3b4033`. The encoder takes the RGB image (H x W x 3, long side
  1024) and normalises and pads it itself; the decoder is the standard SAM ONNX decoder (points, labels,
  `orig_im_size`) and returns mask logits at the requested size.

ONNX Runtime allows one environment per process (`ort` refuses a second one even after the first was dropped), so
`sam.rs` creates it once and keeps it; only the two sessions and the cached embedding are created per editor and
dropped by `sam_release` when the editor closes. `sam_remove` drops a loaded model first and deletes everything in
`sam\`. The DLL stays mapped until the app exits (`ort` never unloads it) and Windows refuses to delete a loaded DLL,
so it is renamed to `*.old` instead (it no longer counts as installed) and deleted on the next start or download.

The DLL is loaded with an absolute path (never the old `onnxruntime.dll` that Windows ships in System32). It needs
the Microsoft Visual C++ runtime (`msvcp140.dll`); if it cannot be loaded, the editor says so and suggests installing
the Visual C++ Redistributable (x64). Inference runs on the CPU provider with ONNX Runtime's default thread count,
off the async runtime (`spawn_blocking`). The image goes to Rust as raw RGBA bytes (no JSON), the mask comes back as
raw bytes.

Real-model check: three editor sessions in a row (load, encode, clicks, release) on three different synthetic images,
then `remove` while the DLL is loaded; prints load/encode/decode ms and the overlap with the drawn disc (the files
are copied to a temp folder first):

```powershell
$env:TALKERBOX_SAM_DIR = "$env:LOCALAPPDATA\com.talkerbox.app\sam"   # or any folder with the three files
cargo test --release sam_real -- --ignored --nocapture
```

Why not onnxruntime-web in the WebView: its WASM files (about 10-25 MB) would ship in the installer or need their
own download plus a CSP change for WebAssembly, multi-threading needs cross-origin isolation headers, and
single-threaded WASM is several times slower than the native CPU provider. Licences: ONNX Runtime MIT; MobileSAM
Apache-2.0; the `Acly/MobileSAM` export repository is MIT.

## AI fill runtime

"Fill (AI)" uses LaMa (advimman/lama, Apache-2.0) as exported by the OpenCV Zoo: `inpainting_lama_2025jan.onnx` from
`huggingface.co/opencv/inpainting_lama` (Apache-2.0), pinned to commit `aee6d22f`, 92,591,623 bytes, SHA-256
`7df918ac3921d3daf0aae1d219776cf0dc4e4935f035af81841b40adcf74fdf2`. It is half the size of the `Carve/LaMa-ONNX`
`lama_fp32.onnx` it was derived from (208 MB) with practically identical output (mean difference 0.02 of 255 on the
test figures). Input `image` [1, 3, 512, 512] RGB 0..1 and `mask` [1, 1, 512, 512], output RGB 0..255.
`inpaint_download` fetches it into `inpaint\` with the same pinned downloader as smart select and, if missing, the
shared `onnxruntime.dll` into `sam\` (`sam::fetch_pinned`). `inpaint_run` loads the session in the process-wide ONNX
Runtime environment (`sam::environment`), runs once and drops it, so nothing stays loaded. Measured on a Ryzen 7
7700X: session load 6-9 s, inference 1.2-1.4 s per 512 px fill. `inpaint_remove` deletes only the model (the runtime
belongs to smart select). Real-model check:

```powershell
$env:TALKERBOX_SAM_DIR = "$env:LOCALAPPDATA\com.talkerbox.app\sam"; $env:TALKERBOX_LAMA_DIR = "$env:LOCALAPPDATA\com.talkerbox.app\inpaint"
cargo test --release lama_real -- --ignored --nocapture
```

## Mood encoder

The optional mood encoder (`src-tauri/src/emotion.rs`) is `Horizon-Labs/multilingual-basic-emotions-base`
(Apache-2.0 per its model card; a ModernBERT classifier with the labels anger, disgust, fear, joy, neutral, sadness,
surprise), int8 ONNX. Three files from Hugging Face at revision `5d4d61a2179c6190140a01cbefd7fde1492345cb`, each
pinned by size and SHA-256 (the same values as the repository's `SHA256SUMS`):

- `config.json`, 2,208 bytes, `5ea50805734a9ce87c72f2a509a509def089f1cffa63a9e89fc9d798838dfdef`
- `tokenizer.json`, 34,363,286 bytes, `4379fe7f4a7af10b1ac15ffc8ae90f446f92082393699e9dd54b8c3b5ec0abad`
- `onnx/model_quantized.onnx` (stored as `model_quantized.onnx`), 641,141,294 bytes,
  `1a5d85f0addca99bca2d187b3e88216e52227a62e74763199675c450e2321d17`

`emotion_download_encoder` fetches them with `sam::fetch_pinned` (resumable, the hash is checked before a file gets
its final name) into `emotion\multilingual-basic-emotions-base\`; `emotion_remove_encoder` deletes the folder. The
sidecar (`tts-sidecar/emotion.py`) loads them on the first `POST /emotion` with ONNX Runtime (2 threads, so the
synthesis running at the same time keeps the other cores) and the `tokenizers` package (input cut at 128 tokens),
under its own lock, so a classification never waits for a synthesis. It uses about 700 MB of memory once loaded; a
request after the files were deleted unloads it.

## Face detection runtime

"Detect eyes and mouth" in the part editor (`src-tauri/src/face.rs`) runs two Google MediaPipe models (Apache-2.0 per
their model cards) as ONNX conversions from Hugging Face (Apache-2.0), each pinned to a commit with size and SHA-256:

- `face_detector.onnx`, BlazeFace short range, from `fernandotonon/QtMeshEditor-blazeface-onnx` at `50f2c66f`,
  418,437 bytes, `02a04d5d37c3558dc4d5274f7f8f0f0f01ac94e46c5ffb2cee82395d47e23181`. Input [1, 128, 128, 3] RGB -1..1,
  outputs 896 anchors (box and 6 keypoints, score logit).
- `face_landmarks.onnx`, Face Mesh V2, from `fernandotonon/QtMeshEditor-facemesh-onnx` at `32714088`, 4,920,979
  bytes, `d16e5a55e6a480284d468ee32469692464049518c311662ab3956681de31e3e9`. Input [1, 256, 256, 3] RGB 0..1 (the
  face crop), outputs 478 x (x, y, z) in crop pixels and a face presence logit.

`face_download` fetches both into `face\` (and the shared `onnxruntime.dll` into `sam\` if missing); `face_remove`
deletes only the models. `face_detect` gets the image as raw RGBA (long side 1024), loads both sessions in the shared
environment (`sam::environment`), and drops them after the call. The short-range detector wants a face that fills a
good part of its 128 px input, so it runs on the whole image (letterboxed) and on half-overlapping square windows of
half the size each step down to a quarter of the short side; the three best detections (score at least 0.5) are
tried in order: each is cropped as MediaPipe does (square, 1.5 times the box, rotated so the eyes are level, bilinear)
and the first with a face presence of at least 0.5 is returned, otherwise "No face found". The windows, anchor
decoding, crop and back-projection are pure and tested.

Measured (Ryzen 7 7700X, release, images scaled to a long side of 1024 as the editor sends them; test pictures from
Wikimedia Commons, public domain or CC0, not in the repository): 90-170 ms per click including loading both models.
On a photo portrait, two full-body photos (one with the head tilted and laughing) and a realistic painting every
face was found and the eye and lip contours sit on the visible edges (checked by eye at 3x zoom: within a few pixels,
about 2 % of the eye distance, on a 1280 px portrait). On drawings it is unreliable: a flat cartoon face with human proportions is
found with eye and mouth positions within 1-3 % of the face width, but the eyes come out at a third of their drawn
height (Face Mesh forces human proportions), and on a figure without a drawn mouth a mouth is placed where one would
be; a semi-realistic anime portrait works; a classic big-eyed anime face and a caricature in three-quarter view are
rejected by the presence check ("No face found"); a small chibi figure is found with flattened eyes. Pick remains the
tool for cartoons. Real-model check (binary PPM images, `<image>.json` with the landmarks is written beside each):

```powershell
$env:TALKERBOX_SAM_DIR = "$env:LOCALAPPDATA\com.talkerbox.app\sam"; $env:TALKERBOX_FACE_DIR = "$env:LOCALAPPDATA\com.talkerbox.app\face"
$env:TALKERBOX_FACE_IMAGES = 'C:\pics\a.ppm;C:\pics\b.ppm'
cargo test --release face_real -- --ignored --nocapture
```

Pose keypoints for full-body figures (study option 3a) were evaluated and not built: MoveNet SinglePose Thunder
(Apache-2.0, 25 MB ONNX, 10-30 ms) placed all 17 joints correctly on two full-body photos but failed on drawings (all
joints below 0.2 confidence on a flat cartoon figure, arms misplaced on a cartoon in a wheelchair), and Pick plus the
default pivots already cover limbs in every art style.

## Security notes

- All HTTP (Ollama, sidecar, downloads) runs in Rust. The webview's CSP allows only `'self'` and Tauri IPC.
- Window permissions: see below. No shell or filesystem plugin permissions are granted to any webview. Processes are spawned only by fixed Rust commands. Character files are only read and written under `avatars\<id>`
  with ids checked in Rust; the image or model path from the open dialog or a drop is only read and copied.
- Download URLs must be http(s). Local file names are sanitised to `[A-Za-z0-9._-]`.
- `open_link` hands only https URLs to an allow-listed host to `explorer` (one argument, no shell); `open_notices`
  opens a fixed file in the resource dir. The webview never passes a program or a file path.
- Smart select downloads only fixed URLs, each checked against a pinned size and SHA-256 before use; the DLL is
  loaded from the app data dir by absolute path.
- `withGlobalTauri` is off (the API comes from the bundled `@tauri-apps/api`), no capability has `remote` URLs, so
  only the app's own pages can use IPC, and the asset protocol is not enabled.

### Window permissions

`build.rs` passes an app manifest to `tauri_build` with every command from `generate_handler!` in `src/lib.rs`
(parsed from the source, so the lists cannot drift). That makes each app command a permission (`allow-<command>`,
generated into `permissions/autogenerated/`, not in git), and Tauri then rejects any app command a window was not
granted ("Command ... not allowed by ACL"). `build.rs` also writes `permissions/main-window.toml`, a set of all of
them.

- `capabilities/default.json`, window `main`: `main-window` (every app command), `core:default`,
  `dialog:allow-open`, `dialog:allow-ask`.
- `capabilities/puppet.json`, window `puppet`: only what `puppet.html` and its imports call: `allow-avatar-load`,
  `allow-avatar-image`, `allow-avatar-fill` (show the selected character and its stored AI fill), `allow-avatar-model`
  (the `model.vrm` of a 3D character, read-only, id checked, at most 200 MB), `allow-avatar-background` (the stored
  background image, read-only, no argument),
  `allow-puppet-ready` (tells the main window it is ready; the backend emits `avatar://ready`, so the page needs no
  emit permission), `core:event:allow-listen` / `allow-unlisten` for the `avatar://` events, and for its own title
  bar `allow-puppet-dock` and `allow-puppet-close` (both only act on the avatar window), `allow-puppet-set-on-top` / `allow-puppet-on-top` (the saved pin flag) and `allow-puppet-set-opacity` (only emits the value to the main window) and `allow-puppet-set-voice` (accepts only a plain voice id, `[A-Za-z0-9_-]`, 1-64 characters, and only emits it to the main window, which applies it only if the chat's current voice list contains it) plus
  `core:window:allow-start-dragging` and `core:window:allow-minimize` (these two take a window label, so they could
  also drag or minimise the main window; nothing worse). It cannot call any other app command, emit events, or use
  other window, app, path, webview or dialog APIs. A Rust test (`avatar::tests::puppet_capability_is_pinned`) pins
  the list.

A new command needs no permission work for the main window; if the avatar window needs it, add its `allow-` entry
to `puppet.json`.

## Layout

```
src/                 Svelte UI (App shell, Chat, Models/Speech, Avatar page, path dialog, theme, fit toolbars, speaker queue,
                     typed API wrappers); avatar: MaskEditor/PartEditor, rig*.ts, mouthWarp, viseme, poseGen,
                     smartSelect/smartSession (shared smart select), puppet window (puppet.html, PuppetView),
                     3D view (vrmPuppet, view3d, pose3d, face3d, gesturePlayer, armPose, armClear, hairColliders, deformRig)
scripts/             developer tools: pose videos -> gesture clips
tests/               node --test unit tests for the pure modules
src-tauri/src/
  lib.rs             Tauri commands, app state, process handling
  ollama.rs          Ollama HTTP client (chat, tags, pull, delete, blobs/create) + `ollama serve`
  discovery.rs       ollama.exe lookup order (unit-tested)
  hf.rs              HuggingFace link -> hf.co/user/repo[:quant] (unit-tested)
  names.rs           short display names for models (unit-tested)
  packs.rs           language packs: pack.json, ids, listing (unit-tested)
  term.rs            ring buffer + events for the Ollama terminal view (unit-tested)
  download.rs        resumable streaming downloads
  tts.rs             sidecar lifecycle and HTTP calls
  tinyvoca.rs        Kartoffel TinyVoca files: pinned URLs, sizes, SHA-256, sidecar arguments (unit-tested)
  stt.rs             speech input: mic capture, resampling, Vosk, idle timer, model zip install (unit-tested)
  avatar.rs          avatar window: open/close, transparency, saved bounds (unit-tested)
  rig.rs             avatar characters: rig.json model, validation, image and 3D model import and read, .tbavatar (unit-tested)
  background.rs      the avatar's background image: import, removal, read (unit-tested)
  model3d.rs         VRM and GLB import checks (GLB structure, caps, AVIF headers), licence data, model3d.json (unit-tested)
  pmx.rs             MMD import: PMX parser, folder and zip texture lookup, texture conversion, PMX to GLB (unit-tested)
  fbx.rs             FBX import: binary FBX check, texture lookup, completing the converted GLB (unit-tested)
  sam.rs             smart select: pinned downloads, ONNX Runtime + MobileSAM encoder/decoder (unit-tested)
  inpaint.rs         AI fill under moved parts: LaMa download and one-shot inference (unit-tested)
  config.rs          settings.json
```
