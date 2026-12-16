# Assets & Media License / 美术与模型资产协议

Copyright (c) 2026 Misakago / LangCore Live2D Studio Contributors. All Rights Reserved where applicable.

This repository uses a **Dual-Scope Licensing Model** that separates **Source Code** from **Character Artwork, Model Assets, and Brand Media**.

## Original characters

**Which terms apply to original models?** If you control the rights to the art and new rig data and have used no bundled artwork, rig data or code in that deliverable, you can choose your own terms for those files. Using Studio or saving a pack in your local `public/characters/<id>/` does not change its license. [AGPL §2](../LICENSE#L142-L151) looks at what the output contains. Check any third-party inputs and agreements separately.

| Deliverable | What to include |
|---|---|
| Independent model | Your original PNGs and newly created rig data, your own `LICENSE.md` and any required credits. Match the license field in `pack.json` to your terms. |
| Official capsule submission | Follow the [application](../.github/ISSUE_TEMPLATE/05-capsule-slot.yml) and wait for approval. The standard submission includes CC BY-NC-ND 4.0 distribution, original creator credit and permission for credited non-commercial promotion. Check [individual terms](../public/characters/CREDITS.md) for exceptions. Workshop attribution is separate. |
| Complete VTube Studio export ZIP | Keep the Studio helpers and instructions in source form, including `get-vts-kit.py`, `AGENTS.md`, `CLAUDE.md` and `PROMPT.md`, with `STUDIO-NOTICE.md` and `licenses/AGPL-3.0.txt`. Add the model's own terms. Preserve applicable notices and identify changes and dates if you modify the helpers. The separately downloaded [conversion kit](https://github.com/BEIzzI-awa/langcore-vts-kit) has its own license. |
| Player or renderer, including a browser build | The Studio code is AGPL-3.0-only. Keep the license, copyright and warranty notices. For source copies follow [§§4–5](../LICENSE#L183-L232). For compiled or bundled code, provide [Corresponding Source](../LICENSE#L100-L140) for the exact build under [§6](../LICENSE#L233-L277), including the source and scripts needed to build and install it. For a download, one option is equivalent access to that source alongside the build at no extra charge. This applies to unmodified builds too. |
| Modified runtime or hosted Studio | Distribute covered modifications under the AGPL with change notices and dates. For a modified version supporting remote interaction, prominently offer all remote users free network access to the complete corresponding source of the running version under [§13](../LICENSE#L540-L549). A link to an unrelated upstream revision cannot supply local changes. |

**原创角色适用什么许可？** 就本项目协议而言，如果画稿、拆件和新建绑定数据的权利都由你掌握，交付物中没有使用仓库自带美术、绑定数据或程序代码，你可以自行约定这些原创文件的许可条款。在本机使用 `public/characters/<id>/` 目录不会自动改变许可。第三方素材及服务条款需单独核对。

独立包请自附授权。申请内置胶囊须按申请表确认署名和分发范围。交付完整导出 ZIP 时请保留辅助脚本、说明和随附的代码许可。若交付播放器或引擎，请按上表提供对应版本源码和构建脚本。修改版提供网络交互时，须向远程用户显著提供免费获取对应源码的入口。

---

## 1. Source Code (`LICENSE`)

All source code, WebGL2 rendering engine, physics simulation, face-tracking integration, build scripts, and Agent Skills (including but not limited to `src/`, `scripts/`, `.agents/`, `index.html`, and configuration files) are licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)**. See [`../LICENSE`](../LICENSE) for the full text.

- For distribution and network use, see the [delivery checklist](#original-characters) and the full [AGPL text](../LICENSE).

---

## 2. Character Artwork, Live2D Parts & Showcase Media (`CC BY-NC-ND 4.0`)

The following assets **shipped in this repository** are licensed separately under [Creative Commons Attribution-NonCommercial-NoDerivatives 4.0 International (CC BY-NC-ND 4.0)](https://creativecommons.org/licenses/by-nc-nd/4.0/) unless the individual pack specifies other terms.

- `public/model/parts/**` (character layered PNG parts)
- `public/model/rig.json` (character-specific rig configuration)
- `public/characters/**` (standalone character pack layered PNG parts, portraits, and `rig.json` manifests, unless explicitly marked otherwise inside that character pack directory). See [community credits](../public/characters/CREDITS.md)
  - **AI Girls collection / AI 娘合集**. The [originals](../artwork/ai-girls/README.md) and each corresponding pack in `public/characters/ai-*/` follow the creator terms in the individual `LICENSE.md` files. DeepSeek uses CC BY-NC-SA 4.0. MiMo uses the author's CC BY-NC declaration without a specified version. Other ZipZipPipe illustrations follow the author's sharing statement. See the [credits and sources](../public/characters/CREDITS.md#ai-娘合集--ai-girls-collection).
- `docs/hero-banner.jpg`, `docs/demo-preview.gif`, `docs/studio-desktop.png`, `docs/studio-mobile.png`
- Any future community/official character showcase assets placed under `presets/**` or `gallery/**` (unless explicitly marked otherwise inside that preset directory)

**For CC BY-NC-ND assets / 适用于 CC BY-NC-ND 素材**
- ✅ **Allowed / 允许**：Personal learning, non-commercial research, local testing, and sharing with attribution (个人学习、非商业研究、本地运行测试与署名展示).
- ❌ **Not Allowed / 禁止**：Using the included character designs, layered PNGs, or brand showcase images in commercial products, paid SaaS offerings, merchandise, or redistributing modified character art without explicit written permission (未经书面授权，禁止将仓库内角色立绘、拆分层素材或演示图用于任何商业产品、收费 SaaS、周边售卖或分发修改后的角色美术).

---

## Character capsule promotion / 角色胶囊宣传授权

**非商业宣传**可使用胶囊角色，例如在项目介绍、社交媒体帖子或演示视频中展示角色。请按角色包的许可保留原作者署名、来源和许可链接，遵守禁止分发改编作品等条款。

**商业使用**须事先取得原作者针对该用途的书面授权，包括商业广告、付费推广、商业产品和周边销售。若相关权利由其他权利人持有，还须取得其许可。收录角色、批准投稿或取得代码商用许可均不代表获得角色商用授权。

请通过[角色署名与投稿记录](../public/characters/CREDITS.md)查找原作者。已收录角色仍按各角色包原有授权使用。

**Non-commercial promotion** may feature capsule characters in project introductions, social posts and demo videos. Credit the original creator, link to the source and license, and follow the pack terms, including the restriction on sharing adaptations.

**Commercial use** requires prior written permission from the original creator for the intended use. This includes commercial advertising, paid promotions, commercial products and merchandise. Obtain permission from any other relevant rights holders as well. Inclusion in Studio, submission approval and a commercial code license do not grant commercial rights to character art.

See [character credits and submissions](../public/characters/CREDITS.md) to find the creator. Existing packs retain their original permissions.

---

## 3. Trademarks & Brand Identity

Names, logos, and brand marks of **LangCore (语核科技)** and **Noumi** remain the exclusive property of their respective owners (**All Rights Reserved**). Neither the AGPL-3.0 code license nor the CC BY-NC-ND 4.0 asset license grants any trademark rights.

---

## 4. Third-Party Components

Third-party binaries and models bundled for offline execution retain their original upstream licenses:

- `public/mediapipe/**` (Google MediaPipe Face Landmarker model and WASM runtime): **Apache License 2.0**.
