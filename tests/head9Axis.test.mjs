import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { evalCubicWarpDeltaInto } from '../src/engine/bezierWarp.ts';
import {
  computeEffectivePartZIndex,
  computeHead9AxisBounds,
  evaluateAngleOpacity,
  interpolateHead9AxisGridInto,
  isHead9AxisActive,
  sortDrawOrderInPlace,
} from '../src/engine/head9Axis.ts';
import {
  PartRole,
  classifyPartRole,
  isHead9AxisEligiblePart,
  isHeadAttachedRole,
} from '../src/engine/partRole.ts';
import { computeBangsShadowOpacity } from '../src/engine/bangsPassPlan.ts';
import { resolveHead9AxisStatus } from '../src/components/studioPanelModel.ts';
import { applyActorView } from '../src/stage/castCore.ts';
import { augmentRigManifest, isUserAccessoryPartId } from '../src/accessories/userAccessories.ts';

function grid16(value) {
  return Array.from({ length: 16 }, () => value);
}

function sampleRig(overrides = {}) {
  return {
    schema: 2,
    modelName: 'Head 9-Axis Fixture',
    version: '1.0.0',
    canvasWidth: 1024,
    canvasHeight: 1536,
    headPivot: [512, 480],
    neckPivot: [512, 560],
    eyeLCenter: [430, 440],
    eyeRCenter: [594, 440],
    mouthCenter: [512, 510],
    parts: [
      {
        id: 'hair_back',
        name: 'Back Hair',
        group: 'hair',
        zIndex: 10,
        pivot: [512, 480],
        meshCols: 4,
        meshRows: 4,
        src: 'parts/hair_back.png',
        bounds: { x: 260, y: 200, w: 500, h: 600 },
      },
      {
        id: 'face_base',
        name: 'Face Base',
        group: 'face',
        zIndex: 30,
        pivot: [512, 480],
        meshCols: 4,
        meshRows: 4,
        src: 'parts/face_base.png',
        bounds: { x: 360, y: 310, w: 304, h: 310 },
      },
      {
        id: 'ear_L',
        name: 'Left Ear',
        group: 'head',
        zIndex: 35,
        pivot: [360, 450],
        meshCols: 2,
        meshRows: 2,
        src: 'parts/ear_L.png',
        bounds: { x: 320, y: 410, w: 56, h: 80 },
      },
      {
        id: 'ear_R',
        name: 'Right Ear',
        group: 'head',
        zIndex: 36,
        pivot: [664, 450],
        meshCols: 2,
        meshRows: 2,
        src: 'parts/ear_R.png',
        bounds: { x: 648, y: 410, w: 56, h: 80 },
      },
      {
        id: 'nose',
        name: 'Nose',
        group: 'face',
        zIndex: 40,
        pivot: [512, 465],
        meshCols: 2,
        meshRows: 2,
        src: 'parts/nose.png',
        bounds: { x: 498, y: 452, w: 28, h: 28 },
      },
    ],
    ...overrides,
  };
}

test('legacy rigs without 9-axis fields default to head9Axis=null and capabilities.head9Axis=false', () => {
  const manifest = parseRigManifest(sampleRig(), 'test-legacy');
  assert.equal(manifest.head9Axis, null);
  assert.equal(manifest.capabilities.head9Axis, false);

  const optedOutFalse = parseRigManifest(sampleRig({ head9Axis: false }), 'test-legacy');
  assert.equal(optedOutFalse.head9Axis, null);
  assert.equal(optedOutFalse.capabilities.head9Axis, false);

  const optedOutNull = parseRigManifest(sampleRig({ head9Axis: null }), 'test-legacy');
  assert.equal(optedOutNull.head9Axis, null);
  assert.equal(optedOutNull.capabilities.head9Axis, false);
});

