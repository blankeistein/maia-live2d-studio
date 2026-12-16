# Character Remake Quick FAQ

[简体中文](./FAQ_REMAKE.md) · **English**

Use this guide to recover a failed split, clean up layers and prepare a character pack for review.

---

## 1. Nano Banana 3 returns `503` / Antigravity image quota exceeded?

Generate the 2K or 4K part sheets in **Google AI Studio** or **Google Flow**. Save them to your working folder, then resume extraction, alignment and rigging in Antigravity or Codex. You can also use an image tool that produces transparent layers. See the local Qwen + Astra setup in [Workshop entry 3](https://github.com/Misakago/langcore-live2d-studio/discussions).

### No image tool or API key?

Keep the master. Use the artist's transparent PNGs or separate the layers by hand and paint in any hidden areas. Export every layer on the original canvas with the same coordinates and transparent margins. Check the alpha channel, edges and alignment with [rigkit](../scripts/rigkit/) before cropping and rigging.

A flat PNG cannot recover hidden artwork. List the missing parts and resume when you have layers or a configured [batch split tool](../scripts/nb3-batch-split/README.en.md). Keep API keys out of issues.

## 2. Outfit or hair turns green or cyan, or green-screen keying eats through the clothes?

Use native RGBA transparent PNGs when available. Green-screen keying can erase green or cyan details. If you need an opaque background, try pure white and flood-fill from the edges. Inspect the highlights and white fabric after extraction. Community contributor @Molinzzj (小太阳) used this approach for a 47-layer, 2K character.

## 3. Leftover dark lines in the eyes, or chopped blocks on sleeve or hair edges?

Look at the boundary between the sclera and lashes on overlapping sheets. Open the affected layer in `public/characters/<your_pack>/parts/` (for example `eye_L_sclera.png` or `face_base.png`). Remove stray marks or repair the edge, keep the canvas size and save. Refresh the browser to check the result. For inspecting the six mouth layers' alpha edges, staging in-memory PNG replacements, and verifying draw order / `clipBy` before saving, run `npm run texture-viewer` (local-only, never edits `rig.json`).

## 4. Which terms apply to my original character?

If the artwork, layered PNGs and rig data are all original and you own the rights, you can set the license for those files. Putting your work in the local `public/characters/<id>/` directory does not automatically apply the official capsule terms. When you deliver a whole ZIP, a player or a modified service, check the included files against the [deliverable types and source notes](./ASSETS_LICENSE.md#original-characters).

## 5. How do I submit a character for the top bar?

1. First open a [character capsule application](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=05-capsule-slot.yml) and wait for a maintainer to confirm before submitting the PR.
2. The PR body must contain `Fixes #<issue number>`.
3. Keep the pack self-contained in `src/characters/<id>/` and `public/characters/<id>/`. Include five locales, a creator name and link, a portrait, the rig, all its textures and a `LICENSE.md` consistent with the [capsule terms](./ASSETS_LICENSE.md#character-capsule-promotion--角色胶囊宣传授权). Keep engine changes separate and avoid hard-coded character IDs.
4. Run the checks locally.
   ```bash
   npm run check:packs
   npm test
   npm run build
   ```

## 6. The agent says layers are still missing before packing?

The split is unfinished. Find the missing file in this table and generate only that part:

| Missing | Where the prompt is |
|---|---|
| `01_back_hair` has a hole behind the face | Layer 4 of [p3_hair.txt](../scripts/nb3-batch-split/prompts/p3_hair.txt). Place the result under the existing back hair, then run the [rear-hair check](../scripts/nb3-batch-split/README.en.md) |
| `14_hair_bangs`, `12_hair_side_R`, `13_hair_side_L` | Layers 1, 2 and 3 of [p3_hair.txt](../scripts/nb3-batch-split/prompts/p3_hair.txt) |
| `05_nose_mouth` | Layer 4 of [p2_face.txt](../scripts/nb3-batch-split/prompts/p2_face.txt) |
| `mouth_*`, `eye_R_closed`, `eye_L_closed`, `ear_*`, `neck_shadow` | The four passes do not produce these. Use the [copyable prompts](../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md#33-mouth-kit-and-closed-eyes-copyable-prompts). Ears and neck shadow are optional |

Each prompt file describes a whole pass and expects a head crop as its input. To get one layer by hand, attach the head crop, copy that layer's paragraph and ask for that layer only. Then paste the result back at the crop box. [§3.3](../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md#33-mouth-kit-and-closed-eyes-copyable-prompts) explains the crop, the canvas lock and the transparent background.

With an API key, [batch_split.py](../scripts/nb3-batch-split/README.en.md) generates and aligns everything in the first three rows. `npm run check:packs` needs [Node.js](https://nodejs.org/).

---

## Help and submissions

- 🌐 [Discord](https://discord.gg/8xuhXXWG8)
- 🛠️ Splitting Q&A · [Discussions #15](https://github.com/Misakago/langcore-live2d-studio/discussions/15)
- 🎨 Workshop submissions · [Discussions #49](https://github.com/Misakago/langcore-live2d-studio/discussions)
