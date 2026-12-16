#!/usr/bin/env node
/**
 * Reusable Live2D -> 2.5D Holo Card & 3D Transparent Acrylic Brick CLI Pipeline.
 *
 * Packages ANY transparent Live2D character PNG, `holo-card` 4-layer pack directory,
 * or `banana3-25d-parallax` layer directory into a self-contained, zero-CDN offline
 * `.html` collectible with instant switching between `2.5D Flat Card` and
 * `3D Transparent Acrylic Brick`.
 *
 * Examples:
 *   npm run build:card -- --character ./my-live2d.png --name "My VTuber" --mode slab --out ./my-vtuber-brick.html
 *   npm run build:card -- --pack ./my-holo-pack/ --mode flat --out ./my-card.html
 *   npm run build:card -- --character ./oc.png --background ./sky.jpg --thickness 36 --out ./oc.html
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildStandaloneHoloCardHtml } from '../src/engine/holoCardExport.ts';
import {
  classifyImportedCardFiles,
  computeSubjectAutoFitRect,
} from '../src/engine/holoCardMath.ts';

const USAGE = `
Usage:
  npm run build:card -- [options]

Inputs (provide --character or --pack):
  --character <file>      Transparent PNG/WebP character cutout (any Live2D model or OC)
  --pack <dir>            Directory containing a holo-card pack or banana3-25d-parallax layers
  --background <file>     Optional custom card background image
  --ui <file>             Optional transparent frame / UI overlay PNG
  --structure <file>      Optional pre-extracted contour lineart PNG
  --back <file>           Optional custom card back image

Options:
  --name <title>          Display title & acrylic edge engraving (default: inferred from filename/manifest)
  --mode <flat|slab>      Initial display mode: 'flat' (2.5D card) or 'slab' (3D transparent acrylic brick, default: slab)
  --depth <-3..3>         Initial signed depth (0 = sealed inside, >0 = pop-out, default: 0)
  --thickness <8..48>     Initial 3D acrylic thickness in mm (default: 28)
  --glow <0..3>           Contour HDR glow intensity (default: 0.45)
  --foil <0..1.5>         Holographic foil intensity (default: 1.0)
  --aspect <0.75..2.0>    Card height/width ratio (default: 1.4 = 5:7)
  --no-autofit            Disable automatic alpha-bbox centering for standalone PNG characters
  --out <file.html>       Output HTML path (default: ./<slug>-holo-card.html)
  -h, --help              Show this help message
`.trim();

function parseArgs(argv) {
  const opts = {
    character: null,
    pack: null,
    background: null,
    ui: null,
    structure: null,
    back: null,
    name: null,
    mode: 'slab',
    depth: 0,
    thickness: 28,
    glow: 0.45,
    foil: 1.0,
    aspect: 1.4,
    aspectExplicit: false,
    autofit: true,
    out: null,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '--no-autofit') {
      opts.autofit = false;
      continue;
    }
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };
    if (arg === '--character') opts.character = next();
    else if (arg === '--pack') opts.pack = next();
    else if (arg === '--background') opts.background = next();
    else if (arg === '--ui') opts.ui = next();
    else if (arg === '--structure') opts.structure = next();
    else if (arg === '--back') opts.back = next();
    else if (arg === '--name') opts.name = next();
    else if (arg === '--mode') {
      const m = next().toLowerCase();
      if (m !== 'flat' && m !== 'slab') throw new Error(`Invalid --mode "${m}" (expected flat or slab)`);
      opts.mode = m;
    } else if (arg === '--depth') opts.depth = Number(next());
    else if (arg === '--thickness') opts.thickness = Number(next());
    else if (arg === '--glow') opts.glow = Number(next());
    else if (arg === '--foil') opts.foil = Number(next());
    else if (arg === '--aspect') {
      opts.aspect = Number(next());
      opts.aspectExplicit = true;
    } else if (arg === '--out') opts.out = next();
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

function mimeFromExt(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  return 'application/octet-stream';
}

async function fileToDataUrl(filePath) {
  const buf = await fs.readFile(filePath);
  return `data:${mimeFromExt(filePath)};base64,${buf.toString('base64')}`;
}

function readPngDimensions(buf) {
  if (buf.length < 24) return null;
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

/**
 * Bilinearly normalizes a standalone transparent PNG character onto a standardized `5:7`
 * (or custom aspect) card canvas using the exact same `computeSubjectAutoFitRect` math as Studio UI.
 */
