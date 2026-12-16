# Zero-SDK WebGL2 2.5D Rigging, Physics3 & Anime Conventions

## 1. Core Math (`src/engine/bezierWarp.ts`)
Avoid closed-source Live2D Cubism SDK lock-in by implementing pure TypeScript + WebGL2 ArtMesh deformation:
- **4×4 Cubic Bézier Surface FFD**: Evaluates Bernstein polynomials `B_i(u) * B_j(v)` over a 16-control-point lattice for organic cheek puff (`ParamCheek`), jaw expansion, and back-hair S-waves.
- **1D Cubic Bézier Path Deformer**: Shapes `lashes_upper`, `brow_L/R`, and `mouth_lip_open` smoothly along 4 control points (`Y`, `Angle`, `Form`).
- **MultiPendulumChain**: Coupled damped spring-pendulum ODE chain where each child link inherits parent angular velocity/acceleration with configurable `{ length, reaction, damping, stiffness, scale }`.

## 2. Hardware Stencil Masking (`src/engine/webglRenderer.ts`)
Initialize WebGL2 with `{ alpha: true, antialias: true, stencil: true, premultipliedAlpha: true }`. Each masked draw clears the stencil buffer, writes the mask alpha (`u_alphaCutoff = 0.32`, `ref = 1`), and clips under `STENCIL_TEST` (`gl.EQUAL`, `1`). When `faceTurn` (`skull.active`) is active, clipped draws switch to an anti-aliased FBO clip mask (`u_mode == 4`):
1. **Eye Masking**: Clip `iris`, `highlight_sub`, `highlight_main`, and `starry` to `eye_L_sclera` / `eye_R_sclera`.
2. **Mouth Masking**: Clip `mouth_tongue` and `mouth_teeth` inside `mouth_cavity`.
3. **Neck Shadow Masking**: Clip `neck_shadow` onto `body_inner` so the jaw shadow never spills outside the neck silhouette.

## 3. Battle-Tested Distortion Pitfalls & Fixes

### Pitfall A: Head-Neck Detachment on Large `BodyAngleZ` / `AngleX`
**Symptom**: Rotating the body or leaning the head causes the chin/head to slide sideways off the neck cylinder.
**Root Cause**: Transforming `body_inner` and `head` with separate pivot equations so the head pivot no longer lands on the deformed neck top.
**Fix (Unified `Body → Neck → Head` Forward Kinematics)**:
1. Give `body_inner` a high vertical mesh density (`16×36`) so the neck band has 8–10 vertical subdivisions.
2. Compute torso deformation via a shared helper `evalBodyPoint(x, y, params)` used by **both** `body_inner` vertices and the neck base origin.
3. Compute a 3-tier smooth neck bend (`applyNeckDeform`) from `neckPivot` up to `headPivot`, blending `0% → 45% → 100%` of head `AngleX / AngleY / AngleZ`.
4. Evaluate `liveHeadPivot = applyNeckDeform(evalBodyPoint(headPivot))` every frame, and anchor **all** head/face/hair parts strictly to `liveHeadPivot`.
5. Offset `neck_shadow` dynamically with `AngleX` and `AngleY` (clipped to `body_inner` Stencil).

### Pitfall B: Uncanny Diagonal Eye Warping on Combined `AngleX + AngleY`
**Symptom**: Looking sideways and up/down simultaneously shears the eyes into slanted parallelograms.
**Root Cause**: Applying a linear vertical shear term (`tiltShearY`) proportional to `AngleX * AngleY` across eye vertices, combined with asymmetric lower-lid smile lift.
**Fix**:
1. **Remove linear `tiltShearY`** from `applyHeadTransform` — keep eye plane rotation strictly tied to `AngleZ` roll plus symmetric 2.5D horizontal foreshortening (`cos(yaw)` scale) and gentle vertical perspective arc.
2. Synchronize lower-lid smile lift (`-4.2px` upward curve on `lashes_lower` and `sclera` bottom edge) so happy expressions look natural at all angles.
3. Clamp demo/showcase head poses to natural human ranges (`|AngleX| <= 20°`, `|AngleY| <= 15°`, `|AngleZ| <= 12°`).

