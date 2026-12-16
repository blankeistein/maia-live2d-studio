import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TONGUE_OUT_DEADZONE,
  TONGUE_PROTRUDE_MIN,
  applyTongueProtrusionDeltaInto,
  computeInnerTongueOpacity,
  computeTongueFallbackPassOpacity,
  computeTongueMouthOpenFloor,
  computeTongueOutPartOpacity,
  computeTonguePoutDamping,
  coupleMouthOpenWithTongueOut,
  deformTongueVertexInto,
  hasDrawnMouthCavityPart,
  hasVisibleDedicatedTongueOutPart,
  isCavityTonguePartId,
  isInnerTonguePartId,
  isTongueOutPartId,
  mapIphoneTongueOut,
  normalizeTongueManifestOpacity,
  resolveTonguePassPlan,
} from '../src/engine/tongueOut.ts';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import {
  EXPRESSION_PRESETS,
  VOWEL_PRESETS,
  createDefaultParams,
} from '../src/types/live2d.ts';
import { mirrorParams } from '../src/stage/castCore.ts';

function smoothstep01(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0 || 1e-6)));
  return t * t * (3 - 2 * t);
}

function createMinimalRig(parts) {
  return {
    schema: 2,
    modelName: 'Tongue Test Rig',
    version: '1.0.0',
    canvasWidth: 864,
    canvasHeight: 1152,
    headPivot: [432, 340],
    neckPivot: [432, 410],
    eyeLCenter: [485, 290],
    eyeRCenter: [379, 290],
    mouthCenter: [432, 338],
    parts,
  };
}

function makePart(id, zIndex, opacity = 1, visible = true, clipBy = undefined) {
  return {
    id,
    name: id,
    nameZh: id,
    group: 'face',
    zIndex,
    pivot: [432, 338],
    meshCols: 6,
    meshRows: 4,
    src: `./parts/${id}.png`,
    bounds: { x: 410, y: 326, w: 44, h: 33 },
    visible,
    opacity,
    ...(clipBy ? { clipBy } : {}),
  };
}

test('tongue part ID classifiers distinguish mouth_tongue_out from inner mouth_tongue', () => {
  assert.equal(isTongueOutPartId('mouth_tongue_out'), true);
  assert.equal(isTongueOutPartId('mouth_tongue_out_tip'), true);
  assert.equal(isTongueOutPartId('mouth_tongue'), false);
  assert.equal(isTongueOutPartId('mouth_cavity'), false);

  assert.equal(isInnerTonguePartId('mouth_tongue'), true);
  assert.equal(isInnerTonguePartId('mouth_tongue_inner'), true);
  assert.equal(isInnerTonguePartId('mouth_tongue_out'), false);
  assert.equal(isInnerTonguePartId('mouth_tongue_out_tip'), false);
  assert.equal(isInnerTonguePartId('mouth_cavity_tongue'), false);

  assert.equal(isCavityTonguePartId('mouth_cavity_tongue'), true);
  assert.equal(isCavityTonguePartId('mouth_cavity'), false);
  assert.equal(isCavityTonguePartId('mouth_tongue'), false);
});

test('parseRigManifest normalizes opacity: 0 on mouth_tongue_out without affecting inner mouth_tongue', () => {
  assert.equal(normalizeTongueManifestOpacity('mouth_tongue_out', 0), 1);
  assert.equal(normalizeTongueManifestOpacity('mouth_tongue_out', 0.001), 1);
  assert.equal(normalizeTongueManifestOpacity('mouth_tongue_out', 0.65), 0.65);
  assert.equal(normalizeTongueManifestOpacity('mouth_tongue', 0), 0);

  const manifest = parseRigManifest(
    createMinimalRig([
      makePart('mouth_cavity', 35, 1),
      makePart('mouth_tongue', 36, 0, true, 'mouth_cavity'),
      makePart('mouth_lip_open', 38, 1),
      makePart('mouth_tongue_out', 39, 0, true),
      makePart('mouth_tongue_out_alt', 40, 0, false),
    ]),
    'tongue-test'
  );
  const byId = new Map(manifest.parts.map((p) => [p.id, p]));
  assert.equal(byId.get('mouth_tongue')?.opacity, 0);
  assert.equal(byId.get('mouth_tongue_out')?.opacity, 1);
  assert.equal(byId.get('mouth_tongue_out')?.visible, true);
  assert.equal(byId.get('mouth_tongue_out_alt')?.opacity, 1);
  assert.equal(byId.get('mouth_tongue_out_alt')?.visible, false);
});

