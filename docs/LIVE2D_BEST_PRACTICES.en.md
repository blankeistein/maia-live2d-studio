# Live2D layers and web rigging in LangCore v2

[简体中文](./LIVE2D_BEST_PRACTICES.md) · **English** · [日本語](./LIVE2D_BEST_PRACTICES.ja.md) · [한국어](./LIVE2D_BEST_PRACTICES.ko.md)

This guide describes the original 38-part LangCore v2 rig. For a new pack, start with the [new character compatibility checklist](./CHARACTER_COMPATIBILITY_CHECKLIST.en.md), [current layer specification](../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md), and [four-pass split](../scripts/nb3-batch-split/README.en.md). Use the groupings below to decide which details need independent movement.

---

## 1. Preparing a layered PSD

### Face and expressions
| Area | Layers | What to check |
|---|---|---|
| **Face and ears** | `face_base`, `ear_L`, `ear_R`, `nose` | Separate the ears from the face. Turn `ParamAngleX` in both directions. The far ear should disappear behind the cheek as the nose moves across the face. |
| **Eyes** | `sclera`, `iris`, `highlight_sub`, `highlight_main`, `lashes_lower`, `lashes_upper`, `crease` and a `closed` variant per eye | Clip the iris and highlights to the sclera. Give highlights a slight delay and allow the lash tips to settle. Blink during a turn to check that the crease folds with the lid and no iris shows through. |
| **AIUEO mouth** | `mouth_cavity`, `mouth_tongue`, `mouth_teeth`, `mouth_lip_open`, `mouth_closed` | Clip the tongue and teeth to the cavity. Check opening, smile, funnel (O), pucker (U), sideways movement and cheek puff individually, then combine them with head turns. |
| **Eyebrows** | `brow_L` / `brow_R` | Three-dimensional curve deformation via `Y` (up/down), `Angle` (tilt) and `Form` (cubic Bézier arch/frown) |

### Hair, clothing and accessories

- **Hair and headwear**. Separate back hair, bangs, side locks, the crown tuft and each ear. Keep the roots attached to the skull as the tips swing. Check the rear layer by itself for gaps behind the face.
- **Body and clothing**. Separate the arms at the shoulders, allow the chest and skirt to move independently, and give ribbons their own motion. Check the overlap between collar, neck shadow and jaw when looking down.

---

## 2. How the web renderer uses the parts

Studio uses TypeScript and WebGL2 without a Cubism SDK dependency. The table links the rigging concepts in the reference design to their implementations.

| Technique | Reference | Implementation |
|---|---|---|
| 2.5D character rendering | Inochi2D, Inox2D and `@ikijs/engine` | [WebGL2 renderer](../src/engine/webglRenderer.ts) draws the rig’s textured meshes in order. |
| Surface and path deformation | Warp and path deformers | [Bézier warps](../src/engine/bezierWarp.ts) use cubic surfaces for broad areas and curves for details such as lashes, brows and lips. |
| Clipping | Clipping IDs and dynamic masks | The [renderer](../src/engine/webglRenderer.ts) uses the stencil buffer to confine eye and mouth details to their masks. |
| Secondary motion | Physics3 pendulums | [Physics](../src/engine/physics.ts) runs coupled `MultiPendulumChain` pendulums (hair, eye highlights, lash tips, skirts, ribbons, optional tail) plus a 2D bust spring. |
| Face tracking | ARKit blendshapes and One Euro filtering | The [face tracker](../src/engine/faceTracker.ts) maps MediaPipe signals to rig parameters. [Audio lip sync](../src/engine/audioLipSync.ts) can drive the mouth from sound. |

For a quick review, compare the neutral pose with turns in both directions. Blink, open the mouth and tilt the torso at each angle. Check the neck seam, hair roots, far eye and edges of the mouth before tuning motion.

---

## 3. Optional data-driven 9-axis head schema

