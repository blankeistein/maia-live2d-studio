# Contributing · 贡献指南

English · [中文](#中文) · [한국어](#한국어) · [日本語](#日本語) below. PRs that skip an Issue are rejected by CI. See the [language contribution protocol](../docs/LANGUAGE_CONTRIBUTION.en.md).

先开 Issue，再用 `Fixes #编号` 开 PR。没有 Issue 的 PR 会被 GitHub Actions 关掉检查。

## 1. Talk first

| You want to… | Use |
|---|---|
| Report a bug | [Bug report](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=01-bug-report.yml) |
| Propose a concrete feature | [Feature request](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=02-feature-request.yml) |
| Fix docs / the Agent Skill | [Docs](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=03-docs.yml) |
| Track a character remake | [Character remake](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=04-character-remake.yml) |
| Submit a character for the top bar | [Character capsule application](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=05-capsule-slot.yml) · [Submission checklist](../docs/FAQ_REMAKE.en.md) |
| Ask how to run it | [Discussions › Q&A](https://github.com/Misakago/langcore-live2d-studio/discussions/categories/q-a) |
| Show a finished rig | [Discussions › Show and tell](https://github.com/Misakago/langcore-live2d-studio/discussions/categories/show-and-tell) |

Search existing issues before opening a new one.

## 2. Issue before PR

1. Open an issue and wait for a maintainer label (`status: confirmed` or a short “go ahead”).
2. Branch from `main`.
3. In the PR body, put **one** GitHub closing keyword pointing at **that issue**, for example:

   ```text
   Fixes #42
   ```

   `Closes` and `Resolves` also work. Linking another PR (`Fixes #12` when #12 is a pull request) does **not** count.
4. Dependabot is exempt. Everyone else, including maintainers, is not.

## 3. Local loop

```bash
npm install
npm run dev
npm run check:packs
```

Do not commit webcam recordings of other people. For bundled art, include the creator's credit and license. See [asset terms and independent packs](../docs/ASSETS_LICENSE.md#original-characters) and the [capsule application](./ISSUE_TEMPLATE/05-capsule-slot.yml).

### Where should a change go?

Keep a single checkout and build. These are responsibility boundaries within the repo. Extract a shared interface when a second caller needs it. A new package or a file move can be reviewed separately.

| Area | Entry points and responsibility | Focused checks |
|---|---|---|
| Studio and controls | [App](../src/App.tsx) coordinates mode, undo and bridge updates. [InspectorPanel](../src/components/InspectorPanel.tsx) and [MobileStudioChrome](../src/components/MobileStudioChrome.tsx) use [shared editors](../src/components/StudioEditors.tsx) and [panel state](../src/components/studioPanelModel.ts). Keep labels in [i18n](../src/i18n/). | `node --test tests/studioLayerView.test.mjs tests/trackingSourceState.test.mjs`. Try keyboard, touch, undo/redo, and switching modes. |
| Renderer and tracking | [Parameter definitions](../src/types/live2d.ts) and [parsed rigs](../src/characters/parseRig.ts) feed [WebGL2](../src/engine/webglRenderer.ts) and [physics](../src/engine/physics.ts). [Face tracking](../src/engine/faceTracker.ts) and [cast](../src/stage/cast.ts) supply motion. Keep UI, files and character-specific choices out of the deformation math. | `node --test tests/eyeGazeConfig.test.mjs tests/physicsGravity.test.mjs tests/remoteCharacterRig.test.mjs`. Compare neutral and ±30° poses on two rigs. |
| Character packs and offline tools | [Registry](../src/characters/registry.ts) reads pack metadata. [Rigkit](../scripts/rigkit/index.mjs) writes independent assets. [Batch split](../scripts/nb3-batch-split/README.en.md) prepares layers outside the Studio runtime. Keep its Python dependencies outside the Studio bundle. | `node --test tests/rigkit.test.mjs tests/batchSplit.test.mjs`, `npm run check:packs`. Switch to the pack and back on desktop and mobile. |
| Exports and cards | [Cubism export](../src/export/cubismExport.ts), [Holo Card](../src/engine/holoCardExport.ts) and [SAR](../src/sarCard/SarCardStage.tsx) own their respective output formats. | `node --test tests/poseChecks.test.mjs tests/holoCard.test.mjs tests/sarCard*.test.mjs`. Open a real export and verify cancel and retry. |
| Community Workshop | [pieces.json](../src/workshop/pieces.json) drives [Studio](../src/components/WorkshopShelf.tsx) and all four README grids. Keep its order aligned with [discussion #49](https://github.com/Misakago/langcore-live2d-studio/discussions). | `npm run workshop:sync`, then `node --test tests/workshop*.test.mjs`. Check the author, source and cover. |

For example, a head-direction button that sets existing X/Y parameters belongs in Studio. Send both values in one undo step. Change the engine only when a parameter's meaning or deformation changes. Before submitting, run `npm run check:packs`, `npm test` and `npm run build` from the root.

### Large media and offline assets

| File | Where it goes |
|---|---|
| New walkthrough or large animation | Prefer a release attachment or a stable original post. Link it from a small still in `docs/`. Aim for a poster under 1 MiB. New `.mp4` files are ignored. Avoid force-adding them. |
| Replacing a tracked demo | Existing files such as `docs/yuhe-city.mp4` are tracked even though new videos are ignored. Update a necessary replacement in place with `git add -- docs/yuhe-city.mp4`, or update the link and poster when moving a frequently revised clip to a release. Note the size change in the PR. |
| Character or extension | Commit the cropped RGBA layers, portrait, rig and license under `public/characters/<id>/` and metadata under `src/characters/<id>/` in ordinary Git. Keep working PSDs, intermediate sheets and generated ZIPs outside the runtime tree. |
| MediaPipe | Keep the matching model, WASM and JS files in `public/mediapipe/` in ordinary Git. Document the upstream version, source, license and size changes. Check a production build with external network access blocked so local tracking stays usable. |

Review binary sizes with `git diff --cached --stat` before committing. Explain any large additions in the PR. This is a review guideline. There is no new CI size gate, Git LFS setup or history migration. A fresh checkout needs real runtime files for offline builds.

## 4. Review bar

- Keep the WebGL2 engine **zero Cubism SDK**.
- Keep `src/engine/` character-agnostic: put character behavior in `rig.json` and canonical roles from `src/engine/partRole.ts`, and follow the [new character compatibility checklist](../docs/CHARACTER_COMPATIBILITY_CHECKLIST.en.md).
- Match existing i18n keys if you add UI copy (zh-CN / zh-TW / en / ja / ko).
- One concern per PR.

## 5. Newcomers

Filter issues by [`good first issue`](https://github.com/Misakago/langcore-live2d-studio/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) or [`help wanted`](https://github.com/Misakago/langcore-live2d-studio/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22).

## 中文

中文速查：界面控件在 Studio 层处理，参数含义或变形逻辑变化才涉及引擎。离线拆件工具与网页运行时分开。新演示视频优先链接到发布附件或原帖，仓库保留小封面。角色运行素材、MediaPipe 模型与 WASM 保留在普通 Git 中。引擎层（`src/engine/`）保持角色无关，角色行为写入 `rig.json` 与标准部位角色；新增角色包请对照 [新角色兼容适配清单](../docs/CHARACTER_COMPATIBILITY_CHECKLIST.md)。

## 한국어

이슈를 먼저 연 다음 `Fixes #번호`로 PR을 올리세요. Issue가 없는 PR은 GitHub Actions가 검사를 실패시킵니다.

### 먼저 이야기하기

| 하고 싶은 일 | 사용 |
|---|---|
| 버그 신고 | [Bug report](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=01-bug-report.yml) |
| 기능 제안 | [Feature request](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=02-feature-request.yml) |
| 문서 / Agent Skill 수정 | [Docs](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=03-docs.yml) |
| 캐릭터 리메이크 추적 | [Character remake](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=04-character-remake.yml) |
| 실행 방법 질문 | [Discussions › Q&A](https://github.com/Misakago/langcore-live2d-studio/discussions/categories/q-a) |
| 완성된 리그 공유 | [Discussions › Show and tell](https://github.com/Misakago/langcore-live2d-studio/discussions/categories/show-and-tell) |

기존 이슈를 먼저 검색하세요.

### PR 전에 Issue

1. 이슈를 열고 메인테이너 라벨(`status: confirmed` 또는 짧은 “go ahead”)을 기다리세요.
2. `main`에서 브랜치를 만드세요.
3. PR 본문에 **그 이슈**를 가리키는 GitHub closing keyword를 **하나** 넣으세요. 예:

   ```text
   Fixes #42
   ```

   `Closes`와 `Resolves`도 됩니다. 다른 PR을 가리키는 링크(`#12`가 pull request일 때 `Fixes #12`)는 **인정되지 않습니다**.
4. Dependabot만 예외입니다. 메인테이너를 포함한 다른 모든 사람은 해당됩니다.

### 로컬 루프

```bash
npm install
npm run dev
npm run check:packs
```

웹캠으로 찍은 다른 사람의 영상은 커밋하지 마세요. 기본 제공 캐릭터의 출처와 라이선스를 명시하고 [독립 팩과 캡슐의 이용 조건](../docs/ASSETS_LICENSE.md#original-characters)을 확인하세요.

## 日本語

Issue を先に作成し、PR では `Fixes #番号` でその Issue を参照してください。Issue のない PR は GitHub Actions のチェックで失敗します。

### まず相談する

| やりたいこと | 使うもの |
|---|---|
| バグ報告 | [Bug report](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=01-bug-report.yml) |
| 機能の提案 | [Feature request](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=02-feature-request.yml) |
| ドキュメント / Agent Skill の修正 | [Docs](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=03-docs.yml) |
| キャラクターのリメイク追跡 | [Character remake](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=04-character-remake.yml) |
| 実行方法の質問 | [Discussions › Q&A](https://github.com/Misakago/langcore-live2d-studio/discussions/categories/q-a) |
| 完成したリグの共有 | [Discussions › Show and tell](https://github.com/Misakago/langcore-live2d-studio/discussions/categories/show-and-tell) |

既存の Issue を先に検索してください。

### PR の前に Issue

1. Issue を作成し、メンテナーのラベル（`status: confirmed` または短い「go ahead」）を待ちます。
2. `main` からブランチを作成します。
3. PR 本文に、**その Issue** を指す GitHub の closing keyword を **1 つ**だけ書きます。例:

   ```text
   Fixes #42
   ```

   `Closes` と `Resolves` も使えます。別の PR を指すリンクは認められません。

### ローカルでの確認

```bash
npm install
npm run dev
npm run check:packs
```

## 行为守则 / Code of conduct

See the [code of conduct](./CODE_OF_CONDUCT.md) and [security reporting instructions](./SECURITY.md).
