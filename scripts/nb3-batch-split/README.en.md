# Nano Banana 3 Batch Split Template

[简体中文](./README.md) · **English**

Start Phase 1 of the `nb3-live2d-studio` skill with a master sheet or finished full-body illustration. Four Nano Banana 3 passes produce up to 21 aligned character parts and one background. Check the composite first, then add missing parts using the 47-part specification. The output names match the part IDs in this repository.

Across the historical four-pass samples, 17 character sheets had a front-view restack colour difference of 3.9–9.8, and 8 sets still had transparent gaps behind the face. The script now checks rear-hair coverage separately. Inspect shading and motion seams by eye.

Full rules (four-pass division, cropping, auto-registration, long side-lock handling, output comparison table, known issues) are in [nb3-batch-split-template.md](../../.agents/skills/nb3-live2d-studio/references/nb3-batch-split-template.md).

## How to use

Run these commands from the repository root. Replace `character.png` with your image or directory. For new generations, set `GEMINI_API_KEY` in your local environment first. Keep it out of version control. Generation sends the image to the model service and can incur charges. Only use images you have permission to upload.

### macOS / Linux

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r scripts/nb3-batch-split/requirements.txt
.venv/bin/python scripts/nb3-batch-split/batch_split.py "character.png" out/split --workers 8
```

### Windows PowerShell

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r scripts/nb3-batch-split/requirements.txt
.\.venv\Scripts\python.exe scripts/nb3-batch-split/batch_split.py "character.png" out/split --workers 8
```

### Options and cache

- The script scans input folders recursively for PNG, JPEG and WebP files. `--only name1,name2` selects output names. `--exclude turnaround` skips files whose names contain `turnaround`.
- Each pass is cached to `raw/<pass>/<hash>/` keyed by the input PNG, prompt, model, endpoint, size, aspect ratio and layer count. When all of these match and the files are complete, the cache is reused offline. The script keeps old caches. A cache miss requires new API calls. Use the offline command below to inspect existing layers only.
- The model name defaults to `gemini-nano-banana-3`. Override it with the `NB3_MODEL` environment variable.
- To adjust the prompts, edit `prompts/p1_body.txt` through `prompts/p4_eyes.txt`.

## Checking the first split

1. Start with one image. If you already have transparent layers, [check and bind them directly](../../docs/FAQ_REMAKE.en.md).
2. First inspect the rear hair shown alone in `rear_hair.png` and the area after the face moves away, then look at `contact.jpg` and `compare.jpg`. Behind the face, continue the shadow colour of the neighbouring nape strands. Light hair must also avoid the outer highlights. Check hair roots, shoulders and neck, eyelids and held props.
3. The left/right split uses the centre of the full eye pair from the second pass and finds the column with the fewest valid pixels in the middle region. The character's right side `_R` maps to the viewer's left. If only one side is output, check whether the other side of the source is empty or the whole side has alpha below 16. The background is always written.
4. Check mouth shapes, closed eyes and hem, and add parts as the character needs. Use the [copyable prompts](../../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md#33-mouth-kit-and-closed-eyes-copyable-prompts) for mouth shapes and closed eyes. After you generate a character pack, run `npm run check:packs`, then test head turns and blinks in the workbench.

## Four-pass division

| Pass | Input | Layers split out |
|---|---|---|
| P1 body | Whole image | Background · back hair (with tail, wings, cape behind the body) · body · both arms and held props · whole head · headwear |
| P2 face | Square crop of the P1 head layer | Face base · eyebrows · eyes · nose+mouth |
| P3 hair | Same as P2 | Bangs (with ahoge), side hair on both sides, separate shadowed rear-hair insert |
| P4 eyes | Square crop of the P2 eyes layer | Sclera · iris (full circle, no highlight) · highlight · upper lashes · lower lashes |

Run P1 first, then P2 and P3 in parallel, then P4. Different images can run concurrently.

## Two mandatory post-processes

1. **Automatic alignment**. the model often scales or shifts a whole layer (3 of 17 measured sheets had the head layer enlarged 2–3x), so cropping by it would cut into the body. Every pass snaps each layer back with SIFT features and writes the record to `manifest.json`.
2. **Long side locks**. side locks and braids that hang to the chest are cut off by the head crop. The script takes the part of the P1 head layer outside the box and attaches it below the side-hair layers.

## Repaint (inpaint) rules

- **Preserve visible artwork.** Keep the original position, scale, linework and colours.
- **Fill hidden regions.** P1 fills rear hair behind the face and torso, the neck beneath the hair and shoulders under the arms. P2 restores the forehead, temples and cheeks. Continue side locks from root to tip and complete brows and lashes under the bangs. Fill the iris with its underlying colour, including the area beneath the highlight.
- **Keep the original layer order.** P3 creates a separate shadowed insert. Place it behind the original rear hair only where P1 left gaps. Keep each verified layer until its replacement passes the same checks.
- **Check and recover**. Before P4 the script checks rear-hair coverage inside the face outline and stops that character with a non-zero status when it finds a gap. Read the gap count and the jaw-adjacent luminance in `rear_hair.json`, then compare colours on the same hair lock. To fix it, use a full transparent rear hair at source size and add `--only <character> --rear-hair corrected_rear.png` to the original command. Use `--no-rear-hair <character>` only for characters that really have no rear hair. Still check head turn, tilt up and tilt down on the other successful results.
- **Offline check of existing layers**. From the repo root run `python scripts/nb3-batch-split/check_rear_hair.py rear_hair.png face_base.png check_dir`. Use your virtual environment’s Python interpreter. Both images must be full RGBA canvases with the same coordinates. This check does not call the model.

Details are in section 6 of the template document.

## Output

Each image returns 22 layers across four passes (6 + 5 + 5 + 6). The shadowed hair insert added in the third pass is only used to composite the rear hair. Final output is at most 21 character parts and 1 background. Empty parts are judged per side independently and skipped when all pixels have alpha below 16.

```
out/split/<image name>/
  parts/        00_background … 15_headwear (_R = character right = viewer left)
  reference/    whole head and both eyes, not split further
  rear_hair.png rear hair layer and face-base displacement check
  rear_hair.json occlusion coverage and luminance reference data
  compare.jpg   source on the left, all parts restacked on the right
  contact.jpg   overview of all parts on a magenta backdrop
  manifest.json crop boxes, part bounding boxes, registration records, restack colour difference
```

This generates starter parts only. Ears, mouth kit, closed eyes, separate left/right arm layers and more are completed per the [47-part spec](../../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md). Before handing off to `rigkit`, run the offline check again on the final rear hair and face base. Splitting does not change the source image licence.