A `rig.json` manifest can opt into data-driven 3×3 head warp grids, angle-driven opacity ramps, and yaw-driven draw-order shifts. Legacy rigs that omit these fields stay on the standard 3-axis procedural path; the **Params → Head** 9-axis toggle retains the user's preference across character switches and displays a 3-axis fallback hint when the active rig lacks 9-axis data.

### Root `head9Axis` object

- `version`: optional, must be `1` (defaults to `1`).
- `parallaxScale`: optional number in `[0, 1]` (defaults to `1`). Scales procedural head parallax, perspective shrink, cheek yaw warp, and per-role `ax * sideSign` yaw foreshortening while 9-axis is active. Neck-joint follow and head roll (`ParamAngleZ`) remain active so the neck stays welded and 9-axis deltas rotate with head tilt. Set `0` to avoid stacking procedural yaw on top of authored grids.
- `groups`: keyed by `'hair' | 'head' | 'face' | 'accessory'`, binding only to head-attached roles in that group; parser validation requires at least one eligible non-excluded head-attached part in the group (excluding collars/body accessories and user-worn props).
  - `bounds`: optional `{ x, y, w, h }` canvas-pixel reference box. When omitted, `loadRig` infers the union box strictly from the head-attached parts that actually bind (so mixed groups such as `accessory` exclude collars, straps, waist ribbons, and tails).
  - `exclude`: optional list of part IDs to skip for the shared group grid.
- `parts`: keyed by part ID, evaluated in each part's local `[0, 1] × [0, 1]` UV space and validated against the same head-attached part eligibility in both the parser and renderer.
- Each group or part grid set accepts up to nine keyform poses — `center`, `left`, `right`, `up`, `down`, `upLeft`, `upRight`, `downLeft`, `downRight` — where each pose provides `{ dx: number[16], dy: number[16] }` (row-major 4×4 cubic Bézier control-point deltas in canvas pixels). Omitted diagonal corners are synthesized as `gx + gy - g0`.

### Per-part `angleOpacity` and `zShiftByAngleX`

- `angleOpacity`: `{ x?: AxisRule, y?: AxisRule }`, where each axis rule accepts `minOpacity` (default `0`), `maxOpacity` (default `1`), `fadeInStart`/`fadeInEnd`, and `fadeOutStart`/`fadeOutEnd` in degrees (typically within `[-30, 30]`). When 9-axis is toggled off, `angleOpacity` evaluates at neutral `(0°, 0°)` so profile overlays stay hidden.
- `zShiftByAngleX`: `{ neg?: number, pos?: number, threshold?: number }` (`threshold` defaults to `12` in `[0, 30]`). Offsets draw-order `zIndex` by `neg` when `ParamAngleX <= -threshold` and by `pos` when `ParamAngleX >= +threshold`, reverting to base `zIndex` in 3-axis mode.

```json
{
  "head9Axis": {
    "version": 1,
    "parallaxScale": 0.4,
    "groups": {
      "face": {
        "exclude": ["nose"],
        "left":  { "dx": [0, 0, "...16 values"], "dy": [0, 0, "...16 values"] },
        "right": { "dx": [0, 0, "...16 values"], "dy": [0, 0, "...16 values"] },
        "up":    { "dx": [0, 0, "...16 values"], "dy": [0, 0, "...16 values"] },
        "down":  { "dx": [0, 0, "...16 values"], "dy": [0, 0, "...16 values"] }
      }
    },
    "parts": {
      "nose": {
        "left":  { "dx": [-4, "...16 values"], "dy": [0, "...16 values"] },
        "right": { "dx": [4, "...16 values"],  "dy": [0, "...16 values"] }
      }
    }
  },
  "parts": [
    {
      "id": "ear_L",
      "zShiftByAngleX": { "neg": 0, "pos": -20, "threshold": 12 },
      "angleOpacity": {
        "x": { "minOpacity": 0.2, "maxOpacity": 1, "fadeOutStart": 10, "fadeOutEnd": 28 }
      }
    }
  ]
}
```
