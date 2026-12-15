import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PNG } from 'pngjs';
import {
  alphaBounds,
  assertSourcesExist,
  clamp,
  createAtomicPackWriter,
  createEmpty,
  extractLayerAlpha,
  loadRequiredPng,
  smoothstep,
} from '../rigkit/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const W = 864;
const H = 1152;
const PACK_ID = 'maia';
const SRC_DIR = process.env.MAIA_SRC_DIR || path.join(REPO_ROOT, 'assets-src', 'maia');
const TARGET_DIR = path.join(REPO_ROOT, 'public', 'characters', 'maia');
const SANITY_OUT = path.join(SRC_DIR, 'sanity_composite.png');

const REQUIRED_SHEETS = [
  'master_front.png',
  'sheet_back_hair.png',
  'sheet_body_inner.png',
  'sheet_cardigan_torso.png',
  'sheet_arms.png',
  'sheet_skirt.png',
  'sheet_face_clean.png',
  'sheet_front_hair.png',
  'sheet_side_hair.png',
  'sheet_eyes_brows.png',
  'sheet_glasses_ears.png',
  'sheet_expr_happy.png',
  'sheet_back_hair_bondol.png',
  'sheet_front_hair_bondol.png',
  'sheet_body_inner_casual.png',
  'sheet_arms_casual.png',
  'sheet_flannel_casual.png',
  'sheet_back_hair_konde.png',
  'sheet_front_hair_konde.png',
  'sheet_body_inner_kebaya.png',
  'sheet_arms_kebaya.png',
];

assertSourcesExist(SRC_DIR, REQUIRED_SHEETS);

function loadNative(name) {
  const raw = loadRequiredPng(SRC_DIR, name, W, H);
  return extractLayerAlpha(raw, { mode: 'native', label: name });
}

function copyFiltered(src, fn) {
  const out = createEmpty(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const a = src.data[i + 3];
      if (a === 0) continue;
      const r = src.data[i];
      const g = src.data[i + 1];
      const b = src.data[i + 2];
      const res = fn(x, y, r, g, b, a);
      if (!res) continue;
      if (Array.isArray(res)) {
        out.data[i] = res[0];
        out.data[i + 1] = res[1];
        out.data[i + 2] = res[2];
        out.data[i + 3] = res[3];
      } else {
        out.data[i] = r;
        out.data[i + 1] = g;
        out.data[i + 2] = b;
        out.data[i + 3] = a;
      }
    }
  }
  return out;
}

function blendPixel(dst, x, y, r, g, b, a) {
  if (x < 0 || x >= W || y < 0 || y >= H || a <= 0) return;
  const i = (y * W + x) * 4;
  const sa = a / 255;
  const da = dst.data[i + 3] / 255;
  const oa = sa + da * (1 - sa);
  if (oa <= 1e-4) return;
  dst.data[i] = Math.round((r * sa + dst.data[i] * da * (1 - sa)) / oa);
  dst.data[i + 1] = Math.round((g * sa + dst.data[i + 1] * da * (1 - sa)) / oa);
  dst.data[i + 2] = Math.round((b * sa + dst.data[i + 2] * da * (1 - sa)) / oa);
  dst.data[i + 3] = Math.round(oa * 255);
}

function drawFilledEllipse(png, cx, cy, rx, ry, r, g, b, maxA = 255, feather = 1.5) {
  const x0 = Math.max(0, Math.floor(cx - rx - feather - 1));
  const x1 = Math.min(W - 1, Math.ceil(cx + rx + feather + 1));
  const y0 = Math.max(0, Math.floor(cy - ry - feather - 1));
  const y1 = Math.min(H - 1, Math.ceil(cy + ry + feather + 1));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      const d = Math.sqrt(dx * dx + dy * dy);
      const k = 1 - smoothstep(1 - feather / Math.min(rx, ry), 1 + feather / Math.min(rx, ry), d);
      if (k > 0.002) {
        blendPixel(png, x, y, r, g, b, Math.round(maxA * k));
      }
    }
  }
}

function drawStarSparkle(png, cx, cy, radius, r, g, b, maxA = 245) {
  const x0 = Math.max(0, Math.floor(cx - radius - 2));
  const x1 = Math.min(W - 1, Math.ceil(cx + radius + 2));
  const y0 = Math.max(0, Math.floor(cy - radius - 2));
  const y1 = Math.min(H - 1, Math.ceil(cy + radius + 2));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = Math.abs(x - cx) / radius;
      const dy = Math.abs(y - cy) / radius;
      // 4-point astroid star: (dx^0.65 + dy^0.65) <= 1
      const starD = Math.pow(dx, 0.62) + Math.pow(dy, 0.62);
      const coreD = Math.sqrt(dx * dx + dy * dy);
      const kStar = 1 - smoothstep(0.75, 1.05, starD);
      const kGlow = (1 - smoothstep(0.0, 0.95, coreD)) * 0.45;
      const k = clamp(Math.max(kStar, kGlow), 0, 1);
      if (k > 0.01) {
        blendPixel(png, x, y, r, g, b, Math.round(maxA * k));
      }
    }
  }
}

/**
 * Split one open eye from sheet_eyes_brows into 7 commercial Live2D jelly-eye layers.
 */
