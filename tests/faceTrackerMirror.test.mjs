import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WebcamFaceTracker,
  mapWebcamBodyPosition,
  mapWebcamHeadAngles,
  matrixToEulerDeg,
  matrixToTranslation,
} from '../src/engine/faceTracker.ts';
import {
  IPhoneVtsTracker,
  hasNonZeroEyeVector,
  mapIphoneEyeGaze,
  mapIphoneBodyPosition,
  mapIphoneHeadAngles,
  wrapAngleDeltaDeg,
} from '../src/engine/iphoneTracker.ts';
import { computeArkitMouthCheekParams } from '../src/engine/arkitMouthCheek.ts';
import { resolveSideEyeGaze } from '../src/engine/eyeGazeConfig.ts';
import { mirrorParams } from '../src/stage/castCore.ts';
import { createDefaultParams, createDefaultTrackingConfig } from '../src/types/live2d.ts';

/**
 * Build a 4x4 column-major rotation + translation matrix R = Rz(roll) * Ry(yaw) * Rx(pitch),
 * matching MediaPipe FaceLandmarker's OpenGL right-handed column-major layout
 * (+X image-right, +Y image-up, +Z toward camera).
 */
function buildColumnMajorTransform(yawDeg, pitchDeg, rollDeg, tx = 0, ty = 0, tz = -40) {
  const rad = Math.PI / 180;
  const x = pitchDeg * rad;
  const y = yawDeg * rad;
  const z = rollDeg * rad;
  const cx = Math.cos(x);
  const sx = Math.sin(x);
  const cy = Math.cos(y);
  const sy = Math.sin(y);
  const cz = Math.cos(z);
  const sz = Math.sin(z);

  const r00 = cz * cy;
  const r01 = cz * sy * sx - sz * cx;
  const r02 = cz * sy * cx + sz * sx;
  const r10 = sz * cy;
  const r11 = sz * sy * sx + cz * cx;
  const r12 = sz * sy * cx - cz * sx;
  const r20 = -sy;
  const r21 = cy * sx;
  const r22 = cy * cx;

  // Column-major: col 0, col 1, col 2, col 3
  return new Float32Array([
    r00, r10, r20, 0,
    r01, r11, r21, 0,
    r02, r12, r22, 0,
    tx, ty, tz, 1,
  ]);
}

test('matrixToEulerDeg extracts ZYX Euler angles from MediaPipe column-major 4x4 matrices', () => {
  const m = buildColumnMajorTransform(-22, -15, 18, -1.5, 2.0, -45.0);
  const euler = matrixToEulerDeg(m);
  assert.ok(Math.abs(euler.yaw - -22) < 1e-4, `expected yaw -22, got ${euler.yaw}`);
  assert.ok(Math.abs(euler.pitch - -15) < 1e-4, `expected pitch -15, got ${euler.pitch}`);
  assert.ok(Math.abs(euler.roll - 18) < 1e-4, `expected roll 18, got ${euler.roll}`);

  // Singular gimbal-lock branches (yaw = +90 deg and -90 deg)
  for (const gimbalYaw of [90, -90]) {
    const singular = buildColumnMajorTransform(gimbalYaw, -25, 0);
    const sEuler = matrixToEulerDeg(singular);
    assert.ok(
      Math.abs(sEuler.yaw - gimbalYaw) < 1e-4,
      `expected singular yaw ${gimbalYaw}, got ${sEuler.yaw}`
    );
    assert.ok(
      Math.abs(sEuler.pitch - -25) < 1e-4,
      `expected singular pitch -25 at yaw=${gimbalYaw}, got ${sEuler.pitch}`
    );
    assert.equal(sEuler.roll, 0);
  }
});

test('mapWebcamHeadAngles keeps pitch up->up and aligns yaw/roll mirror parity', () => {
  const zeroCal = { yaw: 0, pitch: 0, roll: 0 };

  // In an unflipped webcam (+X image-right, +Y image-up, +Z toward camera):
  // - User looking UP (chin raised): nose tilts toward +Y => Rx(-15) => rawPitch = -15
  const lookUp = matrixToEulerDeg(buildColumnMajorTransform(0, -15, 0));
  // - User turning head toward SCREEN RIGHT: nose turns toward image-left (-X) => Ry(-20) => rawYaw = -20
  const turnRight = matrixToEulerDeg(buildColumnMajorTransform(-20, 0, 0));
  // - User tilting head toward SCREEN RIGHT (right shoulder): top tilts image-left (CCW) => Rz(+20) => rawRoll = +20
  const tiltRight = matrixToEulerDeg(buildColumnMajorTransform(0, 0, 20));

  // Mirror ON (mirror view: screen-right user motion -> screen-right avatar motion)
  const upMirror = mapWebcamHeadAngles(lookUp, zeroCal, 1, true);
  assert.ok(upMirror.pitchDeg > 15, `expected ParamAngleY > 0 when looking up (mirror=true), got ${upMirror.pitchDeg}`);

  const rightMirror = mapWebcamHeadAngles(turnRight, zeroCal, 1, true);
  assert.ok(rightMirror.yawDeg > 20, `expected ParamAngleX > 0 when turning screen-right (mirror=true), got ${rightMirror.yawDeg}`);

  const tiltMirror = mapWebcamHeadAngles(tiltRight, zeroCal, 1, true);
  assert.ok(tiltMirror.rollDeg > 18, `expected ParamAngleZ > 0 when tilting screen-right (mirror=true), got ${tiltMirror.rollDeg}`);

  // Mirror OFF (anatomical/stage view: looking up stays up; yaw & roll flip to avatar's own right = screen left)
  const upDirect = mapWebcamHeadAngles(lookUp, zeroCal, 1, false);
  assert.ok(upDirect.pitchDeg > 15, `expected ParamAngleY > 0 when looking up (mirror=false), got ${upDirect.pitchDeg}`);

  const rightDirect = mapWebcamHeadAngles(turnRight, zeroCal, 1, false);
  assert.ok(rightDirect.yawDeg < -20, `expected ParamAngleX < 0 when turning screen-right (mirror=false), got ${rightDirect.yawDeg}`);

  const tiltDirect = mapWebcamHeadAngles(tiltRight, zeroCal, 1, false);
  assert.ok(tiltDirect.rollDeg < -18, `expected ParamAngleZ < 0 when tilting screen-right (mirror=false), got ${tiltDirect.rollDeg}`);

  // Non-zero calibration stays centered at 0 across mirror toggles and preserves relative deltas
  const neutralPose = matrixToEulerDeg(buildColumnMajorTransform(-4, 6.7, 3));
  for (const mirror of [true, false]) {
    const atNeutral = mapWebcamHeadAngles(neutralPose, neutralPose, 1.15, mirror);
    assert.ok(Math.abs(atNeutral.yawDeg) < 1e-6);
    assert.ok(Math.abs(atNeutral.pitchDeg) < 1e-6);
    assert.ok(Math.abs(atNeutral.rollDeg) < 1e-6);

    const lookedUpFromNeutral = mapWebcamHeadAngles(
      matrixToEulerDeg(buildColumnMajorTransform(-4, -8.3, 3)),
      neutralPose,
      1,
      mirror
    );
    assert.ok(
      lookedUpFromNeutral.pitchDeg > 18,
      `expected calibrated look-up > 0 (mirror=${mirror}), got ${lookedUpFromNeutral.pitchDeg}`
    );
  }
});

test('WebcamFaceTracker.step aligns head X/Y/Z, eye blink, eye gaze, and mouth X across mirror modes', () => {
  function runFrame(mirror) {
    const tracker = new WebcamFaceTracker();
    // User facing screen: turns head screen-right (Ry -20), looks up (Rx -15),
    // tilts head toward right shoulder (Rz +15), winks right eye, glances right, shifts mouth right.
    const matrixData = buildColumnMajorTransform(-20, -15, 15);
    const categories = [
      { categoryName: 'eyeBlinkRight', score: 0.9 },
      { categoryName: 'eyeBlinkLeft', score: 0.0 },
      { categoryName: 'eyeLookOutRight', score: 0.6 },
      { categoryName: 'eyeLookInLeft', score: 0.6 },
      { categoryName: 'mouthRight', score: 0.7 },
      { categoryName: 'mouthLeft', score: 0.0 },
      { categoryName: 'browOuterUpRight', score: 0.8 },
      { categoryName: 'browOuterUpLeft', score: 0.0 },
    ];
    tracker.running = true;
    tracker.video = { readyState: 4, videoWidth: 640, videoHeight: 480, currentTime: 1.0 };
    tracker.landmarker = {
      detectForVideo: () => ({
        faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
        faceBlendshapes: [{ categories }],
        facialTransformationMatrixes: [{ rows: 4, columns: 4, data: matrixData }],
      }),
    };

    const cfg = createDefaultTrackingConfig({
      mode: 'webcam',
      mirror,
      headSensitivity: 1,
      eyeSensitivity: 1,
      mouthSensitivity: 1,
    });
    return tracker.step(cfg);
  }

  const mirrored = runFrame(true);
  assert.ok(mirrored.params, 'expected tracked params');
  assert.ok(mirrored.params.ParamAngleX > 0, `mirror=true yaw should turn screen-right, got ${mirrored.params.ParamAngleX}`);
  assert.ok(mirrored.params.ParamAngleY > 0, `mirror=true pitch should look up, got ${mirrored.params.ParamAngleY}`);
  assert.ok(mirrored.params.ParamAngleZ > 0, `mirror=true roll should tilt screen-right, got ${mirrored.params.ParamAngleZ}`);
  assert.ok(mirrored.params.ParamBodyAngleX > 0);
  assert.ok(mirrored.params.ParamBodyAngleY > 0);
  assert.ok(mirrored.params.ParamBodyAngleZ > 0);
  assert.ok(mirrored.params.ParamEyeLOpen < 0.2 && mirrored.params.ParamEyeROpen > 0.9, 'mirror=true right wink closes screen-right eye (EyeL)');
  assert.ok(mirrored.params.ParamEyeBallX > 0.5, `mirror=true right gaze should look screen-right, got ${mirrored.params.ParamEyeBallX}`);
  assert.ok(mirrored.params.ParamMouthX > 0.5, `mirror=true right mouth should shift screen-right, got ${mirrored.params.ParamMouthX}`);
  assert.ok(mirrored.params.ParamBrowLY > mirrored.params.ParamBrowRY, 'mirror=true right brow raises screen-right brow (BrowL)');

  const direct = runFrame(false);
  assert.ok(direct.params, 'expected tracked params');
  assert.ok(direct.params.ParamAngleX < 0, `mirror=false yaw should turn screen-left, got ${direct.params.ParamAngleX}`);
  assert.ok(direct.params.ParamAngleY > 0, `mirror=false pitch should still look up, got ${direct.params.ParamAngleY}`);
  assert.ok(direct.params.ParamAngleZ < 0, `mirror=false roll should tilt screen-left, got ${direct.params.ParamAngleZ}`);
  assert.ok(direct.params.ParamEyeROpen < 0.2 && direct.params.ParamEyeLOpen > 0.9, 'mirror=false right wink closes avatar right eye (EyeR)');
  assert.ok(direct.params.ParamEyeBallX < -0.5, `mirror=false right gaze should look screen-left, got ${direct.params.ParamEyeBallX}`);
  assert.ok(direct.params.ParamMouthX < -0.5, `mirror=false right mouth should shift screen-left, got ${direct.params.ParamMouthX}`);
  assert.ok(direct.params.ParamBrowRY > direct.params.ParamBrowLY, 'mirror=false right brow raises avatar right brow (BrowR)');
});

