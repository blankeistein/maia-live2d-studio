import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PNG } from 'pngjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = process.env.RIG_SRC_DIR || process.argv[2] || '';
if (!SRC_DIR) {
  console.error('Usage: RIG_SRC_DIR=/path/to/nb3-assets node scripts/process_rig.mjs [srcDir] [outModelDir]');
  process.exit(1);
}
const NB3_V3_DIR = path.join(SRC_DIR, 'scratch', 'nb3_v3');
const OUT_MODEL_DIR = process.env.RIG_OUT_DIR || process.argv[3] || path.join(REPO_ROOT, 'public', 'model');
const OUT_PARTS_DIR = path.join(OUT_MODEL_DIR, 'parts');
const SCRATCH_DIR = path.join(SRC_DIR, 'scratch');

fs.mkdirSync(OUT_PARTS_DIR, { recursive: true });
fs.mkdirSync(SCRATCH_DIR, { recursive: true });

for (const f of fs.readdirSync(OUT_PARTS_DIR)) {
  if (f.endsWith('.png')) fs.unlinkSync(path.join(OUT_PARTS_DIR, f));
}

function loadPngAbs(fullPath) {
  return PNG.sync.read(fs.readFileSync(fullPath));
}

function createEmpty(w, h) {
  const png = new PNG({ width: w, height: h });
  png.data.fill(0);
  return png;
}

function clonePng(src) {
  const out = new PNG({ width: src.width, height: src.height });
  src.data.copy(out.data);
  return out;
}

function copyRegion(src, filterFn) {
  const out = createEmpty(src.width, src.height);
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const idx = (y * src.width + x) * 4;
      const r = src.data[idx];
      const g = src.data[idx + 1];
      const b = src.data[idx + 2];
      const a = src.data[idx + 3];
      if (a === 0) continue;
      const res = filterFn(x, y, r, g, b, a);
      if (res) {
        if (Array.isArray(res)) {
          out.data[idx] = res[0];
          out.data[idx + 1] = res[1];
          out.data[idx + 2] = res[2];
          out.data[idx + 3] = res[3];
        } else {
          out.data[idx] = r;
          out.data[idx + 1] = g;
          out.data[idx + 2] = b;
          out.data[idx + 3] = a;
        }
      }
    }
  }
  return out;
}

function findBBox(png, alphaThreshold = 8) {
  let minX = png.width, minY = png.height, maxX = -1, maxY = -1;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const a = png.data[(y * png.width + x) * 4 + 3];
      if (a > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) return { x: 0, y: 0, w: 1, h: 1 };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function cropAndSave(png, outName, pad = 8) {
  const rawBox = findBBox(png, 6);
  const x0 = Math.max(0, rawBox.x - pad);
  const y0 = Math.max(0, rawBox.y - pad);
  const x1 = Math.min(png.width - 1, rawBox.x + rawBox.w - 1 + pad);
  const y1 = Math.min(png.height - 1, rawBox.y + rawBox.h - 1 + pad);
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const cropped = createEmpty(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = ((y0 + y) * png.width + (x0 + x)) * 4;
      const di = (y * w + x) * 4;
      cropped.data[di] = png.data[si];
      cropped.data[di + 1] = png.data[si + 1];
      cropped.data[di + 2] = png.data[si + 2];
      cropped.data[di + 3] = png.data[si + 3];
    }
  }
  const outPath = path.join(OUT_PARTS_DIR, `${outName}.png`);
  fs.writeFileSync(outPath, PNG.sync.write(cropped));
  return {
    src: `./model/parts/${outName}.png`,
    bounds: { x: x0, y: y0, w, h },
    rawBox,
  };
}

/**
 * Extracts crisp nose dot + tiny highlight from original faceClean (so earless face stays spotless)
 */
function extractNose(faceClean) {
  const W = faceClean.width, H = faceClean.height;
  const nose = createEmpty(W, H);
  let sr = 0, sg = 0, sb = 0, sc = 0;
  for (let y = 298; y <= 310; y++) {
    for (const x of [419, 420, 421, 441, 442, 443]) {
      const i = (y * W + x) * 4;
      sr += faceClean.data[i]; sg += faceClean.data[i + 1]; sb += faceClean.data[i + 2]; sc++;
    }
  }
  const skinR = sr / sc, skinG = sg / sc, skinB = sb / sc;
  for (let y = 296; y <= 314; y++) {
    for (let x = 425; x <= 438; x++) {
      const i = (y * W + x) * 4;
      const r = faceClean.data[i], g = faceClean.data[i + 1], b = faceClean.data[i + 2];
      const diff = Math.abs(r - skinR) + Math.abs(g - skinG) + Math.abs(b - skinB);
      if (diff > 14) {
        nose.data[i] = r;
        nose.data[i + 1] = g;
        nose.data[i + 2] = b;
        nose.data[i + 3] = Math.min(255, Math.round((diff - 10) * 5.2));
      }
    }
  }
  return nose;
}

/**
 * Commercial 7-Layer "Eye Jelly" Separation per eye
 */
