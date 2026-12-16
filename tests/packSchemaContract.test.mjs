import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import {
  formatExpressionLabel,
  listExpressionPresets,
  resolveExpressionPreset,
} from '../src/characters/expressions.ts';
import { resolveEyeGazeConfig } from '../src/engine/eyeGazeConfig.ts';
import { PartRole, classifyPartRole, isHead9AxisEligiblePart } from '../src/engine/partRole.ts';

function createSyntheticRig() {
  return {
    schema: 2,
    modelName: 'Synthetic Contract Rig',
    version: '1.0.0',
    canvasWidth: 1024,
    canvasHeight: 1536,
    headPivot: [512, 540],
    neckPivot: [512, 590],
    eyeLCenter: [576, 448],
    eyeRCenter: [448, 448],
    mouthCenter: [512, 520],
    parts: [
      {
        id: 'back_hair',
        name: 'Back Hair',
        nameZh: '后发',
        group: 'hair',
        src: './parts/back_hair.png',
        zIndex: 10,
        pivot: [512, 360],
        bounds: { x: 260, y: 200, w: 504, h: 600 },
        meshCols: 8,
        meshRows: 10,
        visible: true,
        opacity: 1,
      },
      {
        id: 'body_inner',
        name: 'Body Inner',
        nameZh: '身体',
        group: 'body',
        src: './parts/body_inner.png',
        zIndex: 20,
        pivot: [512, 920],
        bounds: { x: 320, y: 560, w: 384, h: 720 },
        meshCols: 8,
        meshRows: 10,
        visible: true,
        opacity: 1,
      },
      {
        id: 'face_base',
        name: 'Face Base',
        nameZh: '脸部',
        group: 'face',
        src: './parts/face_base.png',
        zIndex: 30,
        pivot: [512, 460],
        bounds: { x: 360, y: 310, w: 304, h: 290 },
        meshCols: 8,
        meshRows: 8,
        visible: true,
        opacity: 1,
      },
      {
        id: 'eye_R_lashes_upper',
        name: 'Right Upper Lash',
        nameZh: '右眼上睫毛',
        group: 'face',
        src: './parts/eye_R_lashes_upper.png',
        zIndex: 40,
        pivot: [448, 440],
        bounds: { x: 416, y: 424, w: 64, h: 24 },
        meshCols: 4,
        meshRows: 3,
        visible: true,
        opacity: 1,
      },
      {
        id: 'brow_R',
        name: 'Right Brow',
        nameZh: '右眉',
        group: 'face',
        src: './parts/brow_R.png',
        zIndex: 45,
        pivot: [448, 404],
        bounds: { x: 416, y: 396, w: 64, h: 16 },
        meshCols: 4,
        meshRows: 2,
        visible: true,
        opacity: 1,
      },
      {
        id: 'prop_hand_phone',
        name: 'Handheld Prop',
        nameZh: '手持道具',
        group: 'accessory',
        src: './parts/prop_hand_phone.png',
        zIndex: 60,
        pivot: [390, 780],
        bounds: { x: 350, y: 740, w: 120, h: 160 },
        meshCols: 4,
        meshRows: 4,
        visible: false,
        opacity: 1,
      },
    ],
  };
}

function makeZeroGrid16() {
  return { dx: new Array(16).fill(0), dy: new Array(16).fill(0) };
}

function makeNonZeroGrid16(dx, dy) {
  return { dx: new Array(16).fill(dx), dy: new Array(16).fill(dy) };
}

