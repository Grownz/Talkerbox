# Changelog

All notable changes to Talkerbox. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
versions follow [Semantic Versioning](https://semver.org/) (pre-1.0: minor versions may change behaviour).

## [Unreleased]

### Added

- 3D characters play recorded brows, eyes, cheeks, mouth corners and head movements for each mood (VRoid models, models with ARKit or OpenXR face shapes and two other morph naming schemes; other models get the head movement only). Jaw and lips stay with the lip sync. "Face animations" on the Avatar page, or a drop on Characters, adds your own `.json` animations, also idle ones.
- 3D characters gesture with arms, head and chest when a mood sets in, and wave when a spoken sentence greets.

### Changed

- 3D models may have up to 4,096 joints in one skin, and MMD models up to 4,096 bones (before: 1,024).

## [0.15.0] - 2026-12-25

### Added

- Textile simulation for loose clothes of 3D characters (Edit model, "Loose clothes"): chosen parts of a model hang, swing and stay outside the body, in the avatar window and docked. Two sliders set how far down a part is held to the body and from where it hangs freely. Off by default; meant for long dresses and wide skirts, tight clothes look better without. Needs a graphics card with WebGPU and draws the figure a few hundredths of a second later. Without WebGPU, or when the graphics card is too slow, the clothes follow the bones as before. The choice is part of a `.tbavatar` export.
- "Cloth-Simulation" in the Graphics menu switches the textile simulation off for all characters; Edit model marks parts whose name sounds loose as suggested.

### Changed

- Soft-body physics: swinging zones of the kind "Bust" now shift, lean and deform instead of only turning, and two opposite zones touch instead of passing through each other. Skin and the clothes over it move together. Existing zones and the stiffness and damping sliders apply as before. A model's own bones for these parts swing as before without a zone; in models other than VRM, a zone replaces them on its side.

### Fixed

- 3D characters: skin no longer shows through clothes that cut up to 7 mm into the body in the model file. Such skin is moved in to 3 mm under the clothes; skin without clothes over it does not change. Existing characters need no new import.

## [0.14.0] - 2026-12-24

### Added

- 3D characters gesture with their arms and hands while idle and thinking, from clips made of pose videos; the arms are bent around each figure's own body.
- "Show FPS" in the Graphics menu shows the frame rate of the avatar, docked and in its window.

### Changed

- The docked avatar draws at 30 frames per second, also while idle (before: about 15 when idle).

### Fixed

- Figures with a Blender Auto-Rig Pro skeleton move their arms, legs, spine and head.
- Swinging hair lies on clothes, arms and hands instead of going through them.

## [0.13.1] - 2026-12-23

### Changed

- The avatar window draws 2D characters at no more than 60 frames per second, like 3D characters.
- Mood detection with Gemma or the encoder runs only while an avatar is shown. For an avatar opened while a reply is being spoken, the sentences already queued have the mood of the built-in word list.
- 3D characters, docked: the shadow map is no larger than the small view can show, which uses less graphics memory at the High preset.
- 3D characters: while effects of the graphics menu that need extra passes are on, the canvas is created without its own antialiasing, as the picture is smoothed before it gets there. Switching all of them off loads the character again once.
- 3D characters, Ground shadow: no shadow samples are taken where the shadow has faded out.
- Speech is reported ready up to 0.25 seconds earlier after the speech engine has started.

### Fixed

- The speech engine left a folder of about 100 MB (`_MEI…`) in the Windows temp folder each time it was ended abruptly. It now unpacks into `tts-tmp` in the app data folder, and leftovers there are removed at the next start of speech. Folders from earlier versions in the temp folder are not touched. With non-ASCII characters in the path of the app data folder, or for a second running Talkerbox, the Windows temp folder is still used.

## [0.13.0] - 2026-12-23

### Added

- Graphics menu, Anime look: glTF, FBX, Blender and MMD characters are drawn with the MToon toon material of VRM models and with outlines; the model file is not changed and switching it off brings back the own materials. The "Outline" setting in Edit model now also applies to these characters while it is on. VRM characters do not change.
- Graphics menu, Ground shadow: the figure's own soft shadow on the floor, from the main light, instead of the round one under the feet. It follows the animation and the shadow strength of the character. With the main light lower than 10 degrees the round shadow stays.
- Graphics menu, Light wrap: a slider that lets the colour of the background (app theme, green screen or the average colour of the background image) bleed onto the edges of the figure. On a green screen this makes keying harder.
- Graphics menu: ambient occlusion, contact shadows and contact-hardening shadows, and skin glow and hair highlight for 3D characters. Skin glow and Hair highlight apply to materials whose English or Japanese name says skin or hair; Edit model lists the recognised ones. Model files are not changed.
- Background image for the avatar: while Background is Transparent, the Avatar card offers a picture (PNG, JPEG or WebP, max 20 MB and 8192 px per side) that is shown behind every character, in the avatar window and docked. Its size (25 to 400 %) and position are set per character in Edit model and Edit parts, with sliders or by dragging and the mouse wheel in the preview, and are part of a `.tbavatar` export; the picture itself is not. The other background modes do not show the image but keep it.

### Changed

- The graphics preset High now also turns on the ground shadow, ambient occlusion (50 %), contact shadows (40 %) and contact-hardening shadows, so it looks different and needs more graphics power than in 0.12.0. Anime look, light wrap, skin glow and hair highlight are in no preset.

## [0.12.0] - 2026-12-22

### Added

- Graphics menu for 3D characters: a "Graphics" button next to the "Avatar window" switch opens settings that apply to the avatar window, the docked view and the Edit model preview alike, take effect at once and are saved with the other settings. Presets Off (default, the picture as before, without extra passes), Low, Medium, High and Custom. Settings: edge smoothing (FXAA or SMAA, on top of the multisampling), supersampling (1.5x, 2x; docked the picture stays at no more than 1.5x), anisotropic texture filtering, shadow map resolution (1024, 2048, 4096), sharpening, bloom, tone mapping (Neutral, AgX, ACES) with exposure, generated surroundings for the light and reflections of PBR materials (Room, Studio, Sunset, Neon) and colour looks (Warm, Film, Pastel). The background stays transparent with every effect.

### Changed

- 2D characters with a head part, or eyes and mouth, now show head and chest in a square or wide avatar window or dock, and the whole figure in a tall one, like 3D characters.

## [0.11.0] - 2026-12-22

### Added

- 3D characters (VRM 0.x and 1.0, and rigged glTF models as `.glb`). "Import 3D model…" on the Characters card, or dropping a `.vrm`, `.glb`, `.fbx`, `.pmx` or `.zip` file on it, adds a model; the file is checked in Rust before it is stored (binary glTF structure, size and count limits, no external files or data URIs; models with Draco, Meshopt or KTX2/Basis compression are refused). The list shows a 3D badge and a Licence panel with the author and the licence terms in plain words, plus warnings such as a required credit; links are shown as text. Exporting a 3D character puts the model into the `.tbavatar` file; if its licence does not clearly allow sharing the model, a Yes/No question comes first. The avatar window and the docked view show the model with three.js and three-vrm: MToon toon shading with outlines, three lights and a soft shadow under the feet. The figure breathes, blinks, sways and looks at the camera; it lip-syncs with the model's mouth shapes (aa, ih, ee, oh, ou from the loudness and the mouth shape of the speech), shows the emotions with its happy, sad, angry and surprised expressions (blinks do not close eyes a mood already narrows; while the mouth speaks the mood fades by up to 70 %, and for moods whose mouth morphs can be told apart, such as VRoid models, the mood's own mouth shape is held back while speaking and returns within about half a second, while the eyes and brows keep the mood), tilts its head and looks up while thinking, and moves its arms and elbows with the speech gestures (limited so the arms do not cut into the body). It shifts its weight from leg to leg with bending knees while the feet stay exactly where they are (two-bone IK; also while the window is dragged; models without complete leg bones, or whose leg mesh does not hang on them, move as a whole); expressions a model does not have are skipped. Spring bones (hair, clothes) swing when the avatar window is dragged, also for chains the model simulates relative to a center bone, in steps of at most 1/60 s so the docked view (15-30 fps) swings like the window; two sliders on the Avatar page, shown while a 3D character is active, scale the model's own stiffness (0-200 %) and damping (10-200 %, so the swinging always comes to rest; default 100 % each; settings `avatar3dStiffness`, `avatar3dDamping`), and Edit model can give a character its own values instead (`look3d.springs`). For models without spring bones see "Swinging parts" below. A tall view shows the whole figure, a squarer one the head and chest. "Edit model" opens an editor with a live preview (talking test, blink and mood sliders): it chooses which of the model's expressions drives each mouth shape, the blink, each mood and, for models without lookAt, looking up (auto-detected from VRM 1.0 presets, VRM 0.x names and single Oculus/ARKit-style names; "None" switches a part off; parts without an expression are flagged), and sets the light (Neutral, Warm, Cool or Dim, direction, height, strength, ambient light), outline and shadow (both on by default; shadow strength), the camera (auto, head and chest or whole figure; zoom 50-200 % with the slider or the mouse wheel, height and sideways position with sliders or by dragging the preview) and the size of the spring-bone colliders (100-125 %). These settings are stored per character as `look3d` in `rig.json`, clamped on load, save and import, and travel in `.tbavatar` packages; saving updates the avatar window and the docked view. The 2D mask, parts and fill editors are not offered for 3D characters. Rendering is capped at 60 fps and pauses while the view is hidden or minimised; the 3D code is a separate chunk loaded only when a 3D character is shown. Without hardware WebGL (no WebGL or a software renderer) or when the model cannot be loaded, the demo figure is shown with a notice giving the reason. New commands `avatar_import_model`, `avatar_model_info` and `avatar_model` (the model file of a 3D character; also granted to the avatar window as `allow-avatar-model`); `avatar_export` takes `acknowledgedRights`. Skeletons whose bone names say nothing (auto-riggers such as Hunyuan3D write `bone_0` …) get their humanoid bones from the skeleton's shape for every plain glTF, MMD and FBX model (an upright two-legged figure facing the viewer; fingers, tails, ears and hair chains are told apart; four-legged figures and tiny skeletons are not guessed); Edit model says when bones were guessed and has a Bones section to choose the joint for the hips, spine, chest, neck, head, upper arms, forearms and hands, stored as `look3d.bones` (checked like the expression choices).
- Preview images for 3D characters without a thumbnail of their own (glTF, FBX, MMD, VRM without one): rendered right after the import (head and shoulders, rest pose, neutral face, transparent background) and stored as the character image, so the Characters list and `.tbavatar` exports show it; if it cannot be rendered the placeholder stays. "Update preview image" in Edit model stores the current preview as the picture.
- Rigged glTF models (`.glb` without VRM data; the content decides, not the extension; `.gltf` files with separate data are refused with a hint): a skinned mesh is required. Humanoid bones are recognised by name (Mixamo with any `mixamorig` prefix, Ready Player Me/Avaturn, VRoid `J_Bip_`, Unreal mannequin, Blender Rigify `DEF-`, generic Left/Right and .L/.R/_L/_R names); unrecognised head or arm bones do not move and are listed in Edit model. Morph targets become expressions (one per name across meshes) and are auto-mapped like VRM expressions, now also for VRoid `Fcl_*` names (also with a mesh prefix) and ARKit `mouthFunnel`/`mouthPucker`. The arms are lowered from whatever rest pose the model has (T-pose, A-pose or hanging) to the same angle as VRM models. Such models use their own PBR materials with a generated room light, have no outline or eye bones (thinking tilts the head), and no thumbnail of their own (a preview image is rendered). Their licence is read from `asset.copyright`, `asset.generator` and the `title`/`author`/`license`/`licenseUrl`/`source` extras (Sketchfab, Blender); only an unambiguous Creative Commons id (CC0, CC-BY, CC-BY-SA; NC or ND count as not shareable) sets the permissions, so other models ask before export. Stored and exported as `model.glb`.
- MMD models (`.pmx`, PMX 2.0 and 2.1): import the `.pmx` (its textures are read from its folder and subfolders only; paths that leave it, absolute, drive, UNC or device paths are refused) or a `.zip` holding one (read in memory, not unpacked; at most 2,000 entries and 200 MB read). The model is converted once, at import, into a rigged glTF model (`mmd.glb`, format `pmx`), so it is rendered, exported and re-imported like a `.glb`: standard Japanese and English MMD bone names and morph names (あ い う え お, まばたき, 笑い, 怒り, 悲しい/困る, びっくり/驚き) are recognised, group morphs of vertex morphs work, the arms are lowered from the A-pose and the figure faces the camera at its real height (1 MMD unit = 8 cm). BMP, TGA, TIFF and GIF textures are converted to PNG (new dependency: the `image` crate with only these decoders, under size and memory limits); PNG, JPEG, WebP and AVIF are kept; missing or unusable textures (for example DDS) are listed with the reason in the Licence panel and in Edit model. The model comment, where MMD models state their terms of use, is shown in the Licence panel, every permission counts as not stated and exporting always asks. Not supported: toon and sphere textures, outlines, rigid-body physics, IK, bone/material/UV morphs, `.pmd`, `.vmd` and `.vpd` (refused with the reason). New limits: 1,000,000 vertices, 5,000 morphs, 4,000,000 morph offsets, 256 MB decoder memory per converted texture.
- FBX models (`.fbx`, binary FBX 7.1 to 7.7): import the `.fbx` (external textures from its folder and subfolders only, by the same path rules as MMD) or a `.zip` holding one (a zip with both a `.pmx` and an `.fbx` is refused). Rust checks the whole node tree first (record layout, the closing record and footer, nesting depth, node, value and embedded image counts, every compressed array inflates to exactly its declared size, at most 512 MB unpacked; ASCII FBX and versions before 7.1 are refused with the reason, as are models without a skin) and reads the textures; the main window then converts the scene with three.js's FBXLoader and GLTFExporter (a separate chunk loaded only for an FBX import; no texture is decoded there), and Rust puts the textures in, checks the result like any `.glb` and stores it as `fbx.glb` (format `fbx`; the original is not kept). The file's unit and up axis are applied and the figure is turned to face the camera by its skeleton (quarter turns only); Phong/Lambert materials become plain PBR materials (colour, opacity, sides); blend shapes become expressions (a `blendShape1.` style prefix is dropped when the names stay unique); lights, cameras and animations are dropped. Bone names of 3ds Max Biped (`Bip001`) and Maya HumanIK (`Character1_`) skeletons are now recognised too. The title, author, comment and the exporting application are shown in the Licence panel; every permission counts as not stated, so exporting asks. New commands `avatar_fbx_source` and `avatar_fbx_finish` (main window only).
- 3D models without expressions of their own: Edit model shows a Face parts section where the eyes and the upper and lower lip (brows, mouth corners and mouth centre optional) are marked on the model in the preview (click to place, drag to move). From these landmarks the mouth shapes, blink and the moods joy, sadness, anger and surprise are generated as morph targets when the model loads, with the same brow, lid, cheek and lip movements as the 2D face warp; the blink closes the eyes completely onto a drawn lid line, and the lips part: the mesh is cut along the whole lip line from corner to corner and a rounded dark mouth cavity shows through the opening; they are stored as `look3d.face` (checked in Rust and TypeScript) and travel in `.tbavatar` packages.
- A progress bar with flames, sparks and a running commentary in the Characters card while a 3D model is imported.
- Hair, ears, tail and bust also swing on 3D models without spring bones ("Swinging parts" in Edit model). Bone chains of glTF, FBX, Blender and MMD models whose names say hair, tail, ear, bust, skirt or ribbon (English or Japanese) are found and swing by themselves, with one switch per character. For parts without bones, zones of the kind Hair, Ear, Tail or Bust are placed with two clicks on the preview; the skin they move is shown in blue, a slider sets the size, and Mirror adds the other side (up to 16 per character, exported with it). "Turn view" turns the preview around the figure and "Nudge" gives it a push. VRM models keep their own springs.
- AVIF textures (`EXT_texture_avif`) in VRM and glTF models; their size is read from the AVIF header and counted in the texture limits.
- Limits of a 3D model: 200 MB file, 16 MB glTF JSON, 1,000,000 triangles, 1,024 joints per skin, 10,000 nodes, 2,000 meshes, 1,000 materials, textures and images, 64 MB per embedded image, 8192 px per texture side and about 1 GiB of estimated graphics memory for all textures (read from the image headers), 512 MB for mesh data the renderer has to allocate itself; every accessor must lie inside its data. Exporting streams the package to a temporary file next to the target, so a large model is not held in memory.
- Images (PNG, JPEG, WebP) and `.tbavatar` files can be dropped on the Characters card of the Avatar page; they are imported like the two Import buttons do it, and the card is outlined while a file is dragged over it.
- A speech-bubble button in the avatar window's title bar opens a drop-down (up to 8 rows, scrollable) of the active voices. It is synchronised with the voice picker in the chat. The window may only send a plain voice id, which the main window accepts only if it is in the chat's voice list (new permission `allow-puppet-set-voice`).
- Changing the voice while a reply is being spoken: sentences not yet heard are synthesised again with the new voice, and in the sentence being spoken the old voice fades out over 100 ms while the new one fades in and continues from the estimated word position. The lip movement follows the new audio.
- 3D characters shadow themselves: the key light casts real shadows of the hair, arms and clothes onto the model. "Shadow strength" in Edit model sets both the shadow under the feet and this self-shadow; switching the shadow off removes both. Adds well under a millisecond per frame.
- Blender files (`.blend`) can be imported as 3D characters with an installed Blender 2.80 or newer (not included). Talkerbox finds Blender in the usual install folders or uses the `blender.exe` chosen in the new Blender card on the Avatar page (setting `blenderPath`), asks for confirmation before each `.blend` import, starts it in the background with scripts in the file switched off, and converts the figure to a rigged glTF model, stored as `blend.glb` (the `.blend` is not kept; `.tbavatar` packages carry the converted model). Missing external textures are listed; a file without an armature with skin weights is refused with a hint how to rig it; a conversion is stopped after 10 minutes. Without Blender, the card says so and links to blender.org/download. Shader node groups are reduced to a plain material with their colour texture, tint and normal map; materials that cannot be translated are shown plain and listed. Large textures are scaled down (768 MB of graphics memory in total). "Bake complex materials" (switch in the Blender card, setting `blenderBake`, on by default) renders materials that glTF cannot describe into textures with Cycles, at most 2.5 minutes per file. Particle hair and hair curves become ribbons (at most 150,000 triangles). Modifiers are applied with the shape keys that move the head kept as expressions. What was simplified or left out is said after the import and in the Licence panel. New commands `blender_status` and `set_blender_path`.
- Bone names of Daz and Character Creator skeletons are recognised, and the shape guess now also reads skeletons whose legs hang under a separate pelvis bone. The automatic expression choice knows the names of Daz, Character Creator and MetaHuman.
- "Parts / outfit" in Edit model: a drop-down with a checkbox per mesh (filter, Select all, Select none) shows and hides parts of a 3D character, for example alternative clothes, in the preview, the avatar window, the docked view and the preview image. Objects hidden in a Blender file are imported switched off. Only whole meshes can be switched. Stored as `look3d.hidden`.
- After importing a glTF, FBX, Blender or MMD model, the Characters card names the essential bones (head, upper arms, forearms) that were not recognised and points to Edit model, Bones.

