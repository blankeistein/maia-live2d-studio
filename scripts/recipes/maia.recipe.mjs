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
const SRC_DIR = process.env.MAIA_SRC_DIR || path.join(REPO_ROOT, 'assets-src', 'maia-fullbody');
const VARIANTS_DIR = process.env.MAIA_VARIANTS_DIR || path.join(REPO_ROOT, 'assets-src', 'maia-v1-variants');
const TARGET_DIR = path.join(REPO_ROOT, 'public', 'characters', 'maia');
const SANITY_OUT = path.join(SRC_DIR, 'sanity_composite.png');

const REQUIRED_SHEETS = [
  'master_front.png',
  'fb_back_hair.png',
  'fb_body_inner.png',
  'fb_cardigan_torso.png',
  'fb_arms.png',
  'fb_skirt.png',
  'fb_face_clean.png',
  'fb_front_hair.png',
  'fb_side_hair.png',
  'fb_glasses_ears.png',
  'fb_crop_eyes_brows.png',
  'fb_crop_closed_eyes.png',
  'fb_crop_mouth_closed_nose.png',
  'fb_crop_blush.png',
  'fb_crop_open_mouth.png',
  'fb_crop_tongue_out.png',
  'crops.json',
];

assertSourcesExist(SRC_DIR, REQUIRED_SHEETS);

const cropsMeta = JSON.parse(fs.readFileSync(path.join(SRC_DIR, 'crops.json'), 'utf8'));
const [FX0, FY0, FX1, FY1] = cropsMeta.face_crop_box;
const FW = FX1 - FX0;
const FH = FY1 - FY0;

function loadNative(name, expectedW = W, expectedH = H) {
  const raw = loadRequiredPng(SRC_DIR, name, expectedW, expectedH);
  return extractLayerAlpha(raw, { mode: 'native', label: name });
}

function copyFiltered(src, fn) {
  const sw = src.width;
  const sh = src.height;
  const out = createEmpty(sw, sh);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4;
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

/**
 * Downscale a 1024x1024 face-crop RGBA layer onto the full 864x1152 master canvas using
 * premultiplied area-box supersampling (zero dark halos, crisp sub-pixel alignment).
 */
function placeCropOnCanvas(cropPng, shiftX = 0, shiftY = 0) {
  const out = createEmpty(W, H);
  const cw = cropPng.width;
  const ch = cropPng.height;
  const scaleX = cw / FW;
  const scaleY = ch / FH;
  const xStart = Math.max(0, Math.floor(FX0 + shiftX) - 2);
  const xEnd = Math.min(W - 1, Math.ceil(FX1 + shiftX) + 2);
  const yStart = Math.max(0, Math.floor(FY0 + shiftY) - 2);
  const yEnd = Math.min(H - 1, Math.ceil(FY1 + shiftY) + 2);

  for (let y = yStart; y <= yEnd; y++) {
    const sy0 = (y - (FY0 + shiftY)) * scaleY;
    const sy1 = sy0 + scaleY;
    const iy0 = Math.max(0, Math.floor(sy0));
    const iy1 = Math.min(ch - 1, Math.ceil(sy1) - 1);
    if (iy1 < iy0) continue;

    for (let x = xStart; x <= xEnd; x++) {
      const sx0 = (x - (FX0 + shiftX)) * scaleX;
      const sx1 = sx0 + scaleX;
      const ix0 = Math.max(0, Math.floor(sx0));
      const ix1 = Math.min(cw - 1, Math.ceil(sx1) - 1);
      if (ix1 < ix0) continue;

      let pr = 0, pg = 0, pb = 0, pa = 0, wSum = 0;
      for (let sy = iy0; sy <= iy1; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (wy <= 0) continue;
        for (let sx = ix0; sx <= ix1; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          if (wx <= 0) continue;
          const wt = wx * wy;
          const si = (sy * cw + sx) * 4;
          const a = cropPng.data[si + 3] / 255;
          pr += cropPng.data[si] * a * wt;
          pg += cropPng.data[si + 1] * a * wt;
          pb += cropPng.data[si + 2] * a * wt;
          pa += a * wt;
          wSum += wt;
        }
      }
      if (wSum <= 0 || pa <= 1e-4) continue;
      const alpha = clamp(pa / wSum, 0, 1);
      const di = (y * W + x) * 4;
      out.data[di] = clamp(Math.round(pr / pa), 0, 255);
      out.data[di + 1] = clamp(Math.round(pg / pa), 0, 255);
      out.data[di + 2] = clamp(Math.round(pb / pa), 0, 255);
      out.data[di + 3] = Math.round(alpha * 255);
    }
  }
  return out;
}

function blendPixel(dst, x, y, r, g, b, a) {
  if (x < 0 || x >= dst.width || y < 0 || y >= dst.height || a <= 0) return;
  const i = (y * dst.width + x) * 4;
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
  const x1 = Math.min(png.width - 1, Math.ceil(cx + rx + feather + 1));
  const y0 = Math.max(0, Math.floor(cy - ry - feather - 1));
  const y1 = Math.min(png.height - 1, Math.ceil(cy + ry + feather + 1));
  const minR = Math.max(1, Math.min(rx, ry));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      const d = Math.sqrt(dx * dx + dy * dy);
      const k = 1 - smoothstep(1 - feather / minR, 1 + feather / minR, d);
      if (k > 0.002) {
        blendPixel(png, x, y, r, g, b, Math.round(maxA * k));
      }
    }
  }
}

