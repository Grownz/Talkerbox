# Roadmap: soft + textile in the app (branch `feature/soft-textile`)

Starting point: the prototype in this folder (see README.md). Sizes: S = a few files, M = a new module plus UI,
L = several modules and open questions.

## What the app has today

- `addZones` / `look3d.zones` (`vrmPuppet.ts`, `swing3d.ts`): the user places a zone, the app adds bones and skin
  weights. The kind `bust` is a soft body since phase 1, the others are three-vrm spring bones, which only rotate.
- `meshParts` / `look3d.hidden`: the model's meshes can be picked one by one.
- `measureBody` (`armClear.ts`) and `hairColliders.ts`: body shapes derived from the humanoid.
- No cloth simulation, no WebGPU.

## Phases

### 0. Branch (S)
Create `feature/soft-textile` from `main`, commit the prototype without `weights/`.

### 1. Soft bodies (M), useful on its own, no WebGPU: implemented
- `soft.ts` moves to `src/lib/`; its test moves to `app/tests/`.
- `bust` zones get a bone and a tip bone per side and are driven by these springs instead of three-vrm's: translation,
  squash, tip, contact between the two sides.
- Drive the springs from the chest's acceleration (gestures, breathing, window drag). Scale all lengths by figure size.
- Models with their own bust bones keep them unless the user switches over.
- Done when: a test figure swings on gestures and window drag, and figures without bust zones behave as before.

Implemented in `src/lib/softZones.ts`. Checked on a generated figure with scripted drags: speech sway moves the
masses by about 6 mm, a window drag by up to 4.5 cm. Differences and open points:
- The recorded arm gestures turn only the arms, so the chest does not move and they cause no swing; idle breathing stays
  below 0.2 mm.
- Clothes over a zone: tried on one plain glTF model with a separate, coarser shirt. Skin came through because a zone's
  weights were exact on the dense skin and interpolated on the shirt, were cut off by the limit of four bones, and the
  model's own bust bones swung as well. Now the layers share their weights: of about 1150 covered skin vertices at most
  7 instead of 33 come through at hard drags, mostly by 1 to 3 mm. That is skinning only; phase 2 still has to do folds.
- Parts on swinging bones of their own (a tie) still cut into the shirt, with and without zones.
- Unverified: VRM models with a zone.
- At the strongest drags single triangles at the edge of a zone can fold over.
- There is no switch from a model's own bust bones to these springs.

### 2. Cloth on one real mesh (L), the risky part: spike done, gate passed for loose garments
User test of phase 1 (2026-12-24): rest shape, drag strength and zone edges are fine. On real models, clothing that is a
separate layer is not carried along by the bust zones. The zone code is meant to weight every skinned mesh within reach, so
find the cause on a real model first; cloth that only has to follow the body needs skin weights, not a simulation.

A spike first, in the prototype page with one of the user's own models, before any UI:
- Weld split vertices; reject or skip non-manifold parts.
- Simulate a reduced mesh (about 700 to 1500 vertices) and bind the visible mesh to it.
- Per vertex a follow weight: fixed to the skin at shoulders and waistband, free at loose edges.
- Collide with capsules and ellipsoids built from the humanoid bones and the soft springs.
- Start with a loose skirt or hem. Tight tops add little and fail most visibly.

- Clipping guard as in `clipping.ts`: push whole cloth triangles out of the colliders after each step, then pull in
  drawn skin that stands out past them. On a real model the second half means: skin vertices under the garment follow
  the colliders, or are hidden. Keep the penetration counter and the 3x stress test as the acceptance check.

Gate: continue only if at least one real garment looks better than plain skinning and the stress test shows no skin
through cloth. Known trouble: models with no skin
under the clothes, layered clothes (no self-collision), meshes that start inside the colliders.

Result (`garment.html`, numbers in README.md), one plain glTF model, three of its garments:
- **Long loose dress: yes.** Plain skinning moves the panels like boards and lets the legs through in 87 of 100 states of
  the stress test. As cloth they swing, twist and hang; no skin through in 1200 states, also not at 30/s x 10.
- **Tight short skirts: no gain.** With the guard the stress test is clean, but plain skinning already looks right. The
  visible difference is a hem that stays straight between the legs.