### Fixed

- The avatar window can no longer be made narrower than its title bar symbols need (230 px); its minimum height is the same value (it was 160 x 120). A saved smaller size is raised on the next start. The title bar buttons stay at the right edge in narrow windows.
- The docked avatar no longer flickers while the window is resized: the figure is painted again immediately after each size change.

### Security

- `.blend` import: OSL shader scripts in the file no longer run, and images and other files outside the folder of the `.blend` file (network paths too) are not read, but listed as missing. Libraries a file links to are still read by Blender when it opens the file. A Blender file is only opened if its name ends in `.blend`.

## [0.10.1] - 2026-12-18

### Added

- A volume wheel for the spoken replies to the right of the send button: scroll it, drag it up or down, or use the arrow keys. It also changes speech that is already playing, and the level is kept between sessions.

### Fixed

- Speech input no longer stops with "A buffer underrun or overrun occurred" when the microphone driver reports a short audio glitch.

## [0.10.0] - 2026-12-18

### Added
- **Mood detection choices** on the Avatar page: besides the built-in word list, the mood of each spoken sentence can be
  read by Gemma 4 E4B through Ollama (`gemma4:e4b`, 6.6 GB, about 7 GB of VRAM next to the chat model) or by a local
  emotion encoder (multilingual-basic-emotions-base, Apache-2.0, about 676 MB, runs on the CPU in the speech engine).
  One detector is active at a time; both are optional downloads with progress, cancel and (encoder) removal. A
  sentence is classified while it is synthesised; without an answer by the time it plays, the word list decides.
