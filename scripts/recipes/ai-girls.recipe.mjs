#!/usr/bin/env node
/**
 * AI-girls collection recipe: Nano Banana 3 native RGBA part sheets -> standalone character packs.
 *
 * Input (per pack, default `assets-src/ai-girls/<packId>/`, override root with AI_GIRLS_SRC_DIR):
 *   pack-meta.json   pack id, order, accent, license, i18n and LICENSE.md body
 *   parts.json       canvas size, rig header and ordered part list (id, group, mesh, pivot, clipBy, grip)
 *   <partId>.png     full-canvas native RGBA sheet for every listed part (no chroma key)
 *   avatar.png       native RGBA portrait
 *
 * Every sheet must carry real alpha (`extractLayerAlpha(..., { mode: 'native' })`); painted
 * checkerboards and opaque sheets are rejected before anything under public/ is touched.
 *
 * Restore the editable full canvases into a clean checkout first, then rebuild the standalone packs from them.
 *   node scripts/recipes/ai-girls.recipe.mjs --unpack <empty-dir> [packId ...]
 *   AI_GIRLS_SRC_DIR=<empty-dir> node scripts/recipes/ai-girls.recipe.mjs [--out <empty-root>] [packId ...]
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseArgs } from 'node:util';
import { PNG } from 'pngjs';
import { assertSourcesExist, createAtomicPackWriter, createEmpty, extractLayerAlpha, loadRequiredPng } from '../rigkit/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SRC_ROOT = process.env.AI_GIRLS_SRC_DIR || path.join(REPO_ROOT, 'assets-src', 'ai-girls');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function unpackPack(packId, dest) {
  const assetDir = path.join(REPO_ROOT, 'public', 'characters', packId);
  const pack = readJson(path.join(REPO_ROOT, 'src', 'characters', packId, 'pack.json'));
  const { schema, modelName, version, canvasWidth, canvasHeight, parts, ...header } = readJson(path.join(assetDir, 'rig.json'));
  if (schema !== 2 || pack.id !== packId || pack.collection !== 'ai-girls') {
    throw new Error(`${packId}: expected an AI Girls schema 2 rig`);
  }

  const dir = path.join(dest, packId);
  fs.mkdirSync(dir);
  const { id, creator, order, collection, accent, license, i18n } = pack;
  const licenseMarkdown = fs.readFileSync(path.join(assetDir, 'LICENSE.md'), 'utf8');
  const meta = { id, creator, order, collection, accent, modelName, version, license, licenseMarkdown, i18n };
  const spec = { canvas: [canvasWidth, canvasHeight], header, parts: [] };
  for (const { bounds, src, zIndex, visible, opacity, ...part } of parts) {
    if (!/^[\w-]+$/.test(part.id) || src !== `./characters/${packId}/parts/${part.id}.png` || zIndex !== spec.parts.length) {
      throw new Error(`${packId}: invalid part path or layer order for ${part.id}`);
    }
    const { x, y, w, h } = bounds;
    const crop = loadRequiredPng(assetDir, `parts/${part.id}.png`, w, h);
    const sheet = createEmpty(canvasWidth, canvasHeight);
    PNG.bitblt(crop, sheet, 0, 0, w, h, x, y);
    fs.writeFileSync(path.join(dir, `${part.id}.png`), PNG.sync.write(sheet, { filterType: 0, deflateLevel: 1 }), { flag: 'wx' });
    if (visible !== true) part.visible = visible;
    if (opacity !== 1) part.opacity = opacity;
    spec.parts.push(part);
  }
  fs.copyFileSync(path.join(assetDir, 'avatar.png'), path.join(dir, 'avatar.png'), fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(path.join(dir, 'parts.json'), JSON.stringify(spec, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'pack-meta.json'), JSON.stringify(meta, null, 2) + '\n');
  console.log(`OK ${packId}: ${parts.length} full-canvas RGBA sheets -> ${dir}`);
}

function buildPack(packId, root) {
  const srcDir = path.join(SRC_ROOT, packId);
  const meta = readJson(path.join(srcDir, 'pack-meta.json'));
  const spec = readJson(path.join(srcDir, 'parts.json'));
  const [width, height] = spec.canvas;
  if (meta.id !== packId) throw new Error(`${srcDir}: pack-meta id "${meta.id}" does not match folder "${packId}"`);
  if (meta.collection !== 'ai-girls' || !meta.license?.trim() || !meta.licenseMarkdown?.trim()) {
    throw new Error(`${packId}: missing collection or artwork license`);
  }

  assertSourcesExist(srcDir, ['avatar.png', ...spec.parts.map((p) => `${p.id}.png`)]);

  // Validate every sheet before staging anything.
  const sheets = spec.parts.map((p) => {
    const src = loadRequiredPng(srcDir, `${p.id}.png`, width, height);
    return { spec: p, png: extractLayerAlpha(src, { mode: 'native', label: `${packId}/${p.id}.png` }) };
  });
  const avatarBuf = fs.readFileSync(path.join(srcDir, 'avatar.png'));
  const avatar = extractLayerAlpha(PNG.sync.read(avatarBuf), { mode: 'native', label: `${packId}/avatar.png` });
  const layers = new Map(sheets.map(({ spec, png }) => [spec.id, png]));
  const face = layers.get('face_base');
  const rear = layers.get('back_hair');
  if (!face || !rear) throw new Error(`${packId}: missing face base or back hair`);
  for (let i = 3; i < face.data.length; i += 4) {
    if (face.data[i] > 128 && rear.data[i] < 128) {
      const pixel = (i - 3) / 4;
      throw new Error(`${packId}: missing rear hair under face at (${pixel % width}, ${Math.floor(pixel / width)})`);
    }
  }
  for (const { spec: p } of sheets) {
    if (!p.grip) continue;
    const [x, y] = p.grip.at.map(Math.round);
    for (const id of [p.id, p.grip.part]) {
      const layer = layers.get(id);
      if (!layer || x < 0 || y < 0 || x >= width || y >= height || !layer.data[(y * width + x) * 4 + 3]) {
        throw new Error(`${packId}: grip on ${p.id} misses ${id} at (${x}, ${y})`);
      }
    }
  }

  const targetDir = path.join(root, 'public', 'characters', packId);
  const writer = createAtomicPackWriter(targetDir, packId, width, height);
  try {
    for (const { spec: p, png } of sheets) {
      writer.registerPart({
        id: p.id,
        name: p.name,
        nameZh: p.nameZh,
        group: p.group,
        png,
        pivotPx: p.pivot,
        meshCols: p.meshCols,
        meshRows: p.meshRows,
        clipBy: p.clipBy,
        grip: p.grip,
        visible: p.visible,
        opacity: p.opacity,
        includeInSanity: false,
      });
    }
    writer.writeAvatar(avatar);
    writer.commit({ modelName: meta.modelName, version: meta.version, ...spec.header });
  } catch (err) {
    writer.abort();
    throw err;
  }

  // commit() swaps the whole directory, so LICENSE.md goes in afterwards.
  fs.writeFileSync(path.join(targetDir, 'LICENSE.md'), meta.licenseMarkdown);

  const packJson = {
    schema: 1,
    id: meta.id,
    creator: meta.creator,
    order: meta.order,
    collection: meta.collection,
    accent: meta.accent,
    assetBase: `./characters/${meta.id}`,
    rig: 'rig.json',
    avatar: { candidates: ['avatar.png', 'parts/face_base.png'], badgeStyle: 'portrait' },
    render: { bangsShadow: { alpha: 0.1, offsetY: 6 } },
    license: meta.license,
    i18n: meta.i18n,
  };
  const packDir = path.join(root, 'src', 'characters', meta.id);
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, 'pack.json'), `${JSON.stringify(packJson, null, 2)}\n`);
  console.log(`OK ${packId}: ${sheets.length} native RGBA parts -> public/characters/${packId}`);
}

const { values: { unpack, out }, positionals: requested } = parseArgs({
  options: { unpack: { type: 'string' }, out: { type: 'string' } },
  allowPositionals: true,
});
if (unpack !== undefined && out !== undefined) throw new Error('Choose either --unpack or --out');
const dest = unpack ?? out;
if (dest !== undefined) {
  if (!dest.trim()) throw new Error('An output directory is required');
  fs.mkdirSync(dest, { recursive: true });
  if (fs.readdirSync(dest).length) throw new Error(`Output directory must be empty: ${dest}`);
}
const input = unpack ? path.join(REPO_ROOT, 'src', 'characters') : SRC_ROOT;
const manifest = unpack ? 'pack.json' : 'pack-meta.json';
const ids = requested.length
  ? requested
  : fs.readdirSync(input).filter((d) => d.startsWith('ai-') && fs.existsSync(path.join(input, d, manifest))).sort();
if (!ids.length) throw new Error(`No AI Girls packs under ${input}`);
for (const id of new Set(ids)) {
  if (!/^ai-[a-z0-9-]+$/.test(id)) throw new Error(`Invalid AI Girls pack id: ${id}`);
  if (unpack) unpackPack(id, unpack);
  else buildPack(id, out ?? REPO_ROOT);
}
