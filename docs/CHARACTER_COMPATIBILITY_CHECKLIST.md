# 新角色兼容适配清单

**简体中文** · [English](./CHARACTER_COMPATIBILITY_CHECKLIST.en.md) · [日本語](./CHARACTER_COMPATIBILITY_CHECKLIST.ja.md) · [한국어](./CHARACTER_COMPATIBILITY_CHECKLIST.ko.md)

发布新角色包前逐项核对以下内容。具体字段、部位角色与阈值以链接的源码为准。

## 1. `rig.json` 数据契约

- [ ] 声明 `"schema": 2`、画布尺寸、像素坐标 `pivot`/`bounds` 和相对路径（仓内包用 `./characters/<id>/parts/<part>.png`，独立 `?pkg=` 包用 `./parts/<part>.png`）。
- [ ] 在 `rig.json` 中显式声明可选能力，不依赖引擎默认猜测——可用字段见 [`parseRig.ts`](../src/characters/parseRig.ts) 与 [`types.ts`](../src/characters/types.ts)。
- [ ] 所有引用的部件 PNG 均真实存在，为原生透明 RGBA（无实底色或伪棋盘格），并与逻辑画布坐标对齐。

## 2. 部位角色与分组

- [ ] 使用 [`partRole.ts`](../src/engine/partRole.ts) 定义的标准角色名，不依赖旧兼容别名（有机兽耳用 `head_fin_*`，仅需 LED 发光时才用 `cat_ear_*`）。
- [ ] 按语义设置 `group`，并对照 [`outfitAccessories.ts`](../src/characters/outfitAccessories.ts) 区分可脱卸穿搭饰品与身体固有部位。

## 3. 角色包元数据与授权

- [ ] 在 `src/characters/<id>/pack.json` 中补全 `license`、`assetBase`、`avatar` 及与 `src/i18n/` 对应的多语言 `i18n` 条目。
- [ ] 在 `public/characters/<id>/LICENSE.md` 中写明版权与使用条款，并与 [`ASSETS_LICENSE.md`](./ASSETS_LICENSE.md) 保持一致。

## 4. 引擎无关原则

- [ ] `src/engine/` 不含角色 ID、资源包路径、单角色特判，也不导入 `src/characters/` 下的运行时模块（仅允许 `../characters/types` 纯类型导入）。
- [ ] 修改 `src/engine/` 或共享文档前先问一句：这段逻辑换个完全无关的角色还成立吗？不成立就放进 `rig.json`。
- [ ] 扩展字段或角色时只改源码真源，文档直接链接过去，不把易变常量和列表抄进正文。

## 5. 验收检查

- [ ] `npm run check:packs`、`npm test` 与 `npm run build` 全部通过。
- [ ] 目视检查默认姿态、极限转头与歪头、眨眼与口型、双臂摆动、衣饰与尾巴物理、穿搭饰品开关及移动端顶部留白。