- Speech engine: `POST /emotion` endpoint and `--emotion-dir` option; the build adds the `tokenizers` package.

### Changed
- Gemma mood requests run one at a time, are dropped for sentences that already played or after Stop, and Gemma stays
  loaded in Ollama for 60 seconds instead of 5 minutes. The emotion encoder is unloaded from memory after a minute
  without requests.
- A limb's bend at an elbow or knee is limited to the largest angle at which its strip does not fold; short, wide limbs
  bend less than 150 degrees.

### Fixed
- Less work per frame in the avatar: mesh drawing, soft part simulation and joint chains no longer allocate temporary
  data every frame, and the editor re-cuts the texture of only the part that changed.
- The hole under moving parts is grown in constant time instead of one pass per pixel of radius.

## [0.9.0] - 2026-12-18

### Added
- **Facial expression**: the avatar's brows, lids and mouth corners follow the mood of the spoken text (joy, sadness,
  anger, surprise, thinking), as a soft warp of the picture. New part roles "Left brow" and "Right brow" (Face
  detection adds them on photos; without them a brow is assumed above each eye), and mood sliders in the preview.
- **Expression settings** on the Avatar page: an Expression slider (0 % turns the facial expression off; mouth,
  blinking and gestures stay) and an intensity slider per emotion, with Reset. Changes show live and are saved.
