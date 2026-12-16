#!/usr/bin/env node
/**
 * Derives the "bondol" (short crop) hair variant layers for a character from textures that
 * already ship in its part folder, so the style can be regenerated without a new sheet.
 *
 *   node scripts/variants/bondolHair.mjs [--pack public/characters/maia] [--preview <dir>]
 *
 * Writes hair_back_bondol_cap.png, hair_bangs_bondol.png and hair_back_bondol_nape.png into the
 * pack's parts/ folder and prints the tight bounds of each, ready for rig.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { createEmpty, alphaBounds, clamp, smoothstep } from '../rigkit/index.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');

// Shape tuning constants, in canvas pixels unless noted.
const FRINGE_CENTER_Y = 146; // hairline height at the middle of the forehead (brows sit at ~172)
const FRINGE_SIDE_DROP = 46; // how much lower the hairline runs at the temples
const FRINGE_HALF_WIDTH = 112; // |dx| where the temple drop is complete
const FRINGE_FEATHER = 4; // soft edge half-width on the cut line
const FRINGE_WAVE = 4.5; // gentle strand scallop so the hairline is not a straight rule

const CAP_RX = 112;
const CAP_RX_LOWER = 84; // the lower half narrows, so short hair hugs the skull instead of a bob
const CAP_RY_TOP = 110; // taller dome above the hairline...
const CAP_RY_BOTTOM = 50; // ...and a short crop below, ending above the ears
const CAP_CY = 194;
const CAP_FEATHER = 0.2; // fraction of the radius used to fade the rim

const NAPE_TOP = 186;
const NAPE_BOTTOM = 330;
const NAPE_HALF_WIDTH_TOP = 86;

const PIN_MIN_CHROMA = 34; // saturated pastel pins/stars never occur in the hair ramp
const PIN_MIN_CHANNEL = 110;
// The clips sit in a band across the temples; inside it the hair is much darker than any pin.
const PIN_ZONE_Y = 165;
const PIN_ZONE_HALF_H = 46;
const PIN_ZONE_HALF_W = 122;
const PIN_ZONE_HAIR_MAX = 112;

function parseArgs(argv) {
  const args = { pack: 'public/characters/maia', preview: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--pack') args.pack = argv[++i];
    else if (argv[i] === '--preview') args.preview = argv[++i];
    else throw new Error(`Unknown argument "${argv[i]}"`);
  }
  return args;
}

function readPng(file) {
  if (!fs.existsSync(file)) throw new Error(`Missing source texture: ${file}`);
  return PNG.sync.read(fs.readFileSync(file));
}

function readRig(packDir) {
  const rigFile = path.join(packDir, 'rig.json');
  const rig = JSON.parse(fs.readFileSync(rigFile, 'utf8'));
  const part = (id) => {
    const found = rig.parts.find((p) => p.id === id);
    if (!found) throw new Error(`rig.json has no part "${id}"`);
    return found;
  };
  return { rig, part };
}

/** Copies `src` into a new layer, keeping a pixel only where `mask(canvasX, canvasY)` says so. */
function projectLayer(src, bounds, mask) {
  const out = createEmpty(src.width, src.height);
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const i = (y * src.width + x) * 4;
      const keep = mask(bounds.x + x, bounds.y + y);
      if (keep <= 0) continue;
      const a = (src.data[i + 3] / 255) * keep;
      out.data[i] = src.data[i];
      out.data[i + 1] = src.data[i + 1];
      out.data[i + 2] = src.data[i + 2];
      out.data[i + 3] = Math.round(a * 255);
    }
  }
  return out;
}

/** Drops the pastel hairpins and star clips so a short fringe does not keep them. */
function isHairPin(r, g, b) {
  const hi = Math.max(r, g, b);
  const lo = Math.min(r, g, b);
  if (lo >= 150) return true; // white pin outline and star highlights
  return hi - lo >= PIN_MIN_CHROMA && lo >= PIN_MIN_CHANNEL; // pastel pink / blue pins
}

/**
 * Erases the pins from an already masked layer: the flagged pixels (and a small rim of
 * antialiasing around them) are refilled by diffusing the surrounding hair colour inwards, so
 * the fringe keeps a flat hair mass instead of a hole.
 */
