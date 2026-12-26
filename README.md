# Talkerbox

A Windows desktop chatbot that talks back. Talkerbox chats with a language model on your own
[Ollama](https://ollama.com) server, reads the replies aloud with the bundled [Kokoro](https://github.com/thewh1teagle/kokoro-onnx)
or [Kartoffel TinyVoca](https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-v0.1) (German) speech engine, listens to your voice, and can show a talking avatar made from your own picture or a rigged 3D model. Everything runs on
your computer; after the one-time model downloads it works offline.

> Status: early release (0.15.0). The installer is not code-signed, so Windows SmartScreen warns on first start.

[Changelog](CHANGELOG.md) · [Developer documentation](app/README.md) · [TTS sidecar](tts-sidecar/README.md) ·
[Security](SECURITY.md) · [MIT licence](LICENSE)

https://github.com/user-attachments/assets/233fe9eb-b5b6-41e2-9cd7-487fb1f01628

<sub>25-second tour: pick a model, choose a voice, give it a face, then talk to it. The music was generated with
[Suno](https://suno.com).</sub>

## At a glance

- **Chat with a local LLM**: streamed replies with Markdown formatting, visible (or switched-off) thinking, model picker, stop button, live tokens per second, and a system prompt per model (three templates or your own text).
- **Spoken replies**: every reply is read aloud sentence by sentence, with a play/stop button on each reply, voice
  picker, speed slider, a volume wheel next to the send button, extra voices and language packs (two German voices with one click), or the small German
  Kartoffel TinyVoca engine with 74 voices.
- **Speech input**: dictate with the microphone, fully offline (German or English).
- **Talking avatar**: a separate window with a figure cut out of your own image, or a 3D model (VRM, glTF, FBX, Blender or MMD), that moves its lips, blinks, sways
  and gestures while it speaks, with hair, ears and more swinging along; on a normal, green-screen or transparent background, or docked into the sidebar.
- **Editors for the avatar**: cut the figure out (with one-click "Smart select"), mark eyes, mouth, lips, arms,
  legs and soft parts, and preview the animation.
- **Updates**: Talkerbox tells you when a newer release is on GitHub and updates itself on one click (About page).
- **Light and dark mode**, a sidebar that collapses to an icon rail, works down to 720 x 520.
- **Private by design**: no account, no cloud, no telemetry. Models are downloaded only when you ask for them and
  can be removed again.

## What you can do

### Chat
Pick any model your Ollama server has and chat; replies stream in as they are generated. Replies that use Markdown
are shown formatted (headings, lists, code blocks with a Copy button, tables, quotes); links show their address
as text and are not opened, and images are shown as their description, so a reply never loads anything. Models that
think before answering show "Thinking… N s" (with the reasoning, collapsible, never read aloud) instead of a blank
reply; for those models a **Thinking** button next to the model picker switches thinking off so answers start right
away. You can stop a reply,
see the generation speed, and download new models on the **Models** page from a Hugging Face link,
`hf.co/user/repo[:quant]`, an Ollama library name or a direct `.gguf` URL (downloads resume after interruptions).
The status light in the sidebar starts and stops the Ollama server; Talkerbox starts it automatically when it opens
(switch this off on the **Server** page), and the **Log** button shows the server output. Talkerbox never installs
Ollama itself: if it is not found, it asks you where it is.

### Spoken replies
Tick "Speak replies" in the chat and every answer is read aloud, sentence by sentence, while it is still being
written. Each finished reply has a play button to hear it again; while a reply is read aloud its button turns into a
red stop button. The **Speech** page has one tab per speech engine and one for speech input. On the **Kokoro** tab
you download the Kokoro voice files (about 350 MB, once), add voices or language packs from a link, and install the
featured German voices Martin and Kerstin with one click. The **Kartoffel TinyVoca** tab downloads a small German
engine (about 60 MB) with 74 voices; it reads German text only, so English words, accented loanwords and some
abbreviations can come out wrong. One engine is active at a time: its voices fill the voice picker in the chat
(grouped by language, with flags), and "Use this engine" switches.

### Speech input
Press the microphone button in the chat and talk: the live transcript appears in the message box and is sent after
a few seconds of silence (adjustable). Hold the button for 5 seconds to keep listening across messages; right-click
it to choose the microphone. While a reply is read aloud the microphone is muted, so Talkerbox does not hear itself.
Recognition runs offline with [Vosk](https://alphacephei.com/vosk/); the model for your language (about 45 MB) is
downloaded on demand on the **Speech** page. Audio is never stored or sent anywhere.

### Talking avatar
On the **Avatar** page (or the Avatar button in the chat) you open a second window with a figure that talks with the
spoken replies:

- **Your own character**: import a PNG, JPEG or WebP picture of a portrait or a full figure; keep several
  characters and choose which one is shown. A square or wide window shows head and chest (once a head, or eyes and mouth,
  are marked), a tall one the whole figure. Without a character, a built-in demo figure is used.
- **3D models (VRM, GLB, FBX, Blender, MMD)**: "Import 3D model…" adds a VRM model (`.vrm`, VRM 0.x or 1.0), a rigged glTF
  model (`.glb`), a rigged FBX model (`.fbx`, see below), a rigged Blender file (`.blend`, see below) or an MMD model (`.pmx`, see below) as a character and shows its author and licence in plain words (who may use it, commercial use, credit, changes,
  sharing). The file is checked before it is stored; see the limits below. The avatar window and the docked view show the model in 3D (toon shading with outlines, shadows on the floor and on the figure itself, hair and
  clothes that swing when you drag the window); it breathes, blinks, sways and looks at you, moves its mouth with the
  speech (the model's A, I, U, E, O mouth shapes), shows the emotions (happy, sad, angry, surprised), tilts its head
  and looks up while thinking, gestures with its arms (and with arms, head and
  chest when a mood sets in, and a wave when it greets), and shifts its weight with soft knees while its feet stay in place (models without
  complete leg bones move as a whole). A model without expressions gets mouth,
  blink and moods under "Face parts" in Edit model: mark the eyes and the upper and lower lip on the preview. Hair and clothes move with the model's own spring bones; two sliders on the Avatar
  page (shown while a 3D character is active) make them stiffer or softer and calm them down sooner or later;
  "Edit model" can give a character its own values instead. In a model
  that is not a VRM, bone chains whose names say hair, tail, skirt, bust, ear or ribbon (English or Japanese) swing by
  themselves; Edit model lists them under "Swinging parts" and can turn them off. Parts without bones swing with
  **zones**: choose Hair, Ear, Tail or Bust there, click where the part starts on the preview and then where it ends, and
  set the size until the blue colour covers the part ("Turn view" shows the figure from behind for a tail, "Mirror" adds
  the same zone on the other side, "Nudge" shows the swing). Up to 16 zones per character. "Loose clothes" there
  moves chosen parts of the model as cloth (off by default; for long dresses and wide skirts, not for tight clothes; needs WebGPU). "Edit model" on a 3D character opens an editor with a live preview: choose which
  of the model's expressions show each mouth shape, the blink and each mood (detected automatically for VRM 0.x and
  1.0 names, common viseme names and VRoid morph names; parts without an expression are flagged), set the light (presets, direction,
  strength), outline, shadow, camera framing, zoom and position (also with the mouse: drag the preview, turn
  the wheel), and the collision size that keeps hair and clothes out
  of the body. "Parts / outfit" shows and hides the meshes of a model that has several, for example alternative
  clothes; only whole meshes can be switched, so clothes that are one mesh with the body stay. The settings are saved with the character and exported with it.
  **Graphics** next to the "Avatar window" switch sets the rendering quality of all 3D characters, for the window, the
  docked view and the preview in Edit model: presets (Off, Low, Medium, High) or your own mix of edge smoothing,
  supersampling, texture filtering, shadow detail, sharpening, bloom, tone mapping with exposure, surroundings (light and
  reflections; not used by the toon materials of VRM models), colour looks, light wrap (the colour of the app theme, the
  green screen or the background image on the edges of the figure; on a green screen it makes keying harder), ground shadow (the figure's own
  shadow on the floor instead of the round one) and Anime look (glTF, FBX, Blender and MMD models get the toon shading
  and outlines of VRM models; the file is not changed). Off is the default; supersampling costs
  the most graphics power. The presets do not use tone mapping, surroundings, colour looks, light wrap or Anime look.
  Ambient occlusion, contact and contact-hardening shadows are part of High; Skin glow and Hair highlight act on materials whose
  name says skin or hair and are in no preset.
  A `.glb` model needs a skeleton (a skinned mesh); unrigged models are refused. Its bones are recognised by their
  names (Mixamo, Ready Player Me/Avaturn, VRoid, Unreal, Blender Rigify, Daz, Character Creator, 3ds Max Biped, Maya HumanIK and generic
  Left/Right or .L/.R names). When the names say nothing (auto-riggers often write `bone_0`, `bone_1` …), the bones are
  guessed from the skeleton's shape: hips with a spine rising to the head and two legs reaching the floor, arms branching
  sideways from the upper spine (fingers, tails, ears and hair chains are told apart). Edit model then says so and lists
  the guess; under Bones you can choose another joint for the hips, spine, chest, neck, head, upper arms, forearms and
  hands. The shape guess needs an upright two-legged figure with its left at +x (facing the viewer); anything else (a
  four-legged figure, a prop, fewer than 7 joints) is not guessed. Bones that are not found do not move, and Edit
  model lists the missing ones. Its morph targets serve as expressions
  (ARKit, Oculus viseme and VRoid names are detected); without morph targets the face does not move, head and arms
  still do. A `.glb` has no eye bones for looking up (thinking tilts the head), no spring bones (only named bone chains and
  zones swing) and, without Anime look, no toon outline; it is shown with its own PBR materials. Its licence is read from the usual fields (for example a
  Creative Commons id such as CC-BY-4.0, as Sketchfab writes it); anything else is shown as not stated.
  An MMD model is imported from its `.pmx` file (its textures are read from the folder the `.pmx` is in and its
  subfolders, never from elsewhere) or from a `.zip` that holds it (the largest `.pmx` in the zip is used). It is
  converted once, at import, into a rigged glTF model and then shown like a `.glb`: its standard Japanese (or
  English) bone names and morph names (あ い う え お, まばたき, 笑い, 怒り, 悲しい/困る, びっくり/驚き) are recognised,
  group morphs of vertex morphs work, and the arms are lowered from its A-pose. BMP, TGA, TIFF and GIF textures are
  converted to PNG; a texture that is missing or cannot be used (for example DDS) is listed in the Licence panel and
  in Edit model, and its part shows a flat colour. Not used: toon and sphere textures (the model gets the same plain
  shading as a `.glb`; outlines only with Anime look), physics (hair, tail and skirt bones swing by their names instead), IK, and bone, material and UV morphs. MMD
  models state their terms of use as free text in the model comment; the Licence panel shows it, every permission
  counts as not stated, and exporting always asks. The older `.pmd` format and `.vmd`/`.vpd` motion and pose files
  are not supported. A zip made on Japanese Windows may store file names in a legacy encoding: textures with
  Japanese names are then reported missing; unpack the zip and import the `.pmx` instead.
  An FBX model (binary FBX 7.1 to 7.7, as written by FBX 2011 to 2020 exporters such as Mixamo, Blender, Maya and 3ds
  Max) is imported from its `.fbx` file (external textures are read from its folder and subfolders) or from a `.zip`
  that holds it (a zip with both a `.pmx` and an `.fbx` is refused). It is converted once, at import, into a rigged
  glTF model and then shown like a `.glb`; the original `.fbx` is not kept. Units and the up axis are taken from the
  file, so the figure stands upright, faces you and has its real size (a figure smaller than 0.5 m or taller than 3 m is
  shown 1.6 m tall). Its blend shapes serve as expressions (a Maya prefix such as `blendShape1.` is dropped). Embedded
  and external textures are used like an MMD model's (BMP, TGA, TIFF and GIF converted to PNG; missing ones and DDS
  are listed); colours and opacity are kept, the shading is plain (no specular, no glow). Not supported: ASCII FBX
  (export as binary), FBX 2010 and older, animations, cameras and lights, and models without a skeleton.
  A Blender file (`.blend`) needs Blender 2.80 or newer installed (Talkerbox does not include or install it): it is
  found in the usual install folders (Program Files, newest version first; Steam's default library; PATH), or choose
  `blender.exe` in the Blender card of the Avatar page, which also links to blender.org/download. Talkerbox starts
  Blender in the background, without a window, with factory settings and with scripts in the file (Python, drivers, OSL
  shaders) switched off, and has it export the figure as a rigged glTF model (modifiers applied, shape keys that move the head as expressions, no
  animations, cameras or lights). Talkerbox uploads nothing, but Blender opens the file just as it would in its own
  window: libraries the file links to are read wherever they are, also on a network path, which contacts that computer
  and can sign you in there. Talkerbox therefore asks before each `.blend` import; only import files you trust. Files
  without the `.blend` ending are not given to Blender. The conversion takes from a few seconds to a few minutes (at most 10, then Blender is stopped), one file at a
  time; the result is checked like any `.glb` and the original `.blend` is not kept. Textures must be packed into the
  file or lie in the folder of the `.blend` file or below it; for a path elsewhere, a file of the same name next to the
  `.blend` file is used. Missing ones are listed. Objects hidden in Blender (often alternative clothes) are
  included and start switched off under Parts / outfit, as long as the model stays below 500,000 triangles. Blender's
  shader nodes are reduced to what glTF knows. "Bake complex materials" in the Blender card (on by default) has Blender
  render materials with node groups, colour ramps, mixed or procedural textures and toon shading into a texture of at
  most 2048 px: the colour under full light, without gloss, view-dependent effects or moving shadows. It takes up to one or two
  minutes for a detailed figure, one material after the other; with many of them the textures are smaller; after 2.5 minutes the remaining materials are simplified. Off, or for a material without a usable
  UV map, with a missing texture or with an OSL script, only the colour texture with a tint is kept. Materials without a usable colour are shown plain and
  listed. Large textures are scaled down to fit. Hair (particles and hair curves) becomes flat ribbons that follow the
  head: at most 150,000 triangles, so dense hair keeps only some of its strands, drawn wider. Shape keys are kept unless a
  modifier changes the faces with them or there are too many. What was simplified or left out is said after the import and
  in the Licence panel. A file without an armature with skin weights is refused with
  a hint how to rig it. Without Blender, export the model from Blender as glTF (`.glb`) or FBX and import that.
  After importing a glTF, FBX, Blender or MMD model, a notice names the essential bones (head, upper arms, forearms)
  that neither the bone names nor the skeleton's shape revealed; choose them in Edit model under Bones.
  3D needs graphics hardware acceleration (WebGL): without it, or if the
  model cannot be loaded, the demo figure is shown with a short notice saying why. When you export a 3D character
  whose licence does not clearly allow sharing the model, Talkerbox asks first. Limits of a 3D model:

  | Limit | Value |
  |---|---|
  | File size | 200 MB (MMD and FBX: the model file with its textures, and the `.zip`; also the converted model); `.blend` files up to 1 GB, the converted model 200 MB |
  | Triangles | 1,000,000, counted as often as a mesh is used |
  | Vertices | 10,000,000 |
  | Expressions (morph targets) | about 1 GB of graphics memory |
  | Joints per skin | 1,024 |
  | Texture size | 8192 px per side; all textures together about 1 GB of graphics memory; PNG, JPEG, WebP and AVIF |
  | Nodes / meshes / materials, textures, images | 10,000 / 2,000 / 1,000 each |
  | Compression | Draco, Meshopt and KTX2/Basis models are refused (export without compression) |
  | External data | refused: the model must be one self-contained `.vrm` or `.glb` file (no `.gltf` with separate files) |
  | Skeleton (`.glb`, `.fbx`, `.blend`, `.pmx`) | required |
  | Blender (`.blend`) | Blender 2.80 or newer installed; conversion at most 10 minutes; hair at most 150,000 triangles |
  | MMD (`.pmx`) | PMX 2.0 and 2.1; 1,000,000 vertices, 4,096 bones, 5,000 morphs; a `.zip` with at most 2,000 entries; each converted texture at most 256 MB while it is decoded |
  | FBX (`.fbx`) | binary FBX 7.1 to 7.7; 2,000,000 nodes, 16,000,000 values, 256 embedded images; at most 512 MB of unpacked data |
  | Not yet supported | MMD rigid-body physics, motions and animations |

  While a model is imported, a progress bar in the Characters card shows the current step. Imported models get a preview
  picture for the list; "Update preview image" in Edit model takes a new one, and "Smooth shading" there softens faceted
  glTF, FBX and MMD models.
- **Lip-sync**: the mouth opens with the loudness of the speech and takes the shape of the sounds (open for A, wide
  for E and I, round for O and U, nearly closed for F, V, S), computed from the audio itself, for every voice and
  language.
- **Lips and face**: outline the upper and lower lip (or let "Auto-split" suggest them from the mouth) and the lips
  part naturally while cheeks and chin follow; the strength of this face warp is adjustable.
- **Facial expression**: brows, lids and mouth corners follow the mood of the spoken text (joy, sadness, anger,
  surprise, thinking); mark the brows as "Left brow" and "Right brow" parts for the best result. On the Avatar page an
  Expression slider sets how strong it is (0 % turns it off), with an intensity slider per emotion.
- **Recorded faces (3D)**: VRoid models and models with ARKit ("Perfect Sync") or OpenXR face shapes play recorded
  brows, eyes, cheeks, mouth corners and head movements for each mood, instead of the model's mood expression (an
  expression you choose in Edit model wins). "Face animations" on the Avatar page (or a drop on Characters) adds your
  own `.json` animations, also idle ones that play while nothing is said.
- **Mood detection**: by default a built-in word list (German and English words, emoji, punctuation) reads the mood.
  For better results choose Gemma 4 through your Ollama (most accurate, also recognises thinking; about 7 GB of VRAM
  next to the chat model) or a local emotion encoder (runs on the CPU in the speech engine, no Ollama needed). Both
  are optional downloads on the Avatar page. Each sentence is classified while it is synthesised; if the detector has
  no answer by the time the sentence plays, the word list decides, so speech never waits.
  While no avatar is shown, no detector runs.
- **Life**: random blinking, a gentle sway, and arm and leg gestures that follow the speech energy (no sway or
  gestures when Windows "reduce motion" is on).
- **Background**: the app theme, green screen (#00ff00) for streaming and video tools, or fully transparent so only
  the figure floats on your desktop; plus an opacity slider. The window remembers its position and size. On a
  see-through background its title bar hides and shows again while the mouse is over the window.
- **Background image**: with Background set to Transparent, "Choose image…" puts a picture (PNG, JPEG or WebP, max 20 MB
  and 8192 px per side) behind the figure, the same one for every character, in the window and in the dock. It covers
  the view at first; "Background image" in Edit model and Edit parts sets its size and position per character with
  sliders, or press "Move image" and drag it in the preview (the wheel changes its size). What it does not cover stays
  see-through, and the opacity slider fades it in the window. The demo figure always shows it covering the view.
- **Dock**: the dock button in the avatar window's title bar puts the avatar into the left sidebar of the main window
  (above the Ollama status, on the sidebar background or the background image); double-click it there to get the window back. Talkerbox
  remembers a docked avatar and shows it again at the next start. If the main window is too small for the full
  sidebar with the whole avatar, it grows (and moves, if needed, to stay on the screen); a maximised window is left
  as it is.
- **Test speech** plays a sample sentence so you can check the avatar without chatting.

### Avatar editors
- **Mask editor**: cut the figure out of the background with a polygon, brush or magic wand, smooth the outline and
  snap it to the image edges, and preview the cut-out on a checkerboard, green or dark background. Undo, redo and
  zoom work as you would expect.
- **Smart select**: click on the figure and an on-device AI model (MobileSAM) proposes its outline within a fraction
  of a second; right-click what does not belong to it, or drag a box around it, then add the proposal to the mask (or
  cut it out). It runs on the CPU, offline, after a one-time download of about 60 MB.
- **Part editor**: mark the parts that move: eyes, brows, mouth, lips, arms, hands, legs, head, body or custom parts, each
  with a pivot to turn about. Draw each outline by hand or press **Pick**, choose the role and click the part:
  Smart select outlines it and the part gets a sensible pivot (shoulder, wrist, hip, or the centre). For photos and
  realistic paintings, **Face** finds both eyes, the brows and the mouth with its lips in one click (MediaPipe face landmarks,
  about 5 MB download); on cartoons the face is often not found or the eyes come out too flat, so use Pick there. A
  preview with sliders (including one per mood) and a demo animation shows the result before you save.
  Arms and legs can get an **elbow** or **knee** (Add elbow / Add knee, then drag the orange marker): the limb bends
  there and the hand follows the forearm.
- **Soft parts**: mark hair, ears, lashes or a soft body as a soft part and it bends and swings like cloth or hair:
  it lags when the figure sways, breathes or bobs with the speech and when you drag the avatar window, then settles
  again. Presets (Hair, Ear, Lash, Soft body) set stiffness, damping and reach, and you can change them; the preview
  has a Sway slider and a Nudge button to try them. Choose a fill under moved parts so no copy stays behind.
- **Background under moved parts**: when an arm swings away, the picture still holds the arm where it was. Choose
  per character what shows there instead: the original picture, transparent (cut out), a smooth classic fill from the
  surroundings, or a fill painted by an AI model (LaMa) that continues patterns and backgrounds. Arms in front of the
  body then look right. The AI fill is generated once in the part editor (about 10 s) and saved with the character;
  its model is a one-time download of about 93 MB.
- **Export and import**: every character in the list can be exported to one `.tbavatar` file (image, mask, parts, soft
  part settings, fill and the place of the background image, but not that image) and imported again as a new character, to back it up or move it to another computer.
  A 3D character's package contains the whole model (for MMD, FBX and Blender the converted one). Images (PNG, JPEG, WebP), `.vrm`, `.glb`,
  `.fbx`, `.blend` and `.pmx` models, a `.zip` with a `.pmx` or `.fbx` model and `.tbavatar` files can also be dropped on the Characters card of the Avatar page; that imports them like the Import buttons do.
- **Voice menu in the avatar window**: a speech-bubble button in the title bar opens the list of voices (up to 8 rows,
  scrollable); it is kept in step with the voice picker in the chat. Changing the voice while a reply is being spoken
  fades the old voice out and continues the sentence in the new one (the position in the sentence is estimated, so a
  word can occasionally be repeated or skipped).

### Downloads and how to remove them
Nothing large is bundled: you download what you use, and everything stays in
`%LOCALAPPDATA%\com.talkerbox.app`.

| What | Size | Download on | Remove |
|---|---|---|---|
| Kokoro voices (spoken replies) | about 350 MB | Speech page | "Delete files" on the Speech page |
| Kartoffel TinyVoca (spoken replies, German) | about 60 MB (28 MB ONNX model, 32 MB pronunciation data) | Speech page | "Delete files" on the Speech page |
| Language packs and extra voices | 1-330 MB each | Speech page | "Delete pack" / delete button on the Speech page |
| Speech input model (German or English) | about 45 MB each | Speech page | trash button next to the model on the Speech page |
| Smart select (MobileSAM + ONNX Runtime) | about 60 MB | mask editor or part editor | "Remove model…" on the Avatar page or the trash button in the Smart select bar |
| AI fill under moved parts (LaMa) | about 93 MB (plus 15 MB runtime if Smart select is not installed) | part editor, "Fill (AI)" | trash button next to "Generate with AI" |
| Face detection (MediaPipe face detector + landmarks) | about 5 MB (plus 15 MB runtime if Smart select is not installed) | part editor, "Face" | trash button next to "Detect eyes and mouth" |
| Mood detection: emotion encoder (multilingual-basic-emotions-base) | about 676 MB | Avatar page, "Mood detection" | trash button next to "Encoder (local)" |
| Mood detection: Gemma 4 E4B (`gemma4:e4b`, stored by Ollama) | about 6.6 GB | Avatar page, "Mood detection" | delete button on the Models page |
| Chat models | varies | Models page (through Ollama) | delete button on the Models page |

Settings are stored in `%APPDATA%\com.talkerbox.app\settings.json`.

### Privacy
All processing happens on your computer: the language model in your Ollama, speech in the bundled Kokoro or
Kartoffel TinyVoca engine, speech recognition in Vosk, Smart select in ONNX Runtime. Talkerbox only goes online to download files you ask for
(each Smart select, Kartoffel TinyVoca and emotion encoder file is checked against a fixed checksum) and, once at startup, to ask GitHub whether
a newer release exists (no personal data is sent; switch it off on the About page). With that switch on, installed speech model
files are also checked against the checksums this version expects (no network unless a file differs) and downloaded again
if a new Talkerbox version replaces them. An update is only downloaded when you click
"Update now"; the installer is checked against the SHA-256 that GitHub reports for it, but it is not code-signed. Microphone audio is never written to disk.

## Install

1. Install [Ollama](https://ollama.com) and pull a model (for example `ollama pull llama3.2`), or pull one later on
   the **Models** page.
2. Run `Talkerbox_<version>_x64-setup.exe` from the [releases](https://github.com/Grownz/Talkerbox/releases). It
   installs for the current user, without admin rights. Windows SmartScreen will warn because the installer is not
   signed ("More info" > "Run anyway").
3. Start Talkerbox, open **Speech**, download the Kokoro voice files (or, for German only, the Kartoffel TinyVoca
   files) and tick "Speak replies" in the chat.

To update later, use **Update now** on the About page (or in the notice at the top), or run the new installer over the old one.

Requirements: Windows 10 or 11 (x64) with the WebView2 runtime (preinstalled on Windows 11). Smart select also needs
the Microsoft Visual C++ Redistributable (x64), which most PCs already have.

## Build from source

All commands are PowerShell, run from the repository root unless a step says otherwise. The build downloads packages
from PyPI, npm and crates.io; it needs no model or voice files.

### Prerequisites

| Tool | Version | Used for |
|---|---|---|
| Windows 10/11 x64 | | the app is Windows-only |
| [Node.js](https://nodejs.org) + npm | 22.18 or newer (tested with 24.12) | frontend, Tauri CLI, tests (Node's built-in TypeScript type stripping) |
| [Rust](https://rustup.rs) | stable 1.92 or newer, toolchain `x86_64-pc-windows-msvc` (tested with 1.99) | backend |
| Visual Studio Build Tools | 2019 or 2022 with the "Desktop development with C++" workload | Rust linker; `lib.exe`, `dumpbin.exe` and `vswhere.exe` for the Vosk setup script |
| [Python](https://www.python.org) with the `py` launcher | 3.10 to 3.13 (kokoro-onnx 0.6.1 does not support 3.14) | building the TTS sidecar; fetching the Vosk runtime |
| WebView2 runtime | any current | running the app (preinstalled on Windows 11) |
| Ollama | any current | only at runtime |

### 1. Build the TTS sidecar (once, and whenever `tts-sidecar` changes)

```powershell
tts-sidecar\build.ps1
New-Item -ItemType Directory -Force app\src-tauri\binaries | Out-Null
Copy-Item tts-sidecar\dist\tts-sidecar-x86_64-pc-windows-msvc.exe app\src-tauri\binaries\ -Force
```

`build.ps1` creates `tts-sidecar\.venv` with the default `py -3` interpreter, installs the pinned `requirements-lock.txt`
(kokoro-onnx, tokenizers, PyInstaller, pytest, exact versions; with `--no-deps`, because the file lists every package) and writes a single-file exe of about 41 MB to `tts-sidecar\dist\`. It also
bundles the vendored `tts-sidecar\dizione` package (Kartoffel TinyVoca's German text front-end; no extra packages). Tauri bundles
`app\src-tauri\binaries\tts-sidecar-x86_64-pc-windows-msvc.exe`, so that file must exist. To build without spoken
replies, create an empty placeholder instead; the app then reports speech as unavailable:

```powershell
New-Item -ItemType Directory -Force app\src-tauri\binaries | Out-Null
New-Item -ItemType File -Force app\src-tauri\binaries\tts-sidecar-x86_64-pc-windows-msvc.exe | Out-Null
```

### 2. Set up the Vosk runtime (once, required for every build)

The app links `libvosk.dll` (speech input) from `app\src-tauri\vosk\`, and the installer bundles it, so both
`cargo` and `tauri build` fail without it. The script copies the four runtime DLLs out of the `vosk` 0.3.45 pip
package and builds the import library `libvosk.lib` with the MSVC tools:

```powershell
py -3 -m venv $env:TEMP\vosk-venv
& "$env:TEMP\vosk-venv\Scripts\python.exe" -m pip install vosk==0.3.45
app\src-tauri\vosk\setup.ps1 -From "$env:TEMP\vosk-venv\Lib\site-packages\vosk"
```

It ends with `Vosk runtime ready in ... (<n> exports)`. The venv is only needed for this step and can be deleted.

### 3. Install the frontend dependencies (once, and whenever `package-lock.json` changes)

```powershell
cd app
npm ci
```

All later steps need `app\node_modules`.

### 4. Run in development mode

```powershell
cd app
npm run tauri dev
```

This starts the Vite dev server on port 1420 (the port must be free) and the Rust app with hot reload for the
frontend.

### 5. Build the release installer

```powershell
cd app
npm run tauri build
```

The installer is written to `app\src-tauri\target\release\bundle\nsis\Talkerbox_<version>_x64-setup.exe` (NSIS, per-user
install, LZMA-compressed); the plain exe is `app\src-tauri\target\release\talkerbox.exe`.

### 6. Quality checks

```powershell
cd app
npm run check                                   # svelte-check + tsc
npm test                                        # frontend unit tests (node --test)
npm run build                                   # frontend production build
cd src-tauri
cargo clippy --all-targets                      # lints (must be warning-free)
cargo test                                      # Rust unit tests
```

`cargo test` prints one linker warning `LNK4199: /DELAYLOAD:libvosk.dll ignored` for the binary's test target; it is
harmless.

Optional end-to-end checks with real models (Vosk with a WAV file, Smart select, AI fill and face detection with the
downloaded models) are
described in [app/README.md](app/README.md). The sidecar has its own pytest suite, see
[tts-sidecar/README.md](tts-sidecar/README.md).

### Troubleshooting

- **`setup.ps1` cannot be loaded because running scripts is disabled**: run it as
  `powershell -ExecutionPolicy Bypass -File app\src-tauri\vosk\setup.ps1 -From "<path>\vosk"` (the same works for
  `tts-sidecar\build.ps1`).
- **Build error ``resource path `vosk/libvosk.dll` doesn't exist``**, or a linker error about `libvosk.lib`: step 2
  was skipped or failed.
- **Build error `"...binaries\\tts-sidecar-x86_64-pc-windows-msvc.exe" does not exist`**: step 1 (or the
  placeholder) is missing.
- **A build script panics with "Access is denied" (os error 5)**: a Talkerbox dev instance (or its
  `tts-sidecar.exe`) is still running from `target\debug` and the build cannot overwrite the sidecar copy; close it.
- **`setup.ps1` fails at `vswhere.exe` or `lib.exe`**: install the Visual Studio Build Tools with the C++ workload.
- **`build.ps1` fails while installing kokoro-onnx**: the default `py -3` is Python 3.14 or newer; install 3.12 or
  3.13 and make it the default (`py -0` lists the installed versions), then delete `tts-sidecar\.venv` and retry.
- **`npm test` fails with a syntax error on `.ts` files**: Node is older than 22.18.
- **Spoken replies are missing in the built app**: the sidecar in `binaries` is the empty placeholder; the Speech
  page shows which paths were checked.
- **"Speech input runtime missing"**: the Vosk DLLs are not next to `talkerbox.exe`; the build copies them into
  `target\<profile>\` and the installer next to the exe.
- **Smart select says it cannot load its runtime**: install the Microsoft Visual C++ Redistributable (x64), or remove
  the model on the Avatar page and download it again.

## Repository layout

| Path | Contents |
|---|---|
| [`app/`](app) | Tauri v2 app: Rust backend (`src-tauri/`), Svelte 5 + TypeScript frontend (`src/`), unit tests (`tests/`) |
| [`tts-sidecar/`](tts-sidecar) | Python TTS server (Kokoro and Kartoffel TinyVoca, local HTTP), built to a single exe with PyInstaller |

## Third-party notices

The full list with versions, copyright holders and licence texts is in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); the installer places a copy next to `talkerbox.exe`, and the
**About & licences** page (the "i" button at the bottom of the sidebar) lists the main components and opens it. In short:
the app includes three.js and three-vrm (both MIT) for the 3D characters and reimplements parts of NeDO (Apache-2.0) for their loose clothes, the installer ships the Vosk runtime (`libvosk.dll`, Apache-2.0) with MinGW runtime DLLs: `libstdc++-6.dll` and
`libgcc_s_seh-1.dll` (GPL-3.0 with the GCC Runtime Library Exception) and `libwinpthread-1.dll` (MIT-style licence),
and the TTS sidecar, a separate program the app talks to over local HTTP. The sidecar is a PyInstaller one-file
executable (bootloader GPL-2.0-or-later with the PyInstaller exception) built from kokoro-onnx (MIT), ONNX Runtime
(MIT), NumPy (BSD-3-Clause), Hugging Face tokenizers (Apache-2.0), the dizione German text front-end of Kartoffel TinyVoca (CC-BY-4.0; a commit there says Apache-2.0) and the Python
runtime (PSF-2.0) with espeak-ng (GPL-3.0-or-later) and phonemizer
(GPL-3.0-or-later), so the sidecar is distributed under the GPL-3.0; the app itself stays MIT.
Downloaded on demand, not bundled: the Kokoro model and voices (Apache-2.0), the Kartoffel-TinyVoca-v0.1 model by
SebastianBodza (CC-BY-4.0; its ONNX files are converted and modified by Talkerbox) with its pronunciation data (a lexicon that seems to be built from Wiktionary, CC BY-SA; the model repository names no source, so its terms are unverified), the
Vosk small models (Apache-2.0), and for
Smart select ONNX Runtime 1.31.1 (`onnxruntime.dll`, MIT) and the MobileSAM ONNX export from `Acly/MobileSAM` on
Hugging Face (MobileSAM weights and the Segment Anything mask decoder Apache-2.0, export repository MIT), and for the
AI fill the LaMa inpainting model (Apache-2.0) as exported by the OpenCV Zoo (`opencv/inpainting_lama`, Apache-2.0),
and for face detection the MediaPipe BlazeFace and Face Mesh V2 models (Apache-2.0) as ONNX conversions from the
`fernandotonon/QtMeshEditor-blazeface-onnx` and `-facemesh-onnx` repositories on Hugging Face (Apache-2.0), and for
mood detection the emotion encoder `Horizon-Labs/multilingual-basic-emotions-base` (Apache-2.0) and Gemma 4 E4B
(Apache-2.0, pulled by Ollama). Flags from
[flag-icons](https://github.com/lipis/flag-icons) (MIT); chat replies are rendered with
[markdown-it](https://github.com/markdown-it/markdown-it) (MIT; its `entities` tables BSD-2-Clause).

## Security

Please report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