- **Soft parts** for the avatar: mark hair, ears, lashes or a soft body in the part editor and they bend and swing
  (a bendable mesh driven by a spring simulation). Presets with stiffness, damping, reach and segments, a Sway slider
  and a Nudge button in the preview. They lag behind the figure's sway, its breathing and the bob with the speech, and
  swing when the avatar window is dragged. Up to 16 per character.
- The avatar breathes and bobs a little with the syllables and the energy of the speech.
- **Elbows and knees**: "Add elbow" / "Add knee" in the part editor gives an arm or leg a joint (a draggable orange
  marker); the limb then bends there smoothly and the hand follows the forearm. Bend sliders and the demo in the
  preview; while speaking the elbows flex a little and the knees bend with the weight shift.
- **Export and import of characters** (Avatar page): a `.tbavatar` file holds image, mask, parts, soft part settings and
  fill, and is imported again as a new character.

### Changed
- Limbs, hands and soft parts have a faded edge, so no thin line shows at the joint between two parts.

### Fixed
- Fill under moved parts: the area is grown as far as the part's faded edge reaches, so a polygon traced slightly inside
  the figure no longer leaves a rim of the old picture or a smudged fill. The AI fill no longer shows pale streaks along
  the outline and in narrow gaps (the picture's background no longer reaches the model, and its colours are used only
  where the figure covers the pixel); generate the AI fill again to get the full effect.