function extractEyeLayers(eyesSheet, side) {
  const isR = side === 'R'; // viewer's left
  const xMin = isR ? 344 : 446;
  const xMax = isR ? 416 : 518;
  const yMin = 194;
  const yMax = 240;

  // Measure iris blue bounding box first
  let irisMinX = W, irisMaxX = -1, irisMinY = H, irisMaxY = -1;
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const i = (y * W + x) * 4;
      const r = eyesSheet.data[i], g = eyesSheet.data[i + 1], b = eyesSheet.data[i + 2], a = eyesSheet.data[i + 3];
      if (a > 80 && b > r + 24 && b > 80) {
        if (x < irisMinX) irisMinX = x;
        if (x > irisMaxX) irisMaxX = x;
        if (y < irisMinY) irisMinY = y;
        if (y > irisMaxY) irisMaxY = y;
      }
    }
  }
  const irisCx = (irisMinX + irisMaxX) * 0.5;
  const irisCy = (irisMinY + irisMaxY) * 0.5;
  const irisRx = Math.max(10, (irisMaxX - irisMinX) * 0.5 + 2.5);
  const irisRy = Math.max(10, (irisMaxY - irisMinY) * 0.5 + 2.5);

  const sclera = createEmpty(W, H);
  const iris = createEmpty(W, H);
  const hiMain = createEmpty(W, H);
  const hiSub = createEmpty(W, H);
  const starry = createEmpty(W, H);
  const lashesUpper = createEmpty(W, H);
  const lashesLower = createEmpty(W, H);
  const crease = createEmpty(W, H);

  // 1. Sclera: build clean white eyeball oval aligned to the eye opening
  const eyeCx = isR ? 384 : 478;
  const eyeCy = 221;
  drawFilledEllipse(sclera, eyeCx, eyeCy, 22, 13.5, 252, 250, 254, 255, 1.4);
  // Add subtle cool top sclera shadow (authentic anime eye depth)
  for (let y = Math.floor(eyeCy - 15); y <= Math.ceil(eyeCy - 4); y++) {
    for (let x = Math.floor(eyeCx - 23); x <= Math.ceil(eyeCx + 23); x++) {
      const i = (y * W + x) * 4;
      if (sclera.data[i + 3] > 0) {
        const t = 1 - smoothstep(eyeCy - 13, eyeCy - 4, y);
        sclera.data[i] = Math.round(sclera.data[i] * (1 - t * 0.14) + 195 * t * 0.14);
        sclera.data[i + 1] = Math.round(sclera.data[i + 1] * (1 - t * 0.12) + 204 * t * 0.12);
        sclera.data[i + 2] = Math.round(sclera.data[i + 2] * (1 - t * 0.06) + 230 * t * 0.06);
      }
    }
  }

  // 2. Classify pixels in the eye region
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const i = (y * W + x) * 4;
      const r = eyesSheet.data[i], g = eyesSheet.data[i + 1], b = eyesSheet.data[i + 2], a = eyesSheet.data[i + 3];
      if (a < 10) continue;

      const dx = (x - irisCx) / irisRx;
      const dy = (y - irisCy) / irisRy;
      const inIris = dx * dx + dy * dy <= 1.05;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const isBlue = b > r + 14;
      const isWarmCrease = y <= 205 && r >= b && lum > 75;
      const isBrightWhite = lum > 222 && sat < 36;

      if (isWarmCrease) {
        crease.data[i] = r;
        crease.data[i + 1] = g;
        crease.data[i + 2] = b;
        crease.data[i + 3] = a;
        continue;
      }

      if (inIris && y >= 209) {
        if (isBrightWhite) {
          // Separate glossy highlights so they bounce with Eye Jelly physics!
          if (y < irisCy + 1) {
            hiMain.data[i] = 255;
            hiMain.data[i + 1] = 255;
            hiMain.data[i + 2] = 255;
            hiMain.data[i + 3] = a;
          } else {
            hiSub.data[i] = 255;
            hiSub.data[i + 1] = 252;
            hiSub.data[i + 2] = 255;
            hiSub.data[i + 3] = a;
          }
          // Underfill iris softly behind highlight so shifting highlight never leaves a hole
          iris.data[i] = 48;
          iris.data[i + 1] = 112;
          iris.data[i + 2] = 205;
          iris.data[i + 3] = a;
        } else if (isBlue || (lum < 145 && y >= 211 && y <= 232)) {
          iris.data[i] = r;
          iris.data[i + 1] = g;
          iris.data[i + 2] = b;
          iris.data[i + 3] = a;
        } else if (y >= 230 && lum < 170) {
          lashesLower.data[i] = r;
          lashesLower.data[i + 1] = g;
          lashesLower.data[i + 2] = b;
          lashesLower.data[i + 3] = a;
        }
        continue;
      }

      // Outside iris ellipse: upper lashes vs lower lashes vs sclera white
      if (y <= 219) {
        if (lum < 210) {
          lashesUpper.data[i] = r;
          lashesUpper.data[i + 1] = g;
          lashesUpper.data[i + 2] = b;
          lashesUpper.data[i + 3] = a;
        }
      } else if (y >= 225) {
        if (lum < 195 && !isBlue) {
          lashesLower.data[i] = r;
          lashesLower.data[i + 1] = g;
          lashesLower.data[i + 2] = b;
          lashesLower.data[i + 3] = a;
        }
      } else {
        // Mid-eye outer/inner lash corners
        if (lum < 140) {
          lashesUpper.data[i] = r;
          lashesUpper.data[i + 1] = g;
          lashesUpper.data[i + 2] = b;
          lashesUpper.data[i + 3] = a;
        }
      }
    }
  }

  // Ensure crisp lower lashes arc exists even if very thin
  if (!alphaBounds(lashesLower, 12)) {
    for (let x = Math.floor(eyeCx - 14); x <= Math.ceil(eyeCx + 14); x++) {
      const t = (x - eyeCx) / 14;
      const y = Math.round(eyeCy + 11.5 - t * t * 2.5);
      blendPixel(lashesLower, x, y, 78, 52, 56, 165);
    }
  }

  // Ensure crisp main & sub highlights exist
  if (!alphaBounds(hiMain, 20)) {
    drawFilledEllipse(hiMain, irisCx - 4.5, irisCy - 4.5, 3.6, 3.2, 255, 255, 255, 245, 0.8);
  }
  if (!alphaBounds(hiSub, 20)) {
    drawFilledEllipse(hiSub, irisCx + 4.0, irisCy + 4.5, 2.2, 1.9, 255, 252, 255, 225, 0.7);
  }

  // 3. Starry eye overlay (cheerful sparkle for Wow/Starry expression!)
  drawStarSparkle(starry, irisCx, irisCy + 1, 9.5, 255, 248, 205, 240);
  drawStarSparkle(starry, irisCx - 6, irisCy - 5, 4.2, 255, 255, 255, 235);
  drawStarSparkle(starry, irisCx + 6.5, irisCy + 5, 3.8, 195, 235, 255, 225);

  return {
    sclera,
    iris,
    hiMain,
    hiSub,
    starry,
    lashesUpper,
    lashesLower,
    crease,
    center: [irisCx, irisCy],
  };
}

