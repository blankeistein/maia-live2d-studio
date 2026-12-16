# Sori Character Pack Assets License / 索莉角色包美术资产协议

In accordance with the repository's [Dual-Scope Licensing Model](../../../docs/ASSETS_LICENSE.md), all visual artwork, layered PNG parts, portraits and character-specific rig data under `public/characters/sori/**` (`rig.json`, `avatar.png`, `parts/**`) are **excluded from GNU AGPL-3.0** and are licensed under:

**Creative Commons Attribution-NonCommercial-NoDerivatives 4.0 International (CC BY-NC-ND 4.0)**
<https://creativecommons.org/licenses/by-nc-nd/4.0/>

Copyright (c) 2026 Jake-wide7god (@Jake-wide7god). Character concept, lore and art direction by the author.

---

## Scope & Usage Rules / 许可范围与使用规范

- **Allowed / 允许**：Personal learning, non-commercial research, local studio preview/testing, and non-commercial attribution-preserving showcase (个人学习、非商业研究、本地预览测试及保留署名的非商业展示).
- **Not Allowed / 禁止**：Commercial products, paid SaaS/hosting, merchandise sales, or redistributing modified artwork/layered parts without explicit written permission (未经书面授权，禁止用于商业产品、收费 SaaS、周边售卖或二次分发修改后的素材包).

---

## Provenance / 素材来源

- Sori is an original character created for LangCore Live2D Studio (capsule slot application: Misakago/langcore-live2d-studio#155).
- The front A-pose master and the layer sheets were generated as native transparent RGBA PNGs with OpenAI Codex (`image_gen`) from text-only prompts written for this character; no third-party artwork, LangCore / Dafeiyu art or other existing character was used as an input or reference image.
- The 46 parts were split and validated with the `nb3-live2d-studio` workflow (`scripts/recipes/sori.recipe.mjs` + `scripts/rigkit`); the open-mouth kit, closed eyes, starry eyes and brows are drawn procedurally.
- No Cubism `.moc3` binaries, `.model3.json` packages or PSD source files are included.
