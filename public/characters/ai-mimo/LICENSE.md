# MiMo-chan / MiMo 娘 — Artwork License / 美术资产协议

This file is the pack-specific license referred to by [`docs/ASSETS_LICENSE.md`](../../../docs/ASSETS_LICENSE.md). The artwork, layered PNG parts, portrait and character-specific rig data under `public/characters/ai-mimo/**` are **excluded from GNU AGPL-3.0** and **not** covered by the repository default CC BY-NC-ND 4.0; they follow the original creator's own terms below.

本文件即 `docs/ASSETS_LICENSE.md` 所述的角色包内单独声明：`public/characters/ai-mimo/**` 下的立绘、拆件 PNG、头像与 rig 数据**不适用 AGPL-3.0**，也**不套用**仓库默认的 CC BY-NC-ND 4.0，而是沿用下方原作者本人的授权条款。

## License / 授权

**Creative Commons Attribution-NonCommercial (CC BY-NC)** as declared by the creator. The version is unspecified.

- Character design and illustration: **甶丶** ([author post](https://www.bilibili.com/opus/1242097128919007239)). Not a ZipZipPipe work.
- These layers are an adaptation of that illustration. Keep the credit and source link; commercial use is not allowed.

- 小米 MiMo 拟人立绘作者：甶丶，作者声明 CC BY-NC。本拆件为改编作品，须保留署名与来源，禁止商用。

---

## Provenance / 素材来源

- Source illustration: <https://www.bilibili.com/opus/1242097128919007239>, original bytes verified by sha256 against the community catalog ([shuaizenge/ai-girls](https://github.com/shuaizenge/ai-girls)).
- 39 parts were decomposed directly from that illustration with **Nano Banana 3** (`gemini-nano-banana-3`, native transparent RGBA output, no chroma key). Hidden areas (back hair, forehead, full irises, inner clothing), the closed-mouth smile, closed eyes, starry eyes and the open-mouth lip-sync kit were inpainted by the model in the illustration's style and may differ from the creator's hand.
- The shaded inner hair behind the face was refined with ChatGPT Images. 脸后内层发影使用 ChatGPT 图像模型精修。
- Packed with `scripts/recipes/ai-girls.recipe.mjs` + `scripts/rigkit`.

## Trademarks / 商标

Product and company names (DeepSeek, Claude, Gemini, GPT, Grok, GLM, Kimi, Llama, Mistral, MiniMax, Hunyuan, Seed/Seedance, MiMo, Xiaomi, …) are trademarks of their respective owners. These are community fan designs, not official characters, and imply no affiliation.

名称与商标归各自权利人所有；角色为社区拟人设计，不代表厂商官方形象或合作关系。如需更正署名或移除素材，请提交 Issue。