/**
 * Extract 5-layer AIUEO / VBridger mouth kit from sheet_expr_happy + master_front.
 */
function extractMouthLayers(exprSheet, masterSheet, faceSheet) {
  const xMin = 404, xMax = 460, yMin = 264, yMax = 300;
  const cavity = createEmpty(W, H);
  const teeth = createEmpty(W, H);
  const tongue = createEmpty(W, H);
  const lipOpen = createEmpty(W, H);
  const pout = createEmpty(W, H);
  const closed = createEmpty(W, H);

  // Measure open mouth center
  const mb = alphaBounds(
    copyFiltered(exprSheet, (x, y) => x >= xMin && x <= xMax && y >= yMin && y <= yMax),
    20
  );
  const mcx = mb ? (mb.minX + mb.maxX) * 0.5 : 431.5;
  const mcy = mb ? (mb.minY + mb.maxY) * 0.5 : 280.5;

  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const i = (y * W + x) * 4;
      const r = exprSheet.data[i], g = exprSheet.data[i + 1], b = exprSheet.data[i + 2], a = exprSheet.data[i + 3];
      if (a < 15) continue;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);

      // Entire open mouth silhouette defines cavity stencil mask (dark berry interior)
      cavity.data[i] = Math.min(r, 118);
      cavity.data[i + 1] = Math.min(g, 52);
      cavity.data[i + 2] = Math.min(b, 64);
      cavity.data[i + 3] = a;

      // Upper white teeth
      if (lum > 205 && sat < 35 && y <= mcy - 1) {
        teeth.data[i] = 255;
        teeth.data[i + 1] = 252;
        teeth.data[i + 2] = 252;
        teeth.data[i + 3] = a;
      } else if (r > g + 22 && lum > 115 && y >= mcy - 2) {
        // Soft pink tongue
        tongue.data[i] = r;
        tongue.data[i + 1] = g;
        tongue.data[i + 2] = b;
        tongue.data[i + 3] = a;
      } else if (lum < 115) {
        // Outer dark lip outline
        lipOpen.data[i] = r;
        lipOpen.data[i + 1] = g;
        lipOpen.data[i + 2] = b;
        lipOpen.data[i + 3] = a;
      }
    }
  }

  // Dedicated O/U pout mouth (cute soft berry oval with clean dark anime outline)
  drawFilledEllipse(pout, mcx, mcy + 1, 7.2, 6.2, 128, 64, 76, 255, 1.0);
  drawFilledEllipse(pout, mcx, mcy + 1.5, 5.4, 4.5, 224, 134, 146, 255, 0.9);
  drawFilledEllipse(pout, mcx, mcy - 0.5, 4.6, 2.2, 112, 52, 66, 200, 0.8);

  // Extract Maia's exact gentle closed smile from master_front vs face_clean
  for (let y = 272; y <= 288; y++) {
    for (let x = 410; x <= 454; x++) {
      const i = (y * W + x) * 4;
      const mr = masterSheet.data[i], mg = masterSheet.data[i + 1], mb2 = masterSheet.data[i + 2], ma = masterSheet.data[i + 3];
      const fr = faceSheet.data[i], fg = faceSheet.data[i + 1], fb = faceSheet.data[i + 2];
      if (ma < 200) continue;
      const diff = (fr - mr) + (fg - mg) + (fb - mb2);
      if (diff > 45) {
        const k = smoothstep(45, 140, diff);
        closed.data[i] = clamp(mr - 20, 40, 160);
        closed.data[i + 1] = clamp(mg - 20, 25, 120);
        closed.data[i + 2] = clamp(mb2 - 15, 25, 120);
        closed.data[i + 3] = Math.round(255 * k);
      }
    }
  }

  return { cavity, teeth, tongue, lipOpen, pout, closed, center: [mcx, mcy] };
}

/**
 * Extract Maia's delicate anime nose from master_front vs face_clean.
 */
