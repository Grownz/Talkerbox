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

### 2. Cloth on one real mesh (L), the risky part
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

### 3. Solver in the app (M)
- `gpu.ts` in a lazy chunk like three.js; the CPU solver stays in tests as the reference.
- Recommended default: the fallback optimiser. Target 60 cloth updates/s, never below 30, without slow motion.
- Take over the prototype's pacing: solve up to two updates ahead, blend the 1/300 s steps per drawn frame (blending
  whole updates clips), and let `quality.ts` pick the level from the measured solve time. Mesh size stays fixed.
- Cost: working ahead delays the reaction to dragging by about 35 ms at 60/s and 70 ms at 30/s.
- Weak GPUs (emulated only): up to 8x slower than the test machine stays in real time; at 16x it drops to 22 updates/s
  at 0.72 speed. Then: cloth off, or add a coarser mesh level (not built).
- No WebGPU, device lost or too slow: cloth off, plain skinning. Fewer than about 7 iterations breaks the cloth.
- Keep main-thread work off the frame: the clipping counter stays a test tool; recompute normals only where needed.
- Test in WebView2, in the avatar window and docked (30 fps), with Ollama and TTS busy on the same GPU.

### 4. Settings and UI (M)
- `look3d.cloth`: the mesh keys to simulate, chosen in the model editor; off by default.
- A graphics option to switch cloth off altogether; README and licence list (`licences.ts`: MIT Booboink, and
  Apache 2.0 NeDO if any of its code ships).

### 5. NeDO, only if it earns its place (M)
On the 690-vertex prototype it needs half the iterations at ten times the cost each. Measure again on the real garment
from phase 2; keep it only if it beats the fallback there. If so: the weights (about 450 KB) must be bundled through an
import or a Rust command, because the CSP's `connect-src` blocks `fetch` of bundled files.

## Open decisions
1. NeDO in the app, or the fallback only (phase 5).
2. Which garment type first (suggestion: skirt).
3. Soft bodies alone as a release of their own after phase 1 (suggestion: yes).
