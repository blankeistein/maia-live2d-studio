# 新規キャラクター互換チェックリスト

[简体中文](./CHARACTER_COMPATIBILITY_CHECKLIST.md) · [English](./CHARACTER_COMPATIBILITY_CHECKLIST.en.md) · **日本語** · [한국어](./CHARACTER_COMPATIBILITY_CHECKLIST.ko.md)

新しいキャラクターパックを公開する前に確認する項目です。正確なフィールド・部位ロール・上限値は、各リンク先のソースコードを正としてください。

## 1. `rig.json` のデータ契約

- [ ] `"schema": 2`、論理キャンバス寸法、ピクセル座標の `pivot` / `bounds`、相対 PNG パス（リポジトリ同梱は `./characters/<id>/parts/<part>.png`、独立 `?pkg=` パックは `./parts/<part>.png`）を宣言している。
- [ ] オプション機能はエンジンの推測に任せず `rig.json` で明示している（対応フィールドは [`parseRig.ts`](../src/characters/parseRig.ts) と [`types.ts`](../src/characters/types.ts) を参照）。
- [ ] 参照するすべてのパーツ PNG が実在し、ネイティブ透過 RGBA（不透明背景や擬似市松模様なし）で、論理キャンバスと座標が一致している。

## 2. パーツロールとグループ

- [ ] [`partRole.ts`](../src/engine/partRole.ts) の標準ロール名を使い、旧互換エイリアスに依存していない（通常の獣耳は `head_fin_*`、LED 発光させたい場合のみ `cat_ear_*`）。
- [ ] 各パーツの `group` を意図どおりに設定し、[`outfitAccessories.ts`](../src/characters/outfitAccessories.ts) を確認して着脱できる衣装小物と身体パーツが混ざらないようにしている。

## 3. パックのメタデータとライセンス

- [ ] `src/characters/<id>/pack.json` に `license`、`assetBase`、`avatar`、および `src/i18n/` と揃った多言語 `i18n` エントリを記載している。
- [ ] `public/characters/<id>/LICENSE.md` を配置し、[`ASSETS_LICENSE.md`](./ASSETS_LICENSE.md) と整合する利用条件を明記している。

## 4. エンジン中立性

- [ ] `src/engine/` にキャラクター ID、パックパス、個別キャラ向けの分岐、および `src/characters/` の実行時インポートを含めていない（許可するのは `../characters/types` の型インポートのみ）。
- [ ] `src/engine/` や共有ドキュメントを直す前に「まったく別のキャラクターにもそのまま当てはまるか」を確認し、当てはまらない処理は `rig.json` に移している。
- [ ] スキーマやロールを追加したときはソースコード側のみを更新してドキュメントからリンクし、変わりやすい定数や一覧を本文へ複製しない。

## 5. 検証

- [ ] `npm run check:packs`、`npm test`、`npm run build` がすべて通過する。
- [ ] ニュートラル姿勢、頭部の最大回転・傾き、まばたきと口形、腕の揺れ、衣装と尻尾の物理、アクセサリー着脱、モバイル表示の上部余白を目視確認した。