function splitCommercialEye(featuresPng, xMin, xMax, yMin, yMax) {
  const W = featuresPng.width, H = featuresPng.height;
  let sumX = 0, sumY = 0, count = 0;
  let irisMinX = W, irisMaxX = 0, irisMinY = H, irisMaxY = 0;
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const i = (y * W + x) * 4;
      const [r, g, b, a] = [featuresPng.data[i], featuresPng.data[i + 1], featuresPng.data[i + 2], featuresPng.data[i + 3]];
      if (a > 120 && b - r > 32 && b > 100) {
        sumX += x; sumY += y; count++;
        if (x < irisMinX) irisMinX = x;
        if (x > irisMaxX) irisMaxX = x;
        if (y < irisMinY) irisMinY = y;
        if (y > irisMaxY) irisMaxY = y;
      }
    }
  }

  const cx = count > 0 ? sumX / count : (xMin + xMax) / 2;
  const cy = count > 0 ? sumY / count : (yMin + yMax) / 2;
  const rx = Math.max(14, (irisMaxX - irisMinX) * 0.52);
  const ry = Math.max(15, (irisMaxY - irisMinY) * 0.54);

  const isLash = new Uint8Array(W * H);
  const isCrease = new Uint8Array(W * H);
  const isInterior = new Uint8Array(W * H);

  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const i = (y * W + x) * 4;
      const [r, g, b, a] = [featuresPng.data[i], featuresPng.data[i + 1], featuresPng.data[i + 2], featuresPng.data[i + 3]];
      if (a < 15) continue;

      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      const dIris = Math.hypot(dx, dy);
      const blueChroma = b - r;

      const isWarmThinCrease = y <= cy - ry * 0.90 && lum > 62 && lum < 210 && r >= b - 8;
      const isDarkLash =
        (lum < 78 && blueChroma < 42) ||
        (y < cy - ry * 0.72 && lum < 165 && blueChroma < 28) ||
        (dIris > 1.05 && lum < 175 && blueChroma < 25) ||
        (y > cy + ry * 0.88 && lum < 170);

      if (isWarmThinCrease) isCrease[y * W + x] = 1;
      else if (isDarkLash) isLash[y * W + x] = 1;
      else isInterior[y * W + x] = 1;
    }
  }

  const scleraPng = createEmpty(W, H);
  const irisPng = createEmpty(W, H);
  const hlMainPng = createEmpty(W, H);
  const hlSubPng = createEmpty(W, H);
  const lashesUpperPng = createEmpty(W, H);
  const lashesLowerPng = createEmpty(W, H);
  const creasePng = createEmpty(W, H);

  const colTop = new Int32Array(W).fill(9999);
  const colBot = new Int32Array(W).fill(-1);
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      if (isInterior[y * W + x]) {
        if (y < colTop[x]) colTop[x] = y;
        if (y > colBot[x]) colBot[x] = y;
      }
    }
  }

  for (let x = xMin; x <= xMax; x++) {
    if (colBot[x] < colTop[x]) continue;
    const topY = Math.max(yMin, colTop[x] - 2);
    const botY = Math.min(yMax, colBot[x] + 1);
    const span = Math.max(1, botY - topY);
    for (let y = topY; y <= botY; y++) {
      const t = (y - topY) / span;
      const shadow = Math.max(0, 1 - t / 0.40);
      const i = (y * W + x) * 4;
      scleraPng.data[i] = Math.round(252 - shadow * 32);
      scleraPng.data[i + 1] = Math.round(253 - shadow * 24);
      scleraPng.data[i + 2] = Math.round(255 - shadow * 9);
      scleraPng.data[i + 3] = y === topY ? 205 : y === botY ? 215 : 255;
    }
  }

  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const i = (y * W + x) * 4;
      const [r, g, b, a] = [featuresPng.data[i], featuresPng.data[i + 1], featuresPng.data[i + 2], featuresPng.data[i + 3]];
      if (a < 10) continue;

      if (isCrease[y * W + x]) {
        creasePng.data[i] = r; creasePng.data[i + 1] = g; creasePng.data[i + 2] = b; creasePng.data[i + 3] = a;
        continue;
      }
      if (isLash[y * W + x]) {
        if (y >= cy + ry * 0.65) {
          lashesLowerPng.data[i] = r; lashesLowerPng.data[i + 1] = g; lashesLowerPng.data[i + 2] = b; lashesLowerPng.data[i + 3] = a;
        } else {
          lashesUpperPng.data[i] = r; lashesUpperPng.data[i + 1] = g; lashesUpperPng.data[i + 2] = b; lashesUpperPng.data[i + 3] = a;
        }
        continue;
      }

      const dx = (x - cx) / (rx * 1.05);
      const dy = (y - cy) / (ry * 1.05);
      const d = Math.hypot(dx, dy);
      if (d > 1.04) continue;

      const edgeFade = d < 0.92 ? 1 : Math.max(0, (1.04 - d) / 0.12);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);

      const isMainHighlight = d < 0.86 && lum > 224 && sat < 55 && y < cy + ry * 0.45;
      const isSubHighlight = d < 0.85 && y >= cy + ry * 0.22 && b > 218 && g > 178 && r > 120;

      if (isMainHighlight) {
        hlMainPng.data[i] = r; hlMainPng.data[i + 1] = g; hlMainPng.data[i + 2] = b; hlMainPng.data[i + 3] = Math.round(a * edgeFade);
        const tY = Math.max(0, Math.min(1, (y - (cy - ry)) / (2 * ry)));
        irisPng.data[i] = Math.round(30 + tY * 45);
        irisPng.data[i + 1] = Math.round(68 + tY * 85);
        irisPng.data[i + 2] = Math.round(165 + tY * 70);
        irisPng.data[i + 3] = Math.round(a * edgeFade);
      } else if (isSubHighlight) {
        hlSubPng.data[i] = r; hlSubPng.data[i + 1] = g; hlSubPng.data[i + 2] = b; hlSubPng.data[i + 3] = Math.round(a * 0.82 * edgeFade);
        irisPng.data[i] = Math.round(r * 0.65 + 45 * 0.35);
        irisPng.data[i + 1] = Math.round(g * 0.72 + 125 * 0.28);
        irisPng.data[i + 2] = Math.round(b * 0.90 + 235 * 0.10);
        irisPng.data[i + 3] = Math.round(a * edgeFade);
      } else {
        irisPng.data[i] = r; irisPng.data[i + 1] = g; irisPng.data[i + 2] = b; irisPng.data[i + 3] = Math.round(a * edgeFade);
      }
    }
  }

  return { scleraPng, irisPng, hlMainPng, hlSubPng, lashesUpperPng, lashesLowerPng, creasePng, center: [cx / W, cy / H] };
}

