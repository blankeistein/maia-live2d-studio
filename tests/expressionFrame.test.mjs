import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import {
  deformExpressionLidPoint,
  deformExpressionMouthPoint,
  expressionFrame,
  isExpressionLidRole,
  isExpressionMouthRole,
  scaleExpressionPoint,
} from '../src/engine/expressionFrame.ts';
import { PartRole } from '../src/engine/partRole.ts';

function makeSyntheticRig(overrides = {}) {
  const base = {
    schema: 2,
    modelName: 'synthetic-expression-fixture',
    version: '1.0.0',
    canvasWidth: 1152,
    canvasHeight: 1536,
    headPivot: [586, 238],
    neckPivot: [586, 252],
    eyeLCenter: [612, 167],
    eyeRCenter: [554, 187],
    mouthCenter: [590, 215],
    expressionAxes: { openMouth: -10, closedMouth: -14 },
    bust: false,
    parts: [
      {
        id: 'face_base',
        name: 'Face Base',
        nameZh: '脸部',
        group: 'face',
        zIndex: 10,
        pivot: [586, 200],
        meshCols: 4,
        meshRows: 4,
        src: './model/parts/face_base.png',
        bounds: { x: 500, y: 120, w: 170, h: 170 },
        visible: true,
        opacity: 1,
      },
    ],
  };
  const merged = { ...base, ...overrides };
  if ('expressionAxes' in overrides && overrides.expressionAxes === undefined) {
    delete merged.expressionAxes;
  }
  return merged;
}

function assertMouthFollowsEyeLine(frame, label) {
  assert.ok(frame, label);
  const [cx, cy] = frame.mouth;
  const point = new Float64Array(2);
  for (const source of [frame.closed, frame.open]) {
    for (const height of [0.24, 0.36, 0.54, 0.87, 1.16]) {
      scaleExpressionPoint(
        point,
        source,
        frame.face,
        frame.mouth,
        cx + 10 * source.cos,
        cy + 10 * source.sin,
        1,
        height,
        0,
        0
      );
      assert.ok(Math.abs(point[0] - cx - 10 * frame.face.cos) < 1e-6, label);
      assert.ok(Math.abs(point[1] - cy - 10 * frame.face.sin) < 1e-6, label);
    }
  }
}

function assertEyeCompression(frame, label) {
  assert.ok(frame, label);
  const point = new Float64Array(2);
  const axis = frame.face;
  for (const center of [frame.left, frame.right]) {
    const [x, y] = center;
    scaleExpressionPoint(point, axis, axis, center, x, y, 1, 0.5, 0, 0);
    assert.deepEqual([...point], center);
    scaleExpressionPoint(point, axis, axis, center, x - 8 * axis.sin, y + 8 * axis.cos, 1, 0.5, 0, 0);
    assert.ok(Math.abs(Math.hypot(point[0] - x, point[1] - y) - 4) < 1e-6, label);
  }
}

test('tilted mouth artwork follows the eye line at each opening, including the smile transition', () => {
  const fixtures = [
    ['neg-tilt', makeSyntheticRig({ eyeLCenter: [612, 167], eyeRCenter: [554, 187], expressionAxes: { openMouth: -8, closedMouth: -12 } })],
    ['pos-tilt', makeSyntheticRig({ eyeLCenter: [620, 195], eyeRCenter: [550, 175], expressionAxes: { openMouth: 14, closedMouth: 18 } })],
    ['steep-tilt', makeSyntheticRig({ eyeLCenter: [608, 155], eyeRCenter: [550, 190], expressionAxes: { openMouth: -21, closedMouth: -23 } })],
  ];
  for (const [id, raw] of fixtures) {
    const frame = expressionFrame(parseRigManifest(raw, id));
    assertMouthFollowsEyeLine(frame, id);
  }
});