function extractNose(masterSheet, faceSheet) {
  const nose = createEmpty(W, H);
  for (let y = 246; y <= 262; y++) {
    for (let x = 423; x <= 440; x++) {
      const i = (y * W + x) * 4;
      const mr = masterSheet.data[i], mg = masterSheet.data[i + 1], mb = masterSheet.data[i + 2];
      const fr = faceSheet.data[i], fg = faceSheet.data[i + 1], fb = faceSheet.data[i + 2];
      const diff = (fr - mr) + (fg - mg) + (fb - mb);
      if (diff > 32) {
        const k = smoothstep(32, 110, diff);
        nose.data[i] = clamp(mr - 15, 65, 185);
        nose.data[i + 1] = clamp(mg - 15, 45, 145);
        nose.data[i + 2] = clamp(mb - 10, 45, 135);
        nose.data[i + 3] = Math.round(255 * k);
      }
    }
  }
  if (!alphaBounds(nose, 20)) {
    drawFilledEllipse(nose, 431, 254, 1.5, 2.2, 135, 92, 84, 210, 0.8);
  }
  return nose;
}

/**
 * Build soft jaw/chin cast shadow clipped onto body_inner.
 */
function buildNeckShadow() {
  const sh = createEmpty(W, H);
  drawFilledEllipse(sh, 431, 326, 30, 14, 112, 72, 92, 85, 6.0);
  return sh;
}

/**
 * Separate ears+earrings from round silver wire glasses in sheet_glasses_ears.
 */
function extractGlassesAndEars(glSheet) {
  const earR = createEmpty(W, H);
  const earL = createEmpty(W, H);
  const earringR = createEmpty(W, H);
  const earringL = createEmpty(W, H);
  const glasses = createEmpty(W, H);

  for (let y = 188; y <= 305; y++) {
    for (let x = 325; x <= 538; x++) {
      const i = (y * W + x) * 4;
      const r = glSheet.data[i], g = glSheet.data[i + 1], b = glSheet.data[i + 2], a = glSheet.data[i + 3];
      if (a < 8) continue;

      const isWarmSkin = r > b + 12 && r > 120;
      const isLeftEarring = x <= 372 && y >= 253 && !isWarmSkin;
      const isRightEarring = x >= 492 && y >= 253 && !isWarmSkin;
      const isLeftEarZone = x <= 363 && (isWarmSkin || y >= 220);
      const isRightEarZone = x >= 500 && (isWarmSkin || y >= 220);

      if (isLeftEarring) {
        earringR.data[i] = r; earringR.data[i + 1] = g; earringR.data[i + 2] = b; earringR.data[i + 3] = a;
      } else if (isRightEarring) {
        earringL.data[i] = r; earringL.data[i + 1] = g; earringL.data[i + 2] = b; earringL.data[i + 3] = a;
      } else if ((x <= 365 && isWarmSkin) || (x <= 355 && y >= 210 && y < 262)) {
        earR.data[i] = r; earR.data[i + 1] = g; earR.data[i + 2] = b; earR.data[i + 3] = a;
      } else if ((x >= 498 && isWarmSkin) || (x >= 508 && y >= 210 && y < 262)) {
        earL.data[i] = r; earL.data[i + 1] = g; earL.data[i + 2] = b; earL.data[i + 3] = a;
      } else if (x >= 352 && x <= 512 && y <= 262 && !isWarmSkin) {
        glasses.data[i] = r; glasses.data[i + 1] = g; glasses.data[i + 2] = b; glasses.data[i + 3] = a;
      } else if (isLeftEarZone && y < 262) {
        earR.data[i] = r; earR.data[i + 1] = g; earR.data[i + 2] = b; earR.data[i + 3] = a;
      } else if (isRightEarZone && y < 262) {
        earL.data[i] = r; earL.data[i + 1] = g; earL.data[i + 2] = b; earL.data[i + 3] = a;
      }
    }
  }
  return { earR, earL, earringR, earringL, glasses };
}

/**
 * Create a clean 256x256 portrait avatar crop from master_front.
 */
function createAvatar(master) {
  const size = 256;
  const out = createEmpty(size, size);
  const srcX0 = 264, srcY0 = 40, srcSpan = 336;
  for (let y = 0; y < size; y++) {
    const sy = clamp(Math.floor(srcY0 + (y / size) * srcSpan), 0, H - 1);
    for (let x = 0; x < size; x++) {
      const sx = clamp(Math.floor(srcX0 + (x / size) * srcSpan), 0, W - 1);
      const si = (sy * W + sx) * 4;
      const di = (y * size + x) * 4;
      out.data[di] = master.data[si];
      out.data[di + 1] = master.data[si + 1];
      out.data[di + 2] = master.data[si + 2];
      out.data[di + 3] = master.data[si + 3];
    }
  }
  return out;
}

// ── Load all 12 verified native-RGBA NB3 sheets ──
const master = loadNative('master_front.png');
const backHair = loadNative('sheet_back_hair.png');
const bodyInner = loadNative('sheet_body_inner.png');
const cardiganTorso = loadNative('sheet_cardigan_torso.png');
const armsSheet = loadNative('sheet_arms.png');
const skirtSheet = loadNative('sheet_skirt.png');
const faceClean = loadNative('sheet_face_clean.png');
const frontHair = loadNative('sheet_front_hair.png');
const sideHair = loadNative('sheet_side_hair.png');
const eyesBrows = loadNative('sheet_eyes_brows.png');
const glassesEars = loadNative('sheet_glasses_ears.png');
const exprHappy = loadNative('sheet_expr_happy.png');
const backHairBondol = loadNative('sheet_back_hair_bondol.png');
const frontHairBondol = loadNative('sheet_front_hair_bondol.png');
const bodyInnerCasual = loadNative('sheet_body_inner_casual.png');
const armsCasualSheet = loadNative('sheet_arms_casual.png');
const flannelCasualRaw = loadNative('sheet_flannel_casual.png');
const backHairKonde = loadNative('sheet_back_hair_konde.png');
const frontHairKonde = loadNative('sheet_front_hair_konde.png');
const bodyInnerKebaya = loadNative('sheet_body_inner_kebaya.png');
const armsKebayaSheet = loadNative('sheet_arms_kebaya.png');