## [0.8.4] - 2026-12-18

### Added
- **Loading bar in the chat's model field**: while Ollama starts and while the selected model is loaded, the field shows
  an animated bar with the progress in percent. Neither Ollama nor the models report real progress, so the figure is an
  estimate from the time elapsed (learned from the previous load of the same kind in this session). The selected model
  is now loaded into memory as soon as Ollama runs and whenever another one is chosen, so the first reply starts at once.

### Fixed
- In German speech, a list number at the start of a line ("1. Öffne ...") is read as "Erstens, Öffne ..." (up to ten,
  then as a number), and a number that ends a sentence ("Kapitel 3. Dann ...") as a cardinal; since 0.8.3 both were
  read as ordinals ("erster", "dritter").
- Very long digit strings (IDs, hashes) in a spoken text are read digit by digit instead of taking seconds to spell out.
- Two language-pack installs with the same name at the same time can no longer end up in one folder.

### Changed
- Dependency `cookie` (pulled in by Tauri) updated to 0.18.4, which closes a Dependabot alert that did not affect
  Talkerbox (it concerns processes that fork, which Windows has none of).

## [0.8.3] - 2026-12-17

### Fixed
- Spoken replies are no longer cut after German abbreviations ("z. B.", "d. h.", "ca."), list numbers ("1.") and
  ordinals ("am 3. Mai"): they were read as separate, broken-sounding pieces.
- Docking or undocking the avatar, opening it, or recreating its window (transparency change) in the middle of a
  spoken reply no longer stops the mouth: the new view picks up the sentences still playing.
- The avatar in its own window no longer jumps up and shrinks when the opacity is set to 100 %: the room for the
  title bar is always reserved, also while the bar is faded out.
- The chat no longer jumps back to the end while a reply streams in after you scrolled up to read.

### Changed
- Settings, status and character commands run off the window thread, so a slow disk or folder cannot freeze the window.
- The startup check of installed speech files does not read them again while their size and date are unchanged.
- Checksums are computed with full speed optimisation in release builds.
- The avatar's mouth shapes are computed about 2.5 times faster, so a sentence starting to speak causes no frame drop.
- The Ollama output view draws at most the newest 1000 lines, and the app only sends log lines to it while it is open.
- A spoken sentence's audio is copied once less on its way to the window.
- A hidden or minimised avatar no longer collects finished sentences in memory.

## [0.8.2] - 2026-12-16

### Added
- **Speech model files update themselves**: at startup (with the "Check for updates at startup" switch) installed Kokoro
  and Kartoffel TinyVoca files that no longer match what this Talkerbox version expects are downloaded again. Nothing
  happens, and nothing is downloaded, when they match.
- The system prompt text field turns red and shakes when you try to type or paste past the 4000 characters.

### Fixed
- Deleting a model also removes its system prompt.
- The installer downloaded for an update is deleted at the next start once that version is installed.

### Changed
- Licence notices: the Kartoffel TinyVoca pronunciation lexicon seems to be built from Wiktionary data (CC BY-SA), while the
  model repository names no source for it; the notices now say that its terms are unverified and that Talkerbox only
  downloads it unchanged.

## [0.8.1] - 2026-12-16

### Fixed
- **Kartoffel TinyVoca voices have the right kind**: many voices were labelled with the wrong gender (and the "studio"
  voices none). Every voice is now grouped as female, male or studio, and shows one characterising word in the voice
  picker (for example "Radio6"), both assigned by listening; the voices of a group are sorted by that word and the model's ids are not shown. Voice ids are unchanged, so your chosen voice stays.

## [0.8.0] - 2026-12-16

### Added
- **Updates**: Talkerbox checks GitHub for a newer release when it starts (switch it off on the About page) and when you
  click "Check for updates". A newer version shows a notice with "Update now": the installer is downloaded, checked
  against the SHA-256 GitHub reports, started, and Talkerbox restarts with the new version. The installer is not
  code-signed.

## [0.7.1] - 2026-12-16

### Added
- **System prompt per model**: a button next to the model picker opens a dialog to choose "No template" or one of
  three templates (Friendly chat partner, Spoken replies, Critical thinker) and add your own text (up to 4000
  characters). Each model keeps its own choice; it is sent with every message from the next one on and is not shown
  in the chat. A dot on the button shows that the selected model has a prompt.

## [0.7.0] - 2026-12-16

