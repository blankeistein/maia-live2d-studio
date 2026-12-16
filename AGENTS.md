# AGENTS.md

Workflow, PR issue-linking, and asset guidelines live in `.github/CONTRIBUTING.md`.

## Architecture & Packaging
- **Zero Cubism SDK**: keep `src/engine/webglRenderer.ts` and `src/engine/physics.ts` self-contained WebGL2/TypeScript with no character-specific branches.
- **Keep `.webp` valid**: `src/characters/parseRig.ts` supports both `.png` and `.webp` textures; never ban `.webp` in scripts or tests.
- **Sync all 5 locales**: update `zh-CN`, `zh-TW`, `en`, `ja`, and `ko` together for UI copy in `src/i18n/`.
- **Source-ZIP self-containment** (`config/sourceArchive.ts` excludes `config/*.json`, `public/characters/`, and non-default `src/characters/*/pack.json`):
  - Put config imported by `scripts/` or `tests/` in `scripts/*.mjs`, not `config/*.json`.
  - New `scripts/*.mjs` and `tests/*.test.mjs` must pass in single-pack mode (use `os.tmpdir()` fixtures or skip gracefully when `public/characters/` is absent).

## Hosting & Assets
- **Cloudflare caching (`public/_headers`)**: keep `Cache-Control` off `/*` (security/permissions headers only) and keep `/downloads/*` on `must-revalidate`.
- **No silent 404s**: SPA routing (`config/wrangler.jsonc`) serves `index.html` instead of 404 for missing static paths; every referenced asset URL must exist in `dist/`.
- **No `StudioSlider` `scaleX` or `contain: paint`**: clips the hover/active thumb glow ring in `src/index.css`.
- **No Git LFS or `public/` texture atlasing/KTX2**: offline builds need real files on checkout, and source-ZIP parity requires standalone `public/model/rig.json` + `.png` parts.

## Deferred Tradeoffs (Revisit Only With Measurements)
- **Service Worker precaching**: cache-invalidation risk alongside Worker `_headers` and `?v=` busting.
- **103 Early Hints**: assets are dynamic content-hashed chunks or rig-driven part lists; premature hints risk stale preloads.
- **Async i18n splitting**: small locale bundles vs. flash-of-untranslated-text across synchronous controls.
- **MediaPipe idle prefetch**: multi-MB cost when face tracking is unused; load on demand from `public/mediapipe/`.
- **Static-frame or forced `DPR=1` benchmarks**: misrepresent live deformation, mipmap sampling, and Retina pixel cost.

## Checks
Run `npm run check:packs && npm test && npm run build` (plus `node scripts/check-perf-budget.mjs` for VRAM/dimension budget warnings; exits non-zero only on hard limits or broken textures).