- **Tight top with sleeves: no.** Skin through, edges overstretched, cloth breaks. Leave tops to skin weights.
- So phase 3 is worth it for loose garments only: `look3d.cloth` should be offered for those, not for every mesh.
- Needed beyond the plan: linings must be dropped before simulating; each vertex needs its own allowance inside the
  ellipsoids; folds need their modelled angle; air drag, without which the dress broke at 10 iterations.
- For phase 3: 60 updates/s are tight for the dress. Before it ships, cut the clipping guard's share (a third of the GPU time)
  and move the drawing of the hung mesh (3 ms per frame on the main thread) to the GPU.
- Unverified: VRM files, other models, weaker GPUs, WebView2, window drags and recorded gestures (the motion is
  scripted: sway up to 5 cm and turning by 20 degrees, times three in the stress test), garments that need reducing by
  more than a few percent, and the soft springs as colliders. Not built: hands as colliders.
- The user test above (clothing layer and bust zones) is explained and fixed, see phase 1.

### 3. Solver in the app (M): implemented, with the least of phase 4
`src/lib/`: `cloth3d.ts` (the garment, and its pacing with the animation), `clothFit.ts`, `clothBody.ts`, `cloth.ts`,
`clothGpu.ts`, `clothPace.ts`, `clothQuality.ts`; this folder imports them and keeps the CPU reference and NeDO's optimiser
(`nedo.ts`). How it works: `app/README.md`, "Loose clothes".

Different from the plan:
- The app's motion is not known ahead. The figure is drawn 2.2 updates late (37 ms at 60/s, 73 ms at 30/s), body and
  cloth of the same moment; between two frames all matrices are blended, which the solver sees in the same way. A late
  solver does not slow the figure: the cloth is carried along with the skinning, and after 0.25 s missed time is left out.
- The hung mesh is drawn by the graphics card: the simulated vertices are bones, the garment stays a skinned mesh.
- The guard looks at the triangles of a vertex only for ellipsoids within reach. Readback: positions only.
- `reduce` is our own edge collapse. meshoptimizer is WebAssembly, which the app's CSP blocks (`script-src 'self'`).
- The skin is chosen by the program: the shown part on the most humanoid bones.
- Bust zones are colliders (their skin's ellipsoids follow the mass). They only matter for what hangs that high up.

Measured in headless Edge (not WebView2), high-end desktop GPU, the long loose dress of phase 2 (1057 vertices, 40
colliders), the app's own animation with talking and arm gestures. "Through": drawn states with skin through the cloth.

| | Plain skinning | Cloth |
| --- | --- | --- |
| Through, idle | 47 of 75 | 0 of 105 |
| Through, window dragged | 114 of 165 | 0 of 165 |
| Through, window dragged, 3x | not counted | 0 of 165, also at 30/s x 10 |
| Main thread per frame, median / p99 | 1.9 / 2.8 ms | 3.6 / 5.1 ms |
| Frames per second | 60 | 60 |

GPU time per update 5.6 to 7 ms at 60/s x 20 to 30. Reduced to 600 vertices for a test: also 0 of 140. A solver made
90 ms slower goes off after 10 s while the figure keeps 60 fps. A tight shirt comes apart and goes off, as phase 2 said.

Open:
- WebView2, weaker GPUs, Ollama and TTS on the same GPU, VRM files and other models are untested.
- Fitting blocks the main thread for about 0.7 s once per load; a worker would avoid that.
- Cloth against itself: sharp folds lie on each other, and a lining can show in them as a thin line.
- A garment that is one mesh with the body cannot be chosen; morph targets of a garment are ignored in the fit.
- Once off for being too slow, it stays off until the character is loaded again.

### 4. Settings and UI (M): implemented
- Done: `look3d.cloth` (parts, hold, free), "Loose clothes" in the model editor, the licence list and the notices.
- Done: "Cloth-Simulation" in the Graphics menu switches it off for all characters; parts with a loose-sounding name are marked.

### 5. NeDO, only if it earns its place (M)
On the 690-vertex prototype it needs half the iterations at ten times the cost each. Measure again on the real garment
from phase 2; keep it only if it beats the fallback there. If so: the weights (about 450 KB) must be bundled through an
import or a Rust command, because the CSP's `connect-src` blocks `fetch` of bundled files.

## Open decisions
1. NeDO in the app, or the fallback only (phase 5). For now: the fallback only.
2. Which garment type first (suggestion: skirt).
3. Soft bodies alone as a release of their own after phase 1 (suggestion: yes).
