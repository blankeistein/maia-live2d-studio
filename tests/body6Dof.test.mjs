import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBody6DofFrame,
  prepareBody6DofFrame,
  projectBody6DofPoint,
} from '../src/engine/body6Dof.ts';
import { Live2DPhysicsEngine } from '../src/engine/physics.ts';
import { mirrorParams } from '../src/stage/castCore.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import {
  OBS_PARAM_ORDER,
  decodeParamValues,
  encodeParamValues,
} from '../src/types/obsBridge.ts';

const W = 864;
const H = 1152;
const PIVOT_X = W * 0.5;
const PIVOT_Y = H * 0.88;
const NECK_Y = 390;
const HEAD_Y = 340;
const UPPER_SPAN = PIVOT_Y - HEAD_Y;

const TEST_PHYSICS_CONFIG = {
  enabled: true,
  hairStiffness: 1.0,
  hairDamping: 1.0,
  eyeJellyIntensity: 1.0,
  clothIntensity: 1.0,
  earBounce: 1.0,
  bustIntensity: 1.0,
  bustSoftness: 1.0,
  breathEnabled: false,
  breathSpeed: 1.0,
  breathAmp: 0.5,
  autoBlink: false,
  blinkInterval: 4.0,
  ledPulse: false,
};

function makeFrame(posX, posY, posZ) {
  const frame = createBody6DofFrame();
  prepareBody6DofFrame(frame, posX, posY, posZ, W, H, PIVOT_X, PIVOT_Y, NECK_Y, UPPER_SPAN);
  return frame;
}

test('projectBody6DofPoint is exact identity at neutral (0, 0, 0) and guards non-finite inputs', () => {
  const neutral = makeFrame(0, 0, 0);
  assert.equal(neutral.active, false);

  const out = new Float32Array(2);
  const scale = projectBody6DofPoint(neutral, 312.5, 245.25, out);
  assert.equal(scale, 1);
  assert.equal(out[0], 312.5);
  assert.equal(out[1], 245.25);

  const bad = makeFrame(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY);
  assert.equal(bad.active, false);
  assert.equal(bad.posX, 0);
  assert.equal(bad.posY, 0);
  assert.equal(bad.posZ, 0);

  // Non-finite weight and out-of-range weights are safely clamped to [0, 1]
  const active = makeFrame(1, -1, 1);
  assert.equal(projectBody6DofPoint(active, 312.5, 245.25, out, Number.NaN), 1);
  assert.equal(out[0], 312.5);
  assert.equal(out[1], 245.25);
  assert.equal(projectBody6DofPoint(active, 312.5, 245.25, out, -2), 1);
  assert.equal(out[0], 312.5);
  assert.equal(out[1], 245.25);
  const outOne = new Float32Array(2);
  const sOne = projectBody6DofPoint(active, 312.5, 245.25, outOne, 1);
  const sClamped = projectBody6DofPoint(active, 312.5, 245.25, out, 5);
  assert.equal(sClamped, sOne);
  assert.equal(out[0], outOne[0]);
  assert.equal(out[1], outOne[1]);

  // Non-finite rig geometry falls back cleanly without emitting NaN
  const badGeom = createBody6DofFrame();
  prepareBody6DofFrame(badGeom, 0.8, -0.5, 0.9, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, Number.NaN, Number.NaN, Number.NaN);
  const sGeom = projectBody6DofPoint(badGeom, 100, 100, out, 1);
  assert.ok(Number.isFinite(sGeom) && Number.isFinite(out[0]) && Number.isFinite(out[1]));
});

test('forward/back lean (+Z / -Z) produces layered 2.5D hierarchy: head scales more than chest and waist', () => {
  const forward = makeFrame(0, 0, 1);
  const back = makeFrame(0, 0, -1);
  const outL = new Float32Array(2);
  const outR = new Float32Array(2);

  const measureHalfWidth = (frame, y) => {
    projectBody6DofPoint(frame, PIVOT_X - 100, y, outL);
    projectBody6DofPoint(frame, PIVOT_X + 100, y, outR);
    return (outR[0] - outL[0]) * 0.5;
  };

  const fwdHead = measureHalfWidth(forward, 260);
  const fwdChest = measureHalfWidth(forward, 560);
  const fwdWaist = measureHalfWidth(forward, PIVOT_Y);
  assert.ok(fwdHead > fwdChest && fwdChest > fwdWaist && fwdWaist > 100,
    `expected fwdHead (${fwdHead}) > fwdChest (${fwdChest}) > fwdWaist (${fwdWaist}) > 100`);

  const backHead = measureHalfWidth(back, 260);
  const backChest = measureHalfWidth(back, 560);
  const backWaist = measureHalfWidth(back, PIVOT_Y);
  assert.ok(backHead < backChest && backChest < backWaist && backWaist < 100,
    `expected backHead (${backHead}) < backChest (${backChest}) < backWaist (${backWaist}) < 100`);
});