test('mapIphoneTongueOut applies deadzone, sensitivity scaling, clamping, and mouth-open coupling', () => {
  assert.ok(Object.is(mapIphoneTongueOut(0, 1), 0));
  assert.ok(Object.is(mapIphoneTongueOut(TONGUE_OUT_DEADZONE, 1.5), 0));
  assert.ok(Object.is(mapIphoneTongueOut(-0.2, 1), 0));
  assert.ok(Object.is(mapIphoneTongueOut(Number.NaN, 1), 0));
  assert.ok(Object.is(mapIphoneTongueOut(Number.POSITIVE_INFINITY, 1), 0));
  assert.ok(Object.is(mapIphoneTongueOut(Number.NEGATIVE_INFINITY, 1), 0));
  assert.equal(computeTongueMouthOpenFloor(Number.POSITIVE_INFINITY), 0);
  assert.equal(computeTonguePoutDamping(Number.POSITIVE_INFINITY), 1);

  const mid = mapIphoneTongueOut(0.5, 1);
  const full = mapIphoneTongueOut(0.95, 1);
  const sensitive = mapIphoneTongueOut(0.5, 1.4);
  assert.ok(mid > 0.5 && mid < 0.7, `expected mid tongueOut in (0.5, 0.7), got ${mid}`);
  assert.equal(full, 1);
  assert.ok(sensitive > mid && sensitive <= 1);

  // Mouth-open coupling is strictly 0 at rest and never reduces a wider jaw opening
  assert.equal(computeTongueMouthOpenFloor(0), 0);
  assert.equal(coupleMouthOpenWithTongueOut(0, 0), 0);
  assert.equal(coupleMouthOpenWithTongueOut(0.82, 0.9), 0.82);
  const coupledFromClosed = coupleMouthOpenWithTongueOut(0, 0.8);
  assert.ok(
    coupledFromClosed >= 0.25 && coupledFromClosed <= 0.35,
    `expected coupled mouth open floor >= 0.25, got ${coupledFromClosed}`
  );
});