test('mutating every optional rig.json root and Live2DPartMeta field changes contentHash', () => {
  const baseRaw = createSyntheticRig();
  const baseManifest = parseRigManifest(baseRaw, 'synthetic');
  const baseHash = baseManifest.contentHash;

  const mutations = [
    [
      'part.physicsScale',
      (r) => {
        r.parts[0].physicsScale = 0.35;
      },
    ],
    [
      'part.attach',
      (r) => {
        r.parts[5].attach = 'hand_R';
      },
    ],
    [
      'part.overBangs',
      (r) => {
        r.parts[3].overBangs = false;
      },
    ],
    [
      'root.bust',
      (r) => {
        r.bust = {
          left: [560, 720],
          right: [464, 720],
          radius: [90, 80],
          amount: 0.75,
        };
      },
    ],
    [
      'root.faceTurn',
      (r) => {
        r.faceTurn = { chinHeight: 0.85, neckJoin: [512, 580] };
      },
    ],
    [
      'root.head9Axis',
      (r) => {
        r.head9Axis = {
          parts: {
            face_base: {
              center: makeZeroGrid16(),
              left: makeNonZeroGrid16(-8, 0),
              right: makeNonZeroGrid16(8, 0),
              up: makeNonZeroGrid16(0, -6),
              down: makeNonZeroGrid16(0, 6),
              upLeft: makeNonZeroGrid16(-6, -4),
              upRight: makeNonZeroGrid16(6, -4),
              downLeft: makeNonZeroGrid16(-6, 4),
              downRight: makeNonZeroGrid16(6, 4),
            },
          },
        };
      },
    ],
    [
      'part.angleOpacity',
      (r) => {
        r.parts[2].angleOpacity = {
          x: { minOpacity: 0.2, maxOpacity: 1.0, fadeOutStart: 10, fadeOutEnd: 25 },
        };
      },
    ],
    [
      'part.zShiftByAngleX',
      (r) => {
        r.parts[0].zShiftByAngleX = { neg: -15, pos: 15, threshold: 4 };
      },
    ],
    [
      'part.grip',
      (r) => {
        r.parts[5].grip = { part: 'body_inner', at: [410, 810] };
      },
    ],
    [
      'root.eyeLCenter (eyeGaze anchor geometry)',
      (r) => {
        r.eyeLCenter = [580, 448];
      },
    ],
  ];

  for (const [label, mutate] of mutations) {
    const raw = structuredClone(baseRaw);
    mutate(raw);
    const parsed = parseRigManifest(raw, 'synthetic');
    assert.notEqual(
      parsed.contentHash,
      baseHash,
      `Expected mutating ${label} to bust rig contentHash`
    );
  }

  // Also verify pack-level render.eyeGaze override resolves cleanly and differs from default
  const defaultGaze = resolveEyeGazeConfig(undefined, false);
  const customGaze = resolveEyeGazeConfig(
    {
      ...defaultGaze,
      irisX: defaultGaze.irisX + 2.5,
    },
    false
  );
  assert.notEqual(customGaze.irisX, defaultGaze.irisX);
});

test('parseRigManifest validates physicsScale range, attach enum, and overBangs boolean', () => {
  const valid = createSyntheticRig();
  valid.parts[0].physicsScale = 0;
  valid.parts[1].physicsScale = 2;
  valid.parts[3].overBangs = false;
  valid.parts[4].overBangs = true;
  valid.parts[5].attach = 'shoulder_L';
  const parsed = parseRigManifest(valid, 'synthetic');
  assert.equal(parsed.parts.find((p) => p.id === 'back_hair')?.physicsScale, 0);
  assert.equal(parsed.parts.find((p) => p.id === 'body_inner')?.physicsScale, 2);
  assert.equal(parsed.parts.find((p) => p.id === 'eye_R_lashes_upper')?.overBangs, false);
  assert.equal(parsed.parts.find((p) => p.id === 'brow_R')?.overBangs, undefined);
  assert.equal(parsed.parts.find((p) => p.id === 'prop_hand_phone')?.attach, 'shoulder_L');

  for (const badScale of [-0.01, 2.01, Number.NaN, '1']) {
    const raw = createSyntheticRig();
    raw.parts[0].physicsScale = badScale;
    assert.throws(() => parseRigManifest(raw, 'synthetic'), /physicsScale/);
  }

  const badAttach = createSyntheticRig();
  badAttach.parts[5].attach = 'foot_L';
  assert.throws(() => parseRigManifest(badAttach, 'synthetic'), /attach/);

  const badOverBangs = createSyntheticRig();
  badOverBangs.parts[3].overBangs = 'false';
  assert.throws(() => parseRigManifest(badOverBangs, 'synthetic'), /overBangs/);
});