function drawStarSparkle(png, cx, cy, radius, r, g, b, maxA = 245) {
  const x0 = Math.max(0, Math.floor(cx - radius - 2));
  const x1 = Math.min(png.width - 1, Math.ceil(cx + radius + 2));
  const y0 = Math.max(0, Math.floor(cy - radius - 2));
  const y1 = Math.min(png.height - 1, Math.ceil(cy + radius + 2));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = Math.abs(x - cx) / radius;
      const dy = Math.abs(y - cy) / radius;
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
 * Split one high-res 1024x1024 eye from fb_crop_eyes_brows into 9 crisp Live2D layers,
 * preserving the ACTUAL painted sclera silhouette (underfilled cleanly behind the iris!)
 * so the character's true eye shape and lashes stay 100% faithful to the original artwork.
 */
function extractHighResEye(cropEyes, side) {
  const CW = cropEyes.width;
  const CH = cropEyes.height;
  const isR = side === 'R'; // viewer's left
  // Split center in fb_crop_eyes_brows (bbox x=195..763 -> mid = 479)
  const splitX = 480;
  const xMin = isR ? 160 : splitX;
  const xMax = isR ? splitX - 1 : 800;
  const yMin = 245; // below eyebrows (brows sit y=183..235)
  const yMax = 435;

  // Measure sapphire blue iris bounding box in 1024x1024 crop space
  let irisMinX = CW, irisMaxX = -1, irisMinY = CH, irisMaxY = -1;
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const i = (y * CW + x) * 4;
      const r = cropEyes.data[i], g = cropEyes.data[i + 1], b = cropEyes.data[i + 2], a = cropEyes.data[i + 3];
      if (a > 120 && b > r + 24 && b > 85) {
        if (x < irisMinX) irisMinX = x;
        if (x > irisMaxX) irisMaxX = x;
        if (y < irisMinY) irisMinY = y;
        if (y > irisMaxY) irisMaxY = y;
      }
    }
  }
  const irisCx = (irisMinX + irisMaxX) * 0.5;
  const irisCy = (irisMinY + irisMaxY) * 0.5;
  const irisRx = Math.max(36, (irisMaxX - irisMinX) * 0.5 + 4);
  const irisRy = Math.max(38, (irisMaxY - irisMinY) * 0.5 + 4);

  // Measure eye white + iris silhouette box for authentic sclera fill
  let sclMinX = CW, sclMaxX = -1, sclMinY = CH, sclMaxY = -1;
  for (let y = yMin + 25; y <= yMax - 10; y++) {
    for (let x = xMin + 10; x <= xMax - 10; x++) {
      const i = (y * CW + x) * 4;
      const r = cropEyes.data[i], g = cropEyes.data[i + 1], b = cropEyes.data[i + 2], a = cropEyes.data[i + 3];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (a > 110 && ((lum > 180 && sat < 45) || (b > r + 20 && b > 80))) {
        if (x < sclMinX) sclMinX = x;
        if (x > sclMaxX) sclMaxX = x;
        if (y < sclMinY) sclMinY = y;
        if (y > sclMaxY) sclMaxY = y;
      }
    }
  }

  const scleraC = createEmpty(CW, CH);
  const irisC = createEmpty(CW, CH);
  const pupilC = createEmpty(CW, CH);
  const hiMainC = createEmpty(CW, CH);
  const hiSubC = createEmpty(CW, CH);
  const starryC = createEmpty(CW, CH);
  const lashesUpperC = createEmpty(CW, CH);
  const lashesLowerC = createEmpty(CW, CH);
  const creaseC = createEmpty(CW, CH);

  // 1. Build authentic sclera strictly inside the painted eyeball opening (actual white pixels +
  //    smooth sclera fill behind the iris, never protruding outside the original painted lashes!)
  const eyeCx = (sclMinX + sclMaxX) * 0.5;
  const eyeCy = (sclMinY + sclMaxY) * 0.5;
  const eyeRx = Math.max(58, (sclMaxX - sclMinX) * 0.5);
  const eyeRy = Math.max(40, (sclMaxY - sclMinY) * 0.5);
  const upperLidTop = sclMinY - 4;
  const lowerLidBot = sclMaxY;

  for (let y = Math.max(yMin, upperLidTop); y <= Math.min(yMax, lowerLidBot + 2); y++) {
    for (let x = Math.max(xMin, sclMinX - 4); x <= Math.min(xMax, sclMaxX + 4); x++) {
      const i = (y * CW + x) * 4;
      const r = cropEyes.data[i], g = cropEyes.data[i + 1], b = cropEyes.data[i + 2], a = cropEyes.data[i + 3];
      const dx = (x - eyeCx) / (eyeRx * 0.98);
      const dy = (y - eyeCy) / (eyeRy * 0.98);
      const inEyeOval = dx * dx + dy * dy <= 1.0;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const isPaintedWhite = a > 60 && lum > 170 && sat < 50;
      const isIrisPixel = a > 60 && (b > r + 14 || (inEyeOval && y >= sclMinY && y <= sclMaxY));
      if (isPaintedWhite) {
        scleraC.data[i] = r;
        scleraC.data[i + 1] = g;
        scleraC.data[i + 2] = b;
        scleraC.data[i + 3] = a;
      } else if (isIrisPixel && inEyeOval) {
        // Fill crisp white + soft cool top shadow behind iris so iris gaze travel never exposes skin
        const t = 1 - smoothstep(sclMinY, eyeCy - 4, y);
        scleraC.data[i] = Math.round(252 * (1 - t * 0.15) + 195 * t * 0.15);
        scleraC.data[i + 1] = Math.round(250 * (1 - t * 0.12) + 204 * t * 0.12);
        scleraC.data[i + 2] = Math.round(254 * (1 - t * 0.05) + 232 * t * 0.05);
        scleraC.data[i + 3] = 255;
      }
    }
  }

  // 2. Classify iris, independent pupil, highlights, upper lashes, lower lashes & crease
  const pupilRx = irisRx * 0.30;
  const pupilRy = irisRy * 0.36;
  const pupilCy = irisCy - 4;

  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const i = (y * CW + x) * 4;
      const r = cropEyes.data[i], g = cropEyes.data[i + 1], b = cropEyes.data[i + 2], a = cropEyes.data[i + 3];
      if (a < 8) continue;

      const dx = (x - irisCx) / irisRx;
      const dy = (y - irisCy) / irisRy;
      const inIris = dx * dx + dy * dy <= 1.02;
      const pdx = (x - irisCx) / pupilRx;
      const pdy = (y - pupilCy) / pupilRy;
      const inPupilCore = pdx * pdx + pdy * pdy <= 1.05;

      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const isBlue = b > r + 14;
      const isBrightWhite = lum > 224 && sat < 38;

      // Double-eyelid crease sits well above the thick upper lash arc
      const creaseLimitY = sclMinY - 22 + Math.pow((x - eyeCx) / (eyeRx * 1.1), 2) * 28;
      if (y <= creaseLimitY && !isBlue) {
        creaseC.data[i] = r;
        creaseC.data[i + 1] = g;
        creaseC.data[i + 2] = b;
        creaseC.data[i + 3] = a;
        continue;
      }

      // Upper lashes curve above iris/sclera
      const upperLashCurveY = sclMinY + 6 + Math.pow((x - eyeCx) / (eyeRx * 1.05), 2) * 38;
      if (y <= upperLashCurveY && !isBlue && !isBrightWhite && lum < 180) {
        lashesUpperC.data[i] = r;
        lashesUpperC.data[i + 1] = g;
        lashesUpperC.data[i + 2] = b;
        lashesUpperC.data[i + 3] = a;
        continue;
      }

      // Inside iris circle
      if (inIris && y >= sclMinY - 2) {
        if (isBrightWhite) {
          if (y < irisCy + 8) {
            hiMainC.data[i] = 255;
            hiMainC.data[i + 1] = 255;
            hiMainC.data[i + 2] = 255;
            hiMainC.data[i + 3] = a;
          } else {
            hiSubC.data[i] = 255;
            hiSubC.data[i + 1] = 253;
            hiSubC.data[i + 2] = 255;
            hiSubC.data[i + 3] = a;
          }
          // Smooth sapphire underfill behind highlights
          const vertT = clamp((y - irisMinY) / Math.max(1, irisMaxY - irisMinY), 0, 1);
          irisC.data[i] = Math.round(28 + vertT * 88);
          irisC.data[i + 1] = Math.round(78 + vertT * 116);
          irisC.data[i + 2] = Math.round(178 + vertT * 66);
          irisC.data[i + 3] = a;
          continue;
        }
        if (inPupilCore && lum < 96) {
          pupilC.data[i] = r;
          pupilC.data[i + 1] = g;
          pupilC.data[i + 2] = b;
          pupilC.data[i + 3] = a;
          irisC.data[i] = 24;
          irisC.data[i + 1] = 66;
          irisC.data[i + 2] = 158;
          irisC.data[i + 3] = a;
          continue;
        }
        if (isBlue || (lum < 155 && y <= irisMaxY + 2)) {
          irisC.data[i] = r;
          irisC.data[i + 1] = g;
          irisC.data[i + 2] = b;
          irisC.data[i + 3] = a;
          continue;
        }
      }

      // Lower eyelashes & delicate warm lower lid line
      if (y >= sclMaxY - 14 && !isBlue && !isBrightWhite && lum < 210) {
        lashesLowerC.data[i] = r;
        lashesLowerC.data[i + 1] = g;
        lashesLowerC.data[i + 2] = b;
        lashesLowerC.data[i + 3] = a;
        continue;
      }

      // Outer/inner upper lash corners
      if (y < sclMaxY - 14 && !isBlue && !isBrightWhite && lum < 160) {
        lashesUpperC.data[i] = r;
        lashesUpperC.data[i + 1] = g;
        lashesUpperC.data[i + 2] = b;
        lashesUpperC.data[i + 3] = a;
      }
    }
  }

  // Starry sparkle overlay
  drawStarSparkle(starryC, irisCx, irisCy + 4, 30, 255, 248, 205, 240);
  drawStarSparkle(starryC, irisCx - 18, irisCy - 18, 14, 255, 255, 255, 235);
  drawStarSparkle(starryC, irisCx + 20, irisCy + 16, 12, 195, 235, 255, 225);

  const centerMaster = [
    FX0 + (irisCx / CW) * FW,
    FY0 + (irisCy / CH) * FH,
  ];

  return {
    sclera: placeCropOnCanvas(scleraC),
    iris: placeCropOnCanvas(irisC),
    pupil: placeCropOnCanvas(pupilC),
    hiMain: placeCropOnCanvas(hiMainC),
    hiSub: placeCropOnCanvas(hiSubC),
    starry: placeCropOnCanvas(starryC),
    lashesUpper: placeCropOnCanvas(lashesUpperC),
    lashesLower: placeCropOnCanvas(lashesLowerC),
    crease: placeCropOnCanvas(creaseC),
    center: centerMaster,
  };
}