test('parseRigManifest parses head9Axis parts, optional/explicit group bounds, angleOpacity, and zShiftByAngleX', () => {
  const base = sampleRig();
  const baseManifest = parseRigManifest(base, 'test-9axis');

  const raw = sampleRig({
    head9Axis: {
      version: 1,
      parallaxScale: 0.75,
      groups: {
        face: {
          exclude: ['nose'],
          left: { dx: grid16(-6), dy: grid16(0) },
          right: { dx: grid16(6), dy: grid16(0) },
          up: { dx: grid16(0), dy: grid16(-5) },
          down: { dx: grid16(0), dy: grid16(5) },
          upRight: { dx: grid16(8), dy: grid16(-7) },
        },
        head: {
          bounds: { x: 300, y: 380, w: 420, h: 140 },
          left: { dx: grid16(-3), dy: grid16(0) },
        },
      },
      parts: {
        face_base: {
          downLeft: { dx: grid16(-4), dy: grid16(9) },
        },
      },
    },
  });
  raw.parts[1].angleOpacity = {
    x: { fadeInStart: 8, fadeInEnd: 26, minOpacity: 0, maxOpacity: 1 },
  };
  raw.parts[3].zShiftByAngleX = { neg: -25, pos: 0, threshold: 14 };

  const manifest = parseRigManifest(raw, 'test-9axis', {
    assetBaseUrl: 'https://cdn.jsdelivr.net/gh/Misakago/demo@v1.0.0/characters/test',
  });

  assert.equal(manifest.capabilities.head9Axis, true);
  assert.ok(manifest.head9Axis);
  assert.equal(manifest.head9Axis.parallaxScale, 0.75);
  // Omitted group bounds are deferred to WebGL loadRig so only actually-bound head parts contribute.
  assert.equal(manifest.head9Axis.groups.face?.bounds, undefined);
  assert.deepEqual(manifest.head9Axis.groups.head?.bounds, { x: 300, y: 380, w: 420, h: 140 });
  assert.deepEqual(manifest.head9Axis.groups.face?.exclude, ['nose']);
  assert.ok(Array.isArray(manifest.head9Axis.parts.face_base?.downLeft?.dx));
  assert.equal(manifest.head9Axis.parts.face_base?.downLeft?.dy[0], 9);
  assert.deepEqual(manifest.parts.find((p) => p.id === 'ear_R')?.zShiftByAngleX, {
    neg: -25,
    pos: 0,
    threshold: 14,
  });
  assert.notEqual(manifest.contentHash, baseManifest.contentHash);

  // Exporting via JSON.stringify (Studio's Export rig.json) must round-trip losslessly.
  const roundTripped = parseRigManifest(JSON.parse(JSON.stringify(manifest)), 'test-9axis', {
    assetBaseUrl: 'https://cdn.jsdelivr.net/gh/Misakago/demo@v1.0.0/characters/test',
  });
  assert.equal(roundTripped.capabilities.head9Axis, true);
  assert.equal(roundTripped.contentHash, manifest.contentHash);
  assert.deepEqual(roundTripped.head9Axis, manifest.head9Axis);
  assert.deepEqual(roundTripped.parts.find((p) => p.id === 'face_base')?.angleOpacity, manifest.parts.find((p) => p.id === 'face_base')?.angleOpacity);
  assert.deepEqual(roundTripped.parts.find((p) => p.id === 'ear_R')?.zShiftByAngleX, manifest.parts.find((p) => p.id === 'ear_R')?.zShiftByAngleX);

  // Prototype property names on parts do not pollute or leak via head9Axis.parts lookups
  const protoRig = sampleRig({
    head9Axis: { parts: { face_base: { left: { dx: grid16(-2), dy: grid16(0) } } } },
  });
  protoRig.parts.push({
    id: 'toString',
    name: 'Test',
    group: 'head',
    zIndex: 50,
    pivot: [512, 480],
    meshCols: 2,
    meshRows: 2,
    src: 'parts/face_base.png',
    bounds: { x: 400, y: 400, w: 100, h: 100 },
  });
  const protoManifest = parseRigManifest(protoRig, 'test-proto');
  assert.equal(Object.hasOwn(protoManifest.head9Axis.parts, 'toString'), false);
});

test('part-only angleOpacity or zShiftByAngleX still enables capabilities.head9Axis', () => {
  const withOpacity = sampleRig();
  withOpacity.parts[1].angleOpacity = { y: { fadeOutStart: -24, fadeOutEnd: -6, minOpacity: 0.2 } };
  const m1 = parseRigManifest(withOpacity, 'test-ao');
  assert.equal(m1.head9Axis, null);
  assert.equal(m1.capabilities.head9Axis, true);

  const withZShift = sampleRig();
  withZShift.parts[2].zShiftByAngleX = { pos: -15 };
  const m2 = parseRigManifest(withZShift, 'test-zs');
  assert.equal(m2.head9Axis, null);
  assert.equal(m2.capabilities.head9Axis, true);
  assert.equal(m2.parts.find((p) => p.id === 'ear_L')?.zShiftByAngleX?.threshold, 12);
});

