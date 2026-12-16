# 商用级 Live2D 制作最佳实践与 Web 开源架构指南（语核酱 LangCore v2）

**简体中文** · [English](./LIVE2D_BEST_PRACTICES.en.md) · [日本語](./LIVE2D_BEST_PRACTICES.ja.md) · [한국어](./LIVE2D_BEST_PRACTICES.ko.md)

本文档记录初始 **38 拆件（语核酱 LangCore v2）** 的拆件分层、绑定工作流与 WebGL2 2.5D 实现。制作新角色包请先看 [新角色兼容适配清单](./CHARACTER_COMPATIBILITY_CHECKLIST.md)、[拆件规范](../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md) 与 [四轮拆件指南](../scripts/nb3-batch-split/README.md)。

---

## 一、Live2D 官方 PSD 拆件（パーツ分け）与商用级精细度标准

### 1. 面部精细拆件（商用级核心竞争力）
| 区域 | 官方/商用拆分层次 | 关键绑定原理 |
|---|---|---|
| **脸部与双耳** | `face_base`（无耳脸模）+ `ear_L/R`（独立左右耳）+ `nose`（独立鼻尖） | 头部左右转（`AngleX`）时，双耳做**反向景深视差**躲到脸颊后方，鼻尖做 **`0.88` 最高正视差**，瞬间建立立体 2.5D 体积感 |
| **果冻眼 7 层结构（每眼）** | `sclera`（眼白蒙版）→ `iris`（虹膜本体）→ `highlight_sub`（青光次高光）→ `highlight_main`（主高光）→ `lashes_lower`（下睫毛）→ `lashes_upper`（上睫毛）→ `crease`（双眼皮褶皱）+ `closed`（微笑闭眼） | 眼白作为 **WebGL2 Hardware Stencil Mask**；主/次高光绑定独立低阻尼 **Eye Jelly 液态物理**，眼球停稳后微幅回弹；上睫毛用 **三次贝塞尔路径变形** + 外眼角尾端微颤物理；双眼皮随睁大抬升、闭眼折叠 |
| **AIUEO + VBridger 5 层口腔** | `mouth_cavity`（口腔内壁蒙版）→ `mouth_tongue`（舌头）→ `mouth_teeth`（上排牙齿）→ `mouth_lip_open`（张口唇线）+ `mouth_closed`（闭口唇线） | `mouth_cavity` 作为硬件 Stencil 蒙版裁剪牙齿与舌头；支持 `OpenY / Form / Funnel(O) / Pucker(U) / MouthX(歪笑) / CheekPuff(鼓腮)` 全套 VBridger 扩展参数 |
| **眉毛** | `brow_L` / `brow_R` | 支持 `Y`（上下）、`Angle`（倾角）、`Form`（三次贝塞尔拱起/皱眉）三维度曲线变形 |

### 2. 头发、服饰与配饰拆件
- **头发与头饰**：`back_hair`（二段耦合摆锤 S 波浪）+ `hair_bangs`（前刘海一段摆锤）+ `hair_side_L/R`（独立二段摆锤双侧发）+ `ahoge`（独立高弹呆毛）+ `cat_ear_L/R`（机械猫耳弹簧，默认带青绿 LED 发光；不发光的有机兽耳请用 `head_fin_L/R`）。
- **身体与服饰**：`arm_L/R`（独立肩关节双臂与机能蓬蓬袖，自然藏于外套肩领之后）+ `body`（22×26 多区权重网格：胸腔呼吸、2D 胸部弹簧、百褶裙摆布料摆动与外扩、腰包与蓝牌独立惯性）+ `ribbon_L/R`（独立垂坠机能飘带二段鞭梢物理）+ `neck_shadow`（随低头/转头动态偏移加深的颈部下颌阴影）。

---

## 二、脱离 Live2D 官方 SDK 的 Web 端 2.5D 最佳实践技术栈

| 模块 | 业界开源参考方案 | 本工程实现 |
|---|---|---|
| **开源 2.5D 傀儡架构参考** | **Inochi2D / Inox2D** (Rust + WASM + WebGL2)、`@ikijs/engine` | 自研零闭源依赖 **TypeScript + WebGL2** 引擎（无 Cubism 商业授权限制） |
| **曲面与路径变形数学** | Live2D Warp Deformer（Bernstein 多项式曲面 FFD）& Path Deformer | `src/engine/bezierWarp.ts`：4×4 **三次贝塞尔曲面变形器**（脸颊鼓腮、下颌微张、后发 S 波）+ 1D **三次贝塞尔路径变形器**（睫毛/眉毛/嘴唇） |
| **硬件裁剪蒙版** | Live2D Clipping ID / Inochi2D Dynamic Masking | WebGL2 **Hardware Stencil Buffer**（眼白裁剪虹膜与高光、口腔内壁裁剪牙齿与舌头） |
| **多段摆锤物理** | Live2D Cubism **Physics3**（多级联摆锤 ODE） | [`physics.ts`](../src/engine/physics.ts)：`MultiPendulumChain` 耦合摆锤（发丝、果冻眼高光、睫毛、裙摆、飘带、呆毛、可选尾摆）与 2D 胸部弹簧 |
| **实时高精度面捕** | **VBridger** ARKit 52 + **One-Euro Filter**（CHI 2012 自适应低通滤波） | MediaPipe Face Landmarker（GPU Delegate）52 项 Blendshape + 逐通道 **One-Euro Filter**（静止零抖动、急转零延迟）+ 麦克风音频口型 |