function transformPng(src, cx, cy, scaleX, scaleY, shiftX, shiftY) {
  const out = createEmpty(W, H);
  for (let y = 0; y < H; y++) {
    const sy = (y - cy - shiftY) / scaleY + cy;
    const sy0 = Math.floor(sy);
    if (sy0 < 0 || sy0 >= H - 1) continue;
    const fy = sy - sy0;
    for (let x = 0; x < W; x++) {
      const sx = (x - cx - shiftX) / scaleX + cx;
      const sx0 = Math.floor(sx);
      if (sx0 < 0 || sx0 >= W - 1) continue;
      const fx = sx - sx0;
      const i00 = (sy0 * W + sx0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + W * 4;
      const i11 = i01 + 4;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      const a = src.data[i00 + 3] * w00 + src.data[i10 + 3] * w10 + src.data[i01 + 3] * w01 + src.data[i11 + 3] * w11;
      if (a < 1) continue;
      const di = (y * W + x) * 4;
      out.data[di] = Math.round((src.data[i00] * src.data[i00 + 3] * w00 + src.data[i10] * src.data[i10 + 3] * w10 + src.data[i01] * src.data[i01 + 3] * w01 + src.data[i11] * src.data[i11 + 3] * w11) / a);
      out.data[di + 1] = Math.round((src.data[i00 + 1] * src.data[i00 + 3] * w00 + src.data[i10 + 1] * src.data[i10 + 3] * w10 + src.data[i01 + 1] * src.data[i01 + 3] * w01 + src.data[i11 + 1] * src.data[i11 + 3] * w11) / a);
      out.data[di + 2] = Math.round((src.data[i00 + 2] * src.data[i00 + 3] * w00 + src.data[i10 + 2] * src.data[i10 + 3] * w10 + src.data[i01 + 2] * src.data[i01 + 3] * w01 + src.data[i11 + 2] * src.data[i11 + 3] * w11) / a);
      out.data[di + 3] = Math.round(a);
    }
  }
  return out;
}

const armRCasual = copyFiltered(armsCasualSheet, (x) => x < 432);
const armLCasual = copyFiltered(armsCasualSheet, (x) => x >= 432);
const armRKebaya = copyFiltered(armsKebayaSheet, (x) => x < 432);
const armLKebaya = copyFiltered(armsKebayaSheet, (x) => x >= 432);
// Align waist flannel knot cleanly onto the white pants waistband (~y=650)
const flannelCasual = transformPng(flannelCasualRaw, 431, 600, 0.84, 0.84, 0, 102);

// Split arms L/R
const armR = copyFiltered(armsSheet, (x) => x < 432);
const armL = copyFiltered(armsSheet, (x) => x >= 432);

// Split side hair L/R (trim top crown arch above y=158 with soft fade so it stays cleanly tucked under hair_bangs)
const hairSideR = copyFiltered(sideHair, (x, y, r, g, b, a) => {
  if (x >= 432 || y < 145) return false;
  const k = smoothstep(145, 175, y);
  return [r, g, b, Math.round(a * k)];
});
const hairSideL = copyFiltered(sideHair, (x, y, r, g, b, a) => {
  if (x < 432 || y < 145) return false;
  const k = smoothstep(145, 175, y);
  return [r, g, b, Math.round(a * k)];
});

// Split brows L/R
const browR = copyFiltered(eyesBrows, (x, y) => x < 432 && y <= 192);
const browL = copyFiltered(eyesBrows, (x, y) => x >= 432 && y <= 192);

// Split happy closed eyes L/R
const eyeRClosed = copyFiltered(exprHappy, (x, y) => x < 432 && y <= 245);
const eyeLClosed = copyFiltered(exprHappy, (x, y) => x >= 432 && y <= 245);

// Split ribbon tail on Maia's left temple braid (viewer right x >= 543, y >= 186) for gentle secondary flutter!
const ribbonL = copyFiltered(frontHair, (x, y, r, g, b) => {
  const isRibbonColor = r > 110 || b > 125; // cream/blue ribbon vs dark charcoal hair
  return x >= 543 && y >= 186 && isRibbonColor;
});
const hairBangs = copyFiltered(frontHair, (x, y, r, g, b) => {
  const isRibbonColor = r > 110 || b > 125;
  return !(x >= 543 && y >= 186 && isRibbonColor);
});

const eyeR = extractEyeLayers(eyesBrows, 'R');
const eyeL = extractEyeLayers(eyesBrows, 'L');
const mouth = extractMouthLayers(exprHappy, master, faceClean);
const nose = extractNose(master, faceClean);
const neckShadow = buildNeckShadow();
const { earR, earL, earringR, earringL, glasses } = extractGlassesAndEars(glassesEars);

// ── Atomic pack writer (schema 2, pixel-space pivots & anchors) ──
const writer = createAtomicPackWriter(TARGET_DIR, PACK_ID, W, H);

try {
  // 0: Back hair (long default + bondol short bob variant)
  writer.registerPart({
    id: 'back_hair', name: 'Back Hair (Long)', nameZh: '后发（长卷发）', group: 'hair',
    png: backHair, pivotPx: [431, 180], meshCols: 16, meshRows: 14,
  });
  writer.registerPart({
    id: 'back_hair_bondol', name: 'Back Hair (Bondol)', nameZh: '后发（波波头短发）', group: 'hair',
    png: backHairBondol, pivotPx: [431, 180], meshCols: 14, meshRows: 12, visible: false, includeInSanity: false,
  });
  writer.registerPart({
    id: 'back_hair_konde', name: 'Back Hair (Konde & Hibiscus)', nameZh: '后发（传统发髻与扶桑花）', group: 'hair',
    png: backHairKonde, pivotPx: [431, 180], meshCols: 12, meshRows: 12, visible: false, includeInSanity: false,
  });

  // 1-2: Arms (cardigan default + casual tee variant)
  writer.registerPart({
    id: 'arm_R', name: 'Right Arm & Cardigan Sleeve', nameZh: '右臂与针织袖', group: 'body',
    png: armR, pivotPx: [318, 392], meshCols: 10, meshRows: 14,
  });
  writer.registerPart({
    id: 'arm_L', name: 'Left Arm & Cardigan Sleeve', nameZh: '左臂与针织袖', group: 'body',
    png: armL, pivotPx: [546, 392], meshCols: 10, meshRows: 14,
  });
  writer.registerPart({
    id: 'arm_R_casual', name: 'Right Arm (Casual Tee)', nameZh: '右臂（白T恤）', group: 'body',
    png: armRCasual, pivotPx: [318, 392], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
  });
  writer.registerPart({
    id: 'arm_L_casual', name: 'Left Arm (Casual Tee)', nameZh: '左臂（白T恤）', group: 'body',
    png: armLCasual, pivotPx: [546, 392], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
  });
  writer.registerPart({
    id: 'arm_R_kebaya', name: 'Right Arm (Kebaya)', nameZh: '右臂（巴迪克可巴雅）', group: 'body',
    png: armRKebaya, pivotPx: [318, 392], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
  });
  writer.registerPart({
    id: 'arm_L_kebaya', name: 'Left Arm (Kebaya)', nameZh: '左臂（巴迪克可巴雅）', group: 'body',
    png: armLKebaya, pivotPx: [546, 392], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
  });

  // 3-4: Inner body & neck shadow (cardigan default + casual tee variant)
  writer.registerPart({
    id: 'body_inner', name: 'Inner Camisole, Neck & Stockings', nameZh: '内搭躯干、颈部与过膝袜', group: 'body',
    png: bodyInner, pivotPx: [431, 610], meshCols: 16, meshRows: 36,
  });
  writer.registerPart({
    id: 'body_casual_inner', name: 'Casual White Tee & Wide Pants', nameZh: '休闲白T恤与白阔腿裤', group: 'body',
    png: bodyInnerCasual, pivotPx: [431, 610], meshCols: 16, meshRows: 36, visible: false, includeInSanity: false,
  });
  writer.registerPart({
    id: 'body_kebaya_inner', name: 'Maroon Kebaya & Batik Skirt', nameZh: '酒红刺绣可巴雅与巴迪克裙', group: 'body',
    png: bodyInnerKebaya, pivotPx: [431, 610], meshCols: 16, meshRows: 36, visible: false, includeInSanity: false,
  });
  writer.registerPart({
    id: 'neck_shadow', name: 'Neck Jaw Shadow', nameZh: '下颌投影', group: 'body',
    png: neckShadow, pivotPx: [431, 324], meshCols: 6, meshRows: 4, clipBy: 'body_inner',
  });

  // 5-6: Plaid skirt, waist flannel & cream cardigan torso
  writer.registerPart({
    id: 'skirt_pleated', name: 'Plaid Pleated Skirt & Belt', nameZh: '格纹百褶裙与皮带', group: 'body',
    png: skirtSheet, pivotPx: [431, 650], meshCols: 16, meshRows: 14,
  });
  writer.registerPart({
    id: 'skirt_flannel_casual', name: 'Waist-Tied Plaid Flannel', nameZh: '系腰格纹法兰绒衬衫', group: 'body',
    png: flannelCasual, pivotPx: [431, 650], meshCols: 16, meshRows: 14, visible: false, includeInSanity: false,
  });
  writer.registerPart({
    id: 'jacket_torso', name: 'Cable-Knit Cardigan Panels', nameZh: '米白麻花针织开衫', group: 'body',
    png: cardiganTorso, pivotPx: [431, 470], meshCols: 14, meshRows: 12,
  });

  // 7-8: Independent ears + star drop earrings
  writer.registerPart({
    id: 'ear_R', name: 'Right Ear & Star Earring', nameZh: '右耳与星星耳坠', group: 'head',
    png: earR, pivotPx: [352, 236], meshCols: 4, meshRows: 4,
  });
  writer.registerPart({
    id: 'ear_L', name: 'Left Ear & Star Earring', nameZh: '左耳与星星耳坠', group: 'head',
    png: earL, pivotPx: [510, 236], meshCols: 4, meshRows: 4,
  });

  // 9-10: Clean earless face & nose
  writer.registerPart({
    id: 'face_base', name: 'Face Base', nameZh: '无耳脸底', group: 'head',
    png: faceClean, pivotPx: [431, 240], meshCols: 14, meshRows: 14,
  });
  writer.registerPart({
    id: 'nose', name: 'Nose', nameZh: '鼻尖', group: 'face',
    png: nose, pivotPx: [431, 254], meshCols: 2, meshRows: 2,
  });

  // 11-28: 7-layer Jelly Eyes (R then L)
  writer.registerPart({
    id: 'eye_R_sclera', name: 'Right Eye Sclera', nameZh: '右眼眼白', group: 'face',
    png: eyeR.sclera, pivotPx: eyeR.center, meshCols: 8, meshRows: 4,
  });
  writer.registerPart({
    id: 'eye_L_sclera', name: 'Left Eye Sclera', nameZh: '左眼眼白', group: 'face',
    png: eyeL.sclera, pivotPx: eyeL.center, meshCols: 8, meshRows: 4,
  });
  writer.registerPart({
    id: 'eye_R_iris', name: 'Right Eye Iris', nameZh: '右眼蓝宝石虹膜', group: 'face',
    png: eyeR.iris, pivotPx: eyeR.center, meshCols: 6, meshRows: 6, clipBy: 'eye_R_sclera',
  });
  writer.registerPart({
    id: 'eye_L_iris', name: 'Left Eye Iris', nameZh: '左眼蓝宝石虹膜', group: 'face',
    png: eyeL.iris, pivotPx: eyeL.center, meshCols: 6, meshRows: 6, clipBy: 'eye_L_sclera',
  });
  writer.registerPart({
    id: 'eye_R_highlight_sub', name: 'Right Eye Sub Highlight', nameZh: '右眼副高光', group: 'face',
    png: eyeR.hiSub, pivotPx: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera',
  });
  writer.registerPart({
    id: 'eye_L_highlight_sub', name: 'Left Eye Sub Highlight', nameZh: '左眼副高光', group: 'face',
    png: eyeL.hiSub, pivotPx: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera',
  });
  writer.registerPart({
    id: 'eye_R_highlight_main', name: 'Right Eye Main Highlight', nameZh: '右眼主高光', group: 'face',
    png: eyeR.hiMain, pivotPx: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera',
  });
  writer.registerPart({
    id: 'eye_L_highlight_main', name: 'Left Eye Main Highlight', nameZh: '左眼主高光', group: 'face',
    png: eyeL.hiMain, pivotPx: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera',
  });
  writer.registerPart({
    id: 'eye_R_starry', name: 'Right Eye Starry Overlay', nameZh: '右眼星芒高光', group: 'face',
    png: eyeR.starry, pivotPx: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera', includeInSanity: false,
  });
  writer.registerPart({
    id: 'eye_L_starry', name: 'Left Eye Starry Overlay', nameZh: '左眼星芒高光', group: 'face',
    png: eyeL.starry, pivotPx: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera', includeInSanity: false,
  });
  writer.registerPart({
    id: 'eye_R_lashes_lower', name: 'Right Lower Lashes', nameZh: '右眼下睫毛', group: 'face',
    png: eyeR.lashesLower, pivotPx: eyeR.center, meshCols: 6, meshRows: 2,
  });
  writer.registerPart({
    id: 'eye_L_lashes_lower', name: 'Left Lower Lashes', nameZh: '左眼下睫毛', group: 'face',
    png: eyeL.lashesLower, pivotPx: eyeL.center, meshCols: 6, meshRows: 2,
  });
  writer.registerPart({
    id: 'eye_R_lashes_upper', name: 'Right Upper Lashes', nameZh: '右眼上睫毛', group: 'face',
    png: eyeR.lashesUpper, pivotPx: eyeR.center, meshCols: 8, meshRows: 4,
  });
  writer.registerPart({
    id: 'eye_L_lashes_upper', name: 'Left Upper Lashes', nameZh: '左眼上睫毛', group: 'face',
    png: eyeL.lashesUpper, pivotPx: eyeL.center, meshCols: 8, meshRows: 4,
  });
  writer.registerPart({
    id: 'eye_R_crease', name: 'Right Eyelid Crease', nameZh: '右眼双眼皮', group: 'face',
    png: eyeR.crease, pivotPx: eyeR.center, meshCols: 6, meshRows: 2,
  });
  writer.registerPart({
    id: 'eye_L_crease', name: 'Left Eyelid Crease', nameZh: '左眼双眼皮', group: 'face',
    png: eyeL.crease, pivotPx: eyeL.center, meshCols: 6, meshRows: 2,
  });
  writer.registerPart({
    id: 'eye_R_closed', name: 'Right Closed Happy Eye', nameZh: '右眼笑眯眼', group: 'face',
    png: eyeRClosed, pivotPx: eyeR.center, meshCols: 8, meshRows: 4, includeInSanity: false,
  });
  writer.registerPart({
    id: 'eye_L_closed', name: 'Left Closed Happy Eye', nameZh: '左眼笑眯眼', group: 'face',
    png: eyeLClosed, pivotPx: eyeL.center, meshCols: 8, meshRows: 4, includeInSanity: false,
  });

  // 29-34: 5-layer AIUEO/VBridger Mouth
  writer.registerPart({
    id: 'mouth_cavity', name: 'Mouth Cavity', nameZh: '口腔内壁', group: 'face',
    png: mouth.cavity, pivotPx: mouth.center, meshCols: 8, meshRows: 6, includeInSanity: false,
  });
  writer.registerPart({
    id: 'mouth_tongue', name: 'Mouth Tongue', nameZh: '舌头', group: 'face',
    png: mouth.tongue, pivotPx: mouth.center, meshCols: 6, meshRows: 4, clipBy: 'mouth_cavity', includeInSanity: false,
  });
  writer.registerPart({
    id: 'mouth_teeth', name: 'Mouth Upper Teeth', nameZh: '上排牙齿', group: 'face',
    png: mouth.teeth, pivotPx: mouth.center, meshCols: 6, meshRows: 2, clipBy: 'mouth_cavity', includeInSanity: false,
  });
  writer.registerPart({
    id: 'mouth_lip_open', name: 'Open Mouth Outline', nameZh: '张嘴唇线', group: 'face',
    png: mouth.lipOpen, pivotPx: mouth.center, meshCols: 8, meshRows: 6, includeInSanity: false,
  });
  writer.registerPart({
    id: 'mouth_pout', name: 'Pout O/U Mouth', nameZh: '嘟嘴 O/U 口型', group: 'face',
    png: mouth.pout, pivotPx: mouth.center, meshCols: 8, meshRows: 6, includeInSanity: false,
  });
  writer.registerPart({
    id: 'mouth_closed', name: 'Closed Gentle Smile', nameZh: '温柔微笑闭口', group: 'face',
    png: mouth.closed, pivotPx: mouth.center, meshCols: 8, meshRows: 4,
  });

  // 35-36: Eyebrows
  writer.registerPart({
    id: 'brow_R', name: 'Right Eyebrow', nameZh: '右眉（透眉）', group: 'face',
    png: browR, pivotPx: [384, 178], meshCols: 8, meshRows: 2,
  });
  writer.registerPart({
    id: 'brow_L', name: 'Left Eyebrow', nameZh: '左眉（透眉）', group: 'face',
    png: browL, pivotPx: [478, 178], meshCols: 8, meshRows: 2,
  });

  // 37: Round Silver Wire Glasses
  writer.registerPart({
    id: 'face_glasses', name: 'Round Silver Glasses', nameZh: '银框圆眼镜', group: 'face',
    png: glasses, pivotPx: [431, 222], meshCols: 10, meshRows: 6,
  });

  // 38-43: Side hair locks, star drop earrings, front bangs + accessories, temple ribbon
  writer.registerPart({
    id: 'hair_side_R', name: 'Right Side Hair Lock', nameZh: '右侧鬓发', group: 'hair',
    png: hairSideR, pivotPx: [345, 190], meshCols: 10, meshRows: 14,
  });
  writer.registerPart({
    id: 'hair_side_L', name: 'Left Side Hair Lock', nameZh: '左侧鬓发', group: 'hair',
    png: hairSideL, pivotPx: [518, 190], meshCols: 10, meshRows: 14,
  });
  writer.registerPart({
    id: 'bow_head_earring_R', name: 'Right Star Drop Earring', nameZh: '右星星耳坠', group: 'accessory',
    png: earringR, pivotPx: [358, 256], meshCols: 4, meshRows: 6,
  });
  writer.registerPart({
    id: 'bow_head_earring_L', name: 'Left Star Drop Earring', nameZh: '左星星耳坠', group: 'accessory',
    png: earringL, pivotPx: [505, 256], meshCols: 4, meshRows: 6,
  });
  writer.registerPart({
    id: 'hair_bangs', name: 'Front Bangs & Hairpins', nameZh: '前刘海与星形发饰', group: 'hair',
    png: hairBangs, pivotPx: [431, 130], meshCols: 14, meshRows: 12,
  });
  writer.registerPart({
    id: 'hair_bangs_bondol', name: 'Front Bangs (Bondol)', nameZh: '短发波波头刘海', group: 'hair',
    png: frontHairBondol, pivotPx: [431, 130], meshCols: 14, meshRows: 12, visible: false, includeInSanity: false,
  });
  writer.registerPart({
    id: 'hair_bangs_konde', name: 'Front Hairline (Konde)', nameZh: '中分盘发前发', group: 'hair',
    png: frontHairKonde, pivotPx: [431, 130], meshCols: 12, meshRows: 10, visible: false, includeInSanity: false,
  });
  writer.registerPart({
    id: 'bow_head_L', name: 'Temple Braid Ribbon', nameZh: '侧辫蝴蝶结丝带', group: 'accessory',
    png: ribbonL, pivotPx: [552, 192], meshCols: 6, meshRows: 10,
  });

  writer.writeAvatar(createAvatar(master));

  const rig = writer.commit(
    {
      modelName: 'Maia · Commercial NB3 Live2D',
      version: '1.0.0-maia-nb3',
      headPivot: [431, 318],
      neckPivot: [431, 355],
      eyeLCenter: [Number(eyeL.center[0].toFixed(2)), Number(eyeL.center[1].toFixed(2))],
      eyeRCenter: [Number(eyeR.center[0].toFixed(2)), Number(eyeR.center[1].toFixed(2))],
      mouthCenter: [Number(mouth.center[0].toFixed(2)), Number(mouth.center[1].toFixed(2))],
      bust: {
        left: [484, 502],
        right: [380, 502],
        radius: [62, 54],
        amount: 0.72,
      },
    },
    SANITY_OUT
  );

  console.log(`SUCCESS: Generated ${rig.parts.length} parts for Maia in ${TARGET_DIR}`);
  console.log(`Sanity composite written to ${SANITY_OUT}`);
} catch (err) {
  writer.abort();
  throw err;
}