### Added
- Ollama server output: lines show their level (ERROR, WARN, INFO, DEBUG) as a coloured text label and a short HH:MM:SS
  time (full timestamp on hover), with level filter chips, a search box with match count and highlighting, a Raw toggle
  for the original lines and a Copy button for the shown lines. The controls only change the view; nothing is sent to
  the server.
- Ollama server output: topic groups (Talkerbox, Start & config, GPU & memory, Model loading, Model details, Generation,
  Requests, Status checks, Other) with line counts and Overview / Loading / All presets, combined with the level chips
  and search. Runs of lines hidden by a topic collapse into one "N lines hidden" button that shows that topic; status
  checks and model details start hidden. Bare `Error:` start-up failures now count as errors.
- **Kartoffel TinyVoca**, a second speech engine: a small German model (Kartoffel-TinyVoca-v0.1 by SebastianBodza,
  CC-BY-4.0) with 74 voices (female, male, studio), about 60 MB of files downloaded on request with fixed checksums, or
  used from an existing folder. It runs in the same sidecar on ONNX Runtime and NumPy (no espeak); long text is split
  into chunks the model accepts. One engine is active at a time: its voices are the ones in the voice picker, and
  switching restarts speech if it is on. A stored voice the new engine does not have falls back to its default voice
  (`af_heart` or `m10`). The sidecar takes `--engine tinyvoca --tinyvoca-dir <dir>`; the Kokoro arguments are unchanged.

### Changed
- The Speech page is split into tabs: Kokoro (model, featured and installed language packs, voices from a link, custom
  voices), Kartoffel TinyVoca, and Speech input (Vosk). Each engine tab shows whether it is the active engine and can
  make it active. Arrow keys, Home and End move between the tabs.

## [0.6.2] - 2026-11-14

### Added
- **Always on top**: a pin button in the avatar window's title bar (between dock and minimise) keeps the window above
  other windows; the choice is saved.
- **Opacity slider in the avatar title bar**, in the middle of the bar and in sync with the slider in the Avatar menu.
  The bar still fades out on a transparent background and stays visible while the slider is used.

### Changed
- Avatar lip-sync: the mouth moves 60 ms ahead of the sound, as real lips do; playback timing on the shared clock is
  unchanged.
- Avatar lip-sync: the lips close briefly for P, B and M, found in the sentence audio (a 30-120 ms closure with a voiced
  hum or a release burst). The sentence event carries an optional `close` array; older senders keep working.
- Avatar blink: the eyelids close together, the upper lid travelling 2/3 of the way and the lower lid 1/3. This applies
  to every character and the demo figure; the eye pivot no longer affects the blink.
- Avatar blink timing is more human: gaps follow a lognormal spread (mostly 2-6 s), about one blink in ten is a quick
  double blink, the eyes also blink when a sentence finishes (never within 1 s of the previous blink), and the lids
  close faster (65 ms) than they open (125 ms).

## [0.6.1] - 2026-11-14

### Fixed
- A `settings.json` that cannot be read is kept as `settings.json.bad` instead of being overwritten with defaults.
- One wrongly typed setting in `settings.json` no longer resets all the others; only that setting gets its default.
- A broken voice file with a huge hidden entry no longer crashes speech start.
- Speech input can no longer keep listening after leaving the chat during its start-up.
- A speech input model can no longer be removed or replaced while speech input is starting with it.
- An interrupted download that no longer matches the file on the server is not installed; a complete one is still
  recognised when the server does not report the file size on resume.
- Dictated text that ends while a reply is still being written is no longer left unsent in the input box; it is queued
  and sent when the reply is done, as in continuous listening.
- No more "Speech failed" message after switching speech off while a sentence was being synthesised.
- Avatar images, character thumbnails and AI-fill images are freed when loading is overtaken, fails or the view closes
  (docking or undocking during a load could keep up to 20 MB per image in memory).
- Speech input models, the default Kokoro voice files and the featured German voice packs are checked against a fixed
  SHA-256 before they are kept; a corrupted or changed download is deleted and fails with a clear message.
- Smart select, AI fill and face-model downloads no longer leave a file that only looks complete if the app is closed
  during the checksum check.
- Featured voice packs download from a fixed HuggingFace revision, so an upstream change cannot swap the files.
- The Kokoro file download only accepts .onnx and .bin links, and the GGUF import only accepts .gguf links.
- Starting a new GGUF import deletes leftovers of earlier aborted GGUF downloads, so they no longer fill the disk.
- The speech sidecar picks its own port and holds it exclusively, so no other program can listen on it (takes effect
  with a rebuilt `tts-sidecar.exe`).
- A voice pack whose model fails to load is no longer retried on every sentence (which blocked the default voices);
  it is retried once the pack file changes or the app restarts. Stalled sidecar requests time out after 30 s.

### Changed
- Dragging a slider saves the settings once at the end instead of on every step; changes still show immediately.
- The speech sidecar build installs the pinned packages from `requirements-lock.txt`.

## [0.6.0] - 2026-11-13

### Added
- **Dock the avatar into the main window**: a new button in the avatar window's title bar moves the avatar into the
  left sidebar, above the Ollama status, scaled to the sidebar width (also on the narrow icon rail). It keeps talking,
  blinking and moving, uses the sidebar background, and stops drawing while the app is minimised. Double-click it (or
  focus it and press Enter) to open the avatar window again where it was. A docked avatar is restored at the next
  start; the Avatar switch hides it.
- **Markdown in chat replies**: replies that use Markdown are shown formatted: headings, bold and italic, lists,
  quotes, inline code, code blocks (monospaced, scroll sideways, with a Copy button), tables (scroll sideways) and
  rules; plain replies stay plain text. The reply is untrusted model output: HTML in it is shown as text, links show
  their address and are never opened, and images are shown as their description, so nothing is loaded. While a reply
  streams it is redrawn at most about every 90 ms (markdown-it 15.0.3, MIT).