function splitCommercialOpenMouth(exprAlt) {
  const W = exprAlt.width, H = exprAlt.height;
  const cavity = createEmpty(W, H);
  const teeth = createEmpty(W, H);
  const tongue = createEmpty(W, H);
  const lipOpen = createEmpty(W, H);

  for (let y = 320; y <= 360; y++) {
    for (let x = 408; x <= 456; x++) {
      const i = (y * W + x) * 4;
      const [r, g, b, a] = [exprAlt.data[i], exprAlt.data[i + 1], exprAlt.data[i + 2], exprAlt.data[i + 3]];
      if (a < 18) continue;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;

      const isOutline = lum < 112 || (y <= 327 && lum < 145);
      const isTeeth = lum > 205 && r - b < 36 && y <= 335;
      const isTongue = !isOutline && !isTeeth && r > 172 && g > 92 && y >= 332;

      if (isOutline) {
        lipOpen.data[i] = r; lipOpen.data[i + 1] = g; lipOpen.data[i + 2] = b; lipOpen.data[i + 3] = a;
        cavity.data[i] = 135; cavity.data[i + 1] = 52; cavity.data[i + 2] = 66; cavity.data[i + 3] = Math.round(a * 0.9);
      } else {
        cavity.data[i] = 148; cavity.data[i + 1] = 56; cavity.data[i + 2] = 72; cavity.data[i + 3] = a;
        if (isTeeth) {
          teeth.data[i] = Math.min(255, r + 6); teeth.data[i + 1] = Math.min(255, g + 6); teeth.data[i + 2] = Math.min(255, b + 8); teeth.data[i + 3] = a;
        } else if (isTongue) {
          tongue.data[i] = r; tongue.data[i + 1] = g; tongue.data[i + 2] = b; tongue.data[i + 3] = a;
        } else {
          cavity.data[i] = r; cavity.data[i + 1] = g; cavity.data[i + 2] = b; cavity.data[i + 3] = a;
        }
      }
    }
  }
  return { cavity, teeth, tongue, lipOpen };
}

function splitAhoge(frontHairPng) {
  const W = frontHairPng.width, H = frontHairPng.height;
  const ahoge = createEmpty(W, H);
  for (let y = 32; y <= 82; y++) {
    for (let x = 385; x <= 470; x++) {
      const i = (y * W + x) * 4;
      const a = frontHairPng.data[i + 3];
      if (a === 0) continue;
      if (y <= 66 || (y <= 78 && x <= 414)) {
        const rootFade = y > 71 ? Math.max(0, 1 - (y - 71) / 7) : 1;
        ahoge.data[i] = frontHairPng.data[i];
        ahoge.data[i + 1] = frontHairPng.data[i + 1];
        ahoge.data[i + 2] = frontHairPng.data[i + 2];
        ahoge.data[i + 3] = Math.round(a * rootFade);
      }
    }
  }
  return ahoge;
}

function buildNeckShadow(bodyInnerPng) {
  const W = bodyInnerPng.width, H = bodyInnerPng.height;
  const neckShadow = createEmpty(W, H);
  const ncx = 432, ncy = 374, nrx = 30, nry = 18;
  for (let y = ncy - 22; y <= ncy + 24; y++) {
    for (let x = ncx - 34; x <= ncx + 34; x++) {
      const bi = (y * W + x) * 4;
      if (bodyInnerPng.data[bi + 3] < 120 || bodyInnerPng.data[bi] < 150) continue;
      const d = Math.hypot((x - ncx) / nrx, (y - ncy) / nry);
      if (d < 1.0) {
        const falloff = Math.pow(1 - d, 1.55);
        neckShadow.data[bi] = 115;
        neckShadow.data[bi + 1] = 82;
        neckShadow.data[bi + 2] = 118;
        neckShadow.data[bi + 3] = Math.round(falloff * 118);
      }
    }
  }
  return neckShadow;
}

function alphaComposite(dst, src, dx = 0, dy = 0, opacity = 1) {
  const W = dst.width, H = dst.height;
  for (let y = 0; y < src.height; y++) {
    const ty = Math.round(y + dy);
    if (ty < 0 || ty >= H) continue;
    for (let x = 0; x < src.width; x++) {
      const tx = Math.round(x + dx);
      if (tx < 0 || tx >= W) continue;
      const si = (y * src.width + x) * 4;
      const sa = (src.data[si + 3] / 255) * opacity;
      if (sa <= 0.001) continue;
      const di = (ty * W + tx) * 4;
      const da = dst.data[di + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA > 0) {
        dst.data[di] = Math.round((src.data[si] * sa + dst.data[di] * da * (1 - sa)) / outA);
        dst.data[di + 1] = Math.round((src.data[si + 1] * sa + dst.data[di + 1] * da * (1 - sa)) / outA);
        dst.data[di + 2] = Math.round((src.data[si + 2] * sa + dst.data[di + 2] * da * (1 - sa)) / outA);
        dst.data[di + 3] = Math.round(outA * 255);
      }
    }
  }
}

