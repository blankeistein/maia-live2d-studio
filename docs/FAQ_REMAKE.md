# 新角色拆件 1 分钟避坑速查 · Character Remake Quick FAQ

**简体中文** · [English](./FAQ_REMAKE.en.md)

汇总 B 站评论区与 GitHub 社区实测中最常遇到的 4 个卡点及解法，帮你少走弯路、一次出片。

---

## 1. Nano Banana 3 返回 `503` / Antigravity 生图限额怎么办？
- **备选渠道**：可以在 **Google AI Studio** 或 **Google Flow** 中生成 2K/4K 拆分原图，再把下载好的图片放回本地目录交给 Antigravity / Codex 继续走后续自动提取、对齐与绑定流程。
- **社区验证**：你也可以换用其他支持高质量透明图层的生图模型（例如社区已验证的本地 Qwen + Astra 方案，见 [创意工坊 #3](https://github.com/Misakago/langcore-live2d-studio/discussions)）。

### 没有生图工具或 API 密钥怎么办？
保留母图。已有分层时，可以直接使用画师提供的透明 PNG，或在绘图软件里手动分层并补齐遮挡区。每层按母图原尺寸导出，保留透明边距和相同坐标。用 `scripts/rigkit` 检查每层的透明通道、透明棋盘格和边界，再裁切、绑定。只有一张扁平母图时，先记录缺少的图层，等拿到分层或配置好[批量拆件工具](../scripts/nb3-batch-split/README.md)再继续。请勿在 Issue 上传密钥。

**Offline handoff.** Keep the master and export each hand-painted or supplied layer on the same full canvas with transparent margins. Validate every layer before cropping. A flat PNG alone cannot recover hidden artwork. If you have neither layers nor an image backend, pause at the master and list the missing parts.

## 2. 角色衣服/发色偏绿或偏青，绿幕抠图把衣服抠穿了？
- **优先使用原生 RGBA 透明 PNG**（仓库最新 Skill 与 `rigkit` 已默认优先原生透明通道）。
- **回退方案（纯白底 + 边界漫水去背）**：如果角色穿搭含绿色/青色且生图模型无法直出透明底，不要用 `#00FF00` 绿幕；改用**纯白底独立底图 + 边界漫水去背**（来自社区作者 `@Molinzzj` 小太阳 47 层 2K 实战经验），可完整保留白色高光、衬衫与绿青色服饰细节。

## 3. 眼睛残留黑线、袖子或头发边缘被切块？
- **原因**：原设定图过于复杂或局部重叠严重时，生图模型会在眼白/睫毛交界留下残线。
- **快速修复**：直接在 `public/characters/<your_pack>/parts/` 中找到对应的单个 PNG（例如 `eye_L_sclera.png` 或 `face_base.png`），用任意画图软件手动擦除 10 秒，保存后刷新浏览器即可立即生效，无需重跑整套流程。若需逐像素检查嘴部 6 层纹理、透明边缘或暂存替换对比，可运行 `npm run texture-viewer`（纯本地工具，不修改 `rig.json`）。

## 4. 自己制作的角色可以接商单吗？

画稿、分层 PNG 和绑定数据全部原创且权利归你时，单独交付这些文件可以自行定价、约定许可，也可以用于收益直播。把作品放进本地 `public/characters/<id>/` 不会自动套用官方胶囊协议。交付整个 ZIP、播放器或修改版服务时，请按[交付类型与源码说明](./ASSETS_LICENSE.md#original-characters)核对随附文件。

## 5. 提交 PR 登上顶栏胶囊前的自检清单
1. 先开 [角色胶囊申请](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=05-capsule-slot.yml)，等维护者回复确认后再提 PR。
2. PR 正文必须包含 `Fixes #<Issue编号>`。
3. 角色资源完全独立放在 `src/characters/<id>/` 与 `public/characters/<id>/`，包含 5 语配置与 `LICENSE.md`（匹配 [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md)），不修改核心引擎或硬编码角色 ID。
4. 本地跑通：
   ```bash
   npm run check:packs
   npm test
   npm run build
   ```

## 6. AI 说打包前还缺图层？

说明拆件还没做完。按下表找到缺的文件，只补那一件：

| 缺什么 | 提示词在哪 |
|---|---|
| `01_back_hair` 在脸后面有洞 | [p3_hair.txt](../scripts/nb3-batch-split/prompts/p3_hair.txt) 的 Layer 4。把结果垫在原后发下面，再跑[后发检查](../scripts/nb3-batch-split/README.md) |
| `14_hair_bangs`、`12_hair_side_R`、`13_hair_side_L` | [p3_hair.txt](../scripts/nb3-batch-split/prompts/p3_hair.txt) 的 Layer 1、2、3 |
| `05_nose_mouth` | [p2_face.txt](../scripts/nb3-batch-split/prompts/p2_face.txt) 的 Layer 4 |
| `mouth_*`、`eye_R_closed`、`eye_L_closed`、`ear_*`、`neck_shadow` | 四轮拆件不产出这些，用[现成提示词](../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md#33-mouth-kit-and-closed-eyes-copyable-prompts)逐个生成。耳朵和颈部阴影可选 |

每个提示词文件对应一整轮拆件，输入是头部裁切图。手动补单件时，附上头部裁切图，只复制那一层的段落，并说明只要这一层，再把结果贴回原来的裁切位置。裁切、画布锁定和透明背景的写法见 [§3.3](../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md#33-mouth-kit-and-closed-eyes-copyable-prompts)。

有 API key 时，[batch_split.py](../scripts/nb3-batch-split/README.md) 会生成并对齐前三行的图层。`npm run check:packs` 需要先装 [Node.js](https://nodejs.org/)。

---

## English Quick Summary

1. **503 / Image Quota Limits**: Generate 2K/4K part sheets in **Google AI Studio** or **Google Flow**, then drop them into your local workspace for Antigravity / `rigkit` to finish alignment and rigging.
2. **Green / Cyan Outfits**: Prefer native RGBA transparent PNGs (default in `nb3-live2d-studio`). If falling back to matte keying on green/cyan characters, use a **pure white background + boundary flood-fill** instead of `#00FF00` green screen.
3. **Minor Artifacts (eye lines / sleeve edges)**: Edit the individual PNG directly under `public/characters/<id>/parts/` and reload — no need to rerun the full pipeline. For inspecting the 6 mouth layers' alpha edges, staging in-memory PNG replacements, and verifying draw order / `clipBy` before saving, run `npm run texture-viewer` (local-only, never edits `rig.json`).
4. **Original work**. You choose the terms for independent artwork and new rig data you own. See the [delivery checklist](./ASSETS_LICENSE.md#original-characters) for paid work, complete exports, the runtime and hosted versions.
5. **Official capsule**. Apply first and wait for confirmation, include `Fixes #<issue>` in the PR body, keep the pack decoupled under `src/characters/<id>/` + `public/characters/<id>/`, and verify `npm run check:packs && npm test && npm run build`.
6. **Layers still missing before packing**: see the [missing-layer table](./FAQ_REMAKE.en.md#6-the-agent-says-layers-are-still-missing-before-packing).

---

**求助与投稿 / Help & Submissions**
- 🌐 Discord：https://discord.gg/8xuhXXWG8
- 🛠️ 拆件问答：[Discussions #15](https://github.com/Misakago/langcore-live2d-studio/discussions/15)
- 🎨 创意工坊投稿：[Discussions #49](https://github.com/Misakago/langcore-live2d-studio/discussions)