function inpaintPins(png, bounds, cx, grow = 4) {
  const { width: w, height: h, data } = png;
  let mask = new Uint8Array(w * h);
  for (let i = 0, p = 0; p < w * h; p++, i += 4) {
    if (data[i + 3] < 200) continue;
    const cvsX = bounds.x + (p % w);
    const cvsY = bounds.y + Math.floor(p / w);
    const inPinZone = Math.abs(cvsY - PIN_ZONE_Y) <= PIN_ZONE_HALF_H && Math.abs(cvsX - cx) <= PIN_ZONE_HALF_W;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (
      isHairPin(r, g, b) ||
      b - r >= 36 || // blue pin glow bleeding into the strands
      (inPinZone && Math.min(r, g, b) >= PIN_ZONE_HAIR_MAX)
    )
      mask[p] = 1;
  }
  for (let pass = 0; pass < grow; pass++) {
    const next = mask.slice();
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const p = y * w + x;
        if (mask[p]) continue;
        if (data[p * 4 + 3] < 200) continue;
        if (mask[p - 1] || mask[p + 1] || mask[p - w] || mask[p + w]) next[p] = 1;
      }
    }
    mask = next;
  }
  for (let pass = 0; pass < 160; pass++) {
    const pending = [];
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const p = y * w + x;
        if (!mask[p]) continue;
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (const q of [p - 1, p + 1, p - w, p + w]) {
          if (mask[q]) continue;
          const qi = q * 4;
          if (data[qi + 3] === 0) continue;
          r += data[qi];
          g += data[qi + 1];
          b += data[qi + 2];
          n++;
        }
        if (n === 0) continue;
        pending.push([p, Math.round(r / n), Math.round(g / n), Math.round(b / n)]);
      }
    }
    if (pending.length === 0) break;
    for (const [p, r, g, b] of pending) {
      const i = p * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      mask[p] = 0;
    }
  }
  return png;
}

function buildFringe(packDir, rig, bangsPart) {
  const src = readPng(path.join(packDir, 'parts', 'hair_bangs.png'));
  const cx = rig.headPivot[0];
  const fringe = projectLayer(src, bangsPart.bounds, (cvsX, cvsY) => {
    const dx = cvsX - cx;
    const t = Math.min(1.5, Math.abs(dx) / FRINGE_HALF_WIDTH);
    const scallop = FRINGE_WAVE * Math.sin(dx / 9 + 0.6) * (1 - t * 0.5);
    const hairline = FRINGE_CENTER_Y + FRINGE_SIDE_DROP * t * t + scallop;
    const under = 1 - smoothstep(hairline - FRINGE_FEATHER, hairline + FRINGE_FEATHER, cvsY);
    // The outer locks carry the hair ribbon and the earring shadow; the cap covers that edge.
    return under * (1 - smoothstep(FRINGE_HALF_WIDTH - 4, FRINGE_HALF_WIDTH + 10, Math.abs(dx)));
  });
  return inpaintPins(fringe, bangsPart.bounds, cx);
}

function buildCap(packDir, rig, backHairPart) {
  const src = readPng(path.join(packDir, 'parts', 'back_hair.png'));
  const cx = rig.headPivot[0];
  return projectLayer(src, backHairPart.bounds, (cvsX, cvsY) => {
    const ry = cvsY < CAP_CY ? CAP_RY_TOP : CAP_RY_BOTTOM;
    const ny = (cvsY - CAP_CY) / ry;
    const lower = clamp((cvsY - CAP_CY) / CAP_RY_BOTTOM, 0, 1);
    const rx = CAP_RX + (CAP_RX_LOWER - CAP_RX) * lower;
    const d = Math.hypot((cvsX - cx) / rx, ny);
    return 1 - smoothstep(1 - CAP_FEATHER, 1.02, d);
  });
}

