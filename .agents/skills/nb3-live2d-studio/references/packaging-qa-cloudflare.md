# Self-Contained Packaging, Visual QA, Demo Video & Cloudflare Deployment

## 1. Zero-CDN Self-Contained Build Configuration
Ensure the built `dist/` folder works on any static host or subpath with zero external network calls:
1. **`config/vite.config.ts`**: Set `base: './'` so all JS, CSS, PNG, JSON, and WASM paths resolve relatively.
2. **Fonts**: Use system UI / CJK font stack in `src/index.css` (`-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", ...`) — remove any Google Fonts `<link>` tags.
3. **MediaPipe**: Keep `public/mediapipe/` (`face_landmarker.task` + WASM files) bundled inside `public/` so Vite copies them verbatim into `dist/mediapipe/`.
4. **Rig Manifest**: Every `src` in `public/model/rig.json` must be relative (`./model/parts/<id>.png`).

## 2. Playwright Visual QA Protocol
Never ship without inspecting rendered WebGL screenshots on both desktop and mobile viewports.

Launch Playwright Chromium with hardware/ANGLE WebGL flags (use `channel: 'chrome'` if the bundled headless shell binary is missing or mismatched):
```js
const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'],
});
```

### Headless QA Setup Notes (Current Studio)
1. **Target character URL**: Open `/?char=<id>` for built-in packs (or `/?pkg=<owner>/<repo>` for decentralized GitHub packages).
2. **Suppress first-visit modals**: Pre-populate `localStorage` via `context.addInitScript` before `page.goto()` so onboarding dialogs (`music-prompt-title`, `studio-tour-title`) do not intercept Playwright clicks:
   ```js
   localStorage.setItem('live2d-studio-tour-done', '1');
   localStorage.setItem('live2d-studio-bgm-consent', 'off');
   ```
3. **Optional runtime API routes on static `dist/`**: When serving `dist/` from a bare static HTTP server (without Cloudflare Worker / Vite dev bridge), stub `/api/presence` (`200 {"online":1}`) and `/api/iphone/status` + `/api/iphone/stream` (or exclude those optional endpoints from the static asset failure check) so business-asset errors (`status >= 400`) remain strictly `0`.

### Mandatory Verification Matrix
1. **Desktop `1440×900` (`deviceScaleFactor: 1`)**:
   - Neutral idle pose (verify full framing, crisp chrome, zero logo/clutter)
   - Expression presets (`Happy`, `Wink`, `Starry`, `Shy Pout`) + AIUEO vowels
   - Combined head/body tilt (`AngleX ±18°, AngleY ±12°, BodyAngleZ ±10°`) — verify zero head-neck detachment and zero diagonal eye shearing
2. **Mobile `390×844` (`deviceScaleFactor: 2, isMobile: true, hasTouch: true`)**:
   - Home view (character full body + floating mode pill + 6-tab dock)
   - `Emotes` sheet open (verify ahoge & cat ears stay clear of the top bar; face sits centered above the sheet)
   - Dark mode + `Camera` sheet idle (verify zero empty PiP card overlapping the character)
   - Active mock tracking in Privacy Mode (verify compact top-right landmarks PiP + `30 FPS` + `YAW/PITCH/ROLL` telemetry)
3. **Hard Pass Criteria**:
   - `pageerror === 0`, `console.error === 0`, failed network requests (`status >= 400`) === `0`.
   - Inspect every captured screenshot via `read_file` before declaring success.

## 3. Optional Showcase Video Recording (`window.__studioDemo`)
Expose an inert demo bridge in `App.tsx` (`window.__studioDemo.setMockTracking / setRenderView / setCursorTarget`) that stays completely inactive unless called by a recording script:
- Use smooth, natural angle bounds (`|AngleX| <= 20°`, `|AngleY| <= 14°`) to avoid uncanny poses.
- Demonstrate cursor follow, expressions + AIUEO lip-sync, physics hair/skirt sway, wireframe mesh, dark mode, and privacy-mode mock landmarks tracking with clean minimal subtitle callouts.
- Capture via Playwright `recordVideo` (or frame sequence) and transcode to H.264 MP4 (`yuv420p`, `faststart`) using `ffmpeg`.

