import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EYE_GAZE_LAYERED,
  DEFAULT_EYE_GAZE_LEGACY,
  LEGACY_STARRY_GAZE_X,
  LEGACY_STARRY_GAZE_Y,
  resolveEyeGazeConfig,
  resolveSideEyeGaze,
  resolveStarryEyeGazeX,
  resolveStarryEyeGazeY,
} from '../src/engine/eyeGazeConfig.ts';
import { mirrorParams } from '../src/stage/castCore.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

test('resolveEyeGazeConfig returns layered defaults for independent-pupil eyes without pack override', () => {
  const layered = resolveEyeGazeConfig(undefined, true);
  assert.equal(layered, DEFAULT_EYE_GAZE_LAYERED);
  assert.equal(layered.highlightMainX, 9.2);
  assert.equal(layered.highlightMainY, 5.8);
  assert.equal(layered.highlightSubX, 5.0);
  assert.equal(layered.highlightSubY, 3.2);
  // Sub-highlight travel stays tightly coupled to the layered outer iris
  assert.ok(Math.abs(layered.highlightSubX - layered.irisX) < 1.0);
  assert.ok(Math.abs(layered.highlightSubY - layered.irisDownY) < 1.0);
});

test('resolveEyeGazeConfig preserves legacy defaults for single-iris eyes without pack override', () => {
  const legacy = resolveEyeGazeConfig(undefined, false);
  assert.equal(legacy, DEFAULT_EYE_GAZE_LEGACY);
  assert.equal(legacy.highlightMainX, 10.0);
  assert.equal(legacy.highlightMainY, 6.8);
  assert.equal(legacy.highlightSubX, 9.0);
  assert.equal(legacy.highlightSubY, 6.0);
});

test('resolveEyeGazeConfig prefers explicit pack.json render.eyeGaze override regardless of pupil mode', () => {
  const custom = {
    irisX: 6.0,
    irisUpY: 3.5,
    irisDownY: 4.0,
    pupilX: 11.0,
    pupilUpY: 7.0,
    pupilDownY: 6.0,
    highlightMainX: 8.4,
    highlightMainY: 5.1,
    highlightSubX: 4.2,
    highlightSubY: 2.8,
  };
  assert.equal(resolveEyeGazeConfig(custom, false), custom);
  assert.equal(resolveEyeGazeConfig(custom, true), custom);
});

test('resolveStarryEyeGaze preserves legacy 9.6/6.5 while honoring layered defaults and custom overrides', () => {
  // Legacy single-iris without custom render.eyeGaze keeps original 9.6 / 6.5 travel
  assert.equal(resolveStarryEyeGazeX(undefined, false), LEGACY_STARRY_GAZE_X);
  assert.equal(resolveStarryEyeGazeY(undefined, false), LEGACY_STARRY_GAZE_Y);

  // Layered-pupil without custom render.eyeGaze follows DEFAULT_EYE_GAZE_LAYERED
  assert.equal(resolveStarryEyeGazeX(undefined, true), DEFAULT_EYE_GAZE_LAYERED.highlightMainX);
  assert.equal(resolveStarryEyeGazeY(undefined, true), DEFAULT_EYE_GAZE_LAYERED.highlightMainY);

  // Explicit custom render.eyeGaze overrides both
  const custom = {
    ...DEFAULT_EYE_GAZE_LAYERED,
    highlightMainX: 7.5,
    highlightMainY: 4.5,
  };
  assert.equal(resolveStarryEyeGazeX(custom, false), 7.5);
  assert.equal(resolveStarryEyeGazeY(custom, false), 4.5);
  assert.equal(resolveStarryEyeGazeX(custom, true), 7.5);
  assert.equal(resolveStarryEyeGazeY(custom, true), 4.5);
});