/** Horizontal extent of the face silhouette per canvas row, so the nape never shows past the jaw. */
function faceSilhouette(packDir, part) {
  const png = readPng(path.join(packDir, 'parts', part.src.split('/').pop()));
  const rows = new Map();
  for (let y = 0; y < png.height; y++) {
    let minX = Infinity;
    let maxX = -Infinity;
    for (let x = 0; x < png.width; x++) {
      if (png.data[(y * png.width + x) * 4 + 3] < 200) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
    if (minX <= maxX) rows.set(part.bounds.y + y, [part.bounds.x + minX, part.bounds.x + maxX]);
  }
  return rows;
}

function buildNape(packDir, rig, backHairPart, facePart) {
  const src = readPng(path.join(packDir, 'parts', 'back_hair.png'));
  const cx = rig.headPivot[0];
  const silhouette = faceSilhouette(packDir, facePart);
  return projectLayer(src, backHairPart.bounds, (cvsX, cvsY) => {
    if (cvsY < NAPE_TOP) return 0;
    const span = silhouette.get(cvsY);
    if (!span) return 0;
    const inset = 4;
    const left = span[0] + inset;
    const right = span[1] - inset;
    if (right <= left) return 0;
    const side =
      smoothstep(left - 8, left + 4, cvsX) * (1 - smoothstep(right - 4, right + 8, cvsX));
    const bottom = 1 - smoothstep(NAPE_BOTTOM - 26, NAPE_BOTTOM, cvsY);
    const middle = 1 - smoothstep(NAPE_HALF_WIDTH_TOP - 12, NAPE_HALF_WIDTH_TOP, Math.abs(cvsX - cx));
    return Math.min(side, bottom, middle);
  });
}

function paste(canvas, layer, bounds) {
  for (let y = 0; y < layer.height; y++) {
    for (let x = 0; x < layer.width; x++) {
      const si = (y * layer.width + x) * 4;
      const a = layer.data[si + 3] / 255;
      if (a <= 0) continue;
      const cx = bounds.x + x;
      const cy = bounds.y + y;
      if (cx < 0 || cy < 0 || cx >= canvas.width || cy >= canvas.height) continue;
      const di = (cy * canvas.width + cx) * 4;
      const da = canvas.data[di + 3] / 255;
      const outA = a + da * (1 - a);
      for (let c = 0; c < 3; c++) {
        canvas.data[di + c] = Math.round(
          (layer.data[si + c] * a + canvas.data[di + c] * da * (1 - a)) / (outA || 1)
        );
      }
      canvas.data[di + 3] = Math.round(outA * 255);
    }
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const packDir = path.resolve(ROOT, args.pack);
  const { rig, part } = readRig(packDir);
  const bangsPart = part('hair_bangs');
  const backHairPart = part('back_hair');

  const layers = [
    {
      file: 'hair_back_bondol_cap.png',
      id: 'hair_back_bondol_cap',
      png: buildCap(packDir, rig, backHairPart),
      origin: backHairPart.bounds,
    },
    {
      file: 'hair_bangs_bondol.png',
      id: 'hair_bangs_bondol',
      png: buildFringe(packDir, rig, bangsPart),
      origin: bangsPart.bounds,
    },
    {
      file: 'hair_back_bondol_nape.png',
      id: 'hair_back_bondol_nape',
      png: buildNape(packDir, rig, backHairPart, part('face_base')),
      origin: backHairPart.bounds,
    },
  ];

  const bounds = {};
  for (const layer of layers) {
    const b = alphaBounds(layer.png, 6);
    if (!b) throw new Error(`${layer.id} came out empty — the shape constants need tuning`);
    const x = b.minX;
    const y = b.minY;
    const w = b.maxX - b.minX + 1;
    const h = b.maxY - b.minY + 1;
    const origin = layer.origin;
    const cropped = createEmpty(w, h);
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const si = ((y + row) * layer.png.width + (x + col)) * 4;
        const di = (row * w + col) * 4;
        cropped.data[di] = layer.png.data[si];
        cropped.data[di + 1] = layer.png.data[si + 1];
        cropped.data[di + 2] = layer.png.data[si + 2];
        cropped.data[di + 3] = layer.png.data[si + 3];
      }
    }
    const outFile = path.join(packDir, 'parts', layer.file);
    fs.writeFileSync(outFile, PNG.sync.write(cropped));
    bounds[layer.id] = { x: origin.x + x, y: origin.y + y, w, h };
    console.log(`${layer.file}: bounds ${JSON.stringify(bounds[layer.id])}`);
  }

  if (args.preview) {
    const dir = path.resolve(ROOT, args.preview);
    fs.mkdirSync(dir, { recursive: true });
    const canvas = createEmpty(rig.canvasWidth, rig.canvasHeight);
    const publicDir = path.resolve(packDir, '../..');
    // Same stacking order the rig uses for the variant, so the check matches the studio.
    const stack = [
      { z: 0.5, layer: 'hair_back_bondol_cap' },
      { z: 0.6, layer: 'hair_back_bondol_nape' },
      { z: part('body_inner').zIndex, part: 'body_inner' },
      { z: part('face_base').zIndex, part: 'face_base' },
      { z: 41.6, layer: 'hair_bangs_bondol' },
    ].sort((a, b) => a.z - b.z);
    for (const item of stack) {
      if (item.part) {
        const meta = part(item.part);
        paste(canvas, readPng(path.resolve(publicDir, meta.src)), meta.bounds);
      } else {
        const layer = layers.find((l) => l.id === item.layer);
        paste(canvas, layer.png, layer.origin);
      }
    }
    fs.writeFileSync(path.join(dir, 'bondol-composite.png'), PNG.sync.write(canvas));
    console.log(`preview: ${path.relative(ROOT, path.join(dir, 'bondol-composite.png'))}`);
  }

  console.log(JSON.stringify(bounds, null, 2));
}

main();