console.log('Loading all 20 Nano Banana 3 commercial RGBA layers...');
const master = loadPngAbs(path.join(SRC_DIR, 'langcore_live2d_front_model_1796781780819.png'));
const backHair = loadPngAbs(path.join(SRC_DIR, 'part_back_hair_1796781983846.png'));
const armsSleeves = loadPngAbs(path.join(SRC_DIR, 'part_arms_sleeves_v2_1796783110666.png'));
const frontHairFull = loadPngAbs(path.join(SRC_DIR, 'part_front_hair_v3_1796782065067.png'));
const faceCleanOld = loadPngAbs(path.join(SRC_DIR, 'part_face_clean_1796781999118.png'));
const catEars = loadPngAbs(path.join(SRC_DIR, 'part_cat_ears_1796781977883.png'));
const featuresNeutral = loadPngAbs(path.join(SRC_DIR, 'part_features_neutral_1796781972904.png'));
const exprAlt = loadPngAbs(path.join(SRC_DIR, 'part_expr_alt_1796781987800.png'));

// Newly generated Nano Banana 3 API ultra-fine layers!
const bodyInner = loadPngAbs(path.join(NB3_V3_DIR, 'nb3_body_inner.png'));
const jacketTorso = loadPngAbs(path.join(NB3_V3_DIR, 'nb3_jacket_torso.png'));
const shoulderStraps = loadPngAbs(path.join(NB3_V3_DIR, 'nb3_shoulder_straps.png'));
const skirtPleated = loadPngAbs(path.join(NB3_V3_DIR, 'nb3_skirt_pleated.png'));
const hipAccessories = loadPngAbs(path.join(NB3_V3_DIR, 'nb3_hip_accessories.png'));
const hairBangs = loadPngAbs(path.join(NB3_V3_DIR, 'nb3_hair_bangs.png'));
const hairSides = loadPngAbs(path.join(NB3_V3_DIR, 'nb3_hair_sides.png'));
const faceEarless = loadPngAbs(path.join(NB3_V3_DIR, 'nb3_face_earless.png'));
const earsOnly = loadPngAbs(path.join(NB3_V3_DIR, 'nb3_ears_only.png'));
const mouthPoutO = loadPngAbs(path.join(NB3_V3_DIR, 'nb3_mouth_pout_o.png'));
const eyesStarry = loadPngAbs(path.join(NB3_V3_DIR, 'nb3_eyes_starry.png'));

const W = master.width;
const H = master.height;
const MID_X = Math.round(W / 2);

fs.copyFileSync(path.join(SRC_DIR, 'langcore_live2d_front_model_1796781780819.png'), path.join(OUT_MODEL_DIR, 'master_front.png'));

// Split symmetrical pairs cleanly at MID_X = 432
const armR = copyRegion(armsSleeves, (x) => x < MID_X);
const armL = copyRegion(armsSleeves, (x) => x >= MID_X);
const strapR = copyRegion(shoulderStraps, (x) => x < MID_X);
const strapL = copyRegion(shoulderStraps, (x) => x >= MID_X);
const ribbonR = copyRegion(hipAccessories, (x) => x < MID_X);
const hipPouchAndRibbonL = copyRegion(hipAccessories, (x) => x >= MID_X);
const catEarR = copyRegion(catEars, (x) => x < MID_X);
const catEarL = copyRegion(catEars, (x) => x >= MID_X);
const earR = copyRegion(earsOnly, (x) => x < MID_X);
const earL = copyRegion(earsOnly, (x) => x >= MID_X);
const hairSideR = copyRegion(hairSides, (x) => x < MID_X);
const hairSideL = copyRegion(hairSides, (x) => x >= MID_X);
const starryR = copyRegion(eyesStarry, (x) => x < MID_X);
const starryL = copyRegion(eyesStarry, (x) => x >= MID_X);
const browR = copyRegion(featuresNeutral, (x, y) => y >= 215 && y <= 244 && x < MID_X);
const browL = copyRegion(featuresNeutral, (x, y) => y >= 215 && y <= 244 && x >= MID_X);

// Extract nose, neck shadow, ahoge, 7-layer Eye Jelly, 6-layer AIUEO/VBridger Mouth
const nose = extractNose(faceCleanOld);
const neckShadow = buildNeckShadow(bodyInner);
const ahoge = splitAhoge(frontHairFull);
const eyeR = splitCommercialEye(featuresNeutral, 330, MID_X - 1, 245, 305);
const eyeL = splitCommercialEye(featuresNeutral, MID_X, 535, 245, 305);
const eyeRClosed = copyRegion(exprAlt, (x, y) => y >= 250 && y <= 300 && x < MID_X);
const eyeLClosed = copyRegion(exprAlt, (x, y) => y >= 250 && y <= 300 && x >= MID_X);
const mouthClosed = copyRegion(featuresNeutral, (x, y) => y >= 315 && y <= 365);
const openMouth = splitCommercialOpenMouth(exprAlt);