test('parseRigManifest rejects malformed head9Axis, angleOpacity, and zShiftByAngleX payloads', () => {
  assert.throws(() => parseRigManifest(sampleRig({ head9Axis: 'bad' }), 'test-err'));
  assert.throws(() => parseRigManifest(sampleRig({ head9Axis: {} }), 'test-err'));
  assert.throws(() =>
    parseRigManifest(sampleRig({ head9Axis: { version: 2, parts: { face_base: { left: { dx: grid16(0), dy: grid16(0) } } } } }), 'test-err')
  );
  assert.throws(() =>
    parseRigManifest(sampleRig({ head9Axis: { parallaxScale: 1.5, parts: { face_base: { left: { dx: grid16(0), dy: grid16(0) } } } } }), 'test-err')
  );
  assert.throws(() =>
    parseRigManifest(sampleRig({ head9Axis: { parts: { missing_part: { left: { dx: grid16(0), dy: grid16(0) } } } } }), 'test-err')
  );
  assert.throws(() =>
    parseRigManifest(sampleRig({ head9Axis: { parts: { face_base: { left: { dx: [1, 2], dy: grid16(0) } } } } }), 'test-err')
  );
  assert.throws(() =>
    parseRigManifest(sampleRig({ head9Axis: { parts: { face_base: { bogusPose: { dx: grid16(0), dy: grid16(0) } } } } }), 'test-err')
  );
  assert.throws(() =>
    parseRigManifest(sampleRig({ head9Axis: { groups: { body: { left: { dx: grid16(0), dy: grid16(0) } } } } }), 'test-err')
  );
  const withBodyPart = sampleRig({
    head9Axis: { parts: { body_inner: { left: { dx: grid16(0), dy: grid16(0) } } } },
  });
  withBodyPart.parts.push({
    id: 'body_inner',
    name: 'Body Inner',
    group: 'body',
    zIndex: 5,
    pivot: [512, 760],
    meshCols: 4,
    meshRows: 4,
    src: 'parts/body_inner.png',
    bounds: { x: 320, y: 540, w: 384, h: 460 },
  });
  assert.throws(() => parseRigManifest(withBodyPart, 'test-err'));

  const badOpacity = sampleRig();
  badOpacity.parts[1].angleOpacity = { x: { fadeInStart: 20, fadeInEnd: 10 } };
  assert.throws(() => parseRigManifest(badOpacity, 'test-err'));

  const badOverlap = sampleRig();
  badOverlap.parts[1].angleOpacity = {
    x: { fadeInStart: -10, fadeInEnd: 10, fadeOutStart: 5, fadeOutEnd: 20 },
  };
  assert.throws(() => parseRigManifest(badOverlap, 'test-err'));

  const badOpacityKey = sampleRig();
  badOpacityKey.parts[1].angleOpacity = {
    x: { fadeInStart: 8, fadeInEnd: 26, minAlpha: 0.2 },
  };
  assert.throws(() => parseRigManifest(badOpacityKey, 'test-err'));

  const badZShift = sampleRig();
  badZShift.parts[2].zShiftByAngleX = { neg: 0, pos: 0 };
  assert.throws(() => parseRigManifest(badZShift, 'test-err'));

  const badZThreshold = sampleRig();
  badZThreshold.parts[2].zShiftByAngleX = { neg: -10, threshold: 45 };
  assert.throws(() => parseRigManifest(badZThreshold, 'test-err'));

  // Unknown root keys, unknown pose keys, excessive deltas, empty exclude IDs, and non-positive bounds
  assert.throws(() =>
    parseRigManifest(
      sampleRig({
        head9Axis: {
          paralaxScale: 0.5,
          parts: { face_base: { left: { dx: grid16(0), dy: grid16(0) } } },
        },
      }),
      'test-err'
    )
  );
  assert.throws(() =>
    parseRigManifest(
      sampleRig({
        head9Axis: {
          parts: { face_base: { left: { dx: grid16(0), dy: grid16(0), dz: grid16(0) } } },
        },
      }),
      'test-err'
    )
  );
  assert.throws(() =>
    parseRigManifest(
      sampleRig({
        head9Axis: {
          parts: { face_base: { left: { dx: grid16(1e6), dy: grid16(0) } } },
        },
      }),
      'test-err'
    )
  );
  assert.throws(() =>
    parseRigManifest(
      sampleRig({
        head9Axis: {
          groups: {
            face: { exclude: [''], left: { dx: grid16(0), dy: grid16(0) } },
          },
        },
      }),
      'test-err'
    )
  );
  assert.throws(() =>
    parseRigManifest(
      sampleRig({
        head9Axis: {
          groups: {
            face: { exclude: ['noes'], left: { dx: grid16(0), dy: grid16(0) } },
          },
        },
      }),
      'test-err'
    )
  );
  assert.throws(() =>
    parseRigManifest(
      sampleRig({
        head9Axis: {
          groups: {
            face: { bounds: { x: 0, y: 0, w: 0, h: 100 }, left: { dx: grid16(0), dy: grid16(0) } },
          },
        },
      }),
      'test-err'
    )
  );
  assert.throws(() =>
    parseRigManifest(
      sampleRig({
        head9Axis: {
          groups: {
            face: {
              bounds: { x: 0, y: 0, w: 100, h: 100, width: 100 },
              left: { dx: grid16(0), dy: grid16(0) },
            },
          },
        },
      }),
      'test-err'
    )
  );
});

