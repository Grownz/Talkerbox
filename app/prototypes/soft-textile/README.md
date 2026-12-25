# Soft + textile prototype

A procedural bust with two soft masses under a simulated top. Two techniques, one loop: every cloth time step first
moves the springs, then the ellipsoids that follow them, then the cloth against those ellipsoids.

## Run

From the `app` folder, in PowerShell (needs a WebGPU browser: Edge, Chrome, WebView2):

```powershell
npx vite prototypes/soft-textile          # then open http://localhost:5190
node --test prototypes/soft-textile/soft-textile.test.ts
```

Drag a mass to push it, drag elsewhere to turn the view. The panel has shake, soft body, cloth, the
clipping guard, a clipping counter (off by default, about 20 ms per count), the optimiser, and the checks. More in the browser console:

```js
await softTextile.parity()                                                       // GPU against CPU
await softTextile.cost()                                                         // ms per iteration
await softTextile.evaluate({ optimiser: 'nedo', dt: 1 / 300, iterations: 6 })    // scripted 10 s; the first call is slow
await softTextile.stress()                                                       // clipping, guard off and on, 3x motion
softTextile.use({ optimiser: 'fallback', dt: 1 / 300, iterations: 30, rate: 60 }) // a fixed level, live; null for automatic
```

## Cloth on a real model

`http://localhost:5190/garment.html` (also linked in the panel). The model stays in the page, nothing is stored.

1. Choose or drop a .glb or .vrm file (3D characters saved by the app are such files, under
   `%LOCALAPPDATA%\com.talkerbox.app\avatars`).
2. Pick the garment. The skin is the shown part on the most humanoid bones. Hide other outfits and hair that is
   in the way under "Shown parts".
3. "Held to" and "Free from": how far down from its top the garment is fixed to the body, and from where it hangs freely.
   For a skirt start with 25 and 60; for a long dress choose hip height, about 30 and 45.
4. Set a motion and switch "Cloth" off and on: the same motion with plain skinning and with cloth.
5. "Stress test, 3x motion" counts skin showing through: plain skinning, cloth, cloth with "No clipping". It takes 1 to 3
   minutes. More levels in the console: `await clothTest.stress(3, 10, { optimiser: 'fallback', dt: 1 / 300, iterations: 10, rate: 30 })`.

The page wears the garment with the app's own code (`src/lib/cloth3d.ts`); only the motion is scripted. How it works:
`app/README.md`, "Loose clothes". A real body does not match its ellipsoids exactly, so each cloth vertex may be as deep
inside one as it is at rest. Folds keep the angle they were modelled with, and driven cloth has air drag. The numbers below
are from before the move to the app; checked again since: the dress for 2.5 s, 0 of 300.

Ten seconds of the stress test on one model with three garments, fallback x 30 at 60/s; "through" is drawn states with
skin through the cloth, and the mean number of skin vertices there:

| Garment | Vertices, colliders | Plain skinning | Cloth | Cloth, no clipping |
| --- | --- | --- | --- | --- |
| Long loose dress | 1028, 40 | 87 of 100, 64 | 0 of 1200 | **0 of 1200** |
| Tight short skirt A | 281, 14 | 24 of 100, 0.2 | 27 of 1200, 0.02 | **0 of 1200** |
| Tight short skirt B | 1118, 16 | 0 of 100 | 597 of 1200, 1.0 | **0 of 1200** |

At 30/s x 10 the last column is 0 of 600 for all three. At 7 iterations skirt B breaks, so this page does not go below 10.
The counter sees cloth up to 5 cm behind the skin and covers only the hanging part of the garment.

GPU time per update (5 steps, solves back to back, high-end desktop GPU): dress 7.4 ms, skirts 5.1 and 5.7 ms, about 3 ms
more until the result is on the CPU. Main thread: 3.1 ms per drawn frame for the dress (0.5 and 1.3 for the skirts), 0.3 ms per
time step for bones, targets and colliders. Live, with the GPU at low clock speeds, the dress mostly ran at 30/s x 10.

## NeDO's weights