test('WebcamFaceTracker.calibrateNeutral keeps neutral centered across mirror toggle', () => {
  const tracker = new WebcamFaceTracker();
  const neutralMatrix = buildColumnMajorTransform(-5, 7, 4);
  let frameTime = 1.0;
  let activeMatrix = neutralMatrix;
  tracker.running = true;
  tracker.video = {
    readyState: 4,
    videoWidth: 640,
    videoHeight: 480,
    get currentTime() {
      return frameTime;
    },
  };
  tracker.landmarker = {
    detectForVideo: () => ({
      faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
      faceBlendshapes: [{ categories: [] }],
      facialTransformationMatrixes: [{ rows: 4, columns: 4, data: activeMatrix }],
    }),
  };

  const mirrorOn = createDefaultTrackingConfig({ mode: 'webcam', mirror: true, headSensitivity: 1 });
  const mirrorOff = createDefaultTrackingConfig({ mode: 'webcam', mirror: false, headSensitivity: 1 });

  tracker.step(mirrorOn);
  tracker.calibrateNeutral();
  tracker.filters.clear();

  frameTime = 2.0;
  const zeroMirror = tracker.step(mirrorOn);
  assert.ok(Math.abs(zeroMirror.telemetry.headYaw) < 1e-6);
  assert.ok(Math.abs(zeroMirror.telemetry.headPitch) < 1e-6);
  assert.ok(Math.abs(zeroMirror.telemetry.headRoll) < 1e-6);
  assert.ok(Math.abs(zeroMirror.params.ParamAngleX) < 1e-6);
  assert.ok(Math.abs(zeroMirror.params.ParamAngleY) < 1e-6);
  assert.ok(Math.abs(zeroMirror.params.ParamAngleZ) < 1e-6);

  frameTime = 3.0;
  const zeroDirect = tracker.step(mirrorOff);
  assert.ok(Math.abs(zeroDirect.telemetry.headYaw) < 1e-6);
  assert.ok(Math.abs(zeroDirect.telemetry.headPitch) < 1e-6);
  assert.ok(Math.abs(zeroDirect.telemetry.headRoll) < 1e-6);
  assert.ok(Math.abs(zeroDirect.params.ParamAngleX) < 1e-6);
  assert.ok(Math.abs(zeroDirect.params.ParamAngleY) < 1e-6);
  assert.ok(Math.abs(zeroDirect.params.ParamAngleZ) < 1e-6);

  // Looking up relative to calibrated posture stays positive regardless of mirror
  activeMatrix = buildColumnMajorTransform(-5, -8, 4);
  frameTime = 4.0;
  const upMirror = tracker.step(mirrorOn);
  assert.ok(upMirror.telemetry.headPitch > 15, `expected calibrated pitch up > 0, got ${upMirror.telemetry.headPitch}`);
  assert.ok(upMirror.params.ParamAngleY > 0, `expected smoothed calibrated ParamAngleY > 0, got ${upMirror.params.ParamAngleY}`);
});

test('mapIphoneHeadAngles keeps pitch up->up, aligns yaw/roll mirror parity, and wraps 0/360 deltas', () => {
  const zeroCal = { yaw: 0, pitch: 0, roll: 0 };

  // Official VTube Studio iOS UDP convention (DenchiSoft VTubeStudioReceiveDataExample.cs):
  // - Looking UP -> Rotation.y < 0
  // - Turning head toward SCREEN RIGHT -> Rotation.x > 0
  // - Tilting head toward SCREEN RIGHT (right shoulder) -> Rotation.z < 0
  const lookUp = { yaw: 0, pitch: -15, roll: 0 };
  const turnRight = { yaw: 20, pitch: 0, roll: 0 };
  const tiltRight = { yaw: 0, pitch: 0, roll: -15 };

  // Mirror ON (screen-right user motion -> screen-right avatar motion)
  const upMirror = mapIphoneHeadAngles(lookUp, zeroCal, 1, true);
  assert.ok(upMirror.pitchDeg > 15, `expected ParamAngleY > 0 when looking up (mirror=true), got ${upMirror.pitchDeg}`);

  const rightMirror = mapIphoneHeadAngles(turnRight, zeroCal, 1, true);
  assert.ok(rightMirror.yawDeg > 20, `expected ParamAngleX > 0 when turning screen-right (mirror=true), got ${rightMirror.yawDeg}`);

  const tiltMirror = mapIphoneHeadAngles(tiltRight, zeroCal, 1, true);
  assert.ok(tiltMirror.rollDeg > 14, `expected ParamAngleZ > 0 when tilting screen-right (mirror=true), got ${tiltMirror.rollDeg}`);

  // Mirror OFF (stage/anatomical view: looking up stays up; yaw & roll flip to screen-left)
  const upDirect = mapIphoneHeadAngles(lookUp, zeroCal, 1, false);
  assert.ok(upDirect.pitchDeg > 15, `expected ParamAngleY > 0 when looking up (mirror=false), got ${upDirect.pitchDeg}`);

  const rightDirect = mapIphoneHeadAngles(turnRight, zeroCal, 1, false);
  assert.ok(rightDirect.yawDeg < -20, `expected ParamAngleX < 0 when turning screen-right (mirror=false), got ${rightDirect.yawDeg}`);

  const tiltDirect = mapIphoneHeadAngles(tiltRight, zeroCal, 1, false);
  assert.ok(tiltDirect.rollDeg < -14, `expected ParamAngleZ < 0 when tilting screen-right (mirror=false), got ${tiltDirect.rollDeg}`);

  // 0/360 degree seam wrap, signed-zero normalization, & non-finite safety
  assert.equal(wrapAngleDeltaDeg(2 - 358), 4);
  assert.equal(wrapAngleDeltaDeg(358 - 2), -4);
  assert.equal(wrapAngleDeltaDeg(180), -180);
  assert.equal(wrapAngleDeltaDeg(-180), -180);
  assert.equal(wrapAngleDeltaDeg(Number.NaN), 0);

  const zeroNeutral = mapIphoneHeadAngles(zeroCal, zeroCal, 1, true);
  assert.ok(Object.is(zeroNeutral.yawDeg, 0), 'neutral yawDeg should be +0, not -0');
  assert.ok(Object.is(zeroNeutral.pitchDeg, 0), 'neutral pitchDeg should be +0, not -0');
  assert.ok(Object.is(zeroNeutral.rollDeg, 0), 'neutral rollDeg should be +0, not -0');

  const seamCal = { yaw: 358, pitch: 3, roll: 357 };
  const wrappedTurnRight = mapIphoneHeadAngles({ yaw: 6, pitch: 355, roll: 351 }, seamCal, 1, true);
  assert.ok(Math.abs(wrappedTurnRight.yawDeg - 8 * 1.05) < 1e-6);
  assert.ok(Math.abs(wrappedTurnRight.pitchDeg - 8 * 1.05) < 1e-6);
  assert.ok(Math.abs(wrappedTurnRight.rollDeg - 6) < 1e-6);
});

test('IPhoneVtsTracker.step aligns head X/Y/Z, body lean, eyes, brows, gaze, and mouth across mirror modes', () => {
  function runIphoneFrame(mirror) {
    const tracker = new IPhoneVtsTracker();
    tracker.status = { ...tracker.getStatus(), connected: true, receiving: true };
    tracker.lastPacketMs = performance.now();
    // VTube Studio iOS UDP convention:
    // - User turns head screen-right (Rotation.x > 0), looks up (Rotation.y < 0),
    //   tilts toward right shoulder (Rotation.z < 0), shifts right (Position.x < 0).
    // - Sided ARKit blendshapes arrive in front-camera image perspective (swapped relative to user anatomy):
    //   winking/smiling/raising brow on user's right side (screen-right) drives *Left,
    //   glancing screen-right drives EyeLookOutLeft + EyeLookInRight, shifting mouth right drives MouthLeft.
    tracker.latestPacket = {
      timestamp: Date.now(),
      hotkey: -1,
      faceFound: true,
      rotation: { x: 20, y: -15, z: -15 },
      position: { x: -2, y: 0, z: 0 },
      eyeLeft: { x: 0, y: 0, z: 0 },
      eyeRight: { x: 0, y: 0, z: 0 },
      blendShapes: {
        eyeBlinkLeft: 0.9,
        eyeBlinkRight: 0.0,
        eyeWideLeft: 0.0,
        eyeWideRight: 0.5,
        eyeSquintLeft: 0.8,
        eyeSquintRight: 0.0,
        mouthSmileLeft: 0.8,
        mouthSmileRight: 0.0,
        eyeLookOutLeft: 0.6,
        eyeLookInRight: 0.6,
        mouthLeft: 0.7,
        mouthRight: 0.0,
        browOuterUpLeft: 0.8,
        browOuterUpRight: 0.0,
        browDownLeft: 0.0,
        browDownRight: 0.7,
      },
      pps: 60,
    };
    const cfg = createDefaultTrackingConfig({
      mode: 'webcam',
      mirror,
      headSensitivity: 1,
      eyeSensitivity: 1,
      mouthSensitivity: 1,
    });
    return tracker.step(cfg);
  }

  const mirrored = runIphoneFrame(true);
  assert.ok(mirrored.params);
  assert.ok(mirrored.params.ParamAngleX > 20, `mirror=true iPhone yaw should turn screen-right, got ${mirrored.params.ParamAngleX}`);
  assert.ok(mirrored.params.ParamAngleY > 15, `mirror=true iPhone pitch should look up, got ${mirrored.params.ParamAngleY}`);
  assert.ok(mirrored.params.ParamAngleZ > 14, `mirror=true iPhone roll should tilt screen-right, got ${mirrored.params.ParamAngleZ}`);
  // Yaw and Position.x both reinforce rightward body lean instead of opposing each other
  assert.ok(mirrored.params.ParamBodyAngleX > 8, `mirror=true iPhone body X should combine yaw + posLeanX rightward, got ${mirrored.params.ParamBodyAngleX}`);
  assert.ok(mirrored.params.ParamBodyAngleY > 3);
  assert.ok(mirrored.params.ParamBodyAngleZ > 6);
  assert.ok(mirrored.params.ParamEyeLOpen < 0.2 && mirrored.params.ParamEyeROpen > 1.05, 'mirror=true right wink closes screen-right eye (EyeL) while left wide opens screen-left eye (EyeR)');
  assert.ok(mirrored.params.ParamEyeLSmile > mirrored.params.ParamEyeRSmile, 'mirror=true right smile raises screen-right eye smile (EyeLSmile)');
  assert.ok(mirrored.params.ParamEyeBallX > 0.5, `mirror=true iPhone gaze should look screen-right, got ${mirrored.params.ParamEyeBallX}`);
  assert.ok(mirrored.params.ParamMouthX > 0.5, `mirror=true iPhone mouth should shift screen-right, got ${mirrored.params.ParamMouthX}`);
  assert.ok(mirrored.params.ParamBrowLY > mirrored.params.ParamBrowRY, 'mirror=true right brow raises screen-right brow (BrowL)');
  assert.ok(mirrored.params.ParamBrowRAngle < -0.5 && Math.abs(mirrored.params.ParamBrowLAngle) < 1e-6, 'mirror=true left brow furrow lowers screen-left brow angle (BrowRAngle)');
  assert.ok(mirrored.params.ParamBrowLForm > mirrored.params.ParamBrowRForm);
  // Telemetry matches anatomical L/R (user winked right eye -> eyeBlinkR = 0.9, eyeBlinkL = 0)
  assert.equal(mirrored.telemetry.eyeBlinkR, 0.9);
  assert.equal(mirrored.telemetry.eyeBlinkL, 0.0);

  const direct = runIphoneFrame(false);
  assert.ok(direct.params);
  assert.ok(direct.params.ParamAngleX < -20, `mirror=false iPhone yaw should turn screen-left, got ${direct.params.ParamAngleX}`);
  assert.ok(direct.params.ParamAngleY > 15, `mirror=false iPhone pitch should still look up, got ${direct.params.ParamAngleY}`);
  assert.ok(direct.params.ParamAngleZ < -14, `mirror=false iPhone roll should tilt screen-left, got ${direct.params.ParamAngleZ}`);
  assert.ok(direct.params.ParamBodyAngleX < -8);
  assert.ok(direct.params.ParamBodyAngleY > 3);
  assert.ok(direct.params.ParamBodyAngleZ < -6);
  assert.ok(direct.params.ParamEyeROpen < 0.2 && direct.params.ParamEyeLOpen > 1.05, 'mirror=false right wink closes avatar right eye (EyeR) while left wide opens avatar left eye (EyeL)');
  assert.ok(direct.params.ParamEyeRSmile > direct.params.ParamEyeLSmile);
  assert.ok(direct.params.ParamEyeBallX < -0.5, `mirror=false iPhone gaze should look screen-left, got ${direct.params.ParamEyeBallX}`);
  assert.ok(direct.params.ParamMouthX < -0.5, `mirror=false iPhone mouth should shift screen-left, got ${direct.params.ParamMouthX}`);
  assert.ok(direct.params.ParamBrowRY > direct.params.ParamBrowLY, 'mirror=false right brow raises avatar right brow (BrowR)');
  assert.ok(direct.params.ParamBrowLAngle < -0.5 && Math.abs(direct.params.ParamBrowRAngle) < 1e-6, 'mirror=false left brow furrow lowers avatar left brow angle (BrowLAngle)');
  assert.ok(direct.params.ParamBrowRForm > direct.params.ParamBrowLForm);
});