test('parser validation aligns with renderer binding eligibility for part and group grids', () => {
  assert.equal(classifyPartRole({ id: 'collar_base', group: 'accessory' }).role, PartRole.CHEST_ACCESSORY);
  assert.equal(isHeadAttachedRole(PartRole.CHEST_ACCESSORY), false);
  assert.equal(isHead9AxisEligiblePart({ id: 'collar_base', group: 'accessory' }), false);
  assert.equal(isHead9AxisEligiblePart({ id: 'waist_ribbon', group: 'accessory' }), false);
  assert.equal(isHead9AxisEligiblePart({ id: 'prop_user_hat_crown', group: 'accessory' }), false);
  assert.equal(isHead9AxisEligiblePart({ id: 'headdress_main', group: 'accessory' }), true);
  assert.equal(isHead9AxisEligiblePart({ id: 'glasses', group: 'accessory' }), true);
  assert.equal(isHead9AxisEligiblePart({ id: 'face_base', group: 'face' }), true);
  assert.equal(isHead9AxisEligiblePart({ id: 'body_inner', group: 'body' }), false);

  const collarPart = {
    id: 'collar_base',
    name: 'Collar Base',
    group: 'accessory',
    zIndex: 25,
    pivot: [512, 560],
    meshCols: 4,
    meshRows: 4,
    src: 'parts/collar_base.png',
    bounds: { x: 420, y: 520, w: 184, h: 90 },
  };
  const headdressPart = {
    id: 'headdress_main',
    name: 'Headdress',
    group: 'accessory',
    zIndex: 70,
    pivot: [512, 260],
    meshCols: 4,
    meshRows: 4,
    src: 'parts/headdress_main.png',
    bounds: { x: 350, y: 180, w: 324, h: 110 },
  };

  // Single part grid on collar_base in accessory group with parallaxScale: 0 must be rejected
  const collarPartRig = sampleRig({
    head9Axis: {
      parallaxScale: 0,
      parts: { collar_base: { left: { dx: grid16(-5), dy: grid16(0) } } },
    },
  });
  collarPartRig.parts.push(collarPart);
  assert.throws(() => parseRigManifest(collarPartRig, 'test-collar-part'));

  // Group grid on accessory containing only collar_base must be rejected (both auto and explicit bounds)
  const collarGroupAutoRig = sampleRig({
    head9Axis: {
      parallaxScale: 0,
      groups: { accessory: { left: { dx: grid16(-5), dy: grid16(0) } } },
    },
  });
  collarGroupAutoRig.parts.push(collarPart);
  assert.throws(() => parseRigManifest(collarGroupAutoRig, 'test-collar-group-auto'));

  const collarGroupExplicitRig = sampleRig({
    head9Axis: {
      parallaxScale: 0,
      groups: {
        accessory: {
          bounds: { x: 420, y: 520, w: 184, h: 90 },
          left: { dx: grid16(-5), dy: grid16(0) },
        },
      },
    },
  });
  collarGroupExplicitRig.parts.push(collarPart);
  assert.throws(() => parseRigManifest(collarGroupExplicitRig, 'test-collar-group-explicit'));

  // Mixed accessory group with a bindable head part succeeds, unless all head parts are excluded
  const mixedAccessoryRig = sampleRig({
    head9Axis: {
      parallaxScale: 0,
      groups: { accessory: { left: { dx: grid16(-5), dy: grid16(0) } } },
    },
  });
  mixedAccessoryRig.parts.push(collarPart, headdressPart);
  const parsedMixed = parseRigManifest(mixedAccessoryRig, 'test-mixed-accessory');
  assert.equal(parsedMixed.capabilities.head9Axis, true);
  assert.ok(parsedMixed.head9Axis?.groups.accessory);

  const allHeadExcludedRig = sampleRig({
    head9Axis: {
      parallaxScale: 0,
      groups: {
        accessory: {
          exclude: ['headdress_main'],
          bounds: { x: 350, y: 180, w: 324, h: 110 },
          left: { dx: grid16(-5), dy: grid16(0) },
        },
      },
    },
  });
  allHeadExcludedRig.parts.push(collarPart, headdressPart);
  assert.throws(() => parseRigManifest(allHeadExcludedRig, 'test-mixed-all-excluded'));

  // User-worn accessory part IDs are rejected in head9Axis.parts
  const userPropRig = sampleRig({
    head9Axis: {
      parts: { prop_user_hat_crown: { left: { dx: grid16(-5), dy: grid16(0) } } },
    },
  });
  userPropRig.parts.push({
    ...headdressPart,
    id: 'prop_user_hat_crown',
  });
  assert.throws(() => parseRigManifest(userPropRig, 'test-user-prop'));
});

