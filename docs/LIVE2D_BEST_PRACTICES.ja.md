# LangCore v2 の Live2D レイヤー構成と Web リギング

[简体中文](./LIVE2D_BEST_PRACTICES.md) · [English](./LIVE2D_BEST_PRACTICES.en.md) · **日本語** · [한국어](./LIVE2D_BEST_PRACTICES.ko.md)

このガイドでは、初期の 38 パーツ LangCore v2 リグの構成と WebGL2 実装の対応をまとめます。新規パックを作る場合は、まず [新規キャラクター互換チェックリスト](./CHARACTER_COMPATIBILITY_CHECKLIST.ja.md)、[現行のパーツ分割仕様](../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md)、[4 パス分割ガイド](../scripts/nb3-batch-split/README.en.md) を参照してください。

---

## 1. レイヤー分割の目安

### 顔と表情
| 部位 | レイヤー | 確認ポイント |
|---|---|---|
| **顔と耳** | `face_base`, `ear_L`, `ear_R`, `nose` | 耳を顔から分離します。`ParamAngleX` を左右に振り、奥側の耳が頬の後ろへ隠れ、鼻が顔の上を自然に横切るか確認します。 |
| **目（片目 7 層）** | `sclera`, `iris`, `highlight_sub`, `highlight_main`, `lashes_lower`, `lashes_upper`, `crease`, `closed` | 虹彩とハイライトは白目（`sclera`）でクリップします。ハイライトにわずかな遅れ、まつ毛外端に微振動を持たせ、横向きでのまばたき時に瞳がはみ出さないか確認します。 |
| **AIUEO 口腔** | `mouth_cavity`, `mouth_tongue`, `mouth_teeth`, `mouth_lip_open`, `mouth_closed` | 舌と歯を口腔内壁にクリップします。開閉・笑顔・O/U・横移動・頬膨らみを単体と頭部回転併用の両方で確認します。 |
| **眉** | `brow_L` / `brow_R` | `Y`（上下）・`Angle`（傾き）・`Form`（3 次ベジェによるアーチ／しかめ）で変形します。 |

### 髪・衣装・小物

- **髪と頭飾り**：後ろ髪・前髪・横髪・アホ毛・各耳を分離します。毛先が揺れても根元が頭部に密着しているか、後ろ髪単体で顔裏に穴がないかを確認します。LED 発光が不要な獣耳には `cat_ear_*` ではなく `head_fin_*` を使います。
- **体と衣装**：腕を肩で分離し、胸・スカート・リボンが独立して揺れるようにします。下を向いたときに襟・首影・顎の重なりが破綻しないか確認します。

---

## 2. WebGL2 レンダラーとの対応

Studio は Cubism SDK を使わず TypeScript + WebGL2 で動作します。

| 技術 | 参照概念 | 実装 |
|---|---|---|
| **2.5D 描画** | Inochi2D / Inox2D / `@ikijs/engine` | [`webglRenderer.ts`](../src/engine/webglRenderer.ts) がメッシュを順に描画します。 |
| **曲面・パス変形** | Warp / Path Deformer | [`bezierWarp.ts`](../src/engine/bezierWarp.ts) が 4×4 曲面（頬・顎・後ろ髪）と 1D カーブ（まつ毛・眉・唇）を計算します。 |
| **クリッピング** | Clipping ID / Dynamic Masking | [`webglRenderer.ts`](../src/engine/webglRenderer.ts) がステンシルバッファで目と口の内側を切り抜きます。 |
| **二次モーション** | Physics3 振り子 | [`physics.ts`](../src/engine/physics.ts) が `MultiPendulumChain`（髪・瞳ハイライト・まつ毛・スカート・リボン・任意の尻尾）と 2D バストスプリングを駆動します。 |
| **顔追跡・リップシンク** | ARKit Blendshapes + One-Euro Filter | [`faceTracker.ts`](../src/engine/faceTracker.ts) が MediaPipe 信号を変換し、[`audioLipSync.ts`](../src/engine/audioLipSync.ts) が音声から口を動かします。 |

簡易チェックでは、ニュートラル姿勢と左右の振り向きを並べ、各角度でまばたき・開口・体傾きを試します。揺れを調整する前に、首の継ぎ目・髪の根元・奥側の目・口角の欠けを潰しておきます。

---

## 3. データ駆動 9 軸頭部（`head9Axis`）スキーマ（任意）

`rig.json` でデータ駆動の 3×3 頭部ワープ格子、角度連動の不透明度フェード、ヨー角による描画順シフトを有効にできます。未設定のリグは標準の 3 軸パスで動き、**パラメータ → 頭部**の 9 軸トグルはキャラ切替後も設定を維持しつつ非対応リグでは 3 軸フォールバックを表示します。厳密なバリデーション規則は [`parseRig.ts`](../src/characters/parseRig.ts) と [`head9Axis.ts`](../src/engine/head9Axis.ts) を参照してください。

### ルート `head9Axis`

- `version`：任意、`1` 固定（既定 `1`）。
- `parallaxScale`：任意、`[0, 1]`（既定 `1`）。9 軸有効時の手続き視差・遠近縮小・頬ヨー変形・横圧縮を掛け合わせます（手付け格子との二重適用を避けるなら `0`）。首接合と頭部ロール（`ParamAngleZ`）は継ぎ目保持のため残ります。
- `groups`：`hair` / `head` / `face` / `accessory` ごとに 4×4 3 次ベジェ格子を共有し、頭部付属パーツのみへ適用します（対象グループに有効な頭部パーツが 1 つ以上必要）。
  - `bounds`：任意のキャンバス領域 `{ x, y, w, h }`。省略時は実際にバインドされた頭部パーツの和集合から自動算出します。
  - `exclude`：任意、共有格子から外すパーツ ID の配列。
- `parts`：パーツ ID 単位でローカル `[0, 1] × [0, 1]` UV 空間の 4×4 格子を上書きします（頭部付属パーツのみ対象）。
- 各グループ／パーツは最大 9 姿勢（`center`, `left`, `right`, `up`, `down`, `upLeft`, `upRight`, `downLeft`, `downRight`）を受け取り、各姿勢は `{ dx: number[16], dy: number[16] }`（行優先のピクセル差分）で指定します。斜め 4 隅を省略すると `gx + gy - g0` で合成されます。

### パーツ単位の `angleOpacity` と `zShiftByAngleX`

- `angleOpacity`：`{ x?: AxisRule, y?: AxisRule }`。各軸で `minOpacity`（既定 `0`）、`maxOpacity`（既定 `1`）、度数区間 `fadeInStart`/`fadeInEnd`、`fadeOutStart`/`fadeOutEnd`（目安 `[-30, 30]`）を指定します。9 軸オフ時は `(0°, 0°)` で評価されます。
- `zShiftByAngleX`：`{ neg?: number, pos?: number, threshold?: number }`（`threshold` 既定 `12°`、範囲 `[0, 30]`）。`ParamAngleX <= -threshold` / `>= +threshold` のとき `zIndex` に `neg` / `pos` を足し、3 軸モードでは元に戻します。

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
