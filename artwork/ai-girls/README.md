# AI 娘合集原图和可编辑图层

**简体中文** · [English](./README.en.md)

这里存放 17 张原始立绘。文件名沿用角色包 ID。[来源清单](./sources.json) 列出原图链接、从 0 开始的来源页序号、SHA-256 和逐包许可。运行工作台只需要角色包，原图不会复制到静态网站。

## 作者与使用范围

原图和相应的分层、头像、角色绑定数据沿用各自的美术授权。请保留作者署名、原帖链接及[各包的许可说明](../../public/characters/CREDITS.md#ai-娘合集--ai-girls-collection)。

- DeepSeek 的原角色作者为上善无形，女仆二次设计和立绘作者为 ZipZipPipe，使用 CC BY-NC-SA 4.0。
- MiMo 立绘作者为甶丶，作者声明 CC BY-NC，未注明版本。
- 其余立绘来自 ZipZipPipe，遵循作者开放分享和再创作声明，限非商业使用。
- `ai-claude-work` 的安全帽和袖标标注 ComfyUI。来源目录曾归类为 Claude，工作台显示为 ComfyUI 娘。保留原包 ID 以兼容已有链接。礼服版 Claude 的 ID 为 `ai-claude`。

## 离线还原与重建

在仓库根目录安装依赖后运行以下命令。两处输出目录应为空或尚未创建。命令末尾可以加一个或多个角色 ID。

```sh
node scripts/recipes/ai-girls.recipe.mjs --unpack exports/editable
AI_GIRLS_SRC_DIR=exports/editable node scripts/recipes/ai-girls.recipe.mjs --out exports/rebuilt
```

第一步根据 `rig.json` 记录的原始画布、位置和尺寸，把每个 PNG 放回对应坐标，同时还原头像、`parts.json` 和 `pack-meta.json`。第二步输出独立的 `public/characters` 和 `src/characters` 目录。两步都不调用生成服务。省略 `--out` 会更新工作区现有角色包。

需要重新拆件时，从这里的原图开始，按[四轮拆件与检查](../../scripts/nb3-batch-split/README.md)执行。模型重新生成的细节可能与当前打包内容不同。