/**
 * Extract 7-layer VBridger + ARKit Mouth Kit + original closed smile & nose directly from
 * the 1024x1024 high-res isolated crops.
 */
function extractHighResMouthAndNose(cropClosedNose, cropOpen, cropTongueOut) {
  const CW = cropClosedNose.width;
  const CH = cropClosedNose.height;

  // Split nose (y < 513) and authentic closed smile (y >= 513) cleanly.
  // Boost thin smile-line contrast before 5.8x downscale so the delicate dark smile arc stays
  // razor-sharp on the 864x1152 full-body canvas, matching master_front.png 1:1.
  const noseC = copyFiltered(cropClosedNose, (x, y) => y < 513);
  const closedC = copyFiltered(cropClosedNose, (x, y, r, g, b, a) => {
    if (y < 513) return false;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    // Strip near-white background halo pixels that wash out the thin smile line during downscale
    if (lum > 246 && a < 220) return false;
    // Slightly deepen the dark smile stroke so 1px-thin lineart stays crisp after downscaling
    if (lum < 155) {
      return [clamp(r - 22, 35, 255), clamp(g - 20, 22, 255), clamp(b - 18, 22, 255), Math.min(255, Math.round(a * 1.15))];
    }
    return [r, g, b, a];
  });
  const nose = placeCropOnCanvas(noseC);
  const closed = placeCropOnCanvas(closedC);

  // Reinforce the exact smile stroke from master_front vs face_clean so neutral matches 1:1
  for (let y = 232; y <= 246; y++) {
    for (let x = 414; x <= 440; x++) {
      const i = (y * W + x) * 4;
      const mr = master.data[i], mg = master.data[i + 1], mb = master.data[i + 2], ma = master.data[i + 3];
      const fr = faceClean.data[i], fg = faceClean.data[i + 1], fb = faceClean.data[i + 2];
      if (ma < 200) continue;
      const diff = (fr - mr) + (fg - mg) + (fb - mb);
      if (diff > 36) {
        const k = smoothstep(36, 120, diff);
        blendPixel(closed, x, y, clamp(mr - 12, 55, 195), clamp(mg - 12, 35, 155), clamp(mb - 10, 35, 145), Math.round(235 * k));
      }
    }
  }

  const cb = alphaBounds(closed, 20);
  const mcx = cb ? (cb.minX + cb.maxX) * 0.5 : 426.5;
  const mcy = cb ? (cb.minY + cb.maxY) * 0.5 : 239.5;
  const cmTop = cb ? cb.minY : 236.0;

  // Split high-res cropOpen into cavity, teeth, tongue, lip_open
  const ob = alphaBounds(cropOpen, 20);
  const oCx = ob ? (ob.minX + ob.maxX) * 0.5 : 480;
  const oTop = ob ? ob.minY : 522;
  const oBot = ob ? ob.maxY : 608;
  const oH = Math.max(1, oBot - oTop);

  const cavityC = createEmpty(CW, CH);
  const teethC = createEmpty(CW, CH);
  const tongueC = createEmpty(CW, CH);
  const lipOpenC = createEmpty(CW, CH);

  for (let y = Math.max(0, oTop - 4); y <= Math.min(CH - 1, oBot + 4); y++) {
    for (let x = Math.max(0, (ob?.minX ?? 400) - 4); x <= Math.min(CW - 1, (ob?.maxX ?? 560) + 4); x++) {
      const i = (y * CW + x) * 4;
      const r = cropOpen.data[i], g = cropOpen.data[i + 1], b = cropOpen.data[i + 2], a = cropOpen.data[i + 3];
      if (a < 10) continue;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const relY = (y - oTop) / oH;

      // Solid dark berry interior across entire silhouette (zero holes!)
      cavityC.data[i] = 116;
      cavityC.data[i + 1] = 48;
      cavityC.data[i + 2] = 62;
      cavityC.data[i + 3] = a;

      if (lum > 185 && sat < 45 && relY < 0.36) {
        teethC.data[i] = 255;
        teethC.data[i + 1] = 252;
        teethC.data[i + 2] = 253;
        teethC.data[i + 3] = a;
      } else if (r > g + 35 && lum > 118 && relY > 0.42) {
        tongueC.data[i] = r;
        tongueC.data[i + 1] = g;
        tongueC.data[i + 2] = b;
        tongueC.data[i + 3] = a;
      } else if (lum < 88) {
        lipOpenC.data[i] = r;
        lipOpenC.data[i + 1] = g;
        lipOpenC.data[i + 2] = b;
        lipOpenC.data[i + 3] = a;
      }
    }
  }

  // Align open mouth top lip right onto Maia's closed smile line
  const openTopMaster = FY0 + (oTop / CH) * FH;
  const openCxMaster = FX0 + (oCx / CW) * FW;
  const openShiftX = mcx - openCxMaster;
  const openShiftY = (cmTop - 0.5) - openTopMaster;

  const cavity = placeCropOnCanvas(cavityC, openShiftX, openShiftY);
  const teeth = placeCropOnCanvas(teethC, openShiftX, openShiftY);
  const tongue = placeCropOnCanvas(tongueC, openShiftX, openShiftY);
  const lipOpen = placeCropOnCanvas(lipOpenC, openShiftX, openShiftY);

  // Clean stray dark horizontal lip tips extending outside the pink tongue body in fb_crop_tongue_out
  const cleanTongueOutC = copyFiltered(cropTongueOut, (x, y, r, g, b, a) => {
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    // Strip the dark top lip line corners extending left/right of the tongue (y < 559 and dark)
    if (y < 559 && lum < 120 && (x < 448 || x > 512)) return false;
    return [r, g, b, a];
  });
  const tb = alphaBounds(cleanTongueOutC, 20);
  const tCxMaster = FX0 + (((tb ? (tb.minX + tb.maxX) * 0.5 : 480) / CW) * FW);
  const tTopMaster = FY0 + (((tb ? tb.minY : 550) / CH) * FH);
  const tongueOut = placeCropOnCanvas(cleanTongueOutC, mcx - tCxMaster, (mcy - 0.5) - tTopMaster);

  // Dedicated O/U pout mouth scaled cleanly for Maia's full-body face size
  const pout = createEmpty(W, H);
  drawFilledEllipse(pout, mcx, mcy + 1.0, 5.2, 4.4, 92, 42, 52, 255, 0.8);
  drawFilledEllipse(pout, mcx, mcy + 1.2, 4.0, 3.3, 134, 56, 70, 255, 0.6);
  drawFilledEllipse(pout, mcx, mcy + 2.4, 3.0, 1.8, 232, 132, 140, 235, 0.7);

  return { nose, cavity, teeth, tongue, lipOpen, pout, closed, tongueOut, center: [mcx, mcy] };
}