### Pitfall C: Cyan LED Wash on White/Light Organic Animal Ears
**Symptom**: White or pastel fluffy ears named `cat_ear_L` / `cat_ear_R` pick up a cyan tint and expose a mismatched "LED Glow" toggle in the UI.
**Root Cause**: `PartRole.CAT_EAR` sets `u_ledGlow` in `webglRenderer.ts`, whose `cyanMask` activates on any high-green/high-blue pixel (including pure white fur), and `deriveRigCapabilities` sets `capabilities.ledGlow = true`.
**Fix**: Name non-cyber organic animal ears `head_fin_L` / `head_fin_R` (`PartRole.HEAD_FIN`) — they share the exact same `ParamCatEarBounce` spring & smile-perk math with zero LED tinting.

### Pitfall D: Unintended Bust Warp & V-Neck / Sailor Back-Collar Occlusion
1. **Bust auto-estimation**: `resolveRigBust()` in `src/characters/parseRig.ts` estimates a default chest deform field whenever `bust` is omitted from `rig.json`. Set `"bust": false` explicitly for petite, flat-chested, male, or loose-uniform characters.
2. **Back-collar neck seam**: For V-neck or sailor uniforms with a visible back-collar lining, keeping the lining on `jacket_torso` (`zIndex 7`) draws it in front of the bare neck (`body_inner`, `zIndex 4`). Split that inner back-collar region into `collar_back` placed behind `body_inner` so the extended neck sits naturally inside the collar.

## 4. Authentic Anime Rendering Conventions (anime visual harmony)
Real anime & commercial VTuber models intentionally break strict 3D occlusion to keep expressions readable through bangs:
1. **Translucent Brows Over Bangs**: After drawing `hair_bangs`, draw a second pass of `brow_L` and `brow_R` on top of bangs at **`alpha = 0.68`** so raised/furrowed brows always read cleanly.
2. **Translucent Upper Lashes Over Bangs**: Draw a subtle second pass of `eye_L_lashes_upper` and `eye_R_lashes_upper` over `hair_bangs` at **`alpha = 0.28`** so eye contours stay crisp behind hair strands.
3. **Dynamic Bangs Cast Shadow (`u_mode == 3`)**: Immediately after `face_base` (and before eyes/brows), render `hair_bangs` in a tinted multiply/shadow shader mode (`u_mode == 3`, soft cool-indigo tint, low opacity, offset horizontally by `AngleX` and vertically by `offsetY * (1 + body6Dof.posZ * 0.13)`) clipped onto `face_base` to cast realistic forehead shadows.

## 5. Physics3 Coupled Pendulum Tuning (`src/engine/physics.ts`)
Run 11 independent `MultiPendulumChain` instances plus a 2D under-damped bust spring (`stepBust` → `ParamBustX` / `ParamBustY`) updated with clamped `dt = clamp(dtRaw, 0.001, 0.05)`:
- `hairFrontChain` (1-stage bangs), `hairSideChain` (2-stage mid+tip cascade), `hairBackChain` (2-stage S-wave)
- `ahogeChain` (1-stage, low damping `3.6`, high reaction `1.45` for springy bounce)
- `catEarChain` (1-stage stiff spring `stiffness: 88` for articulated ears/headgear)
- `eyeJellyXChain` / `eyeJellyYChain` (two 1-stage chains driven by gaze velocity + head acceleration; drives glossy iris highlights)
- `lashWiggleChain` (1-stage high-frequency `stiffness: 120` outer lash micro-wiggle on blink)
- `skirtChain` (1-stage heavy cloth `length: 1.45, stiffness: 32`), `ribbonChain` (2-stage whip `damping: 3.1`), and a 3-stage tail S-wave chain along `pivot → bounds center` (`tail` / `tail_*` and legacy `whale_tail*`)
- `stepBust` (2D under-damped chest spring outputting `ParamBustX` / `ParamBustY` for local torso mesh deformation)
- Plus organic auto-blink timer (`2.2–5.0s` randomized interval) and chest breathing (`sin(t)`).