- **Docking makes room**: docking the avatar (or starting with a docked avatar) grows the main window, if needed, to
  show the full-width sidebar with all labels and the whole avatar (at least 1289 px wide; the height follows the
  sidebar). It only grows, stays within the screen (moving the window if needed) and leaves maximised and fullscreen
  windows alone.
- **Thinking models**: models that reason before answering (e.g. Qwen3.5) no longer leave the chat blank while they
  think. The reply shows "Thinking… N s" with the reasoning as it arrives; once the answer starts it collapses to
  "Thought for N s", which you can expand again. The reasoning is plain text: it is never read aloud and never sent
  back to the model. Older-style `<think>…</think>` tags at the start of a reply are split off the same way.
- **Thinking switch**: for models that support thinking (as reported by Ollama), a "Thinking" button next to the
  model picker turns it off, so answers (and speech) start right away. The choice is saved.

### Changed
- **App icon**: the program, taskbar, title bar and installer icon is now the blue sound-bars logo shown at the top of
  the sidebar (was a chat bubble). At 16 to 24 px it shows only the three bars, heavier, so it stays readable.
- **Speech skips more Markdown**: bare URLs, link and image targets, HTML tags, list bullets, rules and table
  separators are no longer read aloud.
- **Avatar window title bar**: the avatar window has its own title bar (dock, minimise, close; drag it to move the
  window, the edges still resize it). With a transparent background below 100 % opacity the title bar fades out and
  comes back while the mouse is over the window.

### Fixed
- **Ollama box in a narrow sidebar**: the "Path…" button no longer sticks out of the Ollama box at some window widths.
  "Log" shrinks to its icon when both labels do not fit, and a long status such as "Running (external)" with the
  version ends in an ellipsis instead of overflowing.
- **Docking the avatar left stray avatar windows behind**: after the dock button closed the avatar window, a settings
  update could open a new one (showing the demo figure) next to the docked avatar, and every further update added
  work. Option changes now only recreate a window that is open (new `puppet_retransparent`), and a window that
  opens while the avatar is docked is closed again.
- **Chat became very slow with the avatar docked**: every keystroke, streamed token and status update re-ran an
  options effect that the docked avatar answered synchronously, until Svelte stopped it after 1000 rounds (about
  0.6 s per update in `tauri dev`; typing and replies lagged by seconds and an error was logged each time). The docked
  avatar now receives its events asynchronously, like the window does, and draws at most 30 frames per second while
  talking and 15 while idle.

## [0.5.1] - 2026-11-13

### Added
- **About & licences page**: an "i" button at the bottom of the sidebar opens a page with the app version, links to
  the GitHub project and the MIT licence, and the main third-party components with their licences and links. "Full
  notices" opens `THIRD_PARTY_NOTICES.md` from the install folder (or on GitHub when it is not there). Links open in
  the default browser; the backend only opens https links to the hosts the page uses.

### Changed
- **Stop button on the reply**: the "Stop speaking" button in the chat header is gone. The reply that is being read
  aloud (or queued for it, also while it streams) shows a red stop button in place of its green play button; it stops
  the audio and the avatar's mouth, and the rest of a streaming reply is no longer spoken. "New chat" also stops
  speech.
- **Narrow chat header**: the voice picker always shows the flag and the voice name (it drops the gender and the
  arrow first, then shortens a long name with an ellipsis), and "New chat" shrinks to its "+" icon before the model
  name and the speed slider get cramped.

### Fixed
- **Triangle cut out of the character**: with lips and face warp, a moving mouth (talking, a viseme, or the demo
  stopped mid-word) cut a transparent triangle from the top left corner of the image to the face out of the picture,
  in the part editor preview and the avatar window. Lip data with invalid numbers now turns the warp off instead of
  drawing a broken mesh.

## [0.5.0] - 2026-11-13

### Added
- **Remove speech input models**: each installed Vosk model on the Speech page shows its size on disk and has a
  delete button (with a confirmation that names the re-download size). Removal is refused while speech input is
  listening with that model.
- **Background under moved parts**: per character, choose what shows where an arm, hand or leg was before it moved:
  the original picture, transparent, a smooth classic fill, or an AI fill (LaMa, offline after a one-time download of
  about 93 MB, generated once in the part editor and saved with the character). Arms crossing the body no longer leave
  a copy behind.
- **Detect face parts**: "Face" in the part editor finds both eyes and the mouth with its upper and lower lip and the
  mouth corners in one click (MediaPipe face landmarks, offline after a one-time download of about 5 MB, removable).
  The parts are added as one undo step and can be adjusted like drawn ones; parts you already have are kept. Made for
  photos and realistic paintings; on cartoons the face is often not found or the eyes come out too flat (use Pick).
- **Third-party notices**: `THIRD_PARTY_NOTICES.md` lists every bundled and downloadable third-party component with
  its licence and copyright holder, includes the required licence texts and explains the GPL status of the TTS
  sidecar. The installer places it next to `talkerbox.exe`.

### Fixed
- Build guide: the sidecar exe is about 38 MB (not 48 MB); `npm ci` is its own step before the dev run and the
  build; notes that `tauri dev` needs port 1420, that `cargo test` prints one harmless LNK4199 warning, and that
  the build downloads packages but no model or voice files.

### Security
- The avatar window may now only call the commands it needs (load a character, read its image and fill, report ready)
  and listen for events; every other app command, event emitting and window or plugin API is rejected for it. The
  main window keeps access to all app commands.

## [0.4.0] - 2026-11-13