function buildNeckShadow() {
  const sh = createEmpty(W, H);
  drawFilledEllipse(sh, 426.5, 265, 22, 10, 112, 70, 90, 82, 5.0);
  return sh;
}

function buildBeautyMark() {
  const mole = createEmpty(W, H);
  // Subtle optional beauty mark on viewer-left lower cheek (proportional to full-body face)
  drawFilledEllipse(mole, 412.5, 245.5, 1.35, 1.35, 72, 50, 52, 230, 0.5);
  return mole;
}

function extractGlassesAndEars(glSheet) {
  const earR = createEmpty(W, H);
  const earL = createEmpty(W, H);
  const earringR = createEmpty(W, H);
  const earringL = createEmpty(W, H);
  const glasses = createEmpty(W, H);

  // Exact lens centers on 864x1152 so lower-outer earlobe lineart never leaks onto glasses
  const lensRCx = 400.5, lensLCx = 453.0, lensCy = 206.0, lensMaxR2 = 22.8 * 22.8;

  for (let y = 178; y <= 258; y++) {
    for (let x = 358; x <= 496; x++) {
      const i = (y * W + x) * 4;
      const r = glSheet.data[i], g = glSheet.data[i + 1], b = glSheet.data[i + 2], a = glSheet.data[i + 3];
      if (a < 8) continue;

      const isWarmSkin = r > b + 12 && r > 120;
      const dR2 = (x - lensRCx) * (x - lensRCx) + (y - lensCy) * (y - lensCy);
      const dL2 = (x - lensLCx) * (x - lensLCx) + (y - lensCy) * (y - lensCy);
      const onLensOrHinge = dR2 <= lensMaxR2 || dL2 <= lensMaxR2 || (y >= 198 && y <= 207 && x >= 375 && x <= 478);

      // Earrings hang strictly below the earlobes (y >= 227) and outside the glasses lenses
      const isLeftEarring = x <= 386 && y >= 227 && !isWarmSkin;
      const isRightEarring = x >= 468 && y >= 227 && !isWarmSkin;

      if (isLeftEarring) {
        earringR.data[i] = r; earringR.data[i + 1] = g; earringR.data[i + 2] = b; earringR.data[i + 3] = a;
      } else if (isRightEarring) {
        earringL.data[i] = r; earringL.data[i + 1] = g; earringL.data[i + 2] = b; earringL.data[i + 3] = a;
      } else if (onLensOrHinge && x >= 375 && x <= 478 && y <= 232 && !isWarmSkin) {
        glasses.data[i] = r; glasses.data[i + 1] = g; glasses.data[i + 2] = b; glasses.data[i + 3] = a;
      } else if (x <= 388 && y < 230) {
        earR.data[i] = r; earR.data[i + 1] = g; earR.data[i + 2] = b; earR.data[i + 3] = a;
      } else if (x >= 466 && y < 230) {
        earL.data[i] = r; earL.data[i + 1] = g; earL.data[i + 2] = b; earL.data[i + 3] = a;
      }
    }
  }
  return { earR, earL, earringR, earringL, glasses };
}