test('classifyPartRole honors declarative attach and preserves legacy PROP_HAND when omitted', () => {
  assert.deepEqual(
    classifyPartRole({ id: 'prop_hand_phone', group: 'accessory', attach: 'hand_R' }),
    { role: PartRole.ARM_LIMB, sideSign: -1, isExactId: false }
  );
  assert.deepEqual(
    classifyPartRole({ id: 'prop_hand_mic', group: 'accessory', attach: 'hand_L' }),
    { role: PartRole.ARM_LIMB, sideSign: 1, isExactId: false }
  );
  assert.deepEqual(
    classifyPartRole({ id: 'prop_plush', group: 'accessory', attach: 'shoulder_L' }),
    { role: PartRole.PROP_SHOULDER, sideSign: 1, isExactId: false }
  );
  assert.deepEqual(
    classifyPartRole({ id: 'prop_plush', group: 'accessory', attach: 'shoulder_R' }),
    { role: PartRole.PROP_SHOULDER, sideSign: -1, isExactId: false }
  );
  assert.deepEqual(
    classifyPartRole({ id: 'prop_ring', group: 'accessory', attach: 'head' }),
    { role: PartRole.PROP_HEAD, sideSign: 0, isExactId: true }
  );
  assert.deepEqual(
    classifyPartRole({ id: 'prop_badge', group: 'accessory', attach: 'head_float' }),
    { role: PartRole.PROP_FLOAT, sideSign: 0, isExactId: false }
  );

  // Declarative head attach is eligible for head9Axis; shoulder/hand/float are not
  assert.equal(isHead9AxisEligiblePart({ id: 'prop_ring', group: 'accessory', attach: 'head' }), true);
  assert.equal(isHead9AxisEligiblePart({ id: 'prop_plush', group: 'accessory', attach: 'shoulder_L' }), false);
  assert.equal(isHead9AxisEligiblePart({ id: 'prop_hand_phone', group: 'accessory', attach: 'hand_R' }), false);

  // Omitted attach preserves legacy PROP_HAND behavior and has zero character-specific 'halo' heuristics
  assert.equal(
    classifyPartRole({ id: 'prop_white_rice_bowl', group: 'accessory' }).role,
    PartRole.PROP_HAND
  );
  assert.equal(
    classifyPartRole({ id: 'prop_begging_basin', group: 'accessory' }).role,
    PartRole.PROP_HAND
  );
  assert.equal(
    classifyPartRole({ id: 'prop_hand_item', group: 'accessory' }).role,
    PartRole.PROP_HAND
  );
  assert.equal(
    classifyPartRole({ id: 'prop_halo_ring', group: 'accessory' }).role,
    PartRole.PROP_FLOAT
  );
});

test('expression gateway lists, resolves, and formats built-in + pack expressions cleanly', () => {
  const builtIn = listExpressionPresets(null);
  assert.ok(builtIn.length >= 8);

  const syntheticPack = {
    expressions: [
      {
        id: 'pack_wink_peace',
        name: 'Wink + Peace',
        nameZh: '招牌 Wink',
        accent: '#F472B6',
        description: 'Synthetic pack expression',
        params: { ParamEyeROpen: 0, ParamMouthOpenY: 0.7 },
        partVisibility: { arm_R: false, hand_R_peace: true },
        keywords: 'wink peace',
      },
    ],
  };

  const combined = listExpressionPresets(syntheticPack);
  assert.equal(combined.length, builtIn.length + 1);
  assert.equal(resolveExpressionPreset('pack_wink_peace', syntheticPack)?.name, 'Wink + Peace');
  assert.equal(resolveExpressionPreset('pack_wink_peace', null), undefined);
  assert.equal(resolveExpressionPreset('happy', syntheticPack)?.id, 'happy');

  const packExpr = resolveExpressionPreset('pack_wink_peace', syntheticPack);
  assert.equal(formatExpressionLabel(packExpr, 'en', {}), 'Wink + Peace');
  assert.equal(formatExpressionLabel(packExpr, 'zh-CN', {}), '招牌 Wink');
  assert.equal(formatExpressionLabel(packExpr, 'en', { pack_wink_peace: 'Custom' }), 'Custom');
});