### Added
- **Talking avatar window**: a second window with a figure that talks along with the spoken replies. Its mouth
  follows the loudness of the speech in sync with the audio; it blinks, sways and gestures with its arms and legs
  while it speaks. Background: app theme, green screen or fully transparent, with an opacity slider; position and
  size are remembered. Windows "reduce motion" turns off sway and gestures. A built-in demo figure is shown until
  you add your own.
- **Your own characters**: import a PNG, JPEG or WebP picture (portrait or full figure), rename, delete and choose the
  character the avatar window shows. "Test speech" shows the avatar talking without a chat.
- **Mask editor**: cut the figure out with polygon, brush and magic wand tools, smooth the outline and snap it to
  the image edges; preview the cut-out on a checkerboard, green or dark background; undo, redo, zoom and pan.
- **Smart select** in the mask editor: click the figure and an on-device AI model (MobileSAM) proposes its outline;
  refine it with background clicks or a box, then add it to the mask or cut it out. Runs offline on the CPU after a
  one-time download of about 60 MB (model and ONNX Runtime, checked against fixed checksums); the download can be
  removed again on the Avatar page or from the Smart select bar.
- **Part editor**: mark eyes, mouth, arms, hands, legs, head, body and custom parts with outlines and pivots, attach
  parts to each other (a hand moves with its arm), set the drawing order and eyelid colour, and preview the
  animation with sliders or a demo.
- **Pick parts with Smart select**: choose a role, click the part, and the proposed outline becomes the part with a
  fitting pivot; after a mouth, the editor offers to split it into lips.
- **Lip-sync with mouth shapes**: the avatar's mouth takes the shape of the sounds (open, wide, round, nearly
  closed for F, V, S), analysed from the speech audio for every voice and language.
- **Lips with face warp**: outline the upper and lower lip (or let "Auto-split" derive them from the mouth); the
  lips part naturally and cheeks and chin follow, with an adjustable face-warp strength.
- **Avatar page** in the sidebar with the avatar window options, the character list, the editors and the Smart
  select model card.

### Changed
- The avatar options moved from the Speech page to the new Avatar page.

## [0.3.0] - 2026-11-12

### Added
- **Offline speech input** with Vosk (German or English): dictate with the microphone button, see the live
  transcript in the message box, and the text is sent after a pause; the speech model is downloaded on demand.
- **Keep listening**: hold the microphone button for 5 seconds to stay in continuous listening; every pause (or a
  sentence end after about 100 words) sends the text.
- **Microphone menu**: right-click the microphone button to choose the input device.
- **Ollama autostart**: the Ollama server starts automatically when Talkerbox opens (can be switched off on the
  Server page).
- Replies being read aloud are not picked up by the microphone.

### Changed
- Updated build documentation.

## [0.2.0] - 2026-11-12

### Changed
- **New interface**: a sidebar with Chat, Models, Speech and Server pages that collapses to an icon rail on narrow
  windows, a light/dark mode switch (follows Windows by default), buttons that shorten their labels or become icons
  when space runs out, and a minimum window size of 720 x 520.

## [0.1.0] - 2026-11-12

First early release.

### Added
- **Chat with a local LLM** through Ollama: streamed replies, model picker, stop button and live tokens per second.
- **Ollama control**: start and stop the server from the status light, a read-only server log, and a dialog to set
  the Ollama location if it is not found.
- **Model downloads** from Hugging Face links, `hf.co/user/repo[:quant]`, library names or direct `.gguf` URLs, with
  resume; short readable model names.
- **Spoken replies** with the bundled Kokoro speech engine: replies are read sentence by sentence, with a speak
  toggle, a replay button per reply, a speed slider and a voice picker with language flags. Code blocks are not read
  aloud.
- **Extra voices** (`.pt`, `.npy`, `.npz`, `.bin`) from a link.
- **Language packs** (Kokoro fine-tunes for other languages) and one-click German voices Martin and Kerstin, with a
  hint when a voice falls back to the base model.
- Explanatory tooltips on all controls.
- Size-optimised installer (per-user install, no admin rights).

### Security
- The speech engine only accepts local requests (local Host header, JSON content type) and rejects oversized or
  malformed voice files.

[Unreleased]: https://github.com/Grownz/Talkerbox/compare/v0.15.0...HEAD
[0.15.0]: https://github.com/Grownz/Talkerbox/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/Grownz/Talkerbox/compare/v0.13.1...v0.14.0
[0.13.1]: https://github.com/Grownz/Talkerbox/compare/v0.13.0...v0.13.1
[0.13.0]: https://github.com/Grownz/Talkerbox/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/Grownz/Talkerbox/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/Grownz/Talkerbox/compare/v0.10.1...v0.11.0
[0.10.1]: https://github.com/Grownz/Talkerbox/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/Grownz/Talkerbox/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/Grownz/Talkerbox/compare/v0.8.4...v0.9.0
[0.8.4]: https://github.com/Grownz/Talkerbox/compare/v0.8.3...v0.8.4
[0.8.3]: https://github.com/Grownz/Talkerbox/compare/v0.8.2...v0.8.3
[0.8.2]: https://github.com/Grownz/Talkerbox/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/Grownz/Talkerbox/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/Grownz/Talkerbox/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/Grownz/Talkerbox/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/Grownz/Talkerbox/compare/v0.6.2...v0.7.0
[0.6.2]: https://github.com/Grownz/Talkerbox/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/Grownz/Talkerbox/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/Grownz/Talkerbox/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/Grownz/Talkerbox/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/Grownz/Talkerbox/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/Grownz/Talkerbox/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/Grownz/Talkerbox/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/Grownz/Talkerbox/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Grownz/Talkerbox/releases/tag/v0.1.0
