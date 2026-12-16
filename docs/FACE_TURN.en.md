# LangCore head turns: from sliding layers to a projected head surface

[简体中文](./FACE_TURN.md) · **English**

This page explains how the engine makes head turns and pitches read as a head with volume rather than flat layers sliding over each other. The code is in [`src/engine/webglRenderer.ts`](../src/engine/webglRenderer.ts); it first landed in [#253](https://github.com/Misakago/langcore-live2d-studio/pull/253).

## The problem

Every head part went through the same transform, `applyHeadTransformInPlace`. On a turn, each layer shifted as a whole by its own parallax factor and shrank uniformly. Whatever the direction, the layers only moved relative to each other:

- the face outline kept its front-view shape;
- the far eye did not get narrower;
- the nose stayed a dot;
- a level turn looked like a sideways glance upward.

## How it works now

For a character whose `rig.json` has `faceTurn`, **every vertex** of the head is projected through a head surface (`SkullSurface`) instead of offsetting whole layers. Today only LangCore (`public/model/rig.json`) has `faceTurn`; every other character keeps the old layer offsets.

```json
"faceTurn": { "chinHeight": 0.98 }
```

`chinHeight` fits the face's height template to this face: the template's heights are divided by it, so a face with a longer eye-to-chin distance takes a larger value. It must be 0.5–1.5; LangCore uses 0.98. An optional `neckJoin` (a canvas point) changes how the neck joins the head; LangCore does not use it.

### 1. A depth for every vertex

- Each point is placed in an eye-line frame: the origin is the midpoint between the eyes, the unit is the eye span (clamped to 40–120 px), and the axes follow the eye line, so a slightly tilted drawing works too.
- It gets a depth `z` from its role and its place on the head:
  - the features sit in front, the nose `0.12` and the lips `0.07` ahead of the eyes;
  - the cheeks fall back toward the outline;
  - the crown blends into a shell.
- A turn rotates around the skull, 0.66 rad at full `ParamAngleX` (scaled by `head9Axis.parallaxScale` when a rig also has bound nine-axis grids and that mode is on). A pitch lifts and foreshortens by height.
- Painted features foreshorten as a whole, so the far eye drops to about half its width; only the face outline keeps its volume at the rim.
- Code: `SkullSurface.offset()`.

### 2. The front-view outline becomes a 3/4 silhouette

Rotation alone still only slides a front-view face sideways. So:

- At load, the front-view outline of `face_base` is traced row by row from its alpha (`SkullSurface.buildProfile()`). Without a `face_base` part this step is skipped silently and the face only rotates.
- On a turn, each row's near and far edge moves by offsets measured on a hand-rigged Cubism reference model. The tables `TURN_NEAR` / `TURN_FAR` cover AngleX 15/30 × AngleY −30…30, so turned-and-pitched poses come from the same 2-D template.
- The near side flattens into the side of the head, the jaw becomes one diagonal, and the chin tip swings about 27% of the face width.
- The points inside a row are carried with its two edges. Narrow rows near the chin move as one piece and may narrow but never fold, so the chin line does not pinch into a notch.
- On characters with `faceTurn`, `face_base` gets a 28×28 mesh so the jaw keeps its shape.
- Code: `SkullSurface.project()`.

### 3. Pitch, and pitch combined with a turn

- **Looking up:** the eyes rise less than the mouth and the chin nearly stays put, so the mouth-to-chin span opens; the lower face rounds from a V into a U.
- **Looking down:** the mouth drops more and the cheeks narrow.
- **Turned and pitched:** the eye line tips toward the far side, with separate weights up and down (`TILT_UP` / `TILT_DOWN`) as in the reference, instead of the mirror-image tilt of a rigid ball.

### 4. What only a real turn needs

- The nose is drawn in profile: the shader draws a fold toward the turn at the nose tip, which is projected with the same transform as the nose part.
- The forehead under the fringe follows the fringe, so it never shows past the crown in a turn.

## Against the reference model

At a 30° turn, measured at an intermediate version of this work (V5.1, commit 1539320). Later commits in #253 reshaped the outline and the far-eye foreshortening, so current renders differ somewhat:

| | LangCore | Reference |
|---|---|---|
| Far eye width | 53% | 46% |
| Near eye width | 105% | 104% |
| Face shrink | 10.1% | 11.3% |
| Mouth shift | 131 px | 128 px |
| Chin shift | 107 px | 111 px |
| Mouth-to-chin span, looking up | +35.7% | +35.6% |

At a 15° turn the eye spacing is 0.86 (reference 0.85; an earlier version of the projection gave 0.95). Over a 5×5 turn × pitch grid, the eye line is within 0.66° of the reference on average; the earlier rigid-ball coupling was 3.29° off. The legacy layer offsets were not measured the same way.

Comparison video: [`docs/yuhe-head-comparison.mp4`](./yuhe-head-comparison.mp4).

## Turning it on for another character

`faceTurn` switches on more than the face projection. The same flag also changes:

- body and shoulders: shoulder lift with pitch, body roll swing, the forward/back lean;
- the neck: how it follows and bends with the head;
- hair and headwear: keyforms measured on the reference, strand weights, cat-ear anchoring;
- rendering: soft clip masks instead of the stencil, the face-base shading and the nose profile.

To enable it:

1. Add `faceTurn` to the character's `rig.json`, with `chinHeight` measured on that face. The rig needs a `face_base` part.
2. The turn and pitch tables were measured on one reference model. For a different face shape, check the same poses again: far and near eye width, chin position, eye-line angle.
3. Also check body leans, the neck, hair sway and the eye/mouth clip edges, since those change too.
4. Characters without `faceTurn` are not affected at all.