test('rig fingerprint encodes head9Axis group exclusions unambiguously for same-pack reloads', () => {
  const makeReloadFixture = (exclude) => {
    const raw = sampleRig({
      head9Axis: {
        groups: {
          face: {
            exclude,
            left: { dx: grid16(-6), dy: grid16(0) },
          },
        },
      },
    });
    raw.parts.push(
      {
        id: 'face_a',
        name: 'Face A',
        group: 'face',
        zIndex: 31,
        pivot: [512, 480],
        meshCols: 2,
        meshRows: 2,
        src: 'parts/face_a.png',
        bounds: { x: 400, y: 360, w: 80, h: 80 },
      },
      {
        id: 'face_b',
        name: 'Face B',
        group: 'face',
        zIndex: 32,
        pivot: [512, 480],
        meshCols: 2,
        meshRows: 2,
        src: 'parts/face_b.png',
        bounds: { x: 520, y: 360, w: 80, h: 80 },
      },
      {
        id: 'face_a,face_b',
        name: 'Face Comma',
        group: 'face',
        zIndex: 33,
        pivot: [512, 480],
        meshCols: 2,
        meshRows: 2,
        src: 'parts/face_comma.png',
        bounds: { x: 460, y: 360, w: 80, h: 80 },
      }
    );
    return parseRigManifest(raw, 'same-pack-id');
  };

  const singleComma = makeReloadFixture(['face_a,face_b']);
  const twoParts = makeReloadFixture(['face_a', 'face_b']);
  const cacheKeyA = `${singleComma.packId}::${singleComma.contentHash}`;
  const cacheKeyB = `${twoParts.packId}::${twoParts.contentHash}`;

  assert.notEqual(singleComma.contentHash, twoParts.contentHash);
  assert.notEqual(cacheKeyA, cacheKeyB);
  assert.deepEqual(singleComma.head9Axis?.groups.face?.exclude, ['face_a,face_b']);
  assert.deepEqual(twoParts.head9Axis?.groups.face?.exclude, ['face_a', 'face_b']);

  // Moving a part between groups under the same packId also invalidates the rig cache key
  const rawHead = sampleRig({
    head9Axis: { groups: { face: { left: { dx: grid16(-6), dy: grid16(0) } } } },
  });
  const rawFace = sampleRig({
    head9Axis: { groups: { face: { left: { dx: grid16(-6), dy: grid16(0) } } } },
  });
  rawFace.parts.find((p) => p.id === 'ear_L').group = 'face';
  const movedFromHead = parseRigManifest(rawHead, 'same-pack-group');
  const movedToFace = parseRigManifest(rawFace, 'same-pack-group');
  assert.notEqual(movedFromHead.contentHash, movedToFace.contentHash);
});

test('computeHead9AxisBounds computes tight union across bound parts only', () => {
  assert.equal(computeHead9AxisBounds([]), null);
  assert.equal(computeHead9AxisBounds([{ x: 10, y: 20, w: 0, h: 40 }]), null);

  // Mixed accessory group: unioning only head-bound parts (headdress + head bow) stays tight around the crown
  const boundHeadAccessories = [
    { x: 340, y: 120, w: 220, h: 90 },
    { x: 320, y: 150, w: 60, h: 55 },
  ];
  assert.deepEqual(computeHead9AxisBounds(boundHeadAccessories), {
    x: 320,
    y: 120,
    w: 240,
    h: 90,
  });
});

test('isHead9AxisActive and resolveHead9AxisStatus retain preference across supported -> legacy -> supported switches', () => {
  const supported = { head9Axis: true };
  const legacy = { head9Axis: false };

  // Enabled preference stays true across supported -> legacy -> supported rig switches
  let userPreference = true;
  assert.equal(resolveHead9AxisStatus(userPreference, supported.head9Axis), 'active');
  assert.equal(isHead9AxisActive(userPreference, supported), true);

  assert.equal(resolveHead9AxisStatus(userPreference, legacy.head9Axis), 'fallback');
  assert.equal(isHead9AxisActive(userPreference, legacy), false);

  assert.equal(resolveHead9AxisStatus(userPreference, supported.head9Axis), 'active');
  assert.equal(isHead9AxisActive(userPreference, supported), true);

  // Disabled preference stays off on both supported and legacy rigs
  userPreference = false;
  assert.equal(resolveHead9AxisStatus(userPreference, supported.head9Axis), 'off');
  assert.equal(resolveHead9AxisStatus(userPreference, legacy.head9Axis), 'off');
  assert.equal(isHead9AxisActive(userPreference, supported), false);
  assert.equal(isHead9AxisActive(userPreference, legacy), false);

  assert.equal(isHead9AxisActive(undefined, supported), true);
  assert.equal(isHead9AxisActive(undefined, legacy), false);
});

