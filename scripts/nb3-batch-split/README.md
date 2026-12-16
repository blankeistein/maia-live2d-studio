# Nano Banana 3 批量拆件模板 · Batch Split Template

**简体中文** · [English](./README.en.md)

`nb3-live2d-studio` Skill 的 Phase 1 默认先跑这一步：把母版或**已经画好的全身立绘**批量拆成 Live2D 起步部件，剩下的部件再按 47 件规范单件补。每张图调用 4 次 Nano Banana 3，最多得到 21 个角色部件和 1 张背景。先检查合成对照图，再继续补件。文件名对应本仓库的部件 ID。

历史四轮样本中，17 张立绘的正面叠回色差为 3.9–9.8，其中 8 套在脸后仍有透明缺口。新版单独检查后发覆盖，明暗和动态接缝仍需目检。

完整规则（四轮分工、裁切、自动配准、长鬓发处理、输出对照表、已知问题）见 [nb3-batch-split-template.md](../../.agents/skills/nb3-live2d-studio/references/nb3-batch-split-template.md)。

## 怎么用

在仓库根目录运行，将 `character.png` 换成图片或文件夹路径。生成新图层前，请在本地环境中设置 `GEMINI_API_KEY`，不要把密钥提交到仓库。生成会把图片发送给模型服务，可能产生费用，请先确认有权上传。

### macOS / Linux

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r scripts/nb3-batch-split/requirements.txt
.venv/bin/python scripts/nb3-batch-split/batch_split.py "character.png" out/split --workers 8
```

### Windows PowerShell

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r scripts/nb3-batch-split/requirements.txt
.\.venv\Scripts\python.exe scripts/nb3-batch-split/batch_split.py "character.png" out/split --workers 8
```

### 参数与缓存

- 传文件夹会递归处理里面所有 png/jpg/webp。`--only 名字1,名字2` 按输出名称选择图片，`--exclude 关键词` 跳过文件名里带这个词的图（比如 `turnaround` 跳过三视图）。
- 每轮按输入 PNG、提示词、模型、接口、尺寸、宽高比和图层数缓存到 `raw/<轮>/<指纹>/`。这些条件都相同且文件齐全时可离线复用。旧缓存保留在原处，缺少指纹时重新生成会产生调用费用。仅检查已有图层请使用下面的离线命令。
- 模型名默认 `gemini-nano-banana-3`，可用环境变量 `NB3_MODEL` 改。
- 提示词在 `prompts/p1_body.txt` … `p4_eyes.txt`，照着改就行；别写 `girl`、`skull`，会被内容过滤拦下。

## 第一次拆件怎么检查