test('IPhoneVtsTracker.calibrateNeutral keeps neutral centered across mirror toggle and 0/360 wrap', () => {
  const tracker = new IPhoneVtsTracker();
  tracker.status = { ...tracker.getStatus(), connected: true, receiving: true };
  const makePacket = (rotation, posX = 0) => ({
    timestamp: Date.now(),
    hotkey: -1,
    faceFound: true,
    rotation,
    position: { x: posX, y: 0, z: 0 },
    eyeLeft: { x: 0, y: 0, z: 0 },
    eyeRight: { x: 0, y: 0, z: 0 },
    blendShapes: {},
    pps: 60,
  });

  const mirrorOn = createDefaultTrackingConfig({ mode: 'webcam', mirror: true, headSensitivity: 1 });
  const mirrorOff = createDefaultTrackingConfig({ mode: 'webcam', mirror: false, headSensitivity: 1 });

  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makePacket({ x: 357, y: 4, z: 356 }, -1.5);
  tracker.step(mirrorOn);
  tracker.calibrateNeutral();
  tracker.filters.clear();

  for (const cfg of [mirrorOn, mirrorOff]) {
    tracker.lastPacketMs = performance.now();
    const zeroed = tracker.step(cfg);
    assert.ok(Object.is(zeroed.telemetry.headYaw, 0));
    assert.ok(Object.is(zeroed.telemetry.headPitch, 0));
    assert.ok(Object.is(zeroed.telemetry.headRoll, 0));
    assert.ok(Math.abs(zeroed.params.ParamAngleX) < 1e-6);
    assert.ok(Math.abs(zeroed.params.ParamAngleY) < 1e-6);
    assert.ok(Math.abs(zeroed.params.ParamAngleZ) < 1e-6);
    assert.ok(Math.abs(zeroed.params.ParamBodyAngleX) < 1e-6);
    assert.ok(Math.abs(zeroed.params.ParamBodyAngleY) < 1e-6);
    assert.ok(Math.abs(zeroed.params.ParamBodyAngleZ) < 1e-6);
  }

  // Turn +8 deg right (357 -> 5 across 0/360) and look 10 deg up (4 -> 354 across 0/360)
  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makePacket({ x: 5, y: 354, z: 356 }, -1.5);
  const movedMirror = tracker.step(mirrorOn);
  assert.ok(movedMirror.telemetry.headYaw > 8, `expected wrapped right yaw > 8, got ${movedMirror.telemetry.headYaw}`);
  assert.ok(movedMirror.telemetry.headPitch > 10, `expected wrapped look-up pitch > 10, got ${movedMirror.telemetry.headPitch}`);
  assert.ok(movedMirror.params.ParamAngleX > 0);
  assert.ok(movedMirror.params.ParamAngleY > 0);
  assert.ok(movedMirror.params.ParamBodyAngleX > 0);

  // Toggling mirror off flips wrapped yaw/bodyX while preserving upward pitch
  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  const movedDirect = tracker.step(mirrorOff);
  assert.ok(movedDirect.telemetry.headYaw < -8, `expected mirror=false wrapped yaw < -8, got ${movedDirect.telemetry.headYaw}`);
  assert.ok(movedDirect.telemetry.headPitch > 10, `expected mirror=false wrapped pitch > 10, got ${movedDirect.telemetry.headPitch}`);
  assert.ok(movedDirect.params.ParamAngleX < 0);
  assert.ok(movedDirect.params.ParamAngleY > 0);
  assert.ok(movedDirect.params.ParamBodyAngleX < 0);
});

test('WebcamFaceTracker suppresses closed-mouth smile leakage via mouthClose and deadzone', () => {
  function runWebcamMouth(categories) {
    const tracker = new WebcamFaceTracker();
    tracker.running = true;
    tracker.video = { readyState: 4, videoWidth: 640, videoHeight: 480, currentTime: 1.0 };
    tracker.landmarker = {
      detectForVideo: () => ({
        faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
        faceBlendshapes: [{ categories }],
        facialTransformationMatrixes: [{ rows: 4, columns: 4, data: buildColumnMajorTransform(0, 0, 0) }],
      }),
    };
    const cfg = createDefaultTrackingConfig({ mode: 'webcam', mirror: true, mouthSensitivity: 1 });
    return tracker.step(cfg);
  }

  // Closed-lip smile with slight MediaPipe jawOpen noise stays sealed
  const closedSmile = runWebcamMouth([
    { categoryName: 'jawOpen', score: 0.14 },
    { categoryName: 'mouthClose', score: 0.25 },
    { categoryName: 'mouthSmileLeft', score: 0.7 },
    { categoryName: 'mouthSmileRight', score: 0.7 },
  ]);
  assert.equal(closedSmile.params.ParamMouthOpenY, 0);
  assert.equal(closedSmile.telemetry.jawOpen, 0);

  // Small resting jawOpen jitter below deadzone stays at 0
  const restingJitter = runWebcamMouth([{ categoryName: 'jawOpen', score: 0.03 }]);
  assert.equal(restingJitter.params.ParamMouthOpenY, 0);

  // Clear open mouth still responds cleanly
  const openSpeech = runWebcamMouth([
    { categoryName: 'jawOpen', score: 0.45 },
    { categoryName: 'mouthClose', score: 0.02 },
  ]);
  assert.ok(openSpeech.params.ParamMouthOpenY > 0.7, `expected open mouth > 0.7, got ${openSpeech.params.ParamMouthOpenY}`);

  // Neutral calibration + mouthClose keep closed smiles sealed while wide open speech still opens
  const calTracker = new WebcamFaceTracker();
  let frameTime = 1.0;
  let activeCats = [
    { categoryName: 'jawOpen', score: 0.08 },
    { categoryName: 'mouthClose', score: 0.05 },
  ];
  calTracker.running = true;
  calTracker.video = {
    readyState: 4,
    videoWidth: 640,
    videoHeight: 480,
    get currentTime() {
      return frameTime;
    },
  };
  calTracker.landmarker = {
    detectForVideo: () => ({
      faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
      faceBlendshapes: [{ categories: activeCats }],
      facialTransformationMatrixes: [{ rows: 4, columns: 4, data: buildColumnMajorTransform(0, 0, 0) }],
    }),
  };
  const cfg = createDefaultTrackingConfig({ mode: 'webcam', mirror: true, mouthSensitivity: 1 });
  calTracker.step(cfg);
  calTracker.calibrateNeutral();
  calTracker.filters.clear();

  frameTime = 2.0;
  activeCats = [
    { categoryName: 'jawOpen', score: 0.16 },
    { categoryName: 'mouthClose', score: 0.2 },
  ];
  assert.equal(calTracker.step(cfg).params.ParamMouthOpenY, 0);

  calTracker.filters.clear();
  frameTime = 3.0;
  activeCats = [
    { categoryName: 'jawOpen', score: 0.48 },
    { categoryName: 'mouthClose', score: 0.0 },
  ];
  assert.ok(calTracker.step(cfg).params.ParamMouthOpenY > 0.7);
});

