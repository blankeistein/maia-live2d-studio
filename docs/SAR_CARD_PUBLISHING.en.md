# Publishing SAR cards on GitHub

[简体中文](./SAR_CARD_PUBLISHING.md) · **English**

SAR cards use the same GitHub package format as characters, accessories and plugins: list the card files in `langcore.json` at the root of your public repo, and anyone can load them with `owner/repo` or a share link. No PR, no redeploy.

## 1. Make the cards

Open **SAR Card → Card library**. Create art and effects under **Upload**, or choose **Save to card library** under **In use** to save the whole card. Exporting one item downloads one `.sarcard.json` file.

Choose **Upload → Publish to GitHub → Export all files**. Unzip the archive and put the entire `sar-cards/` folder in the repository root. Keep the filenames unchanged. Copy the `sarCards` snippet for step 3.

## 2. Put them in a repo

Create a repository from the [official template](https://github.com/Misakago/langcore-live2d-package-template) or reuse an existing LangCore package repository:

```
your-repo/
├─ langcore.json
└─ sar-cards/
   ├─ card-1a2b3c4d.sarcard.json
   ├─ face-5e6f7a8b.sarcard.json
   └─ gold/                      # optional: pictures as files
      ├─ char.png
      └─ frame.png
```

Exported files embed their pictures (data URLs) and work as they are. To keep the repo easier to edit, you can move pictures out as PNG / JPEG / WebP files and write paths **relative to the .sarcard.json**, e.g. `"character": "gold/char.png"`.

## 3. Write langcore.json

Add the exported `sarCards` paths to `langcore.json` at the repository root.

```json
{
  "schema": 1,
  "name": "My SAR card pack",
  "author": "your-name",
  "license": "CC BY-NC 4.0",
  "sarCards": [
    "sar-cards/card-1a2b3c4d.sarcard.json",
    { "file": "sar-cards/face-5e6f7a8b.sarcard.json" }
  ]
}
```

`sarCards` can sit next to `characters`, `accessories` and `plugins` in the same file. Each repo supports up to 24 entries. For larger collections, choose a batch for each repository and copy its snippet. Merge paths into an existing `sarCards` array if present.

## 4. Share

Push the files and manifest to your public repository. In **Publish to GitHub**, enter your actual `owner/repo` or GitHub repository URL, select a published item and copy its generated link. Open the link in a fresh window to check the result before sharing. Generating a link does not upload files.

- Follow `owner/repo` under **SAR Card → Card library → Library → GitHub repos**; its cards join the library and sync each time the card page opens.
- Or share a link: `https://langcore-live2d-studio.togetherconsider.workers.dev/?pkg=owner/repo&sar=card-1a2b3c4d`
  - `sar=` is the card's file name without `.sarcard.json`; the link opens straight into that card.
- Pin a version with a tag or commit for jsDelivr caching: `?pkg=owner/repo@v1.0.0`.

## `.sarcard.json` format

```json
{
  "format": "langcore-sar-card",
  "version": 1,
  "kind": "card",
  "name": "Warm gold test card",
  "author": "your-name",
  "cover": "gold/cover.webp",
  "face": {
    "title": "Test portrait",
    "rarity": "SSR",
    "background": "gold/bg.jpg",
    "frame": "gold/frame.png",
    "character": "gold/char.png",
    "fit": { "scale": 1.22, "x": 0, "y": 40 }
  },
  "effect": {
    "pattern": 4, "material": 3, "lighting": 2, "motif": 1,
    "holo": 100, "glass": 100, "sand": 100, "depth": 100,
    "colors": { "edgeSpec": "#ffd27a", "metalTint": "#ffb347", "aura": "#ff9e5e" }
  },
  "settings": { "back": 0, "angle": 14, "motion": 80, "speed": 100 }
}
```

| Field | Meaning |
| --- | --- |
| `kind` | `card` for a whole card (face + effect + settings), `face` for the art, `effect` for effects only |
| `face.background` | Fills the card; defaults to the city background |
| `face.frame` | PNG, about 7:10, transparent window; defaults to the built-in foil frame, `title` / `rarity` print on the name plate |
| `face.character` | Transparent PNG standing on the card bottom; parts beyond the frame stick out; defaults to the live LangCore |
| `face.fit` | `scale` 0.3–2, `x` −500–500, `y` −700–500 (card design pixels) |
| `effect.pattern` | Foil pattern 0–5: Starburst, Prism grid, Cosmos waves, Cracked ice, Diagonal foil, Diamond lattice |
| `effect.material` | Material 0–5: Quicksand, Acrylic, Cracked ice, Etched foil, Matte UV, Clean TCG |
| `effect.lighting` | Lighting 0–3: Gallery, Rim, Golden, Moonlit |
| `effect.colors` | `#rrggbb` for `edgeSpec` `edgeBase` `metalTint` `aura` `sand1` `sand2` `part1` `part2`, plus four `sequins` |
| `settings.back` | Backdrop 0–2: Studio, Obsidian, Gallery |

## Safety rules

- Pictures may only be data URLs (png / jpeg / webp), png / jpg / webp on `raw.githubusercontent.com` or `cdn.jsdelivr.net/gh/`, or paths inside the repo (no `..`, only `A-Z a-z 0-9 . _ - /`). SVG and other hosts are refused.
- Numbers are clamped to the ranges above, colors must be `#rrggbb`, and one picture is at most 12 MB. A card that fails these checks is skipped; the rest of the repo still loads.
- Published items are read-only: use, favourite or export them, or pick "Make my own copy" under In use.

> Third-party cards are maintained by their authors; this project is not responsible for their content.