1. 先用一张图试跑。脚本会把图像发送给模型服务，请确认素材可上传。密钥只在本地环境配置。已有透明分层可直接[检查并绑定](../../docs/FAQ_REMAKE.md)。
2. 先检查 `rear_hair.png` 里单独显示的后发和移开脸后的区域，再看 `contact.jpg` 和 `compare.jpg`。脸后应延续邻近后颈发束的阴影色，浅发也要避开外侧高光。检查发根、肩颈、眼睑和手持物。
3. 左右分割基于第二轮整对眼睛的中心，在中间区域寻找有效像素最少的列。角色右侧 `_R` 对应画面左侧。若只输出一边，检查原图的另一侧是否为空或整侧透明度低于 16。背景始终写出。
4. 检查口型、闭眼和衣摆，按角色需要补件。口型和闭眼可直接用[现成提示词](../../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md#33-mouth-kit-and-closed-eyes-copyable-prompts)。生成角色包后运行 `npm run check:packs`，再到工作台测试转头和眨眼。

## 四轮分工

| 轮 | 输入 | 拆出来的层 |
|---|---|---|
| P1 全身 | 整张图 | 背景 · 后发（含尾巴、翅膀、背后的披风）· 身体 · 双臂和手持物 · 整个头 · 头饰 |
| P2 五官 | 按 P1 头部层裁正方形 | 脸底 · 眉毛 · 眼睛 · 鼻嘴 |
| P3 头发 | 同 P2 | 前发（含呆毛）、两侧鬓发、独立的脸后暗面发片 |
| P4 眼睛 | 按 P2 眼睛层裁正方形 | 眼白 · 虹膜（完整圆，不带高光）· 高光 · 上睫毛 · 下睫毛 |

P1 → P2、P3 同时跑 → P4；不同的图之间完全并行。

## 两个必须做的后处理

1. **自动配准**：模型经常把某一层整体放大、挪位（实测 17 张里有 3 张的头部层被放大 2–3 倍），按它裁就会裁到身体上。脚本每轮都用 SIFT 特征点把每一层拉回原位，记录写进 `manifest.json`。
2. **长鬓发补全**：垂到胸前的鬓发、麻花辫会被头部裁切截断。脚本用 P1 头部层里框外的那一截，接到两侧鬓发层下面。

## 重绘（补画）规则

- **看得见的不重画**：每轮提示词开头都要求位置、比例、线条、颜色和原图一致，原图里看得见的部分不准重画、不准改画风。
- **被挡住的补完整**：后发补全被头、身体和手臂挡住的部分，身体补出被头发、手臂和手里拿的东西挡住的脖子、肩膀和躯干，手臂补出被头发挡住的肩膀，脸底去掉五官和头发后把额头、太阳穴和脸颊补成干净皮肤，虹膜补成完整的圆（高光处补虹膜色），鬓发从发根补到发梢，眉毛和上睫毛补出被刘海挡住的部分。
- **每次拆件都要保留遮挡关系**。P1 直接补足脸后、肩颈和关节，P2 补完整张脸的皮肤，P3 同轮生成脸后暗面发片。仅在 P1 缺失时将该发片衬在原后发下方。精拆替换也要重验，保留通过检查的原件直到新件验收完成。
- **检查并恢复**。脚本在 P4 前检查脸部主体内部，发现缺口会停止该角色并返回非零状态。查看 `rear_hair.json` 的缺口数量和下颌附近亮度，再对照同一绺头发检查颜色。若需修改，使用原图大小的完整透明后发，原命令附加 `--only 角色名 --rear-hair 修正后发.png`。确实没有后发的角色才使用 `--no-rear-hair 角色名`。其余成功结果仍须检查转头、抬头和低头。
- **已有分层离线检查**。在仓库根目录运行 `python scripts/nb3-batch-split/check_rear_hair.py 后发.png 脸底.png 检查目录`。两张图必须是相同坐标的完整 RGBA 画布。此检查不调用模型。

详细见模板文档第 6 节。

## 输出

每张图四轮共返回 22 层（6 + 5 + 5 + 6）。第三轮新增的暗面发片仅用于合成后发。最终最多输出 21 个角色部件和 1 张背景。空部件按每侧独立判断，所有像素透明度低于 16 时跳过。

```
out/split/<图名>/
  parts/        00_background … 15_headwear（_R = 角色右 = 画面左）
  reference/    没细拆的整个头、两只眼
  rear_hair.png 后发单层及脸底位移检查图
  rear_hair.json 遮挡区覆盖和明暗参考数据
  compare.jpg   左原图，右边所有部件叠回去
  contact.jpg   全部部件垫洋红底的总览
  manifest.json 裁切框、部件外接框、配准记录、叠回色差
```

这里只生成起步件。耳朵、口型套件、闭眼、左右手臂独立图层等，按 [47 件规范](../../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md)继续完成。交给 `rigkit` 之前，对最终选中的后发和脸底再次运行离线检查。拆分不改变原图授权。

## English

Default first step of the skill's Phase 1. Batch-split the master sheet or finished full-body character art into ~21 registered, full-canvas Live2D starter parts (22 files with the background) with four Nano Banana 3 calls per image (body → face ∥ hair → eyes). Every layer is snapped back with SIFT because the model often returns parts zoomed or shifted; long side locks are continued from the body pass. Set `GEMINI_API_KEY`, install `requirements.txt`, run `python scripts/nb3-batch-split/batch_split.py <image-or-folder> out/split`. Rules and the part-ID mapping: [nb3-batch-split-template.md](../../.agents/skills/nb3-live2d-studio/references/nb3-batch-split-template.md).