test('Webcam and iPhone trackers align bilateral cheekSquint, lateral jaw, mouthStretch, and mouthDimple', () => {
  function runWebcamShapes(blendShapes, mirror = true) {
    const tracker = new WebcamFaceTracker();
    tracker.running = true;
    tracker.video = { readyState: 4, videoWidth: 640, videoHeight: 480, currentTime: 1.0 };
    const categories = Object.entries(blendShapes).map(([categoryName, score]) => ({
      categoryName,
      score,
    }));
    tracker.landmarker = {
      detectForVideo: () => ({
        faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
        faceBlendshapes: [{ categories }],
        facialTransformationMatrixes: [{ rows: 4, columns: 4, data: buildColumnMajorTransform(0, 0, 0) }],
      }),
    };
    const cfg = createDefaultTrackingConfig({ mode: 'webcam', mirror, mouthSensitivity: 1 });
    return tracker.step(cfg).params;
  }

  function runIphoneShapes(blendShapes, mirror = true) {
    const tracker = new IPhoneVtsTracker();
    tracker.status = { ...tracker.getStatus(), connected: true, receiving: true };
    tracker.lastPacketMs = performance.now();
    tracker.latestPacket = {
      timestamp: Date.now(),
      hotkey: -1,
      faceFound: true,
      rotation: { x: 0, y: 0, z: 0 },
      position: { x: 0, y: 0, z: 0 },
      eyeLeft: { x: 0, y: 0, z: 0 },
      eyeRight: { x: 0, y: 0, z: 0 },
      blendShapes,
      pps: 60,
    };
    const cfg = createDefaultTrackingConfig({ mode: 'webcam', mirror, mouthSensitivity: 1 });
    return tracker.step(cfg).params;
  }

  // 1. Bilateral cheekSquint symmetry on ParamCheek & sided reinforcement on ParamEye*Smile
  const camCheekNeutral = runWebcamShapes({});
  const camCheekL = runWebcamShapes({ cheekSquintLeft: 0.8 }, true);
  const camCheekR = runWebcamShapes({ cheekSquintRight: 0.8 }, true);
  assert.ok(camCheekL.ParamCheek > camCheekNeutral.ParamCheek + 0.08);
  assert.ok(
    Math.abs(camCheekL.ParamCheek - camCheekR.ParamCheek) < 1e-6,
    `webcam ParamCheek must be symmetric for L vs R cheekSquint (${camCheekL.ParamCheek} vs ${camCheekR.ParamCheek})`
  );
  // MediaPipe anatomical right cheek squint maps to screen-right (EyeLSmile) under mirror=true
  assert.ok(camCheekR.ParamEyeLSmile > camCheekR.ParamEyeRSmile);
  const camCheekRDirect = runWebcamShapes({ cheekSquintRight: 0.8 }, false);
  assert.ok(camCheekRDirect.ParamEyeRSmile > camCheekRDirect.ParamEyeLSmile);

  const iosCheekNeutral = runIphoneShapes({});
  const iosCheekL = runIphoneShapes({ cheekSquintLeft: 0.8 }, true);
  const iosCheekR = runIphoneShapes({ cheekSquintRight: 0.8 }, true);
  assert.ok(iosCheekL.ParamCheek > iosCheekNeutral.ParamCheek + 0.08);
  assert.ok(
    Math.abs(iosCheekL.ParamCheek - iosCheekR.ParamCheek) < 1e-6,
    `iPhone ParamCheek must be symmetric for L vs R cheekSquint (${iosCheekL.ParamCheek} vs ${iosCheekR.ParamCheek})`
  );
  // VTS iOS image-side cheekSquintLeft (user's screen-right) maps to EyeLSmile under mirror=true
  assert.ok(iosCheekL.ParamEyeLSmile > iosCheekL.ParamEyeRSmile);
  const iosCheekLDirect = runIphoneShapes({ cheekSquintLeft: 0.8 }, false);
  assert.ok(iosCheekLDirect.ParamEyeRSmile > iosCheekLDirect.ParamEyeLSmile);

  // 2. Lateral jawLeft / jawRight drives ParamMouthX with source-specific handedness & mirror parity
  const camJawRightMirror = runWebcamShapes({ jawRight: 0.65 }, true);
  const camJawRightDirect = runWebcamShapes({ jawRight: 0.65 }, false);
  const camJawLeftMirror = runWebcamShapes({ jawLeft: 0.65 }, true);
  assert.ok(camJawRightMirror.ParamMouthX > 0.25, `mirror=true webcam jawRight should shift screen-right, got ${camJawRightMirror.ParamMouthX}`);
  assert.ok(camJawRightDirect.ParamMouthX < -0.25, `mirror=false webcam jawRight should shift screen-left, got ${camJawRightDirect.ParamMouthX}`);
  assert.ok(camJawLeftMirror.ParamMouthX < -0.25, `mirror=true webcam jawLeft should shift screen-left, got ${camJawLeftMirror.ParamMouthX}`);
  assert.ok(Object.is(runWebcamShapes({ jawRight: 0.03 }, false).ParamMouthX, 0), 'tiny webcam jaw noise stays +0');

  // Under VTS iOS swapped naming, shifting jaw toward screen-right emits jawLeft
  const iosJawRightMirror = runIphoneShapes({ jawLeft: 0.65 }, true);
  const iosJawRightDirect = runIphoneShapes({ jawLeft: 0.65 }, false);
  const iosJawLeftMirror = runIphoneShapes({ jawRight: 0.65 }, true);
  assert.ok(iosJawRightMirror.ParamMouthX > 0.25, `mirror=true iPhone jawLeft should shift screen-right, got ${iosJawRightMirror.ParamMouthX}`);
  assert.ok(iosJawRightDirect.ParamMouthX < -0.25, `mirror=false iPhone jawLeft should shift screen-left, got ${iosJawRightDirect.ParamMouthX}`);
  assert.ok(iosJawLeftMirror.ParamMouthX < -0.25, `mirror=true iPhone jawRight should shift screen-left, got ${iosJawLeftMirror.ParamMouthX}`);
  assert.ok(Object.is(runIphoneShapes({ jawLeft: 0.015 }, false).ParamMouthX, 0), 'tiny iPhone jaw noise stays +0');

  // 2b. iPhone mouthClose parity stays intact
  const iosClosedSmile = runIphoneShapes({ jawOpen: 0.16, mouthClose: 0.28, mouthSmileLeft: 0.7, mouthSmileRight: 0.7 });
  const iosOpenSpeech = runIphoneShapes({ jawOpen: 0.5, mouthClose: 0.0 });
  assert.equal(iosClosedSmile.ParamMouthOpenY, 0);
  assert.ok(iosOpenSpeech.ParamMouthOpenY > 0.7);

  // 3. mouthStretch* and mouthDimple* widen/lift ParamMouthForm without disturbing neutral, frowns, or non-smiling squints
  const camStretch = runWebcamShapes({ mouthStretchLeft: 0.7, mouthStretchRight: 0.7 });
  const camDimpleNoise = runWebcamShapes({ mouthDimpleLeft: 0.08, mouthDimpleRight: 0.08 });
  const camDimpleClear = runWebcamShapes({ mouthDimpleLeft: 0.65, mouthDimpleRight: 0.65 });
  assert.ok(camStretch.ParamMouthForm > 0.18, `expected webcam mouthStretch to lift ParamMouthForm, got ${camStretch.ParamMouthForm}`);
  assert.equal(camDimpleNoise.ParamMouthForm, 0, 'low-SNR webcam dimple noise should be deadzoned');
  assert.ok(camDimpleClear.ParamMouthForm > 0.06, `expected clear webcam dimple to lift ParamMouthForm, got ${camDimpleClear.ParamMouthForm}`);

  const iosNeutral = runIphoneShapes({});
  const iosStretch = runIphoneShapes({ mouthStretchLeft: 0.7, mouthStretchRight: 0.7 });
  const iosDimple = runIphoneShapes({ mouthDimpleLeft: 0.65, mouthDimpleRight: 0.65 });
  assert.ok(iosStretch.ParamMouthForm > iosNeutral.ParamMouthForm + 0.2);
  assert.ok(iosDimple.ParamMouthForm > iosNeutral.ParamMouthForm + 0.1);

  // Co-activated mouthStretch / mouthDimple must not weaken a strong sad frown
  const camFrownPure = runWebcamShapes({ mouthFrownLeft: 0.75, mouthFrownRight: 0.75 });
  const camFrownWithStretch = runWebcamShapes({
    mouthFrownLeft: 0.75,
    mouthFrownRight: 0.75,
    mouthStretchLeft: 0.6,
    mouthStretchRight: 0.6,
    mouthDimpleLeft: 0.5,
    mouthDimpleRight: 0.5,
  });
  assert.equal(camFrownWithStretch.ParamMouthForm, camFrownPure.ParamMouthForm);

  // Non-smiling glare/squint on webcam must stay below renderer's 0.76 closed-smile threshold
  const camGlareSquint = runWebcamShapes({
    eyeSquintLeft: 0.9,
    eyeSquintRight: 0.9,
    cheekSquintLeft: 0.7,
    cheekSquintRight: 0.7,
  });
  assert.ok(camGlareSquint.ParamEyeLSmile < 0.76 && camGlareSquint.ParamEyeRSmile < 0.76);

  // 4. Direct helper guards against non-finite, negative, and out-of-range calibration values
  const sanitized = computeArkitMouthCheekParams({
    profile: 'webcam',
    blendShapes: {
      jawOpen: Number.NaN,
      mouthClose: -0.4,
      jawRight: Number.POSITIVE_INFINITY,
      mouthStretchLeft: -1,
      cheekSquintRight: Number.NaN,
    },
    calibratedJawOpen: Number.NaN,
    mouthSensitivity: 1,
    mirror: false,
  });
  for (const [k, v] of Object.entries(sanitized)) {
    assert.ok(Number.isFinite(v), `expected finite ${k}, got ${v}`);
  }
  assert.ok(Object.is(sanitized.mouthX, 0));
  assert.ok(Object.is(sanitized.mouthForm, 0));

  const clampedCal = computeArkitMouthCheekParams({
    profile: 'webcam',
    blendShapes: { jawOpen: 0.9 },
    calibratedJawOpen: 5.0,
    mouthSensitivity: 1,
    mirror: true,
  });
  assert.ok(clampedCal.mouthOpenY > 0.5, `out-of-range calibratedJawOpen must clamp to 1 instead of muting mouth, got ${clampedCal.mouthOpenY}`);
});

test('hasNonZeroEyeVector distinguishes live TrueDepth eye angles from zero/invalid payloads', () => {
  assert.equal(hasNonZeroEyeVector(null), false);
  assert.equal(hasNonZeroEyeVector(undefined), false);
  assert.equal(hasNonZeroEyeVector({ x: 0, y: 0, z: 0 }), false);
  assert.equal(hasNonZeroEyeVector({ x: 1e-6, y: -1e-6, z: 0 }), false);
  assert.equal(hasNonZeroEyeVector({ x: 0, y: 0, z: 0.75 }), false);
  assert.equal(hasNonZeroEyeVector({ x: Number.NaN, y: Number.POSITIVE_INFINITY, z: 0 }), false);
  assert.equal(hasNonZeroEyeVector({ x: 3.5, y: 9.1, z: 0.5 }), true);
  assert.equal(hasNonZeroEyeVector({ x: 0, y: -0.5, z: 0 }), true);
});