// Save all 45 tightly-cropped RGBA part textures!
const saved = {
  back_hair: cropAndSave(backHair, 'back_hair', 12),
  ribbon_R: cropAndSave(ribbonR, 'ribbon_R', 10),
  arm_R: cropAndSave(armR, 'arm_R', 10),
  arm_L: cropAndSave(armL, 'arm_L', 10),
  body_inner: cropAndSave(bodyInner, 'body_inner', 8),
  neck_shadow: cropAndSave(neckShadow, 'neck_shadow', 6),
  skirt_pleated: cropAndSave(skirtPleated, 'skirt_pleated', 10),
  jacket_torso: cropAndSave(jacketTorso, 'jacket_torso', 10),
  strap_R: cropAndSave(strapR, 'strap_R', 8),
  strap_L: cropAndSave(strapL, 'strap_L', 8),
  hip_pouch_ribbon_L: cropAndSave(hipPouchAndRibbonL, 'hip_pouch_ribbon_L', 10),
  cat_ear_R: cropAndSave(catEarR, 'cat_ear_R', 10),
  cat_ear_L: cropAndSave(catEarL, 'cat_ear_L', 10),
  ear_R: cropAndSave(earR, 'ear_R', 6),
  ear_L: cropAndSave(earL, 'ear_L', 6),
  face_base: cropAndSave(faceEarless, 'face_base', 10),
  nose: cropAndSave(nose, 'nose', 4),
  eye_R_sclera: cropAndSave(eyeR.scleraPng, 'eye_R_sclera', 6),
  eye_L_sclera: cropAndSave(eyeL.scleraPng, 'eye_L_sclera', 6),
  eye_R_iris: cropAndSave(eyeR.irisPng, 'eye_R_iris', 6),
  eye_L_iris: cropAndSave(eyeL.irisPng, 'eye_L_iris', 6),
  eye_R_highlight_sub: cropAndSave(eyeR.hlSubPng, 'eye_R_highlight_sub', 4),
  eye_L_highlight_sub: cropAndSave(eyeL.hlSubPng, 'eye_L_highlight_sub', 4),
  eye_R_highlight_main: cropAndSave(eyeR.hlMainPng, 'eye_R_highlight_main', 4),
  eye_L_highlight_main: cropAndSave(eyeL.hlMainPng, 'eye_L_highlight_main', 4),
  eye_R_starry: cropAndSave(starryR, 'eye_R_starry', 6),
  eye_L_starry: cropAndSave(starryL, 'eye_L_starry', 6),
  eye_R_lashes_lower: cropAndSave(eyeR.lashesLowerPng, 'eye_R_lashes_lower', 4),
  eye_L_lashes_lower: cropAndSave(eyeL.lashesLowerPng, 'eye_L_lashes_lower', 4),
  eye_R_lashes_upper: cropAndSave(eyeR.lashesUpperPng, 'eye_R_lashes_upper', 6),
  eye_L_lashes_upper: cropAndSave(eyeL.lashesUpperPng, 'eye_L_lashes_upper', 6),
  eye_R_crease: cropAndSave(eyeR.creasePng, 'eye_R_crease', 4),
  eye_L_crease: cropAndSave(eyeL.creasePng, 'eye_L_crease', 4),
  eye_R_closed: cropAndSave(eyeRClosed, 'eye_R_closed', 6),
  eye_L_closed: cropAndSave(eyeLClosed, 'eye_L_closed', 6),
  mouth_cavity: cropAndSave(openMouth.cavity, 'mouth_cavity', 6),
  mouth_tongue: cropAndSave(openMouth.tongue, 'mouth_tongue', 6),
  mouth_teeth: cropAndSave(openMouth.teeth, 'mouth_teeth', 4),
  mouth_lip_open: cropAndSave(openMouth.lipOpen, 'mouth_lip_open', 6),
  mouth_pout: cropAndSave(mouthPoutO, 'mouth_pout', 6),
  mouth_closed: cropAndSave(mouthClosed, 'mouth_closed', 6),
  brow_R: cropAndSave(browR, 'brow_R', 6),
  brow_L: cropAndSave(browL, 'brow_L', 6),
  hair_side_R: cropAndSave(hairSideR, 'hair_side_R', 10),
  hair_side_L: cropAndSave(hairSideL, 'hair_side_L', 10),
  hair_bangs: cropAndSave(hairBangs, 'hair_bangs', 10),
  ahoge: cropAndSave(ahoge, 'ahoge', 8),
};

const mouthBox = saved.mouth_closed.rawBox;
const mouthCenter = [(mouthBox.x + mouthBox.w / 2) / W, (mouthBox.y + mouthBox.h / 2) / H];
const headPivot = [0.5, 368 / H];
const neckPivot = [0.5, 425 / H];