async function normalizeStandalonePngToDataUrl(filePath, aspect, targetW = 900) {
  const rawBuf = await fs.readFile(filePath);
  const isPng = readPngDimensions(rawBuf) !== null;
  if (!isPng) {
    return `data:${mimeFromExt(filePath)};base64,${rawBuf.toString('base64')}`;
  }

  let PNG;
  try {
    ({ PNG } = await import('pngjs'));
  } catch {
    return `data:image/png;base64,${rawBuf.toString('base64')}`;
  }

  const src = PNG.sync.read(rawBuf);
  const { width: srcW, height: srcH, data } = src;
  let minX = srcW;
  let minY = srcH;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < srcH; y++) {
    for (let x = 0; x < srcW; x++) {
      const a = data[(y * srcW + x) * 4 + 3];
      if (a > 18) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return `data:image/png;base64,${rawBuf.toString('base64')}`;
  }

  const outW = Math.min(targetW, Math.max(480, srcW));
  const outH = Math.round(outW * Math.max(0.75, Math.min(2.0, aspect)));
  const rect = computeSubjectAutoFitRect(
    { minX, minY, maxX, maxY, srcW, srcH },
    outW,
    outH
  );

  const dst = new PNG({ width: outW, height: outH });
  const dstData = dst.data;

  const x0 = Math.max(0, Math.floor(rect.dx));
  const y0 = Math.max(0, Math.floor(rect.dy));
  const x1 = Math.min(outW - 1, Math.ceil(rect.dx + rect.dw));
  const y1 = Math.min(outH - 1, Math.ceil(rect.dy + rect.dh));

  for (let y = y0; y <= y1; y++) {
    const v = (y - rect.dy) / Math.max(1, rect.dh);
    if (v < 0 || v > 1) continue;
    const sy = rect.sy + v * (rect.sh - 1);
    const sy0 = Math.max(0, Math.min(srcH - 1, Math.floor(sy)));
    const sy1 = Math.min(srcH - 1, sy0 + 1);
    const fy = sy - sy0;

    for (let x = x0; x <= x1; x++) {
      const u = (x - rect.dx) / Math.max(1, rect.dw);
      if (u < 0 || u > 1) continue;
      const sx = rect.sx + u * (rect.sw - 1);
      const sx0 = Math.max(0, Math.min(srcW - 1, Math.floor(sx)));
      const sx1 = Math.min(srcW - 1, sx0 + 1);
      const fx = sx - sx0;

      const i00 = (sy0 * srcW + sx0) * 4;
      const i10 = (sy0 * srcW + sx1) * 4;
      const i01 = (sy1 * srcW + sx0) * 4;
      const i11 = (sy1 * srcW + sx1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const a00 = data[i00 + 3] / 255;
      const a10 = data[i10 + 3] / 255;
      const a01 = data[i01 + 3] / 255;
      const a11 = data[i11 + 3] / 255;
      const outA = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
      const di = (y * outW + x) * 4;
      if (outA <= 0.001) continue;

      for (let c = 0; c < 3; c++) {
        const premul =
          data[i00 + c] * a00 * w00 +
          data[i10 + c] * a10 * w10 +
          data[i01 + c] * a01 * w01 +
          data[i11 + c] * a11 * w11;
        dstData[di + c] = Math.max(0, Math.min(255, Math.round(premul / outA)));
      }
      dstData[di + 3] = Math.max(0, Math.min(255, Math.round(outA * 255)));
    }
  }

  const outBuf = PNG.sync.write(dst);
  return `data:image/png;base64,${outBuf.toString('base64')}`;
}

async function listFilesRecursive(dir, maxDepth = 2, prefix = '') {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (maxDepth > 0) {
        files.push(...(await listFilesRecursive(abs, maxDepth - 1, rel)));
      }
    } else if (entry.isFile()) {
      files.push({ rel, abs });
    }
  }
  return files;
}