test('6DoF projection stays strictly monotonic in Y (no fold-over) and preserves crown headroom across all extreme corners', () => {
  const outA = new Float32Array(2);
  const outB = new Float32Array(2);

  for (const px of [-1, 0, 1]) {
    for (const py of [-1, 0, 1]) {
      for (const pz of [-1, 0, 1]) {
        const frame = makeFrame(px, py, pz);
        let prevY = -Infinity;
        for (let y = 20; y <= H; y += 16) {
          const scale = projectBody6DofPoint(frame, PIVOT_X + 80, y, outA);
          assert.ok(Number.isFinite(outA[0]) && Number.isFinite(outA[1]) && scale > 0.7 && scale < 1.3);
          assert.ok(
            outA[1] > prevY,
            `expected monotonic y at corner (${px},${py},${pz}) y=${y}: ${outA[1]} <= ${prevY}`
          );
          prevY = outA[1];
        }
      }
    }
  }

  // Crown at y = 60 stays inside the canvas even at max forward lean (+Z) and upward bob (+Y)
  projectBody6DofPoint(makeFrame(0, 0, 1), PIVOT_X, 60, outA);
  assert.ok(outA[1] > 0, `expected crown inside canvas on max +Z lean, got y=${outA[1]}`);
  projectBody6DofPoint(makeFrame(0, 1, 0), PIVOT_X, 60, outB);
  assert.ok(outB[1] > 0, `expected crown inside canvas on max +Y rise, got y=${outB[1]}`);

  // Floating props (weight = 0.45) shift less than body (weight = 1) for subtle 3D depth parallax
  const leanShift = makeFrame(1, -1, 1);
  projectBody6DofPoint(leanShift, PIVOT_X + 120, 300, outA, 1);
  projectBody6DofPoint(leanShift, PIVOT_X + 120, 300, outB, 0.45);
  assert.ok(
    Math.abs(outB[0] - (PIVOT_X + 120)) < Math.abs(outA[0] - (PIVOT_X + 120)),
    'expected floating prop parallax X to be gentler than body'
  );

  // Tiny upperSpan (extreme chibi / partial rig) still preserves strict Y monotonicity without fold-over
  const tinyFrame = createBody6DofFrame();
  prepareBody6DofFrame(tinyFrame, 0, -1, 1, W, H, PIVOT_X, PIVOT_Y, PIVOT_Y - 50, 60);
  let prevTinyY = -Infinity;
  for (let y = PIVOT_Y - 120; y <= PIVOT_Y + 40; y += 4) {
    projectBody6DofPoint(tinyFrame, PIVOT_X, y, outA);
    assert.ok(outA[1] > prevTinyY, `tiny-span fold-over at y=${y}: ${outA[1]} <= ${prevTinyY}`);
    prevTinyY = outA[1];
  }
});

test('mirrorParams negates ParamBodyPosX while preserving ParamBodyPosY and ParamBodyPosZ', () => {
  const src = {
    ...createDefaultParams(),
    ParamBodyPosX: 0.65,
    ParamBodyPosY: -0.4,
    ParamBodyPosZ: 0.8,
  };
  const out = createDefaultParams();
  mirrorParams(src, out);

  assert.equal(out.ParamBodyPosX, -0.65);
  assert.equal(out.ParamBodyPosY, -0.4);
  assert.equal(out.ParamBodyPosZ, 0.8);
});

test('OBS_PARAM_ORDER includes and round-trips ParamBodyPosX/Y/Z cleanly', () => {
  assert.ok(OBS_PARAM_ORDER.includes('ParamBodyPosX'));
  assert.ok(OBS_PARAM_ORDER.includes('ParamBodyPosY'));
  assert.ok(OBS_PARAM_ORDER.includes('ParamBodyPosZ'));

  const input = {
    ...createDefaultParams(),
    ParamBodyPosX: -0.425,
    ParamBodyPosY: 0.3125,
    ParamBodyPosZ: 0.775,
  };
  const encoded = encodeParamValues(input);
  const decoded = decodeParamValues(encoded);
  assert.equal(decoded.ParamBodyPosX, -0.425);
  assert.equal(decoded.ParamBodyPosY, 0.3125);
  assert.equal(decoded.ParamBodyPosZ, 0.775);
});