test('neutral pose preserves identity when source, face, and scale are unrotated', () => {
  const rig = parseRigManifest(
    makeSyntheticRig({
      eyeLCenter: [620, 180],
      eyeRCenter: [540, 180],
      mouthCenter: [580, 220],
      expressionAxes: { openMouth: 0, closedMouth: 0 },
    }),
    'neutral-pose'
  );
  const frame = expressionFrame(rig);
  assert.ok(frame);
  assert.equal(frame.face.cos, 1);
  assert.equal(frame.face.sin, 0);
  const point = new Float64Array(2);
  scaleExpressionPoint(point, frame.open, frame.face, frame.mouth, 593.5, 227.25, 1, 1, 0, 0);
  assert.ok(Math.abs(point[0] - 593.5) < 1e-9);
  assert.ok(Math.abs(point[1] - 227.25) < 1e-9);
  scaleExpressionPoint(point, frame.open, frame.face, frame.mouth, 590, 230, 1.5, 0.5, 2, -3);
  assert.ok(Math.abs(point[0] - (580 + 10 * 1.5 + 2)) < 1e-9);
  assert.ok(Math.abs(point[1] - (220 + 10 * 0.5 - 3)) < 1e-9);
});

test('eye compression keeps the lid baseline in face space and never shifts the eye center', () => {
  const rig = parseRigManifest(makeSyntheticRig(), 'synthetic-eye');
  assertEyeCompression(expressionFrame(rig), 'synthetic-eye');
});

test('expression calibration is opt-in, validated, and part of the rig cache key', () => {
  const uncalibrated = parseRigManifest(makeSyntheticRig({ expressionAxes: undefined }), 'opt-in');
  assert.equal(uncalibrated.expressionAxes, undefined);
  assert.equal(expressionFrame(uncalibrated), null);

  const calibrated = parseRigManifest(makeSyntheticRig(), 'opt-in');
  assert.notEqual(calibrated.contentHash, uncalibrated.contentHash);

  const raw = makeSyntheticRig();
  const parse = () => parseRigManifest(raw, 'synthetic-validate');
  const original = parse().contentHash;

  raw.expressionAxes.openMouth += 1;
  assert.notEqual(parse().contentHash, original);

  raw.expressionAxes.openMouth -= 1;
  raw.expressionAxes.closedMouth -= 1;
  assert.notEqual(parse().contentHash, original);

  raw.expressionAxes.closedMouth += 1;
  assert.equal(parse().contentHash, original);

  for (const value of [91, -100, '12', NaN, Infinity, null, undefined]) {
    raw.expressionAxes = { openMouth: value, closedMouth: -12 };
    assert.throws(parse, /expressionAxes/);
    raw.expressionAxes = { openMouth: -10, closedMouth: value };
    assert.throws(parse, /expressionAxes/);
  }

  for (const invalidBlock of [null, 12, 'bad', []]) {
    raw.expressionAxes = invalidBlock;
    assert.throws(parse, /expressionAxes/);
  }

  raw.expressionAxes = { openMouth: -10, closedMouth: -12 };
  raw.eyeLCenter = [540, 167];
  raw.eyeRCenter = [612, 187];
  assert.throws(parse, /expressionAxes/);
});

test('expressionFrame routes MOUTH_TONGUE_OUT and skips bent lashes in lidLayer', () => {
  assert.equal(isExpressionMouthRole(PartRole.MOUTH_TONGUE_OUT), true);
  assert.equal(isExpressionMouthRole(PartRole.MOUTH_TONGUE), true);
  assert.equal(isExpressionMouthRole(PartRole.MOUTH_CLOSED), true);
  assert.equal(isExpressionMouthRole(PartRole.MOUTH_POUT), true);

  assert.equal(isExpressionLidRole(PartRole.EYE_LASHES_UPPER, false), true);
  assert.equal(isExpressionLidRole(PartRole.EYE_LASHES_LOWER, false), true);
  assert.equal(isExpressionLidRole(PartRole.EYE_LASHES_UPPER, true), false);
  assert.equal(isExpressionLidRole(PartRole.EYE_LASHES_LOWER, true), false);
  assert.equal(isExpressionLidRole(PartRole.EYE_SCLERA, true), true);
  assert.equal(isExpressionLidRole(PartRole.EYE_CREASE, true), true);
});