test('resolveSideEyeGaze combines binocular base and per-eye diff within [-1, 1]', () => {
  // Zero diff preserves exact binocular behavior and avoids -0
  assert.ok(Object.is(resolveSideEyeGaze(-0, 0, true), 0));
  assert.ok(Object.is(resolveSideEyeGaze(-0, 0, false), 0));
  assert.equal(resolveSideEyeGaze(0.45, 0, true), 0.45);
  assert.equal(resolveSideEyeGaze(0.45, 0, false), 0.45);

  // Inward convergence (diffX < 0): screen-right eye (_L) shifts left (<0), screen-left eye (_R) shifts right (>0)
  assert.ok(Math.abs(resolveSideEyeGaze(0, -0.35, true) - -0.35) < 1e-9);
  assert.ok(Math.abs(resolveSideEyeGaze(0, -0.35, false) - 0.35) < 1e-9);

  // Asymmetric gaze & hard clamping at +/-1 (staying inside sclera travel bounds)
  assert.equal(resolveSideEyeGaze(0.85, 0.4, true), 1);
  assert.ok(Math.abs(resolveSideEyeGaze(0.85, 0.4, false) - 0.45) < 1e-9);
  assert.equal(resolveSideEyeGaze(-0.85, 0.4, false), -1);

  // Non-finite inputs safely resolve to 0
  assert.equal(resolveSideEyeGaze(Number.NaN, 0.2, true), 0.2);
  assert.equal(resolveSideEyeGaze(0.3, Number.POSITIVE_INFINITY, false), 0.3);
});

test('mirrorParams preserves horizontal eye vergence and mirrors vertical L/R gaze asymmetry', () => {
  const src = createDefaultParams();
  src.ParamEyeBallX = 0.6;
  src.ParamEyeBallY = 0.2;
  src.ParamEyeBallDiffX = -0.15; // L = +0.45, R = +0.75
  src.ParamEyeBallDiffY = 0.12;  // L = +0.32, R = +0.08

  const mirrored = mirrorParams(src, createDefaultParams());

  // Mirroring horizontally swaps eyes and flips X:
  // new L_x = -old R_x = -0.75, new R_x = -old L_x = -0.45
  // new L_y = old R_y = +0.08,  new R_y = old L_y = +0.32
  const oldLX = resolveSideEyeGaze(src.ParamEyeBallX, src.ParamEyeBallDiffX, true);
  const oldRX = resolveSideEyeGaze(src.ParamEyeBallX, src.ParamEyeBallDiffX, false);
  const oldLY = resolveSideEyeGaze(src.ParamEyeBallY, src.ParamEyeBallDiffY, true);
  const oldRY = resolveSideEyeGaze(src.ParamEyeBallY, src.ParamEyeBallDiffY, false);

  const newLX = resolveSideEyeGaze(mirrored.ParamEyeBallX, mirrored.ParamEyeBallDiffX, true);
  const newRX = resolveSideEyeGaze(mirrored.ParamEyeBallX, mirrored.ParamEyeBallDiffX, false);
  const newLY = resolveSideEyeGaze(mirrored.ParamEyeBallY, mirrored.ParamEyeBallDiffY, true);
  const newRY = resolveSideEyeGaze(mirrored.ParamEyeBallY, mirrored.ParamEyeBallDiffY, false);

  assert.ok(Math.abs(newLX - -oldRX) < 1e-9, `expected new L_x=${-oldRX}, got ${newLX}`);
  assert.ok(Math.abs(newRX - -oldLX) < 1e-9, `expected new R_x=${-oldLX}, got ${newRX}`);
  assert.ok(Math.abs(newLY - oldRY) < 1e-9, `expected new L_y=${oldRY}, got ${newLY}`);
  assert.ok(Math.abs(newRY - oldLY) < 1e-9, `expected new R_y=${oldLY}, got ${newRY}`);
  assert.equal(mirrored.ParamEyeBallDiffX, src.ParamEyeBallDiffX);
  assert.equal(mirrored.ParamEyeBallDiffY, -src.ParamEyeBallDiffY);
});