test('tongue opacities stay bit-identical at rest, never poke through a closed mouth, and fully clear pout ghosting', () => {
  // At tongueOut === 0, dedicated & fallback are strictly 0 and inner tongue matches base * open * (1 - pout)
  assert.equal(computeTongueOutPartOpacity(1, 0, 1), 0);
  assert.equal(computeTongueFallbackPassOpacity(1, 0, 1), 0);
  assert.equal(computeTonguePoutDamping(0), 1);
  assert.ok(Math.abs(computeInnerTongueOpacity(0.9, 0.8, 0.25, 0, false) - 0.9 * 0.8 * 0.75) < 1e-12);
  assert.ok(Math.abs(computeInnerTongueOpacity(0.9, 0.8, 0.25, 0, true) - 0.9 * 0.8 * 0.75) < 1e-12);

  // Strict openAlpha gating: when mouth is closed (openAlpha === 0), neither protruding pass draws
  assert.equal(computeTongueOutPartOpacity(1, 0.9, 0), 0);
  assert.equal(computeTongueFallbackPassOpacity(1, 0.9, 0), 0);

  // Sweeping tongueOut from 0 -> 1 with ParamMouthOpenY = 0: mouth opens before protruding tongue fades in
  for (let step = 0; step <= 100; step++) {
    const t = step / 100;
    const openY = computeTongueMouthOpenFloor(t);
    const openAlpha = smoothstep01(0.10, 0.16, openY);
    const dedAlpha = computeTongueOutPartOpacity(1, t, openAlpha);
    const fbAlpha = computeTongueFallbackPassOpacity(1, t, openAlpha);
    if (openAlpha === 0) {
      assert.equal(dedAlpha, 0, `dedicated tongueOut leaked onto closed mouth at t=${t}`);
      assert.equal(fbAlpha, 0, `fallback tongueOut leaked onto closed mouth at t=${t}`);
    }
  }

  // Pout damping reaches 0 by t >= 0.32 so mouth_pout never ghosts over the protruding tongue
  assert.equal(computeTonguePoutDamping(0.32), 0);
  assert.equal(computeTonguePoutDamping(1), 0);

  // Dedicated mouth_tongue_out fades in while inner mouth_tongue fades out
  assert.equal(computeTongueOutPartOpacity(1, 0.8, 1), 1);
  assert.equal(computeInnerTongueOpacity(1, 1, 0, 0.8, true), 0);

  // Fallback keeps clipped inner tongue alive, fades unclipped inner tongue out ONLY when over-lip fallback draws,
  // and keeps unclipped inner tongue visible if no cavity trigger is drawn (e.g. cavity/lip hidden or absent)
  assert.equal(computeInnerTongueOpacity(1, 1, 0, 0.8, false, true, true), 1);
  assert.equal(computeInnerTongueOpacity(1, 1, 0, 0.8, false, false, true), 0);
  assert.equal(computeInnerTongueOpacity(1, 1, 0, 0.8, false, false, false), 1);
  assert.equal(computeInnerTongueOpacity(1, 1, 0, 0, false, false, true), 1);
  assert.equal(computeTongueFallbackPassOpacity(1, 0.8, 1), 1);
  assert.equal(computeTongueFallbackPassOpacity(0, 0.8, 1), 0);
});

