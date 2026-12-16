# 2.5D Holo Card & 3D Transparent Acrylic Brick Pipeline

A character-agnostic, zero-SDK, zero-CDN production pipeline for sealing **any** Live2D character (in-Studio character packs or external transparent PNGs / multi-layer packs) into an interactive **2.5D Holographic Card** and **100% Transparent 3D Crystal Acrylic Brick**.

> Creative & shader attribution: [LerSent001/holo-card](https://github.com/LerSent001/holo-card) (MIT License; creative inspiration `@乌托邦的香蕉`) & [maobao-ai/banana3-25d-parallax](https://github.com/maobao-ai/banana3-25d-parallax) (MIT License, `@maobao_ai`).

---

## 1. Studio Zero-Config Reuse (Any `src/characters/<id>/pack.json` Character)

Every character registered under `src/characters/` automatically works in Holo Card / 3D Acrylic Brick mode with **zero per-character code**:

1. Switch to any character in the top toolbar (and optionally pose an expression, mouth shape, prop, or angle in Studio).
2. Choose **Holo Card / 全息卡** in the toolbar or open `?card=1`. To use the command menu, press `⌘K` on macOS or `Ctrl+K` on Windows and Linux, then choose **Holo Card**.
3. The pipeline automatically:
   - Hides Studio rigging sidebars for a clean dedicated collectible showcase.
   - Scans the character's tight alpha silhouette (`scanSubjectAlphaMetrics`) and centers/scales it isotropically onto a standardized `5:7` (`1000×1400`) master via `computeSubjectAutoFitRect` (preserving hands, cat ears, wings, and bottom-grounded portrait proportions across different rigs).
   - Freezes the pose cleanly inside the collectible (zero unwanted wobble or involuntary animation; switchable to **Live animated** inside **Style** if desired).
   - Switches cleanly between **2.5D Flat Card** and **3D Transparent Acrylic Brick** (6-sided translucent optical PMMA crystal block with all 12 visible edges and 360° see-through rear inspection).
   - Exports a single self-contained offline `.html` collectible with **Export HTML**.

---

## 2. Drag-and-Drop / UI Import for External Live2D Characters

Anyone with an external Live2D model (Cubism, VTube Studio transparent screenshot, or custom character art) can reuse the pipeline directly in the browser without editing code:

- **Single transparent PNG**: Drag-and-drop (or select via **Style → Select PNGs**) any transparent character cutout PNG. The pipeline auto-detects transparency, runs alpha-bbox auto-framing, updates the crystal side engraving to the filename, and seals it cleanly into the 2.5D Card & 3D Acrylic Brick.
- **`holo-card` 4-layer pack folder**: Drop or select a directory containing `character.png`, `background.png`, `ui.png`, `structure.png`, `back.png`, and `manifest.json`.
- **`banana3-25d-parallax` multi-layer folder**: Drop or select a directory containing `scene_config.json` + `L1.png..LN.png` to distribute layers along real 3D Z-planes inside the crystal block.

---

## 3. Reusable CLI Pipeline (`npm run build:card`)

Batch-generate zero-CDN offline `.html` collectibles (with built-in **2.5D Flat Card / 3D Acrylic Brick** toggle) for any Live2D character or pack directory from the terminal:

```bash
# 1) Turn ANY transparent Live2D character PNG into a 3D Transparent Acrylic Brick + 2.5D Holo Card
npm run build:card -- \
  --character ./my-live2d-character.png \
  --name "My Character" \
  --mode slab \
  --thickness 32 \
  --out ./dist-cards/my-character.html

# 2) Package an existing holo-card 4-layer directory (or banana3-25d-parallax folder)
npm run build:card -- \
  --pack ./my-holo-pack/ \
  --mode flat \
  --out ./dist-cards/my-card.html

# 3) See all options (depth, glow, foil, custom background/UI/back, --no-autofit)
npm run build:card -- --help
```

### Shared Pipeline Modules

| Stage | Module | Role |
| --- | --- | --- |
| Pure math & auto-framing | `src/engine/holoCardMath.ts` | Alpha-bbox auto-fit, 3D slab Z-geometry, dynamic lighting, pack file classifier |
| Browser normalization & assets | `src/engine/holoCardAssets.ts` | Alpha scanner, 5:7 master normalizer, procedural presets, local pack loader |
| WebGL2 HDR & crystal extrusion | `src/engine/holoCardRenderer.ts` | Rainbow foil, silhouette/Sobel contour bloom, 6-tap optical acrylic extrusion |
| Standalone offline HTML generator | `src/engine/holoCardExport.ts` | Zero-CDN `.html` collectible shared by both Studio UI and CLI |
| Batch CLI runner | `scripts/build-holo-card.mjs` | Node 22 CLI reusing `holoCardMath.ts` + `holoCardExport.ts` |