test('computeBangsShadowOpacity scales forehead cast shadow by bangs liveOpacity including angleOpacity fade', () => {
  const bangsFade = { y: { minOpacity: 0.5, maxOpacity: 1, fadeInStart: -30, fadeInEnd: 30 } };
  const shadowAlpha = 0.2;
  const baseOpacity = 1.0;

  const liveAtDown = baseOpacity * evaluateAngleOpacity(bangsFade, 0, -30, true);
  const liveAtUp = baseOpacity * evaluateAngleOpacity(bangsFade, 0, 30, true);
  assert.ok(Math.abs(liveAtDown - 0.5) < 1e-6);
  assert.ok(Math.abs(liveAtUp - 1.0) < 1e-6);

  assert.ok(Math.abs(computeBangsShadowOpacity(shadowAlpha, liveAtDown) - 0.1) < 1e-6);
  assert.ok(Math.abs(computeBangsShadowOpacity(shadowAlpha, liveAtUp) - 0.2) < 1e-6);
  assert.equal(computeBangsShadowOpacity(shadowAlpha, 0), 0);
  assert.equal(computeBangsShadowOpacity(shadowAlpha, Number.NaN), 0);
  assert.equal(computeBangsShadowOpacity(2, 1), 1);
});

test('interpolateHead9AxisGridInto performs exact 3x3 bilinear interpolation and corner synthesis', () => {
  const outDx = new Float32Array(16);
  const outDy = new Float32Array(16);
  const warpOut = new Float32Array(2);

  const gridSet = {
    left: { dx: new Float32Array(grid16(-10)), dy: new Float32Array(grid16(0)) },
    right: { dx: new Float32Array(grid16(12)), dy: new Float32Array(grid16(0)) },
    up: { dx: new Float32Array(grid16(0)), dy: new Float32Array(grid16(-8)) },
    down: { dx: new Float32Array(grid16(0)), dy: new Float32Array(grid16(6)) },
    // Explicit non-linear upRight corner; downLeft is intentionally omitted to test synthesis.
    upRight: { dx: new Float32Array(grid16(20)), dy: new Float32Array(grid16(-14)) },
  };

  // Neutral: returns false and zeros out
  assert.equal(interpolateHead9AxisGridInto(gridSet, 0, 0, outDx, outDy), false);
  assert.equal(outDx[0], 0);
  assert.equal(outDy[0], 0);

  // Cardinal right (+1, 0)
  assert.equal(interpolateHead9AxisGridInto(gridSet, 1, 0, outDx, outDy), true);
  assert.equal(outDx[0], 12);
  assert.equal(outDy[0], 0);

  // Explicit diagonal corner (+1, +1)
  assert.equal(interpolateHead9AxisGridInto(gridSet, 1, 1, outDx, outDy), true);
  assert.equal(outDx[0], 20);
  assert.equal(outDy[0], -14);

  // Bilinear midpoint (+0.5, +0.5): 0.25*(0 + 12 + 0 + 20) = 8, 0.25*(0 + 0 - 8 - 14) = -5.5
  assert.equal(interpolateHead9AxisGridInto(gridSet, 0.5, 0.5, outDx, outDy), true);
  assert.ok(Math.abs(outDx[0] - 8) < 1e-5);
  assert.ok(Math.abs(outDy[0] - -5.5) < 1e-5);

  // End-to-end evaluation through 4x4 Cubic Bezier FFD
  evalCubicWarpDeltaInto(0.5, 0.5, outDx, outDy, warpOut);
  assert.ok(Math.abs(warpOut[0] - 8) < 1e-4);
  assert.ok(Math.abs(warpOut[1] - -5.5) < 1e-4);

  // Synthesized omitted corner (-1, -1): left + down = (-10, +6)
  assert.equal(interpolateHead9AxisGridInto(gridSet, -1, -1, outDx, outDy), true);
  assert.equal(outDx[0], -10);
  assert.equal(outDy[0], 6);

  // Clamping beyond [-1, 1]
  assert.equal(interpolateHead9AxisGridInto(gridSet, 2.5, 2.5, outDx, outDy), true);
  assert.equal(outDx[0], 20);
  assert.equal(outDy[0], -14);

  // Non-finite angles sanitize safely to 0 without poisoning output buffers with NaN
  assert.equal(interpolateHead9AxisGridInto(gridSet, Number.NaN, Number.POSITIVE_INFINITY, outDx, outDy), false);
  assert.equal(outDx[0], 0);
  assert.equal(outDy[0], 0);

  // Continuity across quadrant axes with non-zero center and omitted diagonal corner
  const withCenter = {
    center: { dx: grid16(2), dy: grid16(-1) },
    left: { dx: grid16(-8), dy: grid16(1) },
    right: { dx: grid16(10), dy: grid16(3) },
    up: { dx: grid16(4), dy: grid16(-7) },
    down: { dx: grid16(0), dy: grid16(5) },
  };
  const dxNeg = new Float32Array(16);
  const dyNeg = new Float32Array(16);
  const dxPos = new Float32Array(16);
  const dyPos = new Float32Array(16);
  interpolateHead9AxisGridInto(withCenter, -1e-6, 0.5, dxNeg, dyNeg);
  interpolateHead9AxisGridInto(withCenter, 1e-6, 0.5, dxPos, dyPos);
  assert.ok(Math.abs(dxNeg[0] - dxPos[0]) < 1e-4);
  assert.ok(Math.abs(dyNeg[0] - dyPos[0]) < 1e-4);
});