test('resolveTonguePassPlan picks mouth_lip_open trigger, falls back to mouth_cavity, and disables when mouth_tongue_out is active', () => {
  const cavity = { meta: { id: 'mouth_cavity', visible: true, opacity: 1 }, liveOpacity: 1 };
  const lipOpen = { meta: { id: 'mouth_lip_open', visible: true, opacity: 1 }, liveOpacity: 1 };
  const innerTongue = { meta: { id: 'mouth_tongue', visible: true, opacity: 1 }, liveOpacity: 1 };

  // Rest pose and below-threshold: fallback disabled
  for (const t of [0, TONGUE_PROTRUDE_MIN]) {
    const idle = resolveTonguePassPlan([cavity, lipOpen], [innerTongue], [], t);
    assert.equal(idle.useFallbackOverLipPass, false);
    assert.equal(idle.overLipTriggerPartId, null);
  }

  // Existing rig (no mouth_tongue_out): triggers right after mouth_lip_open
  const fallback = resolveTonguePassPlan([cavity, lipOpen], [innerTongue], [], 0.75);
  assert.equal(fallback.hasVisibleDedicatedTongueOut, false);
  assert.equal(fallback.useFallbackOverLipPass, true);
  assert.equal(fallback.overLipTriggerPartId, 'mouth_lip_open');

  // If mouth_lip_open is hidden, triggers after mouth_cavity
  const hiddenLip = { ...lipOpen, meta: { ...lipOpen.meta, visible: false } };
  const cavityFallback = resolveTonguePassPlan([cavity, hiddenLip], [innerTongue], [], 0.75);
  assert.equal(cavityFallback.useFallbackOverLipPass, true);
  assert.equal(cavityFallback.overLipTriggerPartId, 'mouth_cavity');

  // If all MOUTH_CAVITY parts are hidden, fallback does not trigger
  const hiddenCavity = { ...cavity, meta: { ...cavity.meta, visible: false } };
  const noMouth = resolveTonguePassPlan([hiddenCavity, hiddenLip], [innerTongue], [], 0.75);
  assert.equal(noMouth.useFallbackOverLipPass, false);
  assert.equal(noMouth.overLipTriggerPartId, null);
  assert.equal(hasDrawnMouthCavityPart([hiddenCavity, hiddenLip], 1, 0), false);
  assert.equal(hasDrawnMouthCavityPart([cavity, lipOpen], 1, 0), true);
  assert.equal(hasDrawnMouthCavityPart([cavity, lipOpen], 0, 0), false);
  assert.equal(hasDrawnMouthCavityPart([cavity, lipOpen], 1, 1), false);

  // Dedicated visible mouth_tongue_out suppresses fallback over-lip pass
  const dedicated = { meta: { id: 'mouth_tongue_out', visible: true, opacity: 1 }, liveOpacity: 1 };
  const withDedicated = resolveTonguePassPlan([cavity, lipOpen], [innerTongue], [dedicated], 0.75);
  assert.equal(withDedicated.hasVisibleDedicatedTongueOut, true);
  assert.equal(withDedicated.useFallbackOverLipPass, false);
  assert.equal(withDedicated.overLipTriggerPartId, null);

  // Hiding dedicated mouth_tongue_out or dropping opacity <= MAIN_PASS_MIN_OPACITY re-enables fallback
  const hiddenDedicated = { ...dedicated, meta: { ...dedicated.meta, visible: false } };
  const reenabled = resolveTonguePassPlan([cavity, lipOpen], [innerTongue], [hiddenDedicated], 0.75);
  assert.equal(reenabled.hasVisibleDedicatedTongueOut, false);
  assert.equal(reenabled.useFallbackOverLipPass, true);
  assert.equal(reenabled.overLipTriggerPartId, 'mouth_lip_open');

  const subThresholdDedicated = { ...dedicated, meta: { ...dedicated.meta, opacity: 0.002 } };
  assert.equal(hasVisibleDedicatedTongueOutPart([subThresholdDedicated]), false);
  const subThresholdPlan = resolveTonguePassPlan([cavity, lipOpen], [innerTongue], [subThresholdDedicated], 0.75);
  assert.equal(subThresholdPlan.hasVisibleDedicatedTongueOut, false);
  assert.equal(subThresholdPlan.useFallbackOverLipPass, true);
});

