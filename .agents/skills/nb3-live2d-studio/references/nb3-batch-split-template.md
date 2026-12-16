# Nano Banana 3 Batch Split Template (4 passes, any finished artwork)

This is the **default first step of Phase 1**: run it on the master image (or on finished full-body art used as the master) before any per-part prompt. It gets the first ~21 registered parts (22 files with the background) out of one image with four API calls, so a batch of 10–20 characters is practical. The 47-part hierarchy in [nb3-part-decomposition.md](./nb3-part-decomposition.md) is still the target: generate the parts this template does not produce (§4) with the per-part prompts there. When no API key is available for the script, fall back to per-part prompts for everything.

Script: [`scripts/nb3-batch-split/batch_split.py`](../../../../scripts/nb3-batch-split/batch_split.py). Prompts: `scripts/nb3-batch-split/prompts/p1_body.txt` … `p4_eyes.txt` (edit them there, the script reads them at start).

Historical baseline (2026-12-12, before the rear-hair check): 17 full-body illustrations produced 20–22 files each. Eight of the 17 archived layer pairs had transparent gaps inside the face despite restack differences of 3.9–9.8. The new prompts and coverage checks must be evaluated separately.

## 1. Pass structure

One call returns at most 6 layers (layer 0 = background or "everything else", 1–5 = parts). Each pass locates the next crop, so passes run in this order: **P1 → (P2 ∥ P3) → P4**. Different images run fully in parallel.

| Pass | Input | Layers returned |
|---|---|---|
| P1 body | whole image, padded to the nearest supported ratio (`9:16`, `2:3`, `3:4`, `1:1`), `2K` | 0 background · 1 back hair + tail/wings/cape behind the body · 2 body (neck, torso clothing, skirt, legs, shoes; no arms) · 3 both arms + hands + held props · 4 whole head · 5 head accessories (hats, horns, animal ears, hairpins) |
| P2 face | square crop around the P1 head layer, upscaled to 1536 | 0 everything else · 1 face base (features and hair removed, forehead painted complete) · 2 brows · 3 eyes (whole) · 4 nose + mouth |
| P3 hair | same crop as P2 | 0 context · 1 bangs · 2 and 3 side locks · 4 opaque inner rear hair, shaded like the nape, used under P1 only if coverage is missing |
| P4 eyes | square crop around the P2 eye layer, side = 1.4 × width of both eyes, upscaled to 1536 | 0 bare skin · 1 sclera · 2 iris as a full round disc, no highlights · 3 highlights · 4 upper lashes + crease · 5 lower lashes + lower rim + inner-corner outline |

Crop rules:

- Long side locks drag the P1 head layer down to the waist. Cap the head crop height at **1.25 × head width** so the face stays large.
- The eye crop must leave each eye at least ~400 px wide in the 1536 input; below that the model merges lashes into the iris.
- Do not write `girl` or `skull` in prompts. They trip the content filter (`HTTP 400 prohibited_content`); `anime character` and `top of the head` pass.

## 2. Registration is mandatory

Nano Banana 3 **regularly returns a part zoomed and shifted** even with the canvas-lock wording. In the 17-image run, the P1 head layer came back ×2.1–×2.95 too large on 3 images; cropping by that layer cut the torso instead of the face.

After every pass, before using any layer:

1. Run SIFT on the pass input and on each layer's opaque pixels; match with Lowe's ratio 0.75.
2. Fit a similarity transform (`cv2.estimateAffinePartial2D`, RANSAC, 3 px threshold). Accept it with ≥ 10 inliers and a scale between 0.25 and 4.
3. Warp the layer back. Leave it untouched when the fit is within 0.6 % scale and 2 px shift.
4. Small parts with too few features (highlights, lashes) borrow the transform of layer 0 of the same pass (crop passes only; P1 layer 0 is a blank background).
5. Stop the image if the registered P1 head layer still starts below half the image height or spans more than 80 % of its width. Do not spend P2–P4 calls on a bad crop.

Record every fix in the image's `manifest.json` (`passes.<pass>.registration`) so the user can see which layers were moved.

## 3. Long side hair and braids