test('mapIphoneEyeGaze maps TrueDepth EyeLeft/EyeRight across mirror modes, convergence, and bounds', () => {
  const zeroCal = {
    eyeLeftPitch: 0,
    eyeLeftYaw: 0,
    eyeRightPitch: 0,
    eyeRightYaw: 0,
    bsGazeLX: 0,
    bsGazeLY: 0,
    bsGazeRX: 0,
    bsGazeRY: 0,
  };

  // Real VTS iOS capture pattern: glancing screen-right (y > 0) and slightly up (x < 0),
  // with slight L/R asymmetry: EyeLeft = { x: -4.5, y: 11 }, EyeRight = { x: 0, y: 15.4 }.
  const mirrored = mapIphoneEyeGaze({
    eyeLeft: { x: -4.5, y: 11, z: 0 },
    eyeRight: { x: 0, y: 15.4, z: 0 },
    use3DEye: true,
    blendShapes: {},
    calibration: zeroCal,
    eyeSensitivity: 1,
    mirror: true,
    lastOpenVtsL: null,
    lastOpenVtsR: null,
  });
  const direct = mapIphoneEyeGaze({
    eyeLeft: { x: -4.5, y: 11, z: 0 },
    eyeRight: { x: 0, y: 15.4, z: 0 },
    use3DEye: true,
    blendShapes: {},
    calibration: zeroCal,
    eyeSensitivity: 1,
    mirror: false,
    lastOpenVtsL: null,
    lastOpenVtsR: null,
  });

  // mirror=true: avatar _L (screen-right) = (+0.50, +0.25), avatar _R (screen-left) = (+0.70, 0)
  assert.ok(Math.abs(mirrored.gazeX - 0.6) < 1e-6);
  assert.ok(Math.abs(mirrored.gazeY - 0.125) < 1e-6);
  assert.ok(Math.abs(mirrored.diffX - -0.1) < 1e-6);
  assert.ok(Math.abs(mirrored.diffY - 0.125) < 1e-6);

  // mirror=false must match mirrorParams(mirrored) bit-for-bit
  const mirroredParams = createDefaultParams();
  mirroredParams.ParamEyeBallX = mirrored.gazeX;
  mirroredParams.ParamEyeBallY = mirrored.gazeY;
  mirroredParams.ParamEyeBallDiffX = mirrored.diffX;
  mirroredParams.ParamEyeBallDiffY = mirrored.diffY;
  const stageMirrored = mirrorParams(mirroredParams, createDefaultParams());

  assert.ok(Math.abs(direct.gazeX - stageMirrored.ParamEyeBallX) < 1e-6);
  assert.ok(Math.abs(direct.gazeY - stageMirrored.ParamEyeBallY) < 1e-6);
  assert.ok(Math.abs(direct.diffX - stageMirrored.ParamEyeBallDiffX) < 1e-6);
  assert.ok(Math.abs(direct.diffY - stageMirrored.ParamEyeBallDiffY) < 1e-6);

  // Inward convergence (cross-eyed close focus): EyeLeft looks inward (y < 0), EyeRight looks inward (y > 0)
  for (const mirror of [true, false]) {
    const conv = mapIphoneEyeGaze({
      eyeLeft: { x: 0, y: -11, z: 0 },
      eyeRight: { x: 0, y: 11, z: 0 },
      use3DEye: true,
      blendShapes: {},
      calibration: zeroCal,
      eyeSensitivity: 1,
      mirror,
      lastOpenVtsL: null,
      lastOpenVtsR: null,
    });
    assert.ok(Math.abs(conv.gazeX) < 1e-6);
    assert.ok(conv.diffX <= -0.49 && conv.diffX >= -0.5, `expected cross-eye diffX ≈ -0.5, got ${conv.diffX}`);
    // Screen-right eye (_L) moves screen-left (<0), screen-left eye (_R) moves screen-right (>0)
    assert.ok(resolveSideEyeGaze(conv.gazeX, conv.diffX, true) < -0.45);
    assert.ok(resolveSideEyeGaze(conv.gazeX, conv.diffX, false) > 0.45);
  }

  // Outward wall-eye divergence and vertical asymmetry are clamped to natural anime limits
  const extreme = mapIphoneEyeGaze({
    eyeLeft: { x: -18, y: 20, z: 0 },
    eyeRight: { x: 18, y: -20, z: 0 },
    use3DEye: true,
    blendShapes: {},
    calibration: zeroCal,
    eyeSensitivity: 1,
    mirror: true,
    lastOpenVtsL: null,
    lastOpenVtsR: null,
  });
  assert.equal(extreme.diffX, 0.2);
  assert.equal(extreme.diffY, 0.25);

  // Zero-vector blendshape fallback still preserves independent per-eye convergence
  const bsConv = mapIphoneEyeGaze({
    eyeLeft: { x: 0, y: 0, z: 0 },
    eyeRight: { x: 0, y: 0, z: 0 },
    use3DEye: false,
    blendShapes: { eyeLookInLeft: 0.3, eyeLookInRight: 0.3 },
    calibration: zeroCal,
    eyeSensitivity: 1,
    mirror: true,
    lastOpenVtsL: null,
    lastOpenVtsR: null,
  });
  assert.ok(Math.abs(bsConv.gazeX) < 1e-6);
  assert.ok(bsConv.diffX <= -0.49, `expected blendshape fallback convergence diffX <= -0.49, got ${bsConv.diffX}`);
});

test('IPhoneVtsTracker holds gaze during blinks/winks, calibrates neutral 3D eye baselines, and resets on disconnect', () => {
  const tracker = new IPhoneVtsTracker();
  tracker.status = { ...tracker.getStatus(), connected: true, receiving: true };
  const cfgMirror = createDefaultTrackingConfig({
    mode: 'webcam',
    mirror: true,
    eyeSensitivity: 1,
    smoothing: 0,
  });
  const cfgDirect = createDefaultTrackingConfig({
    mode: 'webcam',
    mirror: false,
    eyeSensitivity: 1,
    smoothing: 0,
  });

  const makeEyePacket = (eyeLeft, eyeRight, blendShapes = {}) => ({
    timestamp: Date.now(),
    hotkey: -1,
    faceFound: true,
    rotation: { x: 0, y: 0, z: 0 },
    position: { x: 0, y: 0, z: 0 },
    eyeLeft,
    eyeRight,
    blendShapes,
    pps: 60,
  });

  // 1. Open eyes looking up-right with mild convergence
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makeEyePacket(
    { x: -9, y: 8.8, z: 0 },
    { x: -9, y: 13.2, z: 0 },
    { eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 }
  );
  const openRes = tracker.step(cfgMirror);
  assert.ok(openRes.params);
  assert.ok(openRes.params.ParamEyeBallX > 0.45);
  assert.ok(openRes.params.ParamEyeBallY > 0.45);
  assert.ok(openRes.params.ParamEyeBallDiffX < -0.05);

  // 2. Bilateral blink accompanied by severe TrueDepth downward pitch spike (+28 deg)
  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makeEyePacket(
    { x: 28, y: -15, z: 0 },
    { x: 28, y: 15, z: 0 },
    { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9 }
  );
  const blinkRes = tracker.step(cfgMirror);
  assert.ok(blinkRes.params);
  assert.ok(
    Math.abs(blinkRes.params.ParamEyeBallX - openRes.params.ParamEyeBallX) < 1e-6,
    `bilateral blink should hold ParamEyeBallX, got ${blinkRes.params.ParamEyeBallX} vs ${openRes.params.ParamEyeBallX}`
  );
  assert.ok(
    Math.abs(blinkRes.params.ParamEyeBallY - openRes.params.ParamEyeBallY) < 1e-6,
    `bilateral blink should suppress downward pupil dip, got ${blinkRes.params.ParamEyeBallY} vs ${openRes.params.ParamEyeBallY}`
  );
  assert.ok(Math.abs(blinkRes.params.ParamEyeBallDiffX - openRes.params.ParamEyeBallDiffX) < 1e-6);

  // 3. Unilateral wink (VTS Left eye closing with +28 deg downward spike while VTS Right eye looks screen-left)
  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makeEyePacket(
    { x: 28, y: 12, z: 0 },
    { x: 0, y: -15.4, z: 0 },
    { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.0 }
  );
  const winkRes = tracker.step(cfgMirror);
  assert.ok(winkRes.params);
  assert.ok(winkRes.params.ParamEyeBallX < -0.65, `open eye should keep full horizontal range during wink, got ${winkRes.params.ParamEyeBallX}`);
  assert.ok(Math.abs(winkRes.params.ParamEyeBallY) < 1e-6, `wink closing-eye spike should not dip gazeY, got ${winkRes.params.ParamEyeBallY}`);
  assert.ok(Math.abs(winkRes.params.ParamEyeBallDiffX) < 1e-6);
  assert.ok(Math.abs(winkRes.params.ParamEyeBallDiffY) < 1e-6);

  // 4. Neutral gaze calibration (including 0/360 seam wrap) centers both mirror=true and mirror=false
  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makeEyePacket(
    { x: 358, y: 4, z: 0 },
    { x: 2, y: 357, z: 0 },
    { eyeBlinkLeft: 0, eyeBlinkRight: 0 }
  );
  tracker.step(cfgMirror);
  tracker.calibrateNeutral();
  tracker.filters.clear();

  for (const cfg of [cfgMirror, cfgDirect]) {
    tracker.lastPacketMs = performance.now();
    const centered = tracker.step(cfg);
    assert.ok(Math.abs(centered.params.ParamEyeBallX) < 1e-6);
    assert.ok(Math.abs(centered.params.ParamEyeBallY) < 1e-6);
    assert.ok(Math.abs(centered.params.ParamEyeBallDiffX) < 1e-6);
    assert.ok(Math.abs(centered.params.ParamEyeBallDiffY) < 1e-6);
  }

  // Look 9 deg up & 11 deg right from calibrated seam baseline
  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makeEyePacket(
    { x: 349, y: 15, z: 0 },
    { x: 353, y: 8, z: 0 },
    { eyeBlinkLeft: 0, eyeBlinkRight: 0 }
  );
  const relMirror = tracker.step(cfgMirror);
  assert.ok(Math.abs(relMirror.params.ParamEyeBallX - 0.5) < 1e-6);
  assert.ok(Math.abs(relMirror.params.ParamEyeBallY - 0.5) < 1e-6);
  assert.ok(Math.abs(relMirror.params.ParamEyeBallDiffX) < 1e-6);

  // 5. unsubscribe() resets 3D eye latch so a subsequent zero-vector session uses blendshape fallback
  tracker.unsubscribe();
  tracker.calibration = {
    yaw: 0, pitch: 0, roll: 0, posX: 0, jawOpen: 0,
    eyeLeftPitch: 0, eyeLeftYaw: 0, eyeRightPitch: 0, eyeRightYaw: 0,
    bsGazeLX: 0, bsGazeLY: 0, bsGazeRX: 0, bsGazeRY: 0,
  };
  tracker.status = { ...tracker.getStatus(), connected: true, receiving: true };
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makeEyePacket(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    { eyeLookOutLeft: 0.4, eyeLookInRight: 0.4 }
  );
  const fallbackRes = tracker.step(cfgMirror);
  assert.ok(fallbackRes.params.ParamEyeBallX > 0.6, `expected blendshape fallback gazeX > 0.6 after reset, got ${fallbackRes.params.ParamEyeBallX}`);

  // 6. Blendshape fallback neutral calibration (non-zero resting eyeLook bias) & blink-gated freeze
  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makeEyePacket(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    { eyeLookDownLeft: 0.2, eyeLookDownRight: 0.2, eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 }
  );
  tracker.step(cfgMirror);
  tracker.calibrateNeutral();

  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  const bsCentered = tracker.step(cfgMirror);
  assert.ok(Math.abs(bsCentered.params.ParamEyeBallX) < 1e-6);
  assert.ok(Math.abs(bsCentered.params.ParamEyeBallY) < 1e-6, `blendshape fallback calibration should center gazeY, got ${bsCentered.params.ParamEyeBallY}`);

  // Blinking in blendshape fallback mode with an eyeLookDown spike holds calibrated neutral (0, 0)
  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makeEyePacket(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    { eyeLookDownLeft: 0.85, eyeLookDownRight: 0.85, eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9 }
  );
  const bsBlink = tracker.step(cfgMirror);
  assert.ok(Math.abs(bsBlink.params.ParamEyeBallY) < 1e-6, `blendshape fallback blink should suppress eyeLookDown dip, got ${bsBlink.params.ParamEyeBallY}`);
  assert.ok(Math.abs(bsBlink.params.ParamEyeBallDiffX) < 1e-6);
  assert.ok(Math.abs(bsBlink.params.ParamEyeBallDiffY) < 1e-6);
});