const parts = [
  // Back Hair & Rear Outfit Layers
  { id: 'back_hair', name: 'Back Hair (3-Step)', nameZh: '后发（三段摆锤）', group: 'hair', zIndex: 0, pivot: [0.5, 210 / H], meshCols: 16, meshRows: 14, ...saved.back_hair },
  { id: 'ribbon_R', name: 'Right Lower Ribbon', nameZh: '右垂坠机能飘带', group: 'accessory', zIndex: 1, pivot: [258 / W, 872 / H], meshCols: 6, meshRows: 12, ...saved.ribbon_R },
  { id: 'arm_R', name: 'Right Arm & Sleeve', nameZh: '右臂与机能蓬蓬袖', group: 'body', zIndex: 2, pivot: [292 / W, 468 / H], meshCols: 10, meshRows: 14, ...saved.arm_R },
  { id: 'arm_L', name: 'Left Arm & Sleeve', nameZh: '左臂与机能蓬蓬袖', group: 'body', zIndex: 3, pivot: [572 / W, 468 / H], meshCols: 10, meshRows: 14, ...saved.arm_L },
  { id: 'body_inner', name: 'Inner LC Crop & Legs', nameZh: '内搭躯干与腿部', group: 'body', zIndex: 4, pivot: neckPivot, meshCols: 16, meshRows: 36, ...saved.body_inner },
  { id: 'neck_shadow', name: 'Dynamic Chin Shadow', nameZh: '动态下颌颈影', group: 'body', zIndex: 5, pivot: [0.5, 374 / H], meshCols: 6, meshRows: 4, clipBy: 'body_inner', ...saved.neck_shadow },
  { id: 'skirt_pleated', name: 'Pleated Skirt (Cloth)', nameZh: '独立百褶裙摆（布料物理）', group: 'body', zIndex: 6, pivot: [0.5, 675 / H], meshCols: 16, meshRows: 14, ...saved.skirt_pleated },
  { id: 'jacket_torso', name: 'White Tech Jacket', nameZh: '白色机能风短外套', group: 'body', zIndex: 7, pivot: [0.5, 430 / H], meshCols: 14, meshRows: 12, ...saved.jacket_torso },
  { id: 'strap_R', name: 'Right Shoulder Strap', nameZh: '右肩垂坠菱环带', group: 'accessory', zIndex: 8, pivot: [324 / W, 440 / H], meshCols: 4, meshRows: 12, ...saved.strap_R },
  { id: 'strap_L', name: 'Left Shoulder Strap', nameZh: '左肩垂坠菱环带', group: 'accessory', zIndex: 9, pivot: [540 / W, 440 / H], meshCols: 4, meshRows: 12, ...saved.strap_L },
  { id: 'hip_pouch_ribbon_L', name: 'Hip Pouch, Tag & LC Ribbon', nameZh: '腰包、蓝牌与 LC 飘带', group: 'accessory', zIndex: 10, pivot: [535 / W, 715 / H], meshCols: 10, meshRows: 16, ...saved.hip_pouch_ribbon_L },

  // Head & Ears
  { id: 'cat_ear_R', name: 'Right Cyber Cat Ear', nameZh: '右机械发光猫耳', group: 'accessory', zIndex: 11, pivot: [358 / W, 175 / H], meshCols: 6, meshRows: 6, ...saved.cat_ear_R },
  { id: 'cat_ear_L', name: 'Left Cyber Cat Ear', nameZh: '左机械发光猫耳', group: 'accessory', zIndex: 12, pivot: [506 / W, 175 / H], meshCols: 6, meshRows: 6, ...saved.cat_ear_L },
  { id: 'ear_R', name: 'Right Ear (NB3 Rear)', nameZh: '右耳（反视差景深）', group: 'head', zIndex: 13, pivot: [345 / W, 296 / H], meshCols: 4, meshRows: 4, ...saved.ear_R },
  { id: 'ear_L', name: 'Left Ear (NB3 Rear)', nameZh: '左耳（反视差景深）', group: 'head', zIndex: 14, pivot: [519 / W, 296 / H], meshCols: 4, meshRows: 4, ...saved.ear_L },
  { id: 'face_base', name: 'Earless Face (4x4 Bezier)', nameZh: '无耳脸部底模（四阶贝塞尔）', group: 'head', zIndex: 15, pivot: headPivot, meshCols: 14, meshRows: 14, ...saved.face_base },
  { id: 'nose', name: 'Nose (+2.5D Parallax)', nameZh: '鼻尖（高景深视差）', group: 'face', zIndex: 16, pivot: [431 / W, 304 / H], meshCols: 2, meshRows: 2, ...saved.nose },

  // Commercial 8-Layer Eye Jelly + Starry Sparkles per Eye
  { id: 'eye_R_sclera', name: 'Right Sclera (Mask)', nameZh: '右眼眼白（蒙版）', group: 'face', zIndex: 17, pivot: eyeR.center, meshCols: 8, meshRows: 4, ...saved.eye_R_sclera },
  { id: 'eye_L_sclera', name: 'Left Sclera (Mask)', nameZh: '左眼眼白（蒙版）', group: 'face', zIndex: 18, pivot: eyeL.center, meshCols: 8, meshRows: 4, ...saved.eye_L_sclera },
  { id: 'eye_R_iris', name: 'Right Iris (Jelly)', nameZh: '右眼虹膜（果冻物理）', group: 'face', zIndex: 19, pivot: eyeR.center, meshCols: 6, meshRows: 6, clipBy: 'eye_R_sclera', ...saved.eye_R_iris },
  { id: 'eye_L_iris', name: 'Left Iris (Jelly)', nameZh: '左眼虹膜（果冻物理）', group: 'face', zIndex: 20, pivot: eyeL.center, meshCols: 6, meshRows: 6, clipBy: 'eye_L_sclera', ...saved.eye_L_iris },
  { id: 'eye_R_highlight_sub', name: 'Right Sub-Sparkle', nameZh: '右眼青光次高光', group: 'face', zIndex: 21, pivot: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera', ...saved.eye_R_highlight_sub },
  { id: 'eye_L_highlight_sub', name: 'Left Sub-Sparkle', nameZh: '左眼青光次高光', group: 'face', zIndex: 22, pivot: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera', ...saved.eye_L_highlight_sub },
  { id: 'eye_R_highlight_main', name: 'Right Jelly Highlight', nameZh: '右眼果冻主高光', group: 'face', zIndex: 23, pivot: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera', ...saved.eye_R_highlight_main },
  { id: 'eye_L_highlight_main', name: 'Left Jelly Highlight', nameZh: '左眼果冻主高光', group: 'face', zIndex: 24, pivot: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera', ...saved.eye_L_highlight_main },
  { id: 'eye_R_starry', name: 'Right LangCore Star', nameZh: '右眼语核星芒（星星眼）', group: 'face', zIndex: 25, pivot: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera', ...saved.eye_R_starry },
  { id: 'eye_L_starry', name: 'Left LangCore Star', nameZh: '左眼语核星芒（星星眼）', group: 'face', zIndex: 26, pivot: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera', ...saved.eye_L_starry },
  { id: 'eye_R_lashes_lower', name: 'Right Lower Lash', nameZh: '右眼下睫毛', group: 'face', zIndex: 27, pivot: eyeR.center, meshCols: 6, meshRows: 2, ...saved.eye_R_lashes_lower },
  { id: 'eye_L_lashes_lower', name: 'Left Lower Lash', nameZh: '左眼下睫毛', group: 'face', zIndex: 28, pivot: eyeL.center, meshCols: 6, meshRows: 2, ...saved.eye_L_lashes_lower },
  { id: 'eye_R_lashes_upper', name: 'Right Upper Lash', nameZh: '右眼上睫毛（路径变形）', group: 'face', zIndex: 29, pivot: eyeR.center, meshCols: 8, meshRows: 4, ...saved.eye_R_lashes_upper },
  { id: 'eye_L_lashes_upper', name: 'Left Upper Lash', nameZh: '左眼上睫毛（路径变形）', group: 'face', zIndex: 30, pivot: eyeL.center, meshCols: 8, meshRows: 4, ...saved.eye_L_lashes_upper },
  { id: 'eye_R_crease', name: 'Right Double Eyelid', nameZh: '右眼双眼皮褶皱', group: 'face', zIndex: 31, pivot: eyeR.center, meshCols: 6, meshRows: 2, ...saved.eye_R_crease },
  { id: 'eye_L_crease', name: 'Left Double Eyelid', nameZh: '左眼双眼皮褶皱', group: 'face', zIndex: 32, pivot: eyeL.center, meshCols: 6, meshRows: 2, ...saved.eye_L_crease },
  { id: 'eye_R_closed', name: 'Right Closed Smile', nameZh: '右眼微笑闭眼', group: 'face', zIndex: 33, pivot: eyeR.center, meshCols: 8, meshRows: 4, ...saved.eye_R_closed },
  { id: 'eye_L_closed', name: 'Left Closed Smile', nameZh: '左眼微笑闭眼', group: 'face', zIndex: 34, pivot: eyeL.center, meshCols: 8, meshRows: 4, ...saved.eye_L_closed },

  // Commercial 6-Layer AIUEO + VBridger Mouth (including hand-drawn NB3 Pout O/U!)
  { id: 'mouth_cavity', name: 'Mouth Cavity (Mask)', nameZh: '口腔内壁（蒙版）', group: 'face', zIndex: 35, pivot: mouthCenter, meshCols: 8, meshRows: 6, ...saved.mouth_cavity },
  { id: 'mouth_tongue', name: 'Mouth Tongue', nameZh: '舌头（蒙版裁剪）', group: 'face', zIndex: 36, pivot: mouthCenter, meshCols: 6, meshRows: 4, clipBy: 'mouth_cavity', ...saved.mouth_tongue },
  { id: 'mouth_teeth', name: 'Upper Teeth', nameZh: '上排牙齿（蒙版裁剪）', group: 'face', zIndex: 37, pivot: mouthCenter, meshCols: 6, meshRows: 2, clipBy: 'mouth_cavity', ...saved.mouth_teeth },
  { id: 'mouth_lip_open', name: 'Open Lip Outline', nameZh: '张口唇线（A/I/E）', group: 'face', zIndex: 38, pivot: mouthCenter, meshCols: 8, meshRows: 6, ...saved.mouth_lip_open },
  { id: 'mouth_pout', name: 'Rounded Pout O/U', nameZh: '嘟嘴圆唇（O/U 专用）', group: 'face', zIndex: 39, pivot: mouthCenter, meshCols: 6, meshRows: 6, ...saved.mouth_pout },
  { id: 'mouth_closed', name: 'Closed Lip Line', nameZh: '闭口微笑唇线', group: 'face', zIndex: 40, pivot: mouthCenter, meshCols: 8, meshRows: 4, ...saved.mouth_closed },

  // Eyebrows & Ultra-Fine Multi-Layer Front Hair
  { id: 'brow_R', name: 'Right Eyebrow (Path)', nameZh: '右眉毛（三点曲线）', group: 'face', zIndex: 41, pivot: [388 / W, 229 / H], meshCols: 8, meshRows: 2, ...saved.brow_R },
  { id: 'brow_L', name: 'Left Eyebrow (Path)', nameZh: '左眉毛（三点曲线）', group: 'face', zIndex: 42, pivot: [474 / W, 229 / H], meshCols: 8, meshRows: 2, ...saved.brow_L },
  { id: 'hair_side_R', name: 'Right Side Hair (3-Step)', nameZh: '右侧发（独立三段摆）', group: 'hair', zIndex: 43, pivot: [336 / W, 145 / H], meshCols: 10, meshRows: 14, ...saved.hair_side_R },
  { id: 'hair_side_L', name: 'Left Side Hair (3-Step)', nameZh: '左侧发（独立三段摆）', group: 'hair', zIndex: 44, pivot: [528 / W, 145 / H], meshCols: 10, meshRows: 14, ...saved.hair_side_L },
  { id: 'hair_bangs', name: 'Center Bangs & Crown', nameZh: '中刘海与头顶发冠', group: 'hair', zIndex: 45, pivot: [0.5, 130 / H], meshCols: 14, meshRows: 12, ...saved.hair_bangs },
  { id: 'ahoge', name: 'Bouncy Ahoge', nameZh: '独立呆毛（高弹物理）', group: 'hair', zIndex: 46, pivot: [401 / W, 74 / H], meshCols: 6, meshRows: 6, ...saved.ahoge },
].map(({ rawBox, ...rest }) => ({
  ...rest,
  visible: true,
  opacity: 1,
}));

const manifest = {
  modelName: '语核酱 LangCore · NB3 Live2D v3',
  version: '3.0.0-commercial-nb3-full',
  canvasWidth: W,
  canvasHeight: H,
  headPivot,
  neckPivot,
  eyeLCenter: eyeL.center,
  eyeRCenter: eyeR.center,
  mouthCenter,
  // Chest anchors for the local bust mesh-deform field (normalized like the pivots above).
  bust: { left: [478 / W, 517 / H], right: [386 / W, 517 / H], radius: [46 / W, 46 / H], amount: 0.45 },
  parts,
};

fs.writeFileSync(path.join(OUT_MODEL_DIR, 'rig.json'), JSON.stringify(manifest, null, 2));
console.log(`Saved ${parts.length} TRUE Nano Banana 3 commercial Live2D parts and rig.json!`);

// Verification composite: Left = Neutral 47-part assembly; Right = Starry Eyes + Pout O Mouth + Arms/Skirt/Straps shifted!
const comp = createEmpty(W * 2, H);
for (let i = 0; i < comp.data.length; i += 4) {
  comp.data[i] = 16; comp.data[i + 1] = 22; comp.data[i + 2] = 38; comp.data[i + 3] = 255;
}

const neutralIds = [
  'back_hair', 'ribbon_R', 'arm_R', 'arm_L', 'body_inner', 'neck_shadow',
  'skirt_pleated', 'jacket_torso', 'strap_R', 'strap_L', 'hip_pouch_ribbon_L',
  'cat_ear_R', 'cat_ear_L', 'ear_R', 'ear_L', 'face_base', 'nose',
  'eye_R_sclera', 'eye_L_sclera', 'eye_R_iris', 'eye_L_iris',
  'eye_R_highlight_sub', 'eye_L_highlight_sub', 'eye_R_highlight_main', 'eye_L_highlight_main',
  'eye_R_lashes_lower', 'eye_L_lashes_lower', 'eye_R_lashes_upper', 'eye_L_lashes_upper',
  'eye_R_crease', 'eye_L_crease', 'mouth_closed', 'brow_R', 'brow_L',
  'hair_side_R', 'hair_side_L', 'hair_bangs', 'ahoge',
];

for (const id of neutralIds) {
  const p = parts.find((x) => x.id === id);
  const img = PNG.sync.read(fs.readFileSync(path.join(OUT_PARTS_DIR, `${id}.png`)));
  alphaComposite(comp, img, p.bounds.x, p.bounds.y, 1);
}

const starIds = [
  'back_hair', 'ribbon_R', 'arm_R', 'arm_L', 'body_inner', 'neck_shadow',
  'skirt_pleated', 'jacket_torso', 'strap_R', 'strap_L', 'hip_pouch_ribbon_L',
  'cat_ear_R', 'cat_ear_L', 'ear_R', 'ear_L', 'face_base', 'nose',
  'eye_R_sclera', 'eye_L_sclera', 'eye_R_iris', 'eye_L_iris',
  'eye_R_starry', 'eye_L_starry',
  'eye_R_lashes_lower', 'eye_L_lashes_lower', 'eye_R_lashes_upper', 'eye_L_lashes_upper',
  'eye_R_crease', 'eye_L_crease', 'mouth_pout', 'brow_R', 'brow_L',
  'hair_side_R', 'hair_side_L', 'hair_bangs', 'ahoge',
];

for (const id of starIds) {
  const p = parts.find((x) => x.id === id);
  const img = PNG.sync.read(fs.readFileSync(path.join(OUT_PARTS_DIR, `${id}.png`)));
  let sx = 0;
  if (id === 'strap_R') sx = -6;
  if (id === 'strap_L') sx = 6;
  if (id === 'hip_pouch_ribbon_L') sx = 8;
  if (id === 'hair_side_R') sx = -8;
  if (id === 'hair_side_L') sx = 8;
  alphaComposite(comp, img, W + p.bounds.x + sx, p.bounds.y, 1);
}

fs.writeFileSync(path.join(SCRATCH_DIR, 'verify_commercial_v3.png'), PNG.sync.write(comp));
console.log('Wrote 47-part verification composite to scratch/verify_commercial_v3.png');