test('deformTongueVertexInto preserves legacy inner-tongue math at 0 and protrudes cleanly when active', () => {
  const b = { x: 410, y: 326, w: 44, h: 33 };
  const boxCx = b.x + b.w * 0.5;
  const mouthScaleX = 0.94;
  const mouthShiftX = 2.5;
  const mouthOpen = 0.6;
  const mouthPucker = 0.1;
  const mouthX = 0.3;

  // At tongueOut === 0, inner tongue matches legacy formula bit-identically
  const outRest = new Float32Array(2);
  const px = b.x + b.w * 0.8;
  const py = b.y + b.h * 0.9;
  deformTongueVertexInto(px, py, 0.8, 0.9, b, mouthScaleX, mouthShiftX, mouthOpen, mouthPucker, mouthX, 0, false, outRest);
  const expectedX = boxCx + (px - boxCx) * Math.max(0.5, mouthScaleX * 0.95) + mouthShiftX * 0.96;
  const topY = b.y + b.h * 0.15;
  const expectedY = topY + (py - topY) * (0.38 + mouthOpen * 0.8) + mouthOpen * 3.2 + mouthPucker * 2.2 - mouthX * (0.8 - 0.5) * 3.6;
  assert.ok(Math.abs(outRest[0] - expectedX) < 1e-5);
  assert.ok(Math.abs(outRest[1] - expectedY) < 1e-5);

  // At tongueOut === 1, root (v=0) clears upper teeth mildly while tip (v=1) protrudes >20px & tapers inward
  const rootRest = new Float32Array(2);
  const rootOut = new Float32Array(2);
  deformTongueVertexInto(boxCx, b.y, 0.5, 0, b, mouthScaleX, 0, mouthOpen, 0, 0, 0, false, rootRest);
  deformTongueVertexInto(boxCx, b.y, 0.5, 0, b, mouthScaleX, 0, mouthOpen, 0, 0, 1, false, rootOut);
  assert.ok(
    Math.abs((rootOut[1] - rootRest[1]) - b.h * 0.12) < 1e-4,
    `expected subtle root clearance below upper teeth, got ${rootOut[1] - rootRest[1]}`
  );

  const tipRest = new Float32Array(2);
  const tipOut = new Float32Array(2);
  deformTongueVertexInto(b.x + b.w, b.y + b.h, 1, 1, b, mouthScaleX, 0, mouthOpen, 0, 0, 0, false, tipRest);
  deformTongueVertexInto(b.x + b.w, b.y + b.h, 1, 1, b, mouthScaleX, 0, mouthOpen, 0, 0, 1, false, tipOut);
  assert.ok(tipOut[1] - tipRest[1] > 20, `expected tip downward protrusion > 20px, got ${tipOut[1] - tipRest[1]}`);
  assert.ok(tipOut[0] < tipRest[0], 'expected tip right edge to taper slightly inward');

  // Dedicated mouth_tongue_out scales downward smoothly with tongueOut
  const dedStart = new Float32Array(2);
  const dedFull = new Float32Array(2);
  deformTongueVertexInto(boxCx, b.y + b.h, 0.5, 1, b, mouthScaleX, 0, mouthOpen, 0, 0, 0.1, true, dedStart);
  deformTongueVertexInto(boxCx, b.y + b.h, 0.5, 1, b, mouthScaleX, 0, mouthOpen, 0, 0, 1.0, true, dedFull);
  assert.ok(dedFull[1] > dedStart[1] + 15, 'dedicated mouth_tongue_out should extend downward as tongueOut rises');

  // Cavity-nested tongue delta is identity at 0 and protrudes downward when active
  const cavRest = new Float32Array(2);
  const cavOut = new Float32Array(2);
  applyTongueProtrusionDeltaInto(440, 355, 1, b, 0, 0, 0, cavRest);
  assert.equal(cavRest[0], 440);
  assert.equal(cavRest[1], 355);
  applyTongueProtrusionDeltaInto(440, 355, 1, b, 0, 0, 1, cavOut);
  assert.ok(cavOut[1] - 355 > 20);
  assert.ok(cavOut[0] < 440, 'expected cavity tongue tip to taper toward center');
});

test('all VOWEL_PRESETS and EXPRESSION_PRESETS explicitly reset ParamMouthTongueOut to 0', () => {
  for (const vowel of VOWEL_PRESETS) {
    assert.equal(
      vowel.params.ParamMouthTongueOut,
      0,
      `VOWEL_PRESETS[${vowel.id}] should reset ParamMouthTongueOut to 0`
    );
  }
  for (const expr of EXPRESSION_PRESETS) {
    assert.equal(
      expr.params.ParamMouthTongueOut,
      0,
      `EXPRESSION_PRESETS[${expr.id}] should reset ParamMouthTongueOut to 0`
    );
  }
});

test('mirrorParams preserves symmetric ParamMouthTongueOut across mirrored stage actors', () => {
  const src = createDefaultParams();
  src.ParamMouthTongueOut = 0.78;
  src.ParamMouthX = 0.4;
  const out = createDefaultParams();
  mirrorParams(src, out);
  assert.equal(out.ParamMouthTongueOut, 0.78);
  assert.equal(out.ParamMouthX, -0.4);
});