test('IPhoneVtsTracker avoids stale wink snaps, protects calibration during blinks, and stays NaN-safe', () => {
  const tracker = new IPhoneVtsTracker();
  tracker.status = { ...tracker.getStatus(), connected: true, receiving: true };
  const cfgMirror = createDefaultTrackingConfig({
    mode: 'webcam',
    mirror: true,
    eyeSensitivity: 1,
    smoothing: 0,
  });

  const makeEyePacket = (eyeLeft, eyeRight, blendShapes = {}) => ({
    timestamp: Date.now(),
    hotkey: -1,
    faceFound: true,
    rotation: { x: 0, y: 0, z: 0 },
    position: { x: 0, y: 0, z: 0 },
    eyeLeft,
    eyeRight,
    blendShapes,
    pps: 60,
  });

  // 1. Open eyes looking screen-right (+11 deg), then wink Left while glancing screen-left (-11 deg),
  //    then close Right too (entering bilateral blink). Held gaze must stay at -0.5, never snapping L back to +0.5.
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makeEyePacket(
    { x: 0, y: 11, z: 0 },
    { x: 0, y: 11, z: 0 },
    { eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 }
  );
  tracker.step(cfgMirror);

  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makeEyePacket(
    { x: 25, y: 15, z: 0 },
    { x: 0, y: -11, z: 0 },
    { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.05 }
  );
  const winkGlance = tracker.step(cfgMirror);
  assert.ok(Math.abs(winkGlance.params.ParamEyeBallX - -0.5) < 1e-6);

  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makeEyePacket(
    { x: 28, y: 18, z: 0 },
    { x: 28, y: 18, z: 0 },
    { eyeBlinkLeft: 0.92, eyeBlinkRight: 0.92 }
  );
  const afterWinkBlink = tracker.step(cfgMirror);
  assert.ok(
    Math.abs(afterWinkBlink.params.ParamEyeBallX - -0.5) < 1e-6,
    `bilateral blink after wink should keep -0.5 gazeX, got ${afterWinkBlink.params.ParamEyeBallX}`
  );
  assert.ok(
    Math.abs(afterWinkBlink.params.ParamEyeBallDiffX) < 1e-6,
    `bilateral blink after wink should not snap to stale pre-wink diffX, got ${afterWinkBlink.params.ParamEyeBallDiffX}`
  );
  assert.ok(Math.abs(afterWinkBlink.params.ParamEyeBallY) < 1e-6);

  // 2. Clicking calibrateNeutral() mid-blink preserves the last clean open-eye baseline
  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makeEyePacket(
    { x: 2, y: 4, z: 0 },
    { x: 2, y: -3, z: 0 },
    { eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 }
  );
  tracker.step(cfgMirror);

  // Blink frame with +26 deg occlusion spike arrives right before Calibrate click
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makeEyePacket(
    { x: 26, y: 4, z: 0 },
    { x: 26, y: -3, z: 0 },
    { eyeBlinkLeft: 0.85, eyeBlinkRight: 0.85 }
  );
  tracker.step(cfgMirror);
  tracker.calibrateNeutral();

  // Remaining blink frame immediately after mid-blink Calibrate stays centered at (0, 0) instead of dipping
  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  const stillBlinking = tracker.step(cfgMirror);
  assert.ok(Math.abs(stillBlinking.params.ParamEyeBallX) < 1e-6);
  assert.ok(
    Math.abs(stillBlinking.params.ParamEyeBallY) < 1e-6,
    `remaining blink frame after mid-blink calibrate should stay centered at 0, got ${stillBlinking.params.ParamEyeBallY}`
  );
  assert.ok(Math.abs(stillBlinking.params.ParamEyeBallDiffX) < 1e-6);
  assert.ok(Math.abs(stillBlinking.params.ParamEyeBallDiffY) < 1e-6);

  // Reopen eyes at the real neutral pose -> gaze must stay centered at (0, 0), not stare upward
  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makeEyePacket(
    { x: 2, y: 4, z: 0 },
    { x: 2, y: -3, z: 0 },
    { eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 }
  );
  const reopened = tracker.step(cfgMirror);
  assert.ok(Math.abs(reopened.params.ParamEyeBallX) < 1e-6);
  assert.ok(Math.abs(reopened.params.ParamEyeBallY) < 1e-6, `mid-blink calibration must not poison gazeY, got ${reopened.params.ParamEyeBallY}`);
  assert.ok(Math.abs(reopened.params.ParamEyeBallDiffX) < 1e-6);
  assert.ok(Math.abs(reopened.params.ParamEyeBallDiffY) < 1e-6);

  // 3. Partial blink ramp (between 0.30 and 0.55) smoothly blends live gaze toward held open gaze
  const zeroCal = {
    eyeLeftPitch: 0, eyeLeftYaw: 0, eyeRightPitch: 0, eyeRightYaw: 0,
    bsGazeLX: 0, bsGazeLY: 0, bsGazeRX: 0, bsGazeRY: 0,
  };
  const midBlink = mapIphoneEyeGaze({
    eyeLeft: { x: 18, y: 0, z: 0 }, // raw downward -1.0
    eyeRight: { x: 18, y: 0, z: 0 },
    use3DEye: true,
    blendShapes: { eyeBlinkLeft: 0.425, eyeBlinkRight: 0.425 }, // exact midpoint -> freeze = 0.5
    calibration: zeroCal,
    eyeSensitivity: 1,
    mirror: true,
    lastOpenVtsL: { x: 0, y: 0 },
    lastOpenVtsR: { x: 0, y: 0 },
  });
  assert.ok(Math.abs(midBlink.freezeL - 0.5) < 1e-6);
  assert.ok(Math.abs(midBlink.gazeY - -0.5) < 1e-6);

  // 4. Null/missing eye vectors & non-finite inputs never throw or leak NaN
  const malformed = mapIphoneEyeGaze({
    eyeLeft: undefined,
    eyeRight: null,
    use3DEye: true,
    blendShapes: { eyeBlinkLeft: Number.NaN, eyeBlinkRight: Number.POSITIVE_INFINITY },
    calibration: {
      eyeLeftPitch: Number.NaN, eyeLeftYaw: Number.NaN,
      eyeRightPitch: Number.NaN, eyeRightYaw: Number.NaN,
      bsGazeLX: Number.NaN, bsGazeLY: Number.NaN,
      bsGazeRX: Number.NaN, bsGazeRY: Number.NaN,
    },
    eyeSensitivity: Number.NaN,
    mirror: true,
    lastOpenVtsL: { x: Number.NaN, y: Number.POSITIVE_INFINITY },
    lastOpenVtsR: { x: Number.NaN, y: Number.NEGATIVE_INFINITY },
  });
  assert.ok(Number.isFinite(malformed.gazeX));
  assert.ok(Number.isFinite(malformed.gazeY));
  assert.ok(Number.isFinite(malformed.diffX));
  assert.ok(Number.isFinite(malformed.diffY));

  // 5. Staggered bilateral blink onset (L partially closes 1 frame before R with a downward spike)
  //    must NOT pollute lastOpenVtsL when both eyes finish closing on the next frame.
  const staggeredTracker = new IPhoneVtsTracker();
  staggeredTracker.status = { ...staggeredTracker.getStatus(), connected: true, receiving: true };
  staggeredTracker.lastPacketMs = performance.now();
  staggeredTracker.latestPacket = makeEyePacket(
    { x: 0, y: 0.5, z: 0 },
    { x: 0, y: 0.5, z: 0 },
    { eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 }
  );
  const preStagger = staggeredTracker.step(cfgMirror);

  // Frame 1: L partially closes (freezeL = 0.5) with severe downward spike while R is still open
  staggeredTracker.filters.clear();
  staggeredTracker.lastPacketMs = performance.now();
  staggeredTracker.latestPacket = makeEyePacket(
    { x: 24, y: 0.5, z: 0 },
    { x: 0, y: 0.5, z: 0 },
    { eyeBlinkLeft: 0.425, eyeBlinkRight: 0.1 }
  );
  staggeredTracker.step(cfgMirror);

  // Frame 2: both eyes fully close -> must hold clean pre-blink gazeY (0), not polluted -0.5
  staggeredTracker.filters.clear();
  staggeredTracker.lastPacketMs = performance.now();
  staggeredTracker.latestPacket = makeEyePacket(
    { x: 28, y: 0.5, z: 0 },
    { x: 28, y: 0.5, z: 0 },
    { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9 }
  );
  const postStagger = staggeredTracker.step(cfgMirror);
  assert.ok(
    Math.abs(postStagger.params.ParamEyeBallY - preStagger.params.ParamEyeBallY) < 1e-6,
    `staggered blink onset must not pollute held gazeY, got ${postStagger.params.ParamEyeBallY}`
  );
  assert.ok(Math.abs(postStagger.params.ParamEyeBallDiffY) < 1e-6);

  // 6. Symmetric unilateral VTS Right wink (eyeBlinkRight = 0.9, eyeBlinkLeft = 0.0)
  staggeredTracker.filters.clear();
  staggeredTracker.lastPacketMs = performance.now();
  staggeredTracker.latestPacket = makeEyePacket(
    { x: -9, y: 11, z: 0 }, // VTS Left open, looking up-right (+0.5, +0.5)
    { x: 28, y: -15, z: 0 }, // VTS Right closing with downward/left spike
    { eyeBlinkLeft: 0.0, eyeBlinkRight: 0.9 }
  );
  const rightWink = staggeredTracker.step(cfgMirror);
  assert.ok(Math.abs(rightWink.params.ParamEyeBallX - 0.5) < 1e-6);
  assert.ok(Math.abs(rightWink.params.ParamEyeBallY - 0.5) < 1e-6);
  assert.ok(Math.abs(rightWink.params.ParamEyeBallDiffX) < 1e-6);
  assert.ok(Math.abs(rightWink.params.ParamEyeBallDiffY) < 1e-6);
});

test('matrixToTranslation and mapWebcamBodyPosition support 6DoF X/Y/Z, distance-invariant depth, and mirror parity', () => {
  const mat = buildColumnMajorTransform(0, 0, 0, -6.5, 4.2, -32.0);
  const tr = matrixToTranslation(mat);
  assert.ok(Math.abs(tr.x - -6.5) < 1e-5);
  assert.ok(Math.abs(tr.y - 4.2) < 1e-5);
  assert.ok(Math.abs(tr.z - -32.0) < 1e-5);

  const fallback = matrixToTranslation([]);
  assert.deepEqual(fallback, { x: 0, y: 0, z: -40 });
  const truncated = matrixToTranslation(new Array(15).fill(1));
  assert.deepEqual(truncated, { x: 0, y: 0, z: -40 });

  const cal = { posX: 0, posY: 0, posZ: -40 };
  const neutral = mapWebcamBodyPosition({ x: 0, y: 0, z: -40 }, cal, 1, true);
  assert.ok(Object.is(neutral.posX, 0));
  assert.ok(Object.is(neutral.posY, 0));
  assert.ok(Object.is(neutral.posZ, 0));

  // Unflipped camera: screen-right user shift => tx < 0; up => ty > 0; leaning closer => |tz| shrinks (-40 -> -28)
  const movedMirror = mapWebcamBodyPosition({ x: -8, y: 6, z: -28 }, cal, 1, true);
  assert.ok(movedMirror.posX > 0.4, `expected mirror=true posX > 0.4, got ${movedMirror.posX}`);
  assert.ok(movedMirror.posY > 0.4, `expected mirror=true posY > 0.4, got ${movedMirror.posY}`);
  assert.ok(movedMirror.posZ > 0.5, `expected forward lean posZ > 0.5, got ${movedMirror.posZ}`);

  const movedDirect = mapWebcamBodyPosition({ x: -8, y: 6, z: -28 }, cal, 1, false);
  assert.ok(movedDirect.posX < -0.4, `expected mirror=false posX < -0.4, got ${movedDirect.posX}`);
  assert.equal(movedDirect.posY, movedMirror.posY);
  assert.equal(movedDirect.posZ, movedMirror.posZ);

  // Distance invariance & symmetric log-depth ratio: 30% closer from 40cm vs 70cm match, and 1.3x farther is exact opposite
  const closer40 = mapWebcamBodyPosition({ x: 0, y: 0, z: -40 / 1.3 }, { posX: 0, posY: 0, posZ: -40 }, 1, true);
  const closer70 = mapWebcamBodyPosition({ x: 0, y: 0, z: -70 / 1.3 }, { posX: 0, posY: 0, posZ: -70 }, 1, true);
  const farther40 = mapWebcamBodyPosition({ x: 0, y: 0, z: -40 * 1.3 }, { posX: 0, posY: 0, posZ: -40 }, 1, true);
  assert.ok(Math.abs(closer40.posZ - closer70.posZ) < 1e-6, 'relative depth should be seating-distance invariant');
  assert.ok(Math.abs(closer40.posZ + farther40.posZ) < 1e-6, 'forward and backward lean ratios should be symmetric');

  // Side-turn yaw damping attenuates webcam Z drift on large head turns
  const turnedZ = mapWebcamBodyPosition({ x: 0, y: 0, z: -28 }, cal, 1, true, 28);
  assert.ok(turnedZ.posZ > 0 && turnedZ.posZ < movedMirror.posZ, 'large yaw should damp webcam Z gain');

  // Non-finite inputs and zero depth degrade safely without NaN
  const nonFiniteWebcam = mapWebcamBodyPosition(
    { x: Number.NaN, y: Number.POSITIVE_INFINITY, z: 0 },
    { posX: Number.NaN, posY: Number.NEGATIVE_INFINITY, posZ: 0 },
    Number.NaN,
    true,
    Number.NaN
  );
  assert.deepEqual(nonFiniteWebcam, { posX: 0, posY: 0, posZ: 0 });
});