function slugifyName(name) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/gi, '-')
      .replace(/^-+|-+$/g, '') || 'live2d-card'
  );
}

export async function runBuildHoloCardCli(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(USAGE);
    return { help: true };
  }

  let characterPath = opts.character ? path.resolve(opts.character) : null;
  let backgroundPath = opts.background ? path.resolve(opts.background) : null;
  let uiPath = opts.ui ? path.resolve(opts.ui) : null;
  let structurePath = opts.structure ? path.resolve(opts.structure) : null;
  let backPath = opts.back ? path.resolve(opts.back) : null;
  let inferredName = opts.name;
  let isPairedPack = false;

  if (opts.pack) {
    const packDir = path.resolve(opts.pack);
    const allFiles = await listFilesRecursive(packDir, 2);
    const relToAbs = new Map(allFiles.map((f) => [f.rel, f.abs]));
    const classified = classifyImportedCardFiles(allFiles.map((f) => f.rel));

    if (!inferredName) inferredName = path.basename(packDir);

    if (classified.manifest) {
      try {
        const mf = JSON.parse(await fs.readFile(relToAbs.get(classified.manifest), 'utf8'));
        if (!opts.name && typeof mf.name === 'string' && mf.name.trim()) inferredName = mf.name.trim();
        if (!opts.aspectExplicit && typeof mf.aspect === 'number' && Number.isFinite(mf.aspect)) {
          opts.aspect = mf.aspect;
        }
      } catch {
        // ignore optional manifest metadata parse errors
      }
    }

    if (classified.kind === 'holo-pack') {
      isPairedPack = true;
      characterPath ??= classified.character ? relToAbs.get(classified.character) : null;
      backgroundPath ??= classified.background ? relToAbs.get(classified.background) : null;
      uiPath ??= classified.ui ? relToAbs.get(classified.ui) : null;
      structurePath ??= classified.structure ? relToAbs.get(classified.structure) : null;
      backPath ??= classified.back ? relToAbs.get(classified.back) : null;
    } else if (classified.kind === 'parallax-layers' && classified.parallaxLayers.length > 0) {
      const layers = classified.parallaxLayers;
      backgroundPath ??= relToAbs.get(layers[0]);
      characterPath ??= relToAbs.get(layers[layers.length - 1]);
    }
  }

  if (!characterPath) {
    throw new Error('Missing character image. Pass --character <file.png> or --pack <dir>.\n\n' + USAGE);
  }

  if (!inferredName) {
    inferredName = path.basename(characterPath, path.extname(characterPath));
  }

  const shouldAutofit = opts.autofit && !isPairedPack && !uiPath && !structurePath;
  const characterDataUrl = shouldAutofit
    ? await normalizeStandalonePngToDataUrl(characterPath, opts.aspect, 900)
    : await fileToDataUrl(characterPath);
  const backgroundDataUrl = backgroundPath ? await fileToDataUrl(backgroundPath) : null;
  const uiDataUrl = uiPath ? await fileToDataUrl(uiPath) : null;
  const structureDataUrl = structurePath ? await fileToDataUrl(structurePath) : null;
  const backDataUrl = backPath ? await fileToDataUrl(backPath) : null;

  const html = buildStandaloneHoloCardHtml({
    name: inferredName,
    aspect: opts.aspect,
    displayMode: opts.mode,
    depth: opts.depth,
    thickness: opts.thickness,
    transparentAcrylic: opts.mode === 'slab' && !backgroundDataUrl && !backDataUrl,
    contourGlow: opts.glow,
    foilPower: opts.foil,
    characterDataUrl,
    backgroundDataUrl,
    uiDataUrl,
    backDataUrl,
    structureDataUrl,
  });

  const outPath = path.resolve(opts.out || `${slugifyName(inferredName)}-holo-card.html`);
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, html, 'utf8');

  const sizeKb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
  console.log(
    `Built offline collectible: ${outPath} (${sizeKb} KB | mode=${opts.mode} | name="${inferredName}" | autofit=${shouldAutofit})`
  );
  return { outPath, sizeKb: Number(sizeKb), name: inferredName, mode: opts.mode };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  runBuildHoloCardCli(process.argv.slice(2)).catch((err) => {
    console.error(`[build-holo-card] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
