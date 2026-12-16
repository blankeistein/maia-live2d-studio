# 发布 SAR 闪卡到 GitHub

**简体中文** · [English](./SAR_CARD_PUBLISHING.en.md)

SAR 闪卡和角色、配饰、插件走同一套 GitHub 扩展包：在你的公开仓库根目录的 `langcore.json` 里列出闪卡文件，别人输入 `owner/repo` 或打开分享链接就能用。不需要提 PR，也不需要重新部署。

## 1. 做卡

在 Studio 顶栏点 **SAR 闪卡 → 闪卡库**。在 **上传** 页制作卡面和特效，或在 **使用中** 页点 **存入闪卡库** 保存整张卡。单独导出一项会得到一个 `.sarcard.json` 文件。

进入 **上传 → 发布到 GitHub**，点 **导出全部文件** 下载 ZIP。解压后把整个 `sar-cards/` 文件夹放到仓库根目录，保留文件名。复制面板里的 `sarCards` 片段供第 3 步使用。

## 2. 放进仓库

用 [官方模板](https://github.com/Misakago/langcore-live2d-package-template) 新建仓库（Use this template），或用你已有的 LangCore 扩展包仓库：

```
your-repo/
├─ langcore.json
└─ sar-cards/
   ├─ card-1a2b3c4d.sarcard.json
   ├─ face-5e6f7a8b.sarcard.json
   └─ gold/                      # 可选：图片单独放
      ├─ char.png
      └─ frame.png
```

导出的文件里图片是内嵌的（data URL），直接放进去就能用。想让仓库更好改，也可以把图片拆成 PNG / JPEG / WebP 放在旁边，文件里写**相对于这个 .sarcard.json** 的路径，例如 `"character": "gold/char.png"`。

## 3. 写 langcore.json

把导出的 `sarCards` 路径写进仓库根目录的 `langcore.json`。

```json
{
  "schema": 1,
  "name": "我的闪卡包",
  "author": "your-name",
  "license": "CC BY-NC 4.0",
  "sarCards": [
    "sar-cards/card-1a2b3c4d.sarcard.json",
    { "file": "sar-cards/face-5e6f7a8b.sarcard.json" }
  ]
}
```

`sarCards` 可以和 `characters`、`accessories`、`plugins` 写在同一个文件里。每个仓库最多读取 24 项。超过 24 项时，按面板里的分组为不同仓库复制对应片段。如果已有 `sarCards`，请把路径合并到同一个数组中。

## 4. 分享

把文件和清单推送到公开仓库后，回到 **发布到 GitHub**，填入实际的 `owner/repo` 或仓库地址，选择该仓库已发布的作品，复制生成的链接。分享前用新窗口打开链接，确认它能加载目标作品。生成链接不会自动上传文件。

- 在 **SAR 闪卡 → 闪卡库 → 卡库 → GitHub 仓库** 里关注 `owner/repo`，它的卡就会出现在卡库里，每次打开闪卡页会自动同步。
- 或者发链接：`https://langcore-live2d-studio.togetherconsider.workers.dev/?pkg=owner/repo&sar=card-1a2b3c4d`
  - `sar=` 是闪卡文件名去掉 `.sarcard.json`，打开后直接进入那张卡。
- 想固定版本，用 tag 或 commit：`?pkg=owner/repo@v1.0.0`（走 jsDelivr 缓存）。

## `.sarcard.json` 格式

```json
{
  "format": "langcore-sar-card",
  "version": 1,
  "kind": "card",
  "name": "暖金测试卡",
  "author": "your-name",
  "cover": "gold/cover.webp",
  "face": {
    "title": "测试立绘",
    "rarity": "SSR",
    "background": "gold/bg.jpg",
    "frame": "gold/frame.png",
    "character": "gold/char.png",
    "fit": { "scale": 1.22, "x": 0, "y": 40 }
  },
  "effect": {
    "pattern": 4, "material": 3, "lighting": 2, "motif": 1,
    "holo": 100, "glass": 100, "sand": 100, "depth": 100,
    "colors": { "edgeSpec": "#ffd27a", "metalTint": "#ffb347", "aura": "#ff9e5e" }
  },
  "settings": { "back": 0, "angle": 14, "motion": 80, "speed": 100 }
}
```

| 字段 | 说明 |
| --- | --- |
| `kind` | `card` 整卡（face + effect + settings）、`face` 卡面、`effect` 特效 |
| `face.background` | 铺满卡面；不写用城市背景 |
| `face.frame` | PNG，约 7:10，中间挖空透明；不写用自带镭射边框，`title` / `rarity` 印在名牌上 |
| `face.character` | 透明背景 PNG，站在卡底，超出边框的部分会伸出卡面；不写用会动的语核酱 |
| `face.fit` | `scale` 0.3–2，`x` −500–500，`y` −700–500（卡面设计稿像素） |
| `effect.pattern` | 镭射纹样 0–5：星芒、棱格、星河波纹、碎冰、斜纹箔、钻石格 |
| `effect.material` | 材质 0–5：流沙、亚克力、碎冰、蚀刻箔、哑光 UV、标准卡 |
| `effect.lighting` | 光照 0–3：画廊、轮廓光、暖金、月光 |
| `effect.colors` | `#rrggbb`：`edgeSpec` `edgeBase` `metalTint` `aura` `sand1` `sand2` `part1` `part2`，以及 4 个 `sequins` |
| `settings.back` | 衬底 0–2：影棚、黑曜、画廊 |

## 安全规则

- 图片只接受 data URL（png / jpeg / webp）、`raw.githubusercontent.com` 和 `cdn.jsdelivr.net/gh/` 上的 png / jpg / webp，以及仓库内的相对路径。路径不能含 `..`，只允许 `A-Z a-z 0-9 . _ - /`。SVG 和其他网站的图片一律拒绝。
- 数值会被截到上面的范围，颜色必须是 `#rrggbb`，单张图片不超过 12 MB。不合格的卡会被跳过，不影响仓库里其他内容。
- 仓库里的作品只读：可以使用、收藏、导出，或在「使用中」点「改一份自己的」。

> 第三方仓库的闪卡由各自作者维护，本项目不对其内容负责。