---

## 三、可选数据驱动头部九轴（`head9Axis`）Schema

`rig.json` 支持可选的数据驱动 3×3 头部九轴网格变形、角度驱动透明度渐变与偏航动态层级切换。未声明相关字段的旧模型自动保持标准三轴程序化路径，「参数 → 头部」的九轴开关在切换角色时会保留用户偏好，并在旧模型上显示三轴自动回退提示。

### 1. 根节点 `head9Axis`

- `version`：可选，当前固定为 `1`（默认 `1`）。
- `parallaxScale`：可选，范围 `[0, 1]`（默认 `1`）。九轴激活时同步缩放程序化头部视差、透视收缩、脸颊偏航形变以及各头部角色的 `ax * sideSign` 横向透视缩放（设为 `0` 可避免程序化偏航与手调九轴网格叠加；颈部连接跟随与头部歪头旋转 `ParamAngleZ` 仍保持生效以确保颈缝闭合）。
- `groups`：按组（`hair` / `head` / `face` / `accessory`）共享 4×4 三次贝塞尔变形网格，仅绑定头部附属角色部件；解析阶段要求该组中至少存在一个可绑定的头部附属部件（排除身体/衣领等非头部角色及用户佩戴配饰）。
  - `bounds`：可选画布像素包围盒 `{ x, y, w, h }`；省略时会在 `loadRig` 中仅按该组**实际绑定的头部部件**自动推导并集包围盒（避免混入 `accessory` 组内的衣领/腰带/尾巴等身体部件）。
  - `exclude`：可选，跳过该组共享网格的部件 ID 列表。
- `parts`：按部件 ID 覆盖局部 `[0, 1] × [0, 1]` UV 空间的 4×4 网格，同样在解析与渲染阶段均要求目标属于头部附属角色部件。
- 每个组或部件可配置最多 9 个关键姿态：`center`、`left`、`right`、`up`、`down`、`upLeft`、`upRight`、`downLeft`、`downRight`，每个姿态为 `{ dx: number[16], dy: number[16] }`（行优先 4×4 控制点画布像素增量）。省略四角时自动按 `gx + gy - g0` 双线性合成。

### 2. 部件级 `angleOpacity` 与 `zShiftByAngleX`

- `angleOpacity`：`{ x?: AxisRule, y?: AxisRule }`，每个轴向规则支持 `minOpacity`（默认 `0`）、`maxOpacity`（默认 `1`）以及度数区间 `fadeInStart`/`fadeInEnd`、`fadeOutStart`/`fadeOutEnd`（常用范围 `[-30, 30]`）。关闭九轴开关时会在中性姿态 `(0°, 0°)` 求值，防止侧脸阴影等覆盖层突兀显现。
- `zShiftByAngleX`：`{ neg?: number, pos?: number, threshold?: number }`（`threshold` 默认 `12°`，范围 `[0, 30]`）。当 `ParamAngleX <= -threshold` 或 `>= +threshold` 时分别叠加 `neg` / `pos` 层级偏移，关闭九轴时恢复基础 `zIndex`。

```json
{
  "head9Axis": {
    "version": 1,
    "parallaxScale": 0.4,
    "groups": {
      "face": {
        "exclude": ["nose"],
        "left":  { "dx": [0, 0, "...16 values"], "dy": [0, 0, "...16 values"] },
        "right": { "dx": [0, 0, "...16 values"], "dy": [0, 0, "...16 values"] },
        "up":    { "dx": [0, 0, "...16 values"], "dy": [0, 0, "...16 values"] },
        "down":  { "dx": [0, 0, "...16 values"], "dy": [0, 0, "...16 values"] }
      }
    },
    "parts": {
      "nose": {
        "left":  { "dx": [-4, "...16 values"], "dy": [0, "...16 values"] },
        "right": { "dx": [4, "...16 values"],  "dy": [0, "...16 values"] }
      }
    }
  },
  "parts": [
    {
      "id": "ear_L",
      "zShiftByAngleX": { "neg": 0, "pos": -20, "threshold": 12 },
      "angleOpacity": {
        "x": { "minOpacity": 0.2, "maxOpacity": 1, "fadeOutStart": 10, "fadeOutEnd": 28 }
      }
    }
  ]
}
```
