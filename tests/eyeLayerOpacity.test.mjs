import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeClosedEyeOpacity,
  computeStarryEyeOpacity,
  isClosedEyePartId,
  isParamDrivenEyeOverlayId,
  isStarryEyePartId,
  normalizeManifestPartOpacity,
} from '../src/engine/eyeLayerOpacity.ts';
import { parseRigManifest } from '../src/characters/parseRig.ts';

function createMinimalRig(parts) {
  return {
    schema: 2,
    modelName: 'Test Rig',
    version: '1.0.0',
    canvasWidth: 800,
    canvasHeight: 1000,
    headPivot: [400, 300],
    neckPivot: [400, 360],
    eyeLCenter: [460, 260],
    eyeRCenter: [340, 260],
    mouthCenter: [400, 320],
    parts,
  };
}

function makePart(id, opacity, visible = true) {
  return {
    id,
    name: id,
    nameZh: id,
    group: 'face',
    zIndex: 10,
    pivot: [400, 260],
    meshCols: 4,
    meshRows: 4,
    src: `./parts/${id}.png`,
    bounds: { x: 380, y: 240, w: 40, h: 40 },
    visible,
    ...(opacity === undefined ? {} : { opacity }),
  };
}

test('computeClosedEyeOpacity honors explicit 0% opacity and clamps invalid inputs', () => {
  assert.equal(computeClosedEyeOpacity(0, 1), 0);
  assert.equal(computeClosedEyeOpacity(0.0005, 1), 0.0005);
  assert.equal(computeClosedEyeOpacity(0.02, 1), 0.02);
  assert.equal(computeClosedEyeOpacity(0.5, 0.8), 0.4);
  assert.equal(computeClosedEyeOpacity(1, 1), 1);
  assert.equal(computeClosedEyeOpacity(1, 0), 0);
  assert.equal(computeClosedEyeOpacity(-0.2, 1), 0);
  assert.equal(computeClosedEyeOpacity(1.5, 1.4), 1);
  assert.equal(computeClosedEyeOpacity(NaN, 1), 0);
  assert.equal(computeClosedEyeOpacity(1, Infinity), 0);
});

test('computeStarryEyeOpacity honors explicit 0% opacity, closeFade ramp, and clamps invalid inputs', () => {
  assert.equal(computeStarryEyeOpacity(0, 1, 0, 1.22), 0);
  assert.equal(computeStarryEyeOpacity(0.0005, 1, 0, 1.22), 0.0005);
  assert.equal(computeStarryEyeOpacity(0.02, 1, 0, 1.22), 0.02);
  assert.equal(computeStarryEyeOpacity(0.5, 0.8, 0, 1), 0.4);
  assert.equal(computeStarryEyeOpacity(1, 1, 0, 1.22), 1);
  // Intermediate eye-closure fade (1 - 0.5 * 1.2 = 0.4) and closeFade ramp over open ∈ (0.04, 0.16)
  assert.ok(Math.abs(computeStarryEyeOpacity(1, 1, 0.5, 0.5) - 0.4) < 1e-12);
  assert.ok(Math.abs(computeStarryEyeOpacity(1, 1, 0, 0.1) - 0.5) < 1e-12);
  assert.equal(computeStarryEyeOpacity(1, 1, 0, 0.04), 0);
  assert.equal(computeStarryEyeOpacity(1, 1, 0, 0.16), 1);
  // Fades cleanly to 0 as eye closes
  assert.equal(computeStarryEyeOpacity(1, 1, 1, 0), 0);
  // Non-finite and out-of-range guards
  assert.equal(computeStarryEyeOpacity(-0.2, 1, 0, 1), 0);
  assert.equal(computeStarryEyeOpacity(1.5, 1.5, -0.5, 1), 1);
  assert.equal(computeStarryEyeOpacity(NaN, 1, 0, 1), 0);
  assert.equal(computeStarryEyeOpacity(1, NaN, 0, 1), 0);
});

test('parseRigManifest normalizes legacy manifest opacity: 0 only for closed/starry eye overlays', () => {
  assert.equal(isClosedEyePartId('eye_L_closed'), true);
  assert.equal(isClosedEyePartId('eye_R_closed_smile'), true);
  assert.equal(isClosedEyePartId('eye_L_starry'), false);
  assert.equal(isStarryEyePartId('eye_L_starry'), true);
  assert.equal(isStarryEyePartId('eye_R_starry_glow'), true);
  assert.equal(isStarryEyePartId('eye_L_closed'), false);
  assert.equal(isParamDrivenEyeOverlayId('eye_L_closed'), true);
  assert.equal(isParamDrivenEyeOverlayId('eye_R_closed_smile'), true);
  assert.equal(isParamDrivenEyeOverlayId('eye_L_starry'), true);
  assert.equal(isParamDrivenEyeOverlayId('eye_R_starry_glow'), true);
  assert.equal(isParamDrivenEyeOverlayId('eye_L_iris'), false);
  assert.equal(isParamDrivenEyeOverlayId('blush_L'), false);

  const manifest = parseRigManifest(
    createMinimalRig([
      makePart('eye_L_closed', 0),
      makePart('eye_R_closed', 0.6),
      makePart('eye_L_starry', 0),
      makePart('eye_R_starry', 0, false),
      makePart('eye_L_iris', 0),
      makePart('blush_L', 0),
      makePart('face_base', undefined),
    ]),
    'test-pack'
  );

  const byId = new Map(manifest.parts.map((p) => [p.id, p]));
  assert.equal(byId.get('eye_L_closed')?.opacity, 1);
  assert.equal(byId.get('eye_L_closed')?.visible, true);
  assert.equal(byId.get('eye_R_closed')?.opacity, 0.6);
  assert.equal(byId.get('eye_L_starry')?.opacity, 1);
  // Explicit visible: false stays hidden even when legacy opacity: 0 is normalized
  assert.equal(byId.get('eye_R_starry')?.opacity, 1);
  assert.equal(byId.get('eye_R_starry')?.visible, false);
  assert.equal(byId.get('eye_L_iris')?.opacity, 0);
  assert.equal(byId.get('blush_L')?.opacity, 0);
  assert.equal(byId.get('face_base')?.opacity, 1);
});

test('normalizeManifestPartOpacity clamps out-of-range/non-finite values and respects 0.001 threshold', () => {
  assert.equal(normalizeManifestPartOpacity('face_base', NaN), 1);
  assert.equal(normalizeManifestPartOpacity('face_base', 1.8), 1);
  assert.equal(normalizeManifestPartOpacity('face_base', -0.5), 0);
  assert.equal(normalizeManifestPartOpacity('eye_L_starry', 0), 1);
  assert.equal(normalizeManifestPartOpacity('eye_L_closed', 0.001), 1);
  assert.equal(normalizeManifestPartOpacity('eye_L_closed', 0.002), 0.002);
  assert.equal(normalizeManifestPartOpacity('eye_R_starry', -0.5), 1);
});