test('evaluateAngleOpacity computes smooth angle-driven ramps on X, Y, and combined axes', () => {
  const rightProfile = { x: { minOpacity: 0, maxOpacity: 1, fadeInStart: 8, fadeInEnd: 26 } };
  assert.equal(evaluateAngleOpacity(rightProfile, 0, 0), 0);
  assert.equal(evaluateAngleOpacity(rightProfile, 8, 0), 0);
  assert.ok(Math.abs(evaluateAngleOpacity(rightProfile, 17, 0) - 0.5) < 1e-6);
  assert.equal(evaluateAngleOpacity(rightProfile, 26, 0), 1);
  assert.equal(evaluateAngleOpacity(rightProfile, 30, 0), 1);

  const chinShadow = { y: { minOpacity: 0.15, maxOpacity: 1, fadeOutStart: -24, fadeOutEnd: -6 } };
  assert.equal(evaluateAngleOpacity(chinShadow, 0, -30), 1);
  assert.ok(Math.abs(evaluateAngleOpacity(chinShadow, 0, -6) - 0.15) < 1e-6);
  assert.ok(Math.abs(evaluateAngleOpacity(chinShadow, 0, 20) - 0.15) < 1e-6);

  const frontWindow = {
    x: { minOpacity: 0, maxOpacity: 1, fadeInStart: -25, fadeInEnd: -12, fadeOutStart: 12, fadeOutEnd: 25 },
  };
  assert.equal(evaluateAngleOpacity(frontWindow, 0, 0), 1);
  assert.equal(evaluateAngleOpacity(frontWindow, -25, 0), 0);
  assert.equal(evaluateAngleOpacity(frontWindow, 25, 0), 0);

  const cornerOverlay = {
    x: { minOpacity: 0, maxOpacity: 1, fadeInStart: 0, fadeInEnd: 30 },
    y: { minOpacity: 0, maxOpacity: 1, fadeInStart: 0, fadeInEnd: 30 },
  };
  assert.ok(Math.abs(evaluateAngleOpacity(cornerOverlay, 15, 15) - 0.25) < 1e-6);
  assert.equal(evaluateAngleOpacity(cornerOverlay, 30, 30), 1);

  // Non-finite angles never produce NaN opacity
  assert.equal(evaluateAngleOpacity(rightProfile, Number.NaN, 0), 0);
  assert.equal(evaluateAngleOpacity(frontWindow, Number.POSITIVE_INFINITY, Number.NaN), 1);

  // When 9-axis is toggled OFF, angleOpacity freezes cleanly at neutral (0, 0) instead of popping in
  assert.equal(evaluateAngleOpacity(rightProfile, 30, 0, false), 0);
  assert.equal(evaluateAngleOpacity(frontWindow, 30, 0, false), 1);
  assert.ok(Math.abs(evaluateAngleOpacity(chinShadow, 0, -30, false) - 0.15) < 1e-6);
});