P3 only sees the head crop, so side locks and braids that hang to the chest are cut at the crop edge, and the P1 body layer paints clothing where they were. Fix it without another call: take the P1 head layer **outside** the head crop (keep a 3 % overlap at the bottom edge), split it at the crop's vertical centre line, and composite each half **under** the matching `hair_side_R` / `hair_side_L` layer.

### Give each visible feature one motion owner

P1 groups pieces by depth to save generation calls. Separate them again according to what drives them before writing the rig. Hide each part in turn. If the same hand, sleeve, cable, badge or ribbon is still visible underneath, re-split the affected layers from the original. Preserve the hidden surface that should be exposed when the foreground moves.

- Move only the head. Rear hair may sway. A waist tail, garment, wing or scarf must stay attached at its own root. Give these pieces their own layer and pivot. Preserve chest-length braids in front of the clothing.
- Move only the arms. Use the anatomical shoulder joint for each pivot. A book, tool, ribbon or floating projection can make the bounding-box corner a bad proxy. Keep moving cuffs and hands out of torso and hair layers.
- If both hands meet an object, separate the object and bind both hands to it. Split its front and back loops when needed for depth. Verify the grab point falls on opaque pixels in both layers.

## 4. Output

Four calls return 22 layers (6 + 5 + 5 + 6). P3's extra sheet is an internal underlay, never a second visible hairstyle. The export still contains up to **21 character parts and one background**. Empty slots below alpha 16 are skipped independently for each side. The background is always written.

Every part is a full-canvas RGBA PNG at the source resolution (height capped at 2752 px, which is what P1 returns), stacked in filename order. `_R` is the character's right = viewer's left, as in `scripts/process_rig.mjs`. Eye and brow layers are split at the emptiest column near the centre of the eye pair (taken from the P2 eyes layer), so a part drawn on one side only stays whole on that side.