test('WebcamFaceTracker auto-baselines startup Z and calibrates 6DoF X/Y/Z cleanly', () => {
  const tracker = new WebcamFaceTracker();
  let frameTime = 1.0;
  let activeMatrix = buildColumnMajorTransform(0, 0, 0, 0, 0, -55);
  tracker.running = true;
  tracker.video = { readyState: 4, videoWidth: 640, videoHeight: 480, get currentTime() { return frameTime; } };
  tracker.landmarker = {
    detectForVideo: () => ({
      faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
      faceBlendshapes: [{ categories: [] }],
      facialTransformationMatrixes: [{ rows: 4, columns: 4, data: activeMatrix }],
    }),
  };

  const cfg = createDefaultTrackingConfig({ mode: 'webcam', mirror: true, headSensitivity: 1 });
  // Calling calibrateNeutral() while idle (before any face frame) must not poison startup auto-baseline
  tracker.calibrateNeutral();
  // Even a landmark-only frame without a 4x4 matrix followed by calibrateNeutral() must not lock posZ to -40
  const savedLandmarker = tracker.landmarker;
  tracker.landmarker = {
    detectForVideo: () => ({
      faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
      faceBlendshapes: [{ categories: [] }],
      facialTransformationMatrixes: [],
    }),
  };
  frameTime = 0.5;
  const noMatrix = tracker.step(cfg);
  assert.ok(Math.abs(noMatrix.params.ParamBodyPosZ) < 1e-6);
  tracker.calibrateNeutral();
  // A malformed/zero-Z matrix must also not seed calibration.posZ with the -40 fallback
  tracker.landmarker = {
    detectForVideo: () => ({
      faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
      faceBlendshapes: [{ categories: [] }],
      facialTransformationMatrixes: [{ rows: 4, columns: 4, data: new Array(16).fill(0) }],
    }),
  };
  frameTime = 0.75;
  const zeroZMatrix = tracker.step(cfg);
  assert.ok(Math.abs(zeroZMatrix.params.ParamBodyPosZ) < 1e-6);
  tracker.calibrateNeutral();
  tracker.landmarker = savedLandmarker;
  frameTime = 1.0;
  // First real matrix frame sits at -55cm: auto-seeded neutral depth produces ParamBodyPosZ === 0 (no startup jump)
  const first = tracker.step(cfg);
  assert.ok(Math.abs(first.params.ParamBodyPosZ) < 1e-6, `expected auto-baselined Z=0, got ${first.params.ParamBodyPosZ}`);

  // Stopping clears auto-seeded posZ, smoothed cache, and lastVideoTime so restarting at the same timestamp re-baselines cleanly
  tracker.stop();
  tracker.calibrateNeutral(); // must be a safe no-op while stopped
  tracker.running = true;
  tracker.video = { readyState: 4, videoWidth: 640, videoHeight: 480, get currentTime() { return frameTime; } };
  activeMatrix = buildColumnMajorTransform(0, 0, 0, 0, 0, -70);
  // Reuse the same frameTime=1.0 to verify lastVideoTime was reset by stop()
  const restarted = tracker.step(cfg);
  assert.ok(Math.abs(restarted.params.ParamBodyPosZ) < 1e-6, `expected re-baselined Z=0 after stop, got ${restarted.params.ParamBodyPosZ}`);

  // Lean closer (-70 -> -48) and shift screen-right/up
  activeMatrix = buildColumnMajorTransform(0, 0, 0, -14, 10, -48);
  frameTime = 2.0;
  tracker.filters.clear();
  const leaned = tracker.step(cfg);
  assert.ok(leaned.params.ParamBodyPosX > 0.3);
  assert.ok(leaned.params.ParamBodyPosY > 0.3);
  assert.ok(leaned.params.ParamBodyPosZ > 0.4);

  // Calibrating at the leaned pose zeroes all 6DoF positional outputs
  tracker.calibrateNeutral();
  tracker.filters.clear();
  frameTime = 3.0;
  const zeroed = tracker.step(cfg);
  assert.ok(Math.abs(zeroed.params.ParamBodyPosX) < 1e-6);
  assert.ok(Math.abs(zeroed.params.ParamBodyPosY) < 1e-6);
  assert.ok(Math.abs(zeroed.params.ParamBodyPosZ) < 1e-6);

  // Leaning back from calibrated pose (-48 -> -70) drives negative ParamBodyPosZ
  activeMatrix = buildColumnMajorTransform(0, 0, 0, -14, 10, -70);
  frameTime = 4.0;
  tracker.filters.clear();
  const backed = tracker.step(cfg);
  assert.ok(backed.params.ParamBodyPosZ < -0.4, `expected lean back ParamBodyPosZ < -0.4, got ${backed.params.ParamBodyPosZ}`);
});

test('mapIphoneBodyPosition and IPhoneVtsTracker.step align 6DoF X/Y/Z with VTS iOS conventions and calibration', () => {
  const zeroCal = { posX: 0, posY: 0, posZ: 0 };
  const neutral = mapIphoneBodyPosition({ x: 0, y: 0, z: 0 }, zeroCal, 1, true);
  assert.ok(Object.is(neutral.posX, 0));
  assert.ok(Object.is(neutral.posY, 0));
  assert.ok(Object.is(neutral.posZ, 0));

  // VTS iOS UDP: Position.x < 0 screen-right, Position.y > 0 up, Position.z < 0 closer/forward
  const raw = { x: -3.5, y: 2.5, z: -3.2 };
  const mirrorOn = mapIphoneBodyPosition(raw, zeroCal, 1, true);
  assert.ok(mirrorOn.posX > 0.4, `expected mirror=true iPhone posX > 0.4, got ${mirrorOn.posX}`);
  assert.ok(mirrorOn.posY > 0.35, `expected iPhone posY > 0.35, got ${mirrorOn.posY}`);
  assert.ok(mirrorOn.posZ > 0.45, `expected iPhone closer lean posZ > 0.45, got ${mirrorOn.posZ}`);

  const mirrorOff = mapIphoneBodyPosition(raw, zeroCal, 1, false);
  assert.equal(mirrorOff.posX, -mirrorOn.posX);
  assert.equal(mirrorOff.posY, mirrorOn.posY);
  assert.equal(mirrorOff.posZ, mirrorOn.posZ);

  const leanBack = mapIphoneBodyPosition({ x: 0, y: -2.5, z: 3.2 }, zeroCal, 1, true);
  assert.ok(leanBack.posY < -0.35);
  assert.ok(leanBack.posZ < -0.45);

  // Full tracker step + calibrateNeutral across X/Y/Z
  const tracker = new IPhoneVtsTracker();
  // Calibrating before any live packet is received must remain a safe no-op
  tracker.calibrateNeutral();
  tracker.status = { ...tracker.getStatus(), connected: true, receiving: true };
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = {
    timestamp: Date.now(),
    hotkey: -1,
    faceFound: true,
    rotation: { x: 0, y: 0, z: 0 },
    position: { x: -3.5, y: 2.5, z: -3.2 },
    eyeLeft: { x: 0, y: 0, z: 0 },
    eyeRight: { x: 0, y: 0, z: 0 },
    blendShapes: {},
    pps: 60,
  };
  const cfgOn = createDefaultTrackingConfig({ mode: 'webcam', mirror: true, headSensitivity: 1 });
  const cfgOff = createDefaultTrackingConfig({ mode: 'webcam', mirror: false, headSensitivity: 1 });

  const stepped = tracker.step(cfgOn);
  assert.ok(stepped.params.ParamBodyPosX > 0.4);
  assert.ok(stepped.params.ParamBodyPosY > 0.35);
  assert.ok(stepped.params.ParamBodyPosZ > 0.45);

  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  const steppedDirect = tracker.step(cfgOff);
  assert.ok(steppedDirect.params.ParamBodyPosX < -0.4);
  assert.ok(steppedDirect.params.ParamBodyPosY > 0.35);
  assert.ok(steppedDirect.params.ParamBodyPosZ > 0.45);

  // Non-finite inputs in raw or calibration never poison outputs with NaN
  const nonFinite = mapIphoneBodyPosition(
    { x: Number.NaN, y: Number.POSITIVE_INFINITY, z: Number.NaN },
    { posX: Number.NaN, posY: 0, posZ: Number.NEGATIVE_INFINITY },
    Number.NaN,
    true
  );
  assert.deepEqual(nonFinite, { posX: 0, posY: 0, posZ: 0 });

  tracker.calibrateNeutral();
  tracker.filters.clear();
  for (const cfg of [cfgOn, cfgOff]) {
    tracker.lastPacketMs = performance.now();
    const zeroed = tracker.step(cfg);
    assert.ok(Math.abs(zeroed.params.ParamBodyPosX) < 1e-6);
    assert.ok(Math.abs(zeroed.params.ParamBodyPosY) < 1e-6);
    assert.ok(Math.abs(zeroed.params.ParamBodyPosZ) < 1e-6);
  }

  // Malformed UDP packet with non-finite position falls back cleanly without NaN corruption
  tracker.latestPacket = {
    ...tracker.latestPacket,
    position: { x: Number.NaN, y: Number.POSITIVE_INFINITY, z: Number.NaN },
  };
  tracker.lastPacketMs = performance.now();
  const safeStep = tracker.step(cfgOn);
  assert.ok(Number.isFinite(safeStep.params.ParamBodyPosX));
  assert.ok(Number.isFinite(safeStep.params.ParamBodyPosY));
  assert.ok(Number.isFinite(safeStep.params.ParamBodyPosZ));
  assert.ok(Number.isFinite(safeStep.params.ParamBodyAngleX));

  // Unsubscribing clears live packet/filter state so stale frames are not replayed and idle calibrate is a no-op
  tracker.unsubscribe();
  const afterUnsub = tracker.step(cfgOn);
  assert.equal(afterUnsub.params, null);
  assert.equal(afterUnsub.telemetry.faceDetected, false);
  // A malformed first packet in a new session falls back to calibrated neutral rather than a stale prior pose
  tracker.latestPacket = {
    timestamp: Date.now(),
    hotkey: -1,
    faceFound: true,
    rotation: { x: Number.NaN, y: Number.NaN, z: Number.NaN },
    position: { x: Number.NaN, y: Number.NaN, z: Number.NaN },
    eyeLeft: { x: 0, y: 0, z: 0 },
    eyeRight: { x: 0, y: 0, z: 0 },
    blendShapes: {},
    pps: 60,
  };
  tracker.lastPacketMs = performance.now();
  const afterReconnectMalformed = tracker.step(cfgOn);
  assert.ok(Math.abs(afterReconnectMalformed.params.ParamBodyPosX) < 1e-6);
  assert.ok(Math.abs(afterReconnectMalformed.params.ParamBodyPosY) < 1e-6);
  assert.ok(Math.abs(afterReconnectMalformed.params.ParamBodyPosZ) < 1e-6);

  tracker.unsubscribe();
  tracker.lastRawPose = { yaw: 20, pitch: 20, roll: 20, posX: 9, posY: 9, posZ: 9, jawOpen: 1 };
  tracker.calibrateNeutral();
  assert.equal(tracker.calibration.posX, -3.5);
  assert.equal(tracker.calibration.posY, 2.5);
  assert.equal(tracker.calibration.posZ, -3.2);
});