test('expressionFrame handles MOUTH_TONGUE_OUT, fMouthTongueOut fallback, mouthPress, and axParallax without regressing neutral pose', () => {
  const projectFace = (frame, center, px, py) => {
    const dx = px - center[0];
    const dy = py - center[1];
    return [
      dx * frame.face.cos + dy * frame.face.sin,
      dy * frame.face.cos - dx * frame.face.sin,
    ];
  };

  // 1. Neutral unrotated pose remains exact identity when expression drivers are at rest
  const neutralRig = parseRigManifest(
    makeSyntheticRig({
      eyeLCenter: [620, 180],
      eyeRCenter: [540, 180],
      mouthCenter: [580, 220],
      expressionAxes: { openMouth: 0, closedMouth: 0 },
    }),
    'neutral-mouth-drivers'
  );
  const neutral = expressionFrame(neutralRig);
  assert.ok(neutral);
  const out = new Float64Array(2);
  deformExpressionMouthPoint(
    out, neutral, PartRole.MOUTH_TONGUE,
    586, 224, 0.75, 0.8, 20,
    0, 0, 0, 0, 0, 0, 1, 1, 0, 0, true
  );
  assert.ok(Math.abs(out[0] - 586) < 1e-9);
  assert.ok(Math.abs(out[1] - 224) < 1e-9);

  // Neutral MOUTH_TONGUE_OUT anchored at mouthCenter stays centered with zero drift
  deformExpressionMouthPoint(
    out, neutral, PartRole.MOUTH_TONGUE_OUT,
    580, 220, 0.5, 0.5, 20,
    0, 0, 0, 0, 0, 0, 1, 1, 0, 0, false
  );
  assert.ok(Math.abs(out[0] - 580) < 1e-9);
  assert.ok(Math.abs(out[1] - 220) < 1e-9);

  // 2. Tilted face: fallback MOUTH_TONGUE protrusion, taper, rootDrop, droop, and mouthX sway follow face (u, v)
  const tiltedRig = parseRigManifest(
    makeSyntheticRig({
      eyeLCenter: [612, 167],
      eyeRCenter: [554, 187],
      mouthCenter: [590, 215],
      expressionAxes: { openMouth: -10, closedMouth: -14 },
    }),
    'tilted-mouth-drivers'
  );
  const tilted = expressionFrame(tiltedRig);
  assert.ok(tilted);
  const [mx, my] = tilted.mouth;
  const openEdgeX = mx + 10 * tilted.open.cos;
  const openEdgeY = my + 10 * tilted.open.sin;
  const restOut = new Float64Array(2);
  const noFallbackOut = new Float64Array(2);
  const rootOut = new Float64Array(2);
  const tipOut = new Float64Array(2);
  const tipSwayOut = new Float64Array(2);

  // With tongueOut = 0, fallback flag is a strict no-op
  deformExpressionMouthPoint(
    restOut, tilted, PartRole.MOUTH_TONGUE,
    openEdgeX, openEdgeY, 0.5, 1, 20,
    0.5, 0, 0, 0, 0, 0, 1, 1, 0, 0, true
  );
  deformExpressionMouthPoint(
    noFallbackOut, tilted, PartRole.MOUTH_TONGUE,
    openEdgeX, openEdgeY, 0.5, 1, 20,
    0.5, 0, 0, 0, 0, 0, 1, 1, 0, 0, false
  );
  assert.deepEqual([...restOut], [...noFallbackOut]);

  // With tongueOut = 1, root (v=0) tapers by 0.86 and drops by 20*0.12 = 2.4 along face +v
  deformExpressionMouthPoint(
    rootOut, tilted, PartRole.MOUTH_TONGUE,
    openEdgeX, openEdgeY, 0.5, 0, 20,
    0.5, 0, 0, 0, 0, 0, 1, 1, 0, 1, true
  );
  const [restU, restV] = projectFace(tilted, tilted.mouth, restOut[0], restOut[1]);
  const [rootU, rootV] = projectFace(tilted, tilted.mouth, rootOut[0], rootOut[1]);
  assert.ok(Math.abs(rootU - restU * 0.86) < 1e-6);
  assert.ok(Math.abs(rootV - (restV + 20 * 0.12)) < 1e-6);

  // Tip (v=1) tapers by 0.70 and droops by 20*0.52 + 8 = 18.4 along face +v
  deformExpressionMouthPoint(
    tipOut, tilted, PartRole.MOUTH_TONGUE,
    openEdgeX, openEdgeY, 0.5, 1, 20,
    0.5, 0, 0, 0, 0, 0, 1, 1, 0, 1, true
  );
  const [tipU, tipV] = projectFace(tilted, tilted.mouth, tipOut[0], tipOut[1]);
  assert.ok(Math.abs(tipU - restU * 0.70) < 1e-6);
  assert.ok(Math.abs(tipV - (restV + 20 * 0.52 + 8.0)) < 1e-6);
  assert.ok(tipV > rootV + 10);

  // Lateral mouthX sways protruding tip along face +u
  deformExpressionMouthPoint(
    tipSwayOut, tilted, PartRole.MOUTH_TONGUE,
    openEdgeX, openEdgeY, 0.5, 1, 20,
    0.5, 0, 0, 0, 1, 0, 1, 1, 0, 1, true
  );
  const [tipSwayU] = projectFace(tilted, tilted.mouth, tipSwayOut[0], tipSwayOut[1]);
  assert.ok(Math.abs(tipSwayU - (tipU + 4.5)) < 1e-6);

  // 3. Dedicated MOUTH_TONGUE_OUT extends along face +v and widens along face u as tongueOut rises
  const openDownX = mx - 10 * tilted.open.sin;
  const openDownY = my + 10 * tilted.open.cos;
  const dedRest = new Float64Array(2);
  const dedFull = new Float64Array(2);
  deformExpressionMouthPoint(
    dedRest, tilted, PartRole.MOUTH_TONGUE_OUT,
    openDownX, openDownY, 0.5, 1, 20,
    0.5, 0, 0, 0, 0, 0, 1, 1, 0, 0, false
  );
  deformExpressionMouthPoint(
    dedFull, tilted, PartRole.MOUTH_TONGUE_OUT,
    openDownX, openDownY, 0.5, 1, 20,
    0.5, 0, 0, 0, 1, 0, 1, 1, 0, 1, false
  );
  const [dedRestU, dedRestV] = projectFace(tilted, tilted.mouth, dedRest[0], dedRest[1]);
  const [dedFullU, dedFullV] = projectFace(tilted, tilted.mouth, dedFull[0], dedFull[1]);
  assert.ok(Math.abs(dedRestV - 3.2) < 1e-6);
  assert.ok(Math.abs(dedFullV - (10 * 1.04 + 3.0)) < 1e-6);
  assert.ok(Math.abs(dedFullU - (dedRestU + 4.5)) < 1e-6);

  // 4. mouthPress compresses MOUTH_CLOSED and MOUTH_POUT strictly along face v axis
  const closedDownX = mx - 10 * tilted.closed.sin;
  const closedDownY = my + 10 * tilted.closed.cos;
  const closedNoPress = new Float64Array(2);
  const closedPressed = new Float64Array(2);
  deformExpressionMouthPoint(
    closedNoPress, tilted, PartRole.MOUTH_CLOSED,
    closedDownX, closedDownY, 0.5, 1, 12,
    0, 0, 0, 0, 0, 0, 1, 1, 0, 0, false
  );
  deformExpressionMouthPoint(
    closedPressed, tilted, PartRole.MOUTH_CLOSED,
    closedDownX, closedDownY, 0.5, 1, 12,
    0, 0, 0, 0, 0, 1, 1, 1, 0, 0, false
  );
  const [cU0, cV0] = projectFace(tilted, tilted.mouth, closedNoPress[0], closedNoPress[1]);
  const [cU1, cV1] = projectFace(tilted, tilted.mouth, closedPressed[0], closedPressed[1]);
  assert.ok(Math.abs(cU0) < 1e-6 && Math.abs(cU1) < 1e-6);
  assert.ok(Math.abs(cV0 - 10) < 1e-6);
  assert.ok(Math.abs(cV1 - 5.8) < 1e-6);

  const poutDownX = mx - 10 * tilted.face.sin;
  const poutDownY = my + 10 * tilted.face.cos;
  const poutNoPress = new Float64Array(2);
  const poutPressed = new Float64Array(2);
  deformExpressionMouthPoint(
    poutNoPress, tilted, PartRole.MOUTH_POUT,
    poutDownX, poutDownY, 0.5, 1, 12,
    0.5, 0, 0, 0, 0, 0, 1, 1, 0, 0, false
  );
  deformExpressionMouthPoint(
    poutPressed, tilted, PartRole.MOUTH_POUT,
    poutDownX, poutDownY, 0.5, 1, 12,
    0.5, 0, 0, 0, 0, 1, 1, 1, 0, 0, false
  );
  const [, pV0] = projectFace(tilted, tilted.mouth, poutNoPress[0], poutNoPress[1]);
  const [, pV1] = projectFace(tilted, tilted.mouth, poutPressed[0], poutPressed[1]);
  assert.ok(Math.abs(pV1 - pV0 * 0.7) < 1e-6);

  // 5. lidLayer uses axParallax so sclera width stays synced when head9Axis.parallaxScale < 1
  const [rx, ry] = tilted.right;
  const eyeEdgeX = rx + 10 * tilted.face.cos;
  const eyeEdgeY = ry + 10 * tilted.face.sin;
  const lidScaled = new Float64Array(2);
  deformExpressionLidPoint(
    lidScaled, tilted, PartRole.EYE_SCLERA, false,
    eyeEdgeX, eyeEdgeY, 0.5, 1, 0, 0.5, 1, 0
  );
  const [lidU] = projectFace(tilted, tilted.right, lidScaled[0], lidScaled[1]);
  assert.ok(Math.abs(lidU - 10 * (1 - 0.5 * 0.10)) < 1e-6);
});

const charactersDir = new URL('../public/characters/', import.meta.url);
const bundledCalibratedIds = ['ai-deepseek', 'ai-claude', 'ai-gemini', 'ai-glm', 'ai-minimax', 'ai-kimi'];
const presentCalibratedIds = bundledCalibratedIds.filter(id =>
  existsSync(new URL(id + '/rig.json', charactersDir))
);
const hasAiGpt = existsSync(new URL('ai-gpt/rig.json', charactersDir));

test(
  'bundled AI Girls expressionAxes presets align mouth and eyelid axes',
  { skip: presentCalibratedIds.length === 0 && !hasAiGpt },
  () => {
    const read = id => JSON.parse(readFileSync(new URL(id + '/rig.json', charactersDir), 'utf8'));
    for (const id of presentCalibratedIds) {
      const frame = expressionFrame(parseRigManifest(read(id), id));
      assertMouthFollowsEyeLine(frame, id);
      assertEyeCompression(frame, id);
    }
    if (hasAiGpt) {
      assert.equal(expressionFrame(parseRigManifest(read('ai-gpt'), 'ai-gpt')), null);
    }
  }
);