## 4. Static Archive & Cloudflare Workers Static Assets Deployment

### A. Build & Clean Static Archive
```bash
npm run build
find dist -name '.DS_Store' -delete
rm -f <project-name>-static.zip
(cd dist && zip -qr ../<project-name>-static.zip .)
```

### B. `config/wrangler.jsonc` Template (Workers Static Assets — Not Legacy Pages)
Always use **Cloudflare Workers Static Assets** with current `compatibility_date` and observability enabled:
```jsonc
{
  "$schema": "../node_modules/wrangler/config-schema.json",
  "name": "<worker-name>",
  "compatibility_date": "2026-12-09",
  "assets": {
    "directory": "../dist",
    "not_found_handling": "single-page-application"
  },
  "observability": {
    "enabled": true,
    "traces": {
      "enabled": true
    }
  }
}
```

### C. Dry-Run, Deploy & Live Smoke Test
1. Verify auth (`npx -y wrangler whoami`; if unauthenticated, ask user to run `npx wrangler login`).
2. Dry-run and deploy:
   ```bash
   npx -y wrangler deploy --config config/wrangler.jsonc --dry-run
   npm run deploy
   ```
3. Smoke-test live endpoints (in `zsh`, **never** name a loop variable `path` because it shadows `$PATH`!):
   ```bash
   for p in "" "model/rig.json" "model/parts/face_base.png" "mediapipe/face_landmarker.task"; do
     code=$(curl -s -o /dev/null -w "%{http_code}" "https://<worker-url>/${p}")
     echo "/${p} -> HTTP ${code}"
   done
   ```
4. Confirm every critical asset returns `HTTP 200` and the live HTML references the latest Vite asset hash.

## 5. Zero-Deploy Decentralized GitHub Package (`?pkg=owner/repo`)
For sharing a new character without forking the Studio or deploying a Cloudflare Worker, publish a **public** GitHub repository based on `Misakago/langcore-live2d-package-template`:
1. **Layout**:
   - `langcore.json` (`schema: 1`) declaring `characters: [{ id: "<id>", pack: "characters/<id>/pack.json" }]` (remove template sample accessories/plugins if unused, since `?pkg=` auto-wears declared accessories).
   - `characters/<id>/pack.json` with `"assetBase": "."`, `"rig": "rig.json"`, and `"order": 100`.
   - `characters/<id>/rig.json` (`schema: 2`, `parts[].src` normalized to `"parts/<partId>.png"`), `avatar.png`, `LICENSE.md`, and `parts/*.png` (all ASCII filenames, `<= 128` parts, canvas `<= 4096×4096`).
2. **Live share URL**:
   - Track `main` automatically (recommended for ongoing updates): `https://langcore-live2d-studio.togetherconsider.workers.dev/?pkg=<owner>/<repo>` (Cloudflare Workers / local dev resolves the floating branch to an immutable commit SHA via `/api/github-ref` with a 60s edge cache so both manifests and PNGs load coherently from `cdn.jsdelivr.net/gh/.../@<sha>`; static deployments without `/api/github-ref` fall back to same-origin `raw.githubusercontent.com` with `?v=<contentHash>` cache tagging — if you repaint PNGs without changing `rig.json` bounds on a static deployment, bump `rig.json`'s `version` field).
   - Pin an immutable release tag: append `@v1.0.0` (skips branch resolution and loads both manifests and PNGs directly from jsDelivr's immutable cache).
3. **Smoke test**: Verify `HTTP 200` on `langcore.json`, `characters/<id>/pack.json`, `characters/<id>/rig.json`, `avatar.png`, and a part PNG via GitHub Raw / jsDelivr before sharing.