test('IPhoneVtsTracker maps ARKit tongueOut with deadzone, mouth-open coupling, and mirror invariance while WebcamFaceTracker leaves it untouched', () => {
  function runIphoneTongue(tongueOut, mirror, jawOpen = 0) {
    const tracker = new IPhoneVtsTracker();
    tracker.status = { ...tracker.getStatus(), connected: true, receiving: true };
    tracker.lastPacketMs = performance.now();
    tracker.latestPacket = {
      timestamp: Date.now(),
      hotkey: -1,
      faceFound: true,
      rotation: { x: 0, y: 0, z: 0 },
      position: { x: 0, y: 0, z: 0 },
      eyeLeft: { x: 0, y: 0, z: 0 },
      eyeRight: { x: 0, y: 0, z: 0 },
      blendShapes: { jawOpen, tongueOut },
      pps: 60,
    };
    const cfg = createDefaultTrackingConfig({
      mode: 'webcam',
      mirror,
      mouthSensitivity: 1,
    });
    return tracker.step(cfg);
  }

  // Below deadzone: stays 0 with no mouth-open coupling
  const quiet = runIphoneTongue(0.05, true);
  assert.equal(quiet.params.ParamMouthTongueOut, 0);
  assert.equal(quiet.params.ParamMouthOpenY, 0);

  // Active tongueOut: drives ParamMouthTongueOut symmetrically across mirror toggle and opens mouth slightly
  const mirrored = runIphoneTongue(0.85, true, 0);
  const direct = runIphoneTongue(0.85, false, 0);
  assert.ok(mirrored.params.ParamMouthTongueOut > 0.9, `expected strong tongueOut, got ${mirrored.params.ParamMouthTongueOut}`);
  assert.equal(mirrored.params.ParamMouthTongueOut, direct.params.ParamMouthTongueOut);
  assert.ok(mirrored.params.ParamMouthOpenY >= 0.28, `expected subtle mouth-open coupling, got ${mirrored.params.ParamMouthOpenY}`);

  // Wide jawOpen is never reduced by tongue coupling
  const wideOpen = runIphoneTongue(0.85, true, 0.8);
  assert.ok(wideOpen.params.ParamMouthOpenY > 0.9);

  // WebcamFaceTracker does not clobber ParamMouthTongueOut (MediaPipe omits tongueOut)
  const webcam = new WebcamFaceTracker();
  webcam.running = true;
  webcam.video = { readyState: 4, videoWidth: 640, videoHeight: 480, currentTime: 2.0 };
  webcam.landmarker = {
    detectForVideo: () => ({
      faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
      faceBlendshapes: [{ categories: [{ categoryName: 'jawOpen', score: 0.2 }] }],
      facialTransformationMatrixes: [{ rows: 4, columns: 4, data: buildColumnMajorTransform(0, 0, 0) }],
    }),
  };
  const webcamFrame = webcam.step(createDefaultTrackingConfig({ mode: 'webcam', mirror: true }));
  assert.ok(webcamFrame.params);
  assert.equal('ParamMouthTongueOut' in webcamFrame.params, false);
});

test('IPhoneVtsTracker.step and WebcamFaceTracker.step drive VBridger fine mouth & nose sneer params with source-appropriate filtering', () => {
  // 1. iPhone VTS: all 5 fine params respond cleanly and asymmetric snarl respects VTS iOS handedness
  const runIphoneFine = (mirror) => {
    const tracker = new IPhoneVtsTracker();
    tracker.status = { ...tracker.getStatus(), connected: true, receiving: true };
    tracker.lastPacketMs = performance.now();
    tracker.latestPacket = {
      timestamp: Date.now(),
      hotkey: -1,
      faceFound: true,
      rotation: { x: 0, y: 0, z: 0 },
      position: { x: 0, y: 0, z: 0 },
      eyeLeft: { x: 0, y: 0, z: 0 },
      eyeRight: { x: 0, y: 0, z: 0 },
      blendShapes: {
        mouthPressLeft: 0.65,
        mouthPressRight: 0.65,
        mouthRollUpper: 0.55,
        mouthRollLower: 0.55,
        mouthShrugLower: 0.7,
        jawForward: 0.5,
        mouthUpperUpLeft: 0.85,
        mouthUpperUpRight: 0.15,
        mouthLowerDownLeft: 0.6,
        mouthLowerDownRight: 0.6,
        noseSneerLeft: 0.75,
        noseSneerRight: 0.25,
      },
      pps: 60,
    };
    return tracker.step(
      createDefaultTrackingConfig({ mode: 'webcam', mirror, mouthSensitivity: 1 })
    );
  };

  const iphoneMirrored = runIphoneFine(true);
  const iphoneDirect = runIphoneFine(false);
  assert.ok(iphoneMirrored.params.ParamMouthPress > 0.7);
  assert.ok(iphoneMirrored.params.ParamMouthShrug > 0.7);
  assert.ok(iphoneMirrored.params.ParamMouthUpperUp > 0.5);
  assert.ok(iphoneMirrored.params.ParamMouthLowerDown > 0.6);
  assert.ok(iphoneMirrored.params.ParamNoseSneer > 0.5);
  // Symmetric scalars stay mirror-invariant while asymmetric upper-lip snarl flips ParamMouthX
  assert.equal(iphoneMirrored.params.ParamMouthPress, iphoneDirect.params.ParamMouthPress);
  assert.equal(iphoneMirrored.params.ParamNoseSneer, iphoneDirect.params.ParamNoseSneer);
  assert.ok(iphoneMirrored.params.ParamMouthX > 0.1);
  assert.ok(iphoneDirect.params.ParamMouthX < -0.1);

  // 2. Webcam MediaPipe: suppresses resting 2D noise and responds cleanly to intentional fine poses
  const webcam = new WebcamFaceTracker();
  let frameTime = 1.0;
  let categories = [
    { categoryName: 'mouthPressLeft', score: 0.11 },
    { categoryName: 'mouthRollLower', score: 0.12 },
    { categoryName: 'mouthShrugLower', score: 0.14 },
    { categoryName: 'jawForward', score: 0.13 },
    { categoryName: 'noseSneerLeft', score: 0.06 },
  ];
  webcam.running = true;
  webcam.video = {
    readyState: 4,
    videoWidth: 640,
    videoHeight: 480,
    get currentTime() {
      return frameTime;
    },
  };
  webcam.landmarker = {
    detectForVideo: () => ({
      faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
      faceBlendshapes: [{ categories }],
      facialTransformationMatrixes: [{ rows: 4, columns: 4, data: buildColumnMajorTransform(0, 0, 0) }],
    }),
  };

  const webcamCfg = createDefaultTrackingConfig({
    mode: 'webcam',
    mirror: true,
    mouthSensitivity: 1,
    smoothing: 0.65,
  });

  const noisyRes = webcam.step(webcamCfg);
  assert.equal(noisyRes.params.ParamMouthPress, 0);
  assert.equal(noisyRes.params.ParamMouthShrug, 0);
  assert.equal(noisyRes.params.ParamNoseSneer, 0);

  // Step to deliberate gestures at a realistic 33ms webcam interval; compare normalized step
  // responses (transient / steadyState) to verify heavier One-Euro smoothing on ParamMouthPress
  // and ParamMouthShrug than on snappy ParamMouthOpenY.
  categories = [
    { categoryName: 'jawOpen', score: 0.48 },
    { categoryName: 'mouthPressLeft', score: 0.9 },
    { categoryName: 'mouthPressRight', score: 0.9 },
    { categoryName: 'mouthShrugLower', score: 0.88 },
    { categoryName: 'mouthUpperUpRight', score: 0.85 },
    { categoryName: 'mouthUpperUpLeft', score: 0.15 },
    { categoryName: 'mouthLowerDownLeft', score: 0.65 },
    { categoryName: 'mouthLowerDownRight', score: 0.65 },
    { categoryName: 'noseSneerLeft', score: 0.7 },
    { categoryName: 'noseSneerRight', score: 0.7 },
  ];
  webcam.lastStepMs -= 33;
  frameTime = 2.0;
  const transientRes = { ...webcam.step(webcamCfg).params };
  assert.ok(transientRes.ParamMouthPress > 0);
  assert.ok(transientRes.ParamMouthShrug > 0);
  assert.ok(transientRes.ParamMouthUpperUp > 0);
  assert.ok(transientRes.ParamMouthLowerDown > 0);
  assert.ok(transientRes.ParamNoseSneer > 0);

  // Steady-state check (after filter reset) confirms full response, asymmetric snarl sign,
  // and strictly smaller normalized first-frame step ratio for heavy-smoothed 2D channels.
  webcam.filters.clear();
  frameTime = 3.0;
  const steadyRes = webcam.step(webcamCfg);
  assert.ok(steadyRes.params.ParamMouthPress > 0.35);
  assert.ok(steadyRes.params.ParamMouthShrug > 0.7);
  assert.ok(steadyRes.params.ParamMouthUpperUp > 0.45);
  assert.ok(steadyRes.params.ParamMouthLowerDown > 0.6);
  assert.ok(steadyRes.params.ParamNoseSneer > 0.65);
  assert.ok(
    steadyRes.params.ParamMouthX > 0.08,
    `expected mirrored anatomical right snarl -> +ParamMouthX, got ${steadyRes.params.ParamMouthX}`
  );

  const openStepRatio = transientRes.ParamMouthOpenY / steadyRes.params.ParamMouthOpenY;
  const pressStepRatio = transientRes.ParamMouthPress / steadyRes.params.ParamMouthPress;
  const shrugStepRatio = transientRes.ParamMouthShrug / steadyRes.params.ParamMouthShrug;
  assert.ok(
    pressStepRatio < openStepRatio,
    `expected heavier One-Euro smoothing ratio on ParamMouthPress (${pressStepRatio.toFixed(3)}) < ParamMouthOpenY (${openStepRatio.toFixed(3)})`
  );
  assert.ok(
    shrugStepRatio < openStepRatio,
    `expected heavier One-Euro smoothing ratio on ParamMouthShrug (${shrugStepRatio.toFixed(3)}) < ParamMouthOpenY (${openStepRatio.toFixed(3)})`
  );
});