The checkpoint is not part of this folder. Take `checkpoints/2026-12-05.pt` from github.com/zhojyu/nedo and convert it
(needs Python with PyTorch, CPU is enough):

```powershell
python -I prototypes/soft-textile/convert_weights.py path\to\2026-12-05.pt
```

This writes `weights/nedo.bin` (ignored by git). Without it the page runs the fallback and says so.

## What comes from where

| File | Content | Source |
| --- | --- | --- |
| `../../src/lib/soft.ts` (used by the app too) | springs, tip, contact between the masses, pose | Booboink, `site/js/physics.js`; without its boink and jiggle events |
| `../../src/lib/cloth.ts` (used by the app too) | rest state, contacts, packed time step | NeDO, `nedo/energy`, `nedo/solver` |
| `../../src/lib/clothGpu.ts` (used by the app too) | the time step in WGSL with the fallback; this is what runs | same |
| `cloth.ts` | energy, gradient, time step on the CPU (reference) | same |
| `network.ts`, `nedo.ts` | the learned optimiser on the CPU (reference) and in WGSL | NeDO, `nedo/nn/network.py` |
| `figure.ts` | bust, ellipsoids, garment | own |
| `motion.ts` | sway, and the order springs, body, cloth | own |
| `../../src/lib/clothPace.ts`, `clothQuality.ts` (used by the app too) | working ahead of the display; quality levels and their controller | own |
| `clipping.ts` | counts skin showing through, on the drawn meshes | own |
| `measure.ts`, `main.ts` | checks, page | own |
| `../../src/lib/clothFit.ts`, `clothBody.ts`, `cloth3d.ts` (used by the app too) | a model's garment for the solver, its skin and ellipsoids, how it is drawn | own |
| `wearer.ts` | scripted motion of a real figure | own |
| `garment.html`, `garment.ts` | page and stress test for a real model | own |

The fallback optimiser (preconditioned descent with momentum on the same energy) is ours and has nothing to do with NeDO.

## Smooth motion

- The solver works up to two updates ahead of the display and hands over every 1/300 s time step. A drawn frame blends the
  two steps around its own time, so solver rate and screen rate are independent. Cost: about 35 ms of delay at 60
  updates/s, 70 ms at 30. Blending whole updates (16 to 33 ms apart) instead cuts through the curved motion and clips.
- `clothQuality.ts` measures each update and picks the level: 60/s with 30, 20, 14 or 10 iterations, then 30/s with 10 or 7
  (NeDO: 60/s with 10 or 6, 30/s with 6 or 5). The time step never changes. Down at once, up after 2 s of spare time;
  a level that failed is barred for 5 to 80 s.

Measured in headless Edge on a 144 Hz timer, high-end desktop GPU, shaking:

| | Updates/s | Gap between updates p95 / p99 (ms) | Frame time p95 / p99 (ms) |
| --- | --- | --- | --- |
| Before, NeDO x 6 | 23 | 50 / 57 | 11.4 / 19.8 |
| Before, fallback x 30 | 55 | 27 / 32 | 12.2 / 18.9 |
| Now, fallback (level 1) | 60 | 21 / 28 | 7.4 / 7.6 |
| Now, NeDO (60/s x 6) | 60 | 21 / 21 | 7.4 / 7.5 |

Slower GPU, emulated by repeating most of the solver's shader work: 2x keeps 60/s x 30, 4x 60/s x 20, 8x 30/s x 7, all in
real time. At 16x the lowest level manages 22 updates/s and runs at 0.72 speed. A CPU slowed 6 times keeps 30/s. Real weak
hardware has not been tried.

## No clipping

"No clipping" in the panel works after the optimiser, whichever it is, and rests on two things:

1. At the end of every time step whole cloth triangles, not only their vertices, are pushed out of the body's ellipsoids
   (`pushOut` in `cloth.ts`, `plan` and `push` in `clothGpu.ts`). A push gives a vertex at most the speed of the skin.
2. The ellipsoids are 4 mm larger than the drawn body, and `deform` pulls skin that stands out further back in.

The counter knows nothing of the ellipsoids: it looks for cloth right under the skin, inside the drawn body.
Stress test, 10 s, masses up to 8.7 m/s, three times the sway: with the guard on, 0 of 2400 (60/s) or 3000 (30/s) drawn
states clip at each of the ten levels. Without it, most do.