test('sortDrawOrderInPlace swaps far-side parts dynamically on yaw and reverts cleanly in 3-axis mode', () => {
  const parts = [
    { id: 'hair_back', z: 10, baseOrder: 0, zShift: undefined },
    { id: 'face_base', z: 30, baseOrder: 1, zShift: undefined },
    { id: 'ear_L', z: 35, baseOrder: 2, zShift: { neg: 0, pos: -20, threshold: 12 } },
    { id: 'ear_R', z: 36, baseOrder: 3, zShift: { neg: -20, pos: 0, threshold: 12 } },
    { id: 'nose', z: 40, baseOrder: 4, zShift: undefined },
  ];
  const out = [];
  const scratchZ = new Float64Array(parts.length);
  const runSort = (angleX, active9Axis) => {
    sortDrawOrderInPlace(
      parts,
      out,
      scratchZ,
      (p) => p.z,
      (p) => p.zShift,
      (p) => p.baseOrder,
      angleX,
      active9Axis
    );
    return out.map((p) => p.id);
  };

  // Neutral & inside threshold deadband: rest order
  assert.deepEqual(runSort(0, true), ['hair_back', 'face_base', 'ear_L', 'ear_R', 'nose']);
  assert.deepEqual(runSort(-10, true), ['hair_back', 'face_base', 'ear_L', 'ear_R', 'nose']);

  // Turn left (-20 deg): ear_R drops from z=36 to z=16 (behind face_base z=30, ahead of hair_back z=10)
  assert.deepEqual(runSort(-20, true), ['hair_back', 'ear_R', 'face_base', 'ear_L', 'nose']);

  // Turn right (+20 deg): ear_L drops from z=35 to z=15 (behind face_base z=30)
  assert.deepEqual(runSort(20, true), ['hair_back', 'ear_L', 'face_base', 'ear_R', 'nose']);

  // Fallback to 3-axis (active9Axis=false): ignores zShift even at extreme +-30 deg
  assert.deepEqual(runSort(-30, false), ['hair_back', 'face_base', 'ear_L', 'ear_R', 'nose']);
  assert.deepEqual(runSort(30, false), ['hair_back', 'face_base', 'ear_L', 'ear_R', 'nose']);

  // Zero-threshold edge check & NaN resilience
  assert.equal(computeEffectivePartZIndex(30, { neg: -10, pos: 5, threshold: 0 }, 0, true), 30);
  assert.equal(computeEffectivePartZIndex(30, { neg: -10, pos: 5, threshold: 0 }, -0.1, true), 20);
  assert.equal(computeEffectivePartZIndex(30, { neg: -10, pos: 5, threshold: 0 }, 0.1, true), 35);
  assert.equal(computeEffectivePartZIndex(30, { neg: -10, pos: 5, threshold: 0 }, Number.NaN, true), 30);

  // Deterministic tie-breaking by baseOrderIndex when shifted zIndex equals another part's zIndex
  const tieParts = [
    { id: 'face_base', z: 30, baseOrder: 0, zShift: undefined },
    { id: 'ear_R', z: 36, baseOrder: 1, zShift: { neg: -6, pos: 0, threshold: 10 } },
  ];
  const tieOut = [];
  sortDrawOrderInPlace(
    tieParts,
    tieOut,
    new Float64Array(2),
    (p) => p.z,
    (p) => p.zShift,
    (p) => p.baseOrder,
    -20,
    true
  );
  assert.deepEqual(tieOut.map((p) => p.id), ['face_base', 'ear_R']);
});

test('applyActorView preserves head9AxisEnabled across multi-actor cast views', () => {
  const base = {
    showMeshWireframe: false,
    showPivots: false,
    showBounds: false,
    head9AxisEnabled: false,
    backgroundStyle: 'studio',
    zoom: 1,
    panX: 0,
    panY: 0,
  };
  const out = { ...base, head9AxisEnabled: true };
  applyActorView(base, { offsetX: 0.2, offsetY: 0, scale: 0.9, mirror: false, linked: true }, out);
  assert.equal(out.head9AxisEnabled, false);
});

test('augmentRigManifest preserves head9Axis capabilities and tags user head accessories cleanly', () => {
  const manifest = parseRigManifest(
    sampleRig({
      head9Axis: {
        groups: {
          face: { left: { dx: grid16(-4), dy: grid16(0) } },
        },
      },
    }),
    'test-9axis-acc'
  );
  const augmented = augmentRigManifest(manifest, [
    {
      key: 'abc123',
      libraryId: null,
      name: 'Crown',
      anchor: 'head',
      placement: { x: 0, y: 0, size: 2 },
      src: 'https://raw.githubusercontent.com/example/repo/main/crown.png',
      width: 256,
      height: 128,
    },
  ]);
  assert.equal(augmented.capabilities.head9Axis, true);
  assert.equal(augmented.head9Axis, manifest.head9Axis);
  const added = augmented.parts[augmented.parts.length - 1];
  assert.equal(isUserAccessoryPartId(added.id), true);
  assert.equal(isUserAccessoryPartId('headdress_main'), false);
});

test('all bundled character rigs parse cleanly with head9Axis fallback preserved', () => {
  const charsDir = new URL('../public/characters/', import.meta.url);
  const langcore = JSON.parse(readFileSync(new URL('../public/model/rig.json', import.meta.url), 'utf8'));
  assert.equal(typeof parseRigManifest(langcore, 'langcore').capabilities.head9Axis, 'boolean');
  if (!existsSync(charsDir)) return;
  for (const entry of readdirSync(charsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const rigUrl = new URL(`${entry.name}/rig.json`, charsDir);
    if (!existsSync(rigUrl)) continue;
    const raw = JSON.parse(readFileSync(rigUrl, 'utf8'));
    const parsed = parseRigManifest(raw, entry.name);
    assert.equal(parsed.schema, 2);
    assert.equal(typeof parsed.capabilities.head9Axis, 'boolean');
  }
});