test('Live2DPhysicsEngine drives natural inertial follow-through from 6DoF X/Y/Z velocity without static tilt drift', () => {
  const base = createDefaultParams();
  const ramp = (engine, key, targetVal, frames = 5) => {
    let out = engine.update(1 / 60, base, TEST_PHYSICS_CONFIG, false);
    for (let i = 1; i <= frames; i++) {
      out = engine.update(1 / 60, { ...base, [key]: (targetVal * i) / frames }, TEST_PHYSICS_CONFIG, false);
    }
    return out;
  };

  // 1. Rapid rightward shift (+ParamBodyPosX) creates negative (-X) lag in hair, cloth, tail, and bust
  const engX = new Live2DPhysicsEngine();
  const movedX = ramp(engX, 'ParamBodyPosX', 0.85, 5);
  assert.ok(movedX.ParamHairSide1 < -0.05, `expected hair -X lag, got ${movedX.ParamHairSide1}`);
  assert.ok(movedX.ParamSkirtSway < -0.05, `expected skirt -X lag, got ${movedX.ParamSkirtSway}`);
  assert.ok(movedX.ParamTailSway < -0.02, `expected tail -X lag, got ${movedX.ParamTailSway}`);
  assert.ok(movedX.ParamBustX < -0.05, `expected bust -X lag, got ${movedX.ParamBustX}`);

  // Holding static ParamBodyPosX settles back near rest (no permanent gravity tilt)
  const heldRight = { ...base, ParamBodyPosX: 0.85 };
  let settled = movedX;
  for (let i = 0; i < 300; i++) {
    settled = engX.update(1 / 60, heldRight, TEST_PHYSICS_CONFIG, false);
  }
  assert.ok(
    Math.abs(settled.ParamBustX) < 0.02,
    `expected static ParamBodyPosX bust to settle near 0, got ${settled.ParamBustX}`
  );

  // 2. Rapid upward shift (+ParamBodyPosY) drives downward (+Y) bust lag & ear/ahoge bounce
  const engY = new Live2DPhysicsEngine();
  const bobUp = ramp(engY, 'ParamBodyPosY', 0.8, 5);
  assert.ok(bobUp.ParamBustY > 0.05, `expected upward bob bust +Y lag, got ${bobUp.ParamBustY}`);
  assert.ok(bobUp.ParamCatEarBounce > 0.05, `expected upward bob ear bounce, got ${bobUp.ParamCatEarBounce}`);

  // 3. Rapid forward lean (+ParamBodyPosZ) triggers vertical bust/ear/ahoge follow-through symmetrically
  const engZ = new Live2DPhysicsEngine();
  const baselineStatic = new Live2DPhysicsEngine();
  const refStatic = ramp(baselineStatic, 'ParamBodyPosZ', 0, 5);
  const leanFwd = ramp(engZ, 'ParamBodyPosZ', 0.85, 5);
  assert.ok(leanFwd.ParamBustY > 0.04, `expected forward lean bust follow-through, got ${leanFwd.ParamBustY}`);
  assert.ok(leanFwd.ParamCatEarBounce > 0.03, `expected forward lean ear follow-through, got ${leanFwd.ParamCatEarBounce}`);
  assert.ok(
    Math.abs(leanFwd.ParamHairSide1 - refStatic.ParamHairSide1) < 1e-6,
    'forward lean Z should not yank side hair asymmetrically left/right'
  );

  // 4. Missing or non-finite ParamBodyPos* fields never corrupt physics outputs with NaN
  const engGuard = new Live2DPhysicsEngine();
  const partial = { ...base };
  delete partial.ParamBodyPosX;
  partial.ParamBodyPosY = Number.NaN;
  partial.ParamBodyPosZ = Number.POSITIVE_INFINITY;
  engGuard.update(1 / 60, partial, TEST_PHYSICS_CONFIG, false);
  const guarded = engGuard.update(1 / 60, partial, TEST_PHYSICS_CONFIG, false);
  for (const key of ['ParamHairFront', 'ParamHairSide1', 'ParamAhoge', 'ParamCatEarBounce', 'ParamSkirtSway', 'ParamTailSway', 'ParamBustX', 'ParamBustY']) {
    assert.ok(Number.isFinite(guarded[key]), `expected finite ${key} with non-finite pos inputs, got ${guarded[key]}`);
  }
});