test('expression gateway normalizes sparse pack expression params onto neutral defaults and resets pack-touched pose channels', () => {
  const syntheticPack = {
    expressions: [
      {
        id: 'pack_wink_tilt',
        name: 'Wink Tilt',
        nameZh: '歪头 Wink',
        accent: '#F472B6',
        description: 'Sparse wink expression with head roll',
        params: { ParamEyeROpen: 0, ParamMouthOpenY: 0.72, ParamAngleZ: 6.5 },
      },
    ],
  };

  const wink = resolveExpressionPreset('pack_wink_tilt', syntheticPack);
  assert.ok(wink);
  // Sparse pack expression must include full neutral facial channels so prior shy/pout channels never leak
  assert.equal(wink.params.ParamEyeLOpen, 1);
  assert.equal(wink.params.ParamEyeROpen, 0);
  assert.equal(wink.params.ParamMouthOpenY, 0.72);
  assert.equal(wink.params.ParamCheekPuff, 0);
  assert.equal(wink.params.ParamMouthPucker, 0);
  assert.equal(wink.params.ParamAngleZ, 6.5);

  // Neutral 'default' (and other presets) for this pack must reset ParamAngleZ back to 0
  const neutralForPack = resolveExpressionPreset('default', syntheticPack);
  assert.equal(neutralForPack?.params.ParamAngleZ, 0);
  const happyForPack = resolveExpressionPreset('happy', syntheticPack);
  assert.equal(happyForPack?.params.ParamAngleZ, 0);

  // Packs without pose-channel expressions do not inject ParamAngleZ into neutral
  const plainNeutral = resolveExpressionPreset('default', null);
  assert.equal(plainNeutral?.params.ParamAngleZ, undefined);
});

test('parseRigManifest parses declarative glowOverlay and glowPhase fields, updates contentHash, and enables ledGlow capability', () => {
  const baseRig = createSyntheticRig();
  const baseParsed = parseRigManifest(baseRig, 'synthetic');
  assert.equal(baseParsed.capabilities.ledGlow, false);

  const glowRig = createSyntheticRig();
  glowRig.parts.push({
    id: 'accessory_neon_overlay',
    name: 'Neon Overlay',
    nameZh: '霓虹灯层',
    group: 'accessory',
    src: './parts/accessory_neon_overlay.png',
    zIndex: 60,
    pivot: [512, 320],
    bounds: { x: 420, y: 260, w: 184, h: 120 },
    meshCols: 4,
    meshRows: 4,
    visible: true,
    opacity: 1,
    glowOverlay: true,
    glowPhase: 0.55,
  });

  const glowParsed = parseRigManifest(glowRig, 'synthetic');
  const overlay = glowParsed.parts.find((p) => p.id === 'accessory_neon_overlay');
  assert.equal(overlay?.glowOverlay, true);
  assert.equal(overlay?.glowPhase, 0.55);
  assert.equal(glowParsed.capabilities.ledGlow, true);

  const shiftedRig = structuredClone(glowRig);
  shiftedRig.parts[shiftedRig.parts.length - 1].glowPhase = 1.15;
  const shiftedParsed = parseRigManifest(shiftedRig, 'synthetic');
  assert.notEqual(shiftedParsed.contentHash, glowParsed.contentHash);

  const badOverlay = structuredClone(glowRig);
  badOverlay.parts[badOverlay.parts.length - 1].glowOverlay = 'yes';
  assert.throws(() => parseRigManifest(badOverlay, 'synthetic'), /Invalid glowOverlay/);

  const badPhase = structuredClone(glowRig);
  badPhase.parts[badPhase.parts.length - 1].glowPhase = 'fast';
  assert.throws(() => parseRigManifest(badPhase, 'synthetic'), /Invalid numeric field "parts\[\d+\]\.glowPhase"/);
});