| File | Studio part ID | Notes |
|---|---|---|
| `00_background` | — | opaque; drop before rigging |
| `01_back_hair` | `back_hair` | includes tails, wings, rear cape; split `tail` / `tail_*` etc. by hand |
| `02_body_inner` | `body_inner` | neck, torso, skirt, legs and shoes in one layer |
| `03_arms` | `arm_R` + `arm_L` | both arms and held props; cut into `arm_R` / `arm_L` by hand |
| `04_face_base` | `face_base` | ears are still attached |
| `05_nose_mouth` | `nose` + `mouth_closed` | no mouth kit yet; prompts in [§3.3](./nb3-part-decomposition.md#33-mouth-kit-and-closed-eyes-copyable-prompts) |
| `06_eye_{R,L}_sclera` | `eye_*_sclera` | |
| `07_eye_{R,L}_iris` | `eye_*_iris` | |
| `08_eye_{R,L}_highlight_main` | `eye_*_highlight_main` | main and sub highlights together |
| `09_eye_{R,L}_lashes_lower` | `eye_*_lashes_lower` | sometimes faint or empty |
| `10_eye_{R,L}_lashes_upper` | `eye_*_lashes_upper` | crease line included |
| `11_brow_{R,L}` | `brow_*` | |
| `12_hair_side_R`, `13_hair_side_L` | `hair_side_*` | extended per §3 |
| `14_hair_bangs` | `hair_bangs` | ahoge included |
| `15_headwear` | `cat_ear_*` / `head_fin_*` / accessories | all head accessories together |

Not produced by this template (do them with the per-part prompts of [nb3-part-decomposition.md](./nb3-part-decomposition.md)): independent ears, `neck_shadow`, the AIUEO mouth kit, closed/starry eyes, `eye_*_highlight_sub`, `eye_*_crease`, separate skirt and jacket, arms split per side. Copyable prompts for the mouth kit, closed eyes, ears and `neck_shadow` are in [§3.3](./nb3-part-decomposition.md#33-mouth-kit-and-closed-eyes-copyable-prompts). Downscale the parts onto the `864×1152` (or headroom-padded `3:4`) master canvas before feeding a `rigkit` recipe.

Each image folder also gets `compare.jpg` (original | restacked parts), `contact.jpg` (all parts on magenta) and `manifest.json` (crop boxes, part bounds, registration log, restack difference).

## 5. Known limits

- This is generative editing, not matting. Hidden areas (back hair behind the body, forehead, full iris disc, under-clothes) are painted by the model and can drift from the original style.
- Garments that sit both in front of and behind the body (open jackets, capes) can only go to one layer. In the field test, an open jacket went to the back layer and its front panels disappeared under the body layer; a dark sock came back white.
- Highlights and lower lashes are tiny; check them on `compare.jpg`.
- Bangs are one layer. Splitting them into crown + left/center/right pieces was tried separately: the crown layer ignored its "top third only" boundary, so it is not part of this template.
- Each pass is cached by the encoded input, exact prompt, model, endpoint, aspect, resolution and layer count. A pre-fingerprint cache is retained but will not be treated as a fresh result. Use the offline checker below to audit existing sheets without calling a model.
- Respect the source art licence. Non-commercial (`NC`) sources stay non-commercial after splitting.

## 6. Repaint rules

Nano Banana 3 repaints every hidden area; these rules say what it may change and what it must fill.

### 6.1 Requirements for every generation pass

- **Visible pixels stay as drawn.** Every pass begins: keep each layer at the exact original position, scale, line art and colours; do not redraw or restyle anything visible in the original.
- **Hidden areas are painted complete, in the original style**:

| Part | What must be filled |
|---|---|
| back hair (P1, P3 and any replacement) | opaque inner cap, shadowed behind the cheeks, jaw and nape, with no bright exterior highlights or duplicate bangs |
| body (P1) | neck, shoulders and torso under the hair, arms and held items |
| arms (P1) | shoulders under the hair |
| head (P1) | chin and face outline |
| face base (P2) | clean skin under hair, brows, eyes, nose and mouth |
| layer 0 of P3 | forehead, brows and temples in clean skin where the bangs were |
| brows (P2), upper lashes (P4) | the parts the bangs cover |
| bangs (P3) | up to the hair parting |
| side hair (P3) | from the root under the bangs down to the tip (past the crop: §3) |
| sclera (P4) | the parts the iris and lashes cover, with a natural curved lower edge |
| iris (P4) | a full round disc, including what both eyelids hide; iris colour where the highlights were |
| bare skin (P4 layer 0) | skin colour where the eyes, lashes, brows and hair were |

### 6.2 Inspect the hidden surfaces

P1 paints through the occluder. P2 supplies the face base on the same canvas. P3 layer 4 is an independent, matte interior underlay generated alongside the front hair. When there is a hole, composite the registered insert behind P1 only in the face region and its movement margin. Never borrow a visible outer crown, mirror bangs, paint a flat color or remove the face silhouette from the rear layer. For an intentionally hairless design, use `--no-rear-hair name1,name2` only for the identified exceptions.

Before spending P4, the script checks the largest connected face region after excluding a 5% border to avoid ear tips and antialiasing. A rear alpha below 128 there yields `repair` and stops that character. Inspect `rear_hair.png` at native scale. The face-only offsets expose holes. They are diagnostic, not the live mesh. `rear_hair.json` includes missing pixels before and after the insert and two local brightness medians. Nearby pixels may belong to a collar, accessory or different lock. Use the actual nape hair for the visual decision. A median cannot establish a color match.

1. Require continuous rear hair and appropriate shadow, including along the excluded edge. Reject both shiny patches and near-black disks. Keep the prior layer until the replacement passes. For a failed character, pass a complete corrected source-size RGBA back sheet with `--only name --rear-hair corrected.png`. Keep the original prompt and other inputs unchanged to reuse compatible cached passes.
2. Inspect `contact.jpg` by hiding each covering layer in turn. Check roots, neck under the jaw, shoulder caps, clean skin under every expression, eye whites and complete irises. Keep independently animated cast shadows separate.
3. Inspect `compare.jpg` for visible changes and swapped layers. After any replacement or resizing, run the offline checker on the actual full-canvas sheets being packed:

```bash
python scripts/nb3-batch-split/check_rear_hair.py parts/01_back_hair.png parts/04_face_base.png qa
```

4. Verify the final rig in the studio at neutral, left/right and up/down extremes, including some roll. Check the exposed inner hair against adjacent shadows and look for disconnections or clipping throughout the motion. A successful command means ready for this review.