function createAvatar(master) {
  const size = 256;
  const out = createEmpty(size, size);
  const srcX0 = 304, srcY0 = 90, srcSpan = 246;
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

// ── Load all verified native-RGBA Full-Body NB3 sheets ──
const master = loadNative('master_front.png');
const backHair = loadNative('fb_back_hair.png');
const bodyInner = loadNative('fb_body_inner.png');
const cardiganTorso = loadNative('fb_cardigan_torso.png');
const armsSheet = loadNative('fb_arms.png');
const skirtSheet = loadNative('fb_skirt.png');
const faceClean = loadNative('fb_face_clean.png');
const frontHairRaw = loadNative('fb_front_hair.png');
const sideHairRaw = loadNative('fb_side_hair.png');
const glassesEars = loadNative('fb_glasses_ears.png');

function loadVariant(file) {
  return loadRequiredPng(VARIANTS_DIR, file, W, H);
}

function loadOptionalVariant(file) {
  const full = path.join(VARIANTS_DIR, file);
  return fs.existsSync(full) ? loadRequiredPng(VARIANTS_DIR, file, W, H) : null;
}

// Load mapped full-body wardrobe & accessory variant layers (Bondol hairstyle, Casual, Sporty & Streetwear outfits, 4 head props)
const backHairBondol = loadVariant('mapped_back_hair_bondol.png');
const hairBangsBondol = loadVariant('mapped_hair_bangs_bondol.png');

const bodyCasualInner = loadVariant('fb_body_casual_inner.png');
const armRCasual = loadVariant('mapped_arm_R_casual.png');
const armLCasual = loadVariant('mapped_arm_L_casual.png');
const skirtFlannelCasual = loadVariant('mapped_skirt_flannel_casual.png');

const bodySportyInner = loadOptionalVariant('fb_body_sporty_inner.png');
const armRSporty = loadOptionalVariant('mapped_arm_R_sporty.png');
const armLSporty = loadOptionalVariant('mapped_arm_L_sporty.png');

const bodySantaInner = loadOptionalVariant('fb_body_santa_inner.png');
const armRSanta = loadOptionalVariant('mapped_arm_R_santa.png');
const armLSanta = loadOptionalVariant('mapped_arm_L_santa.png');
const skirtSanta = loadOptionalVariant('mapped_skirt_santa.png');
const bodyBeachInner = loadOptionalVariant('fb_body_beach_inner.png');
const armRBeach = loadOptionalVariant('mapped_arm_R_beach.png');
const armLBeach = loadOptionalVariant('mapped_arm_L_beach.png');
const skirtBeach = loadOptionalVariant('mapped_skirt_beach.png');
const bodyKimonoInner = loadOptionalVariant('fb_body_kimono_inner.png');
const armRKimono = loadOptionalVariant('mapped_arm_R_kimono.png');
const armLKimono = loadOptionalVariant('mapped_arm_L_kimono.png');
const bodyMaidInner = loadOptionalVariant('fb_body_maid_inner.png');
const armRMaid = loadOptionalVariant('mapped_arm_R_maid.png');
const armLMaid = loadOptionalVariant('mapped_arm_L_maid.png');
const skirtMaid = loadOptionalVariant('mapped_skirt_maid.png');
const propHeadMaidHeadband = loadOptionalVariant('mapped_prop_head_maid_headband.png');
const propHeadSantaEars = loadOptionalVariant('mapped_prop_head_santa_ears.png');
const glassesSunglasses = loadOptionalVariant('mapped_glasses_sunglasses.png');

const bodyHoodBackStreetwear = loadVariant('mapped_body_hood_back_streetwear.png');
const armRStreetwear = loadVariant('mapped_arm_R_streetwear.png');
const armLStreetwear = loadVariant('mapped_arm_L_streetwear.png');
const skirtStreetwear = loadVariant('mapped_skirt_streetwear.png');
const jacketTorsoStreetwear = loadVariant('mapped_jacket_torso_streetwear.png');

const propHeadCatEars = loadVariant('mapped_prop_head_cat_ears.png');
const propHatBeret = loadVariant('mapped_prop_hat_beret.png');

const cropEyesBrows = loadNative('fb_crop_eyes_brows.png', 1024, 1024);
const cropClosedEyes = loadNative('fb_crop_closed_eyes.png', 1024, 1024);
const cropMouthClosedNose = loadNative('fb_crop_mouth_closed_nose.png', 1024, 1024);
const cropBlush = loadNative('fb_crop_blush.png', 1024, 1024);
const cropOpenMouth = loadNative('fb_crop_open_mouth.png', 1024, 1024);
const cropTongueOut = loadNative('fb_crop_tongue_out.png', 1024, 1024);

// Split arms L/R cleanly around body center x=427
const armR = copyFiltered(armsSheet, (x) => x < 427);
const armL = copyFiltered(armsSheet, (x) => x >= 427);

// Split side hair L/R cleanly (feathered top root tucked under hair_bangs)
const hairSideR = copyFiltered(sideHairRaw, (x, y, r, g, b, a) => {
  if (x >= 427 || y < 160) return false;
  const k = smoothstep(160, 185, y);
  return [r, g, b, Math.round(a * k)];
});
const hairSideL = copyFiltered(sideHairRaw, (x, y, r, g, b, a) => {
  if (x < 427 || y < 160) return false;
  const k = smoothstep(160, 185, y);
  return [r, g, b, Math.round(a * k)];
});

// Split braid ribbon (including its dark outline at viewer-right x>=495, y=181..244)
// and cleanly remove duplicated vertical side-hair trunks from frontHairRaw (hair_side_R/L own them!)
const isRibbonRegion = (x, y, r, g, b) => {
  if (x < 495 || y < 181 || y > 244) return false;
  if (y >= 189) return true;
  if (x >= 498 && (r > 110 || b > 125 || x >= 499)) return true;
  return false;
};
const interpAnchorsX = (anchors, y) => {
  if (y <= anchors[0][0]) return anchors[0][1];
  if (y >= anchors[anchors.length - 1][0]) return anchors[anchors.length - 1][1];
  for (let i = 0; i < anchors.length - 1; i++) {
    const [y0, x0] = anchors[i];
    const [y1, x1] = anchors[i + 1];
    if (y0 <= y && y <= y1) {
      return x0 + ((x1 - x0) * (y - y0)) / (y1 - y0);
    }
  }
  return anchors[anchors.length - 1][1];
};
const rightTrunkCutAnchors = [
  [191, 487], [193, 485], [196, 484], [200, 483], [206, 482],
  [212, 479], [216, 478], [220, 475], [224, 472], [227, 467],
  [229, 465], [230, 455],
];
const leftTrunkMinAnchors = [
  [196, 363], [214, 363], [218, 364], [224, 365], [230, 360],
];
const leftTrunkMaxAnchors = [
  [196, 369], [206, 370], [213, 371], [216, 372], [219, 374],
  [222, 377], [225, 381], [227, 386], [229, 388], [230, 390], [231, 398],
];
const ribbonL = copyFiltered(frontHairRaw, (x, y, r, g, b) => isRibbonRegion(x, y, r, g, b));
const hairBangs = copyFiltered(frontHairRaw, (x, y, r, g, b, a) => {
  if (isRibbonRegion(x, y, r, g, b)) return false;
  if (y > 231) return false;
  // Remove duplicated right-side hair trunk along the transparent gap behind the pointed cheek bangs
  if (y >= 191 && x >= 455 && x <= 495) {
    if (x >= interpAnchorsX(rightTrunkCutAnchors, y)) {
      const fade = smoothstep(190, 196, y);
      const na = Math.round(a * (1 - fade));
      return na > 0 ? [r, g, b, na] : false;
    }
  }
  // Remove duplicated left-side hair trunk along the transparent gap between outer wisp & cheek bangs
  if (y >= 196 && x >= 358 && x <= 399) {
    if (x >= interpAnchorsX(leftTrunkMinAnchors, y) && x <= interpAnchorsX(leftTrunkMaxAnchors, y)) {
      const yStart = Math.min(206, 196 + Math.max(0, x - 363) * 1.4);
      const fade = smoothstep(yStart, yStart + 6, y);
      if (fade > 0) {
        const na = Math.round(a * (1 - fade));
        return na > 0 ? [r, g, b, na] : false;
      }
    }
  }
  return [r, g, b, a];
});

// Split eyebrows & happy closed eyes from 1024x1024 crops (mid x=480).
// Strip the redundant thin eyelid crease painted above the closed lash arch (eye_*_crease already owns it!)
// and shift down +2px in canvas space so the closed/wink arc sits centered inside the glasses lenses.
function isDuplicateClosedCrease(x, y, side) {
  if (side === 'R') {
    const dx = (x - 332) / 66;
    return y < 310 + dx * dx * 18 && x >= 278 && x <= 398;
  }
  const dx = (x - 610) / 66;
  return y < 310 + dx * dx * 18 && x >= 544 && x <= 664;
}
function shiftPngY(src, dy) {
  const out = createEmpty(src.width, src.height);
  for (let y = 0; y < src.height; y++) {
    const ny = y + dy;
    if (ny < 0 || ny >= src.height) continue;
    for (let x = 0; x < src.width; x++) {
      const si = (y * src.width + x) * 4;
      const di = (ny * src.width + x) * 4;
      out.data[di] = src.data[si];
      out.data[di + 1] = src.data[si + 1];
      out.data[di + 2] = src.data[si + 2];
      out.data[di + 3] = src.data[si + 3];
    }
  }
  return out;
}
const browR = placeCropOnCanvas(copyFiltered(cropEyesBrows, (x, y) => x < 480 && y < 245));
const browL = placeCropOnCanvas(copyFiltered(cropEyesBrows, (x, y) => x >= 480 && y < 245));
const eyeRClosed = shiftPngY(
  placeCropOnCanvas(
    copyFiltered(cropClosedEyes, (x, y, r, g, b, a) => {
      if (x >= 480 || isDuplicateClosedCrease(x, y, 'R')) return false;
      return [r, g, b, Math.min(255, Math.round(a * 1.12))];
    })
  ),
  2
);
const eyeLClosed = shiftPngY(
  placeCropOnCanvas(
    copyFiltered(cropClosedEyes, (x, y, r, g, b, a) => {
      if (x < 480 || isDuplicateClosedCrease(x, y, 'L')) return false;
      return [r, g, b, Math.min(255, Math.round(a * 1.12))];
    })
  ),
  2
);

const eyeR = extractHighResEye(cropEyesBrows, 'R');
const eyeL = extractHighResEye(cropEyesBrows, 'L');
const mouth = extractHighResMouthAndNose(cropMouthClosedNose, cropOpenMouth, cropTongueOut);
const blush = placeCropOnCanvas(cropBlush);
const faceMole = buildBeautyMark();
const neckShadow = buildNeckShadow();
const { earR, earL, earringR, earringL, glasses } = extractGlassesAndEars(glassesEars);

// Measure face_base chinHeight accurately for 3D faceTurn
const fbBounds = alphaBounds(faceClean, 20);
const eyeMidY = (eyeL.center[1] + eyeR.center[1]) * 0.5;
const eyeSpan = Math.abs(eyeL.center[0] - eyeR.center[0]);
const eyeToChin = (fbBounds ? fbBounds.maxY : 261) - eyeMidY;
const chinHeight = Number(clamp(0.98 * ((eyeToChin / eyeSpan) / 1.0985), 0.75, 1.35).toFixed(2));

const writer = createAtomicPackWriter(TARGET_DIR, PACK_ID, W, H);

try {
  // 0-1: Back hair (long default + Bondol short bob, 100% opaque behind face)
  writer.registerPart({
    id: 'back_hair', name: 'Back Hair (Long Wavy)', nameZh: '后发（长卷发）', group: 'hair',
    png: backHair, pivotPx: [426.5, 165], meshCols: 16, meshRows: 14,
  });
  writer.registerPart({
    id: 'back_hair_bondol', name: 'Back Hair (Bondol)', nameZh: '后发（波波头短发）', group: 'hair',
    png: backHairBondol, pivotPx: [426.6, 177.6], meshCols: 14, meshRows: 12, visible: false, includeInSanity: false,
  });

  // 2: Streetwear hoodie back collar (behind neck/arms)
  writer.registerPart({
    id: 'body_hood_back_streetwear', name: 'Hoodie Back Collar', nameZh: '卫衣后领', group: 'body',
    png: bodyHoodBackStreetwear, pivotPx: [424.4, 281.9], meshCols: 8, meshRows: 6, visible: false, includeInSanity: false,
  });

  // 3-6: Arms (Cardigan default + Casual)
  writer.registerPart({
    id: 'arm_R', name: 'Right Arm & Cardigan Sleeve', nameZh: '右臂与针织袖', group: 'body',
    png: armR, pivotPx: [350, 312], meshCols: 10, meshRows: 14,
  });
  writer.registerPart({
    id: 'arm_L', name: 'Left Arm & Cardigan Sleeve', nameZh: '左臂与针织袖', group: 'body',
    png: armL, pivotPx: [502, 312], meshCols: 10, meshRows: 14,
  });
  writer.registerPart({
    id: 'arm_R_casual', name: 'Right Arm (Casual Tee)', nameZh: '右臂（白T恤）', group: 'body',
    png: armRCasual, pivotPx: [355.2, 304.5], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
  });
  writer.registerPart({
    id: 'arm_L_casual', name: 'Left Arm (Casual Tee)', nameZh: '左臂（白T恤）', group: 'body',
    png: armLCasual, pivotPx: [494.9, 304.5], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
  });
  if (armRSporty) {
    writer.registerPart({
      id: 'arm_R_sporty', name: 'Right Arm (Sporty Crop)', nameZh: '右臂（运动短袖）', group: 'body',
      png: armRSporty, pivotPx: [355.2, 304.5], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
    });
  }
  if (armLSporty) {
    writer.registerPart({
      id: 'arm_L_sporty', name: 'Left Arm (Sporty Crop)', nameZh: '左臂（运动短袖）', group: 'body',
      png: armLSporty, pivotPx: [494.9, 304.5], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
    });
  }
  if (armRSanta) {
    writer.registerPart({
      id: 'arm_R_santa', name: 'Right Arm (Santa Dress)', nameZh: '右臂（圣诞红裙）', group: 'body',
      png: armRSanta, pivotPx: [348, 315], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
    });
  }
  if (armLSanta) {
    writer.registerPart({
      id: 'arm_L_santa', name: 'Left Arm (Santa Dress)', nameZh: '左臂（圣诞红裙）', group: 'body',
      png: armLSanta, pivotPx: [502, 315], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
    });
  }
  if (armRBeach) {
    writer.registerPart({
      id: 'arm_R_beach', name: 'Right Arm (Beachwear & Bracelet)', nameZh: '右臂（海滩装与手链）', group: 'body',
      png: armRBeach, pivotPx: [348, 312], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
    });
  }
  if (armLBeach) {
    writer.registerPart({
      id: 'arm_L_beach', name: 'Left Arm (Beachwear)', nameZh: '左臂（海滩装）', group: 'body',
      png: armLBeach, pivotPx: [502, 312], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
    });
  }
  if (armRKimono) {
    writer.registerPart({
      id: 'arm_R_kimono', name: 'Right Arm & Furisode Sleeve (Kimono)', nameZh: '右臂与振袖和服袖', group: 'body',
      png: armRKimono, pivotPx: [348, 315], meshCols: 12, meshRows: 20, visible: false, includeInSanity: false,
    });
  }
  if (armLKimono) {
    writer.registerPart({
      id: 'arm_L_kimono', name: 'Left Arm & Furisode Sleeve (Kimono)', nameZh: '左臂与振袖和服袖', group: 'body',
      png: armLKimono, pivotPx: [502, 315], meshCols: 12, meshRows: 20, visible: false, includeInSanity: false,
    });
  }
  if (armRMaid) {
    writer.registerPart({
      id: 'arm_R_maid', name: 'Right Arm & Puff Sleeve (Maid)', nameZh: '右臂与泡泡袖（女仆装）', group: 'body',
      png: armRMaid, pivotPx: [348, 312], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
    });
  }
  if (armLMaid) {
    writer.registerPart({
      id: 'arm_L_maid', name: 'Left Arm & Puff Sleeve (Maid)', nameZh: '左臂与泡泡袖（女仆装）', group: 'body',
      png: armLMaid, pivotPx: [502, 312], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
    });
  }

  // 7-16: Full-body inner torsos (Cardigan/Streetwear base + Casual + Sporty + Santa + Beach + Kimono + Maid) & neck shadow
  writer.registerPart({
    id: 'body_inner', name: 'Inner Body, Stockings & Sneakers', nameZh: '内搭躯干、过膝袜与运动鞋', group: 'body',
    png: bodyInner, pivotPx: [426.5, 580], meshCols: 16, meshRows: 36,
  });
  writer.registerPart({
    id: 'body_casual_inner', name: 'Casual White Tee & Wide Pants', nameZh: '休闲白T恤与白阔腿裤', group: 'body',
    png: bodyCasualInner, pivotPx: [426.5, 580], meshCols: 16, meshRows: 36, visible: false, includeInSanity: false,
  });
  if (bodySportyInner) {
    writer.registerPart({
      id: 'body_sporty_inner', name: 'Sporty Black Crop Top & Grey Sweatpants', nameZh: '运动黑短T与灰卫裤', group: 'body',
      png: bodySportyInner, pivotPx: [426.5, 580], meshCols: 16, meshRows: 36, visible: false, includeInSanity: false,
    });
  }
  if (bodySantaInner) {
    writer.registerPart({
      id: 'body_santa_inner', name: 'Santa Velvet Corset & Lace-Up Boots', nameZh: '圣诞丝绒紧身裙身与长靴', group: 'body',
      png: bodySantaInner, pivotPx: [426.5, 580], meshCols: 16, meshRows: 36, visible: false, includeInSanity: false,
    });
  }
  if (bodyBeachInner) {
    writer.registerPart({
      id: 'body_beach_inner', name: 'Beachwear Halter Top & Sandals', nameZh: '海滩挂脖泳衣与凉鞋', group: 'body',
      png: bodyBeachInner, pivotPx: [426.5, 580], meshCols: 16, meshRows: 36, visible: false, includeInSanity: false,
    });
  }
  if (bodyKimonoInner) {
    writer.registerPart({
      id: 'body_kimono_inner', name: 'Kyoto Furisode Kimono, Obi & Zori', nameZh: '京友禅振袖和服、腰带与草履', group: 'body',
      png: bodyKimonoInner, pivotPx: [426.5, 580], meshCols: 16, meshRows: 36, visible: false, includeInSanity: false,
    });
  }
  if (bodyMaidInner) {
    writer.registerPart({
      id: 'body_maid_inner', name: 'Classic Maid Bodice, Full Tights & Mary Janes', nameZh: '经典女仆上衣、黑丝连裤袜与玛丽珍鞋', group: 'body',
      png: bodyMaidInner, pivotPx: [426.5, 580], meshCols: 16, meshRows: 36, visible: false, includeInSanity: false,
    });
  }
  writer.registerPart({
    id: 'neck_shadow', name: 'Neck Jaw Shadow', nameZh: '下颌投影', group: 'body',
    png: neckShadow, pivotPx: [426.5, 265], meshCols: 6, meshRows: 4, clipBy: 'body_inner',
  });

  // 10-11: Streetwear sleeves (in front of body_inner shoulders, behind hoodie torso)
  writer.registerPart({
    id: 'arm_R_streetwear', name: 'Right Arm & Hoodie Sleeve', nameZh: '右臂与卫衣袖', group: 'body',
    png: armRStreetwear, pivotPx: [355.2, 304.5], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
  });
  writer.registerPart({
    id: 'arm_L_streetwear', name: 'Left Arm & Hoodie Sleeve', nameZh: '左臂与卫衣袖', group: 'body',
    png: armLStreetwear, pivotPx: [494.9, 304.5], meshCols: 10, meshRows: 14, visible: false, includeInSanity: false,
  });

  // 12-18: Skirts & outerwear torso panels
  writer.registerPart({
    id: 'skirt_pleated', name: 'Plaid Pleated Skirt & Belt', nameZh: '格纹百褶裙与皮带', group: 'body',
    png: skirtSheet, pivotPx: [426.5, 468], meshCols: 16, meshRows: 14,
  });
  writer.registerPart({
    id: 'skirt_flannel_casual', name: 'Waist-Tied Plaid Flannel', nameZh: '系腰格纹法兰绒衬衫', group: 'body',
    png: skirtFlannelCasual, pivotPx: [424.4, 462.6], meshCols: 16, meshRows: 14, visible: false, includeInSanity: false,
  });
  writer.registerPart({
    id: 'skirt_streetwear', name: 'Streetwear Pleated Mini Skirt', nameZh: '街头百褶短裙', group: 'body',
    png: skirtStreetwear, pivotPx: [424.4, 579.0], meshCols: 16, meshRows: 14, visible: false, includeInSanity: false,
  });
  if (skirtSanta) {
    writer.registerPart({
      id: 'skirt_santa', name: 'Santa Ruffled Velvet Mini Skirt', nameZh: '圣诞丝绒荷叶边短裙', group: 'body',
      png: skirtSanta, pivotPx: [426.5, 470], meshCols: 16, meshRows: 14, visible: false, includeInSanity: false,
    });
  }
  if (skirtBeach) {
    writer.registerPart({
      id: 'skirt_beach', name: 'Sheer Chiffon Beach Sarong', nameZh: '薄纱海滩围裙', group: 'body',
      png: skirtBeach, pivotPx: [426.5, 485], meshCols: 16, meshRows: 14, visible: false, includeInSanity: false,
    });
  }
  if (skirtMaid) {
    writer.registerPart({
      id: 'skirt_maid', name: 'Classic Maid Flared Skirt & Lace Apron', nameZh: '经典女仆蓬蓬裙与蕾丝围裙', group: 'body',
      png: skirtMaid, pivotPx: [426.5, 458], meshCols: 16, meshRows: 14, visible: false, includeInSanity: false,
    });
  }
  writer.registerPart({
    id: 'jacket_torso', name: 'Cable-Knit Cardigan Panels', nameZh: '米白麻花针织开衫', group: 'body',
    png: cardiganTorso, pivotPx: [426.5, 360], meshCols: 14, meshRows: 12,
  });
  writer.registerPart({
    id: 'jacket_torso_streetwear', name: 'Oversized Streetwear Hoodie', nameZh: '宽松街头卫衣', group: 'body',
    png: jacketTorsoStreetwear, pivotPx: [424.4, 352.3], meshCols: 16, meshRows: 16, visible: false, includeInSanity: false,
  });

  // 7-14: Independent ears + earlobe-locked star earrings, clean earless face base, beauty mark, blush, nose
  writer.registerPart({
    id: 'ear_R', name: 'Right Ear', nameZh: '右耳', group: 'head',
    png: earR, pivotPx: [378, 210], meshCols: 4, meshRows: 4,
  });
  writer.registerPart({
    id: 'ear_L', name: 'Left Ear', nameZh: '左耳', group: 'head',
    png: earL, pivotPx: [476, 210], meshCols: 4, meshRows: 4,
  });
  writer.registerPart({
    id: 'ear_R_earring', name: 'Right Star Earring', nameZh: '右星星耳坠', group: 'head',
    png: earringR, pivotPx: [378, 224], meshCols: 4, meshRows: 6,
  });
  writer.registerPart({
    id: 'ear_L_earring', name: 'Left Star Earring', nameZh: '左星星耳坠', group: 'head',
    png: earringL, pivotPx: [476, 224], meshCols: 4, meshRows: 6,
  });
  writer.registerPart({
    id: 'face_base', name: 'Face Base', nameZh: '无耳脸底', group: 'head',
    png: faceClean, pivotPx: [426.5, 200], meshCols: 14, meshRows: 14,
  });
  writer.registerPart({
    id: 'face_mole', name: 'Beauty Mark', nameZh: '美人痣', group: 'face',
    png: faceMole, pivotPx: [412.5, 245.5], meshCols: 2, meshRows: 2,
    visible: true, clipBy: 'face_base', includeInSanity: true,
  });
  writer.registerPart({
    id: 'blush', name: 'Cheek Blush', nameZh: '腮红', group: 'face',
    png: blush, pivotPx: [426.5, 218], meshCols: 8, meshRows: 4,
  });
  writer.registerPart({
    id: 'nose', name: 'Nose', nameZh: '鼻尖', group: 'face',
    png: mouth.nose, pivotPx: [426.5, 220], meshCols: 2, meshRows: 2,
  });

  // 13-32: 10-Layer Jelly Eyes per side (authentic sclera + independent pupil!)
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
    id: 'eye_R_pupil', name: 'Right Eye Pupil', nameZh: '右眼瞳孔', group: 'face',
    png: eyeR.pupil, pivotPx: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera',
  });
  writer.registerPart({
    id: 'eye_L_pupil', name: 'Left Eye Pupil', nameZh: '左眼瞳孔', group: 'face',
    png: eyeL.pupil, pivotPx: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera',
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

  // 33-39: 7-Layer VBridger + ARKit Mouth Kit (authentic closed smile + dedicated mouth_tongue_out!)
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
  writer.registerPart({
    id: 'mouth_tongue_out', name: 'Protruding Tongue (Blep)', nameZh: '吐舌（俏皮）', group: 'face',
    png: mouth.tongueOut, pivotPx: [mouth.center[0], mouth.center[1] + 1], meshCols: 6, meshRows: 6, includeInSanity: false,
  });

  // 40-41: Eyebrows
  writer.registerPart({
    id: 'brow_R', name: 'Right Eyebrow', nameZh: '右眉（透眉）', group: 'face',
    png: browR, pivotPx: [eyeR.center[0], eyeR.center[1] - 24], meshCols: 8, meshRows: 2,
  });
  writer.registerPart({
    id: 'brow_L', name: 'Left Eyebrow', nameZh: '左眉（透眉）', group: 'face',
    png: browL, pivotPx: [eyeL.center[0], eyeL.center[1] - 24], meshCols: 8, meshRows: 2,
  });

  // Canonical Glasses (PartRole.GLASSES — rigid 3D skull depth, never squashes like cheek skin!)
  writer.registerPart({
    id: 'glasses', name: 'Round Silver Glasses', nameZh: '银框圆眼镜', group: 'accessory',
    png: glasses, pivotPx: [426.5, 206], meshCols: 8, meshRows: 4,
  });
  if (glassesSunglasses) {
    writer.registerPart({
      id: 'glasses_sunglasses', name: 'Beach Sunglasses', nameZh: '海滩墨镜', group: 'accessory',
      png: glassesSunglasses, pivotPx: [426.5, 206], meshCols: 8, meshRows: 4, visible: false, includeInSanity: false,
    });
  }

  // Under-bangs head accessories (tucked naturally behind side locks & front bangs)
  writer.registerPart({
    id: 'prop_head_cat_ears', name: 'Cat Ears Headband', nameZh: '猫耳发箍', group: 'accessory',
    png: propHeadCatEars, pivotPx: [426.6, 142.2], meshCols: 8, meshRows: 8, visible: false, includeInSanity: false,
  });
  if (propHeadSantaEars) {
    writer.registerPart({
      id: 'prop_head_santa_ears', name: 'Santa Bunny Ears Headband', nameZh: '圣诞兔耳发箍', group: 'accessory',
      png: propHeadSantaEars, pivotPx: [426.6, 139.2], meshCols: 8, meshRows: 8, visible: false, includeInSanity: false,
    });
  }
  if (propHeadMaidHeadband) {
    writer.registerPart({
      id: 'prop_head_maid_headband', name: 'Maid Lace Headband', nameZh: '女仆蕾丝发箍', group: 'accessory',
      png: propHeadMaidHeadband, pivotPx: [426.6, 139.2], meshCols: 8, meshRows: 8, visible: false, includeInSanity: false,
    });
  }

  // Side hair, front bangs (long + Bondol) & braid-locked ribbon
  writer.registerPart({
    id: 'hair_side_R', name: 'Right Side Hair Lock', nameZh: '右侧鬓发', group: 'hair',
    png: hairSideR, pivotPx: [368, 175], meshCols: 10, meshRows: 14,
  });
  writer.registerPart({
    id: 'hair_side_L', name: 'Left Side Hair Lock', nameZh: '左侧鬓发', group: 'hair',
    png: hairSideL, pivotPx: [484, 175], meshCols: 10, meshRows: 14,
  });
  writer.registerPart({
    id: 'hair_bangs', name: 'Front Bangs & Hairclips', nameZh: '前刘海与星形发夹', group: 'hair',
    png: hairBangs, pivotPx: [426.5, 145], meshCols: 14, meshRows: 12,
  });
  writer.registerPart({
    id: 'hair_bangs_bondol', name: 'Front Bangs (Bondol)', nameZh: '短发波波头刘海', group: 'hair',
    png: hairBangsBondol, pivotPx: [426.6, 148.1], meshCols: 14, meshRows: 12, visible: false, includeInSanity: false,
  });
  writer.registerPart({
    id: 'hair_bangs_ribbon_L', name: 'Side Braid Ribbon', nameZh: '侧编发蝴蝶结', group: 'hair',
    png: ribbonL, pivotPx: [500, 190], meshCols: 6, meshRows: 8,
  });

  // Over-bangs headwear props
  writer.registerPart({
    id: 'prop_hat_beret', name: 'Star Beret', nameZh: '星星贝雷帽', group: 'accessory',
    png: propHatBeret, pivotPx: [426.6, 139.2], meshCols: 8, meshRows: 8, visible: false, includeInSanity: false,
  });

  writer.writeAvatar(createAvatar(master));

  const rig = writer.commit(
    {
      modelName: 'Maia · Full-Body Next-Gen Live2D',
      version: '2.2.0-maia-fullbody-wardrobe',
      headPivot: [426.5, 258],
      neckPivot: [426.5, 282],
      eyeLCenter: [Number(eyeL.center[0].toFixed(1)), Number(eyeL.center[1].toFixed(1))],
      eyeRCenter: [Number(eyeR.center[0].toFixed(1)), Number(eyeR.center[1].toFixed(1))],
      mouthCenter: [Number(mouth.center[0].toFixed(1)), Number(mouth.center[1].toFixed(1))],
      faceTurn: {
        chinHeight,
      },
      bust: {
        left: [462, 380],
        right: [391, 380],
        radius: [46, 48],
        amount: 1.25,
      },
    },
    SANITY_OUT
  );

  // Clean yaw-driven dynamic Z-shift for far-side ears, earrings & side locks
  // (+AngleX turns toward viewer's right -> viewer-right (_L) is far side; -AngleX -> viewer-left (_R) is far side)
  // Compute drops dynamically from face_base.zIndex so far-side locks always tuck cleanly right behind face_base!
  const faceBasePart = rig.parts.find((p) => p.id === 'face_base');
  const faceBaseZ = faceBasePart ? faceBasePart.zIndex : 27;
  const dropBehindFace = (partId) => {
    const p = rig.parts.find((x) => x.id === partId);
    return p ? (faceBaseZ - p.zIndex - 2) : -38;
  };
  const zShifts = {
    ear_R: { neg: -6, pos: 0, threshold: 14 },
    ear_L: { neg: 0, pos: -6, threshold: 14 },
    ear_R_earring: { neg: -6, pos: 0, threshold: 14 },
    ear_L_earring: { neg: 0, pos: -6, threshold: 14 },
    hair_side_R: { neg: dropBehindFace('hair_side_R'), pos: 0, threshold: 16 },
    hair_side_L: { neg: 0, pos: dropBehindFace('hair_side_L'), threshold: 16 },
    hair_bangs_ribbon_L: { neg: 0, pos: dropBehindFace('hair_bangs_ribbon_L') - 2, threshold: 18 },
  };
  const headAttachIds = new Set([
    'prop_head_cat_ears',
    'prop_head_santa_ears',
    'prop_head_maid_headband',
    'prop_hat_beret',
  ]);
  for (const part of rig.parts) {
    if (zShifts[part.id]) {
      part.zShiftByAngleX = zShifts[part.id];
    }
    if (headAttachIds.has(part.id)) {
      part.attach = 'head';
    }
  }
  fs.writeFileSync(path.join(TARGET_DIR, 'rig.json'), JSON.stringify(rig, null, 2));

  // Write LICENSE.md after atomic directory swap
  fs.writeFileSync(
    path.join(TARGET_DIR, 'LICENSE.md'),
    `# Maia Character Pack License\n\n` +
      `- **Character**: Maia (Full-Body v2)\n` +
      `- **Creator**: blankeistein (https://github.com/blankeistein/maia-live2d-studio)\n` +
      `- **License**: CC-BY-NC-ND-4.0\n\n` +
      `All character artwork textures (\`parts/*.png\`, \`avatar.png\`) and rig data (\`rig.json\`) in this directory are licensed under **Creative Commons Attribution-NonCommercial-NoDerivatives 4.0 International (CC-BY-NC-ND-4.0)**.\n`
  );

  console.log(
    `OK: Built Maia Full-Body v2 (${rig.parts.length} parts, chinHeight=${chinHeight}, eyeSpan=${eyeSpan.toFixed(1)}px, eyeR=${eyeR.center.map(n=>n.toFixed(1))}, eyeL=${eyeL.center.map(n=>n.toFixed(1))}, mouth=${mouth.center.map(n=>n.toFixed(1))}) -> ${TARGET_DIR}`
  );
} catch (err) {
  writer.abort();
  throw err;
}
