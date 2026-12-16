# New Character Compatibility Checklist

[简体中文](./CHARACTER_COMPATIBILITY_CHECKLIST.md) · **English** · [日本語](./CHARACTER_COMPATIBILITY_CHECKLIST.ja.md) · [한국어](./CHARACTER_COMPATIBILITY_CHECKLIST.ko.md)

Run through this checklist before shipping a new character pack. Linked source files are the authority for exact fields, part roles, and limits.

## 1. `rig.json` contract

- [ ] Set `"schema": 2`, logical canvas size, pixel-space `pivot`/`bounds`, and relative PNG paths (`./characters/<id>/parts/<part>.png` in-repo, `./parts/<part>.png` for standalone `?pkg=` packs).
- [ ] Declare optional capabilities explicitly in `rig.json` instead of relying on engine fallbacks—see [`parseRig.ts`](../src/characters/parseRig.ts) and [`types.ts`](../src/characters/types.ts) for supported fields.
- [ ] Every referenced part PNG exists, uses native RGBA transparency (no matte background or painted checkerboard), and aligns with the rig's logical canvas.

## 2. Part roles and groups

- [ ] Use canonical role names from [`partRole.ts`](../src/engine/partRole.ts), not legacy compatibility aliases (use `head_fin_*` for organic ears; reserve `cat_ear_*` for LED-lit ears).
- [ ] Set each part's `group` deliberately and check [`outfitAccessories.ts`](../src/characters/outfitAccessories.ts) so toggleable outfit items stay separate from core anatomy.

## 3. Pack metadata and licensing

- [ ] Complete `src/characters/<id>/pack.json` with `license`, `assetBase`, `avatar`, and localized `i18n` entries matching `src/i18n/`.
- [ ] Add `public/characters/<id>/LICENSE.md` with terms consistent with [`ASSETS_LICENSE.md`](./ASSETS_LICENSE.md).

## 4. Engine neutrality

- [ ] Keep `src/engine/` free of character IDs, pack paths, single-character workarounds, and runtime imports from `src/characters/` (type-only `../characters/types` imports only).
- [ ] Before changing `src/engine/` or shared docs, ask whether the logic makes sense for an unrelated character; if not, move it into `rig.json`.
- [ ] Link docs to code and schema definitions rather than copying mutable constants or role lists into prose.

## 5. Verification

- [ ] `npm run check:packs`, `npm test`, and `npm run build` all pass.
- [ ] Visually check neutral pose, extreme head angles, blinks and mouth shapes, arm swing, cloth/tail physics, accessory toggles, and mobile headroom.