Shoulders and sides at neckline, armholes and hem are open garment, not clipping. The fallback at 1/60 s x 60 breaks at
this strength, with or without the guard; use small steps.

## NeDO against the fallback

690 vertices, a high-end desktop GPU, ten scripted seconds with shaking and pushes up to 1.8 m/s. "Residual" is the
force left unbalanced, relative to the cloth's weight (median while moving). "Off" is the mean distance to a nearly
converged run (fallback, 1/300 s x 400). GPU time is per 60 fps
frame. Measured without the clipping guard, which adds up to 1 ms. No setting broke.

| Optimiser | Step | Iterations | GPU ms | Residual | Off (mm) | Worst off (mm) |
| --- | --- | --- | --- | --- | --- | --- |
| NeDO (paper setting) | 1/300 | 30 | 30.7 | 0.002 | 0.15 | 2.4 |
| NeDO | 1/300 | 15 | 15.5 | 0.047 | 0.53 | 4.5 |
| NeDO | 1/300 | 10 | 10.2 | 0.19 | 0.74 | 5.3 |
| NeDO | 1/300 | 6 | 6.0 | 0.68 | 2.4 | 6.3 |
| NeDO | 1/120 | 30 | 13.0 | 0.042 | 4.1 | 14.9 |
| NeDO | 1/120 | 20 | 8.3 | 0.19 | 4.2 | 14.2 |
| NeDO | 1/60 | 30 | 5.8 | 0.46 | 7.2 | 15.2 |
| Fallback | 1/300 | 20 | 2.1 | 0.24 | 0.91 | 4.0 |
| **Fallback, best value** | 1/300 | 30 | 3.2 | 0.044 | 0.54 | 4.0 |
| Fallback | 1/300 | 60 | 6.6 | 0.0005 | 0.10 | 1.2 |
| Fallback | 1/120 | 150 | 6.5 | 0.015 | 4.3 | 13.6 |
| Fallback | 1/60 | 300 | 6.5 | 0.056 | 7.5 | 15.6 |

- NeDO needs about half as many iterations, but one costs 0.2 ms against 0.02 ms. On a mesh this small the fallback is
  about five times cheaper at the same quality. **For the app, take the fallback.** It is the start
  setting; NeDO can be selected. The balance may differ for much larger or stiffer cloth; not measured.
- Large steps look calmer and lag: most of their distance comes from the step, not from the optimiser. At 1/60 s single
  edges stretch by over 70 % in fast motion (23 % at 1/300).

## Known limits

- No cloth self-collision. NeDO's displacement limits belong to it and are missing too; its cap on the step scale is kept.
- The body is nine ellipsoids; contact is per cloth vertex, with a first-order distance. The drawn body is 4 mm smaller.
- The clipping guard has a fixed four rounds. It left nothing in all tests at 1/300 s, but that is measured, not proven.
- NeDO amplifies rounding: over tens of iterations GPU and CPU drift apart by about 0.1 mm. So does the CPU reference
  against itself when its start is disturbed by 0.00003 mm. Single iterations agree to about 1e-5.
- One readback per update, because a WebGL renderer cannot use WebGPU buffers.
- A GPU too slow for the lowest level gets slow motion. Fewer than 7 iterations is no way out: with 4 the cloth breaks.
- The first start after a shader change compiles for some seconds.

- Real garments: tight tops fail (a shirt with sleeves: single edges stretched to six times their length, skin through in 10 of 480 states, and it broke in between).
  Hands and head are no colliders. Layers of one garment can cross. Where a lining bends sharply, single quads of it can show.

## Licences

Booboink: MIT, Copyright (c) 2026 SlimeCodex. NeDO and its weights: Apache License 2.0. `soft.ts` is a TypeScript port of
the first; `src/lib/cloth.ts` and `clothGpu.ts`, which ship with the app, and `cloth.ts`, `network.ts` and `nedo.ts` here
reimplement parts of the second. What ships is listed in `THIRD_PARTY_NOTICES.md`.
