import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFineMouthCavityDeltaY,
  computeFineMouthScaleY,
  computeMouthPressOpacityScale,
  computeMouthTeethOpacityFactor,
  computeNoseSneerLocalInPlace,
  computeNoseSneerTipLiftY,
  mapVBridgerFineMouthAndNose,
} from '../src/engine/vbridgerMouth.ts';
import {
  createDefaultParams,
  EXPRESSION_PRESETS,
  VOWEL_PRESETS,
} from '../src/types/live2d.ts';
import { mirrorParams } from '../src/stage/castCore.ts';
import { AgentDriverEngine } from '../src/engine/agentDriver.ts';
import { buildRiggingPrompt } from '../src/export/cubismRiggingPrompt.ts';

test('mapVBridgerFineMouthAndNose maps all 13 ARKit channels cleanly on iPhone TrueDepth', () => {
  const zero = mapVBridgerFineMouthAndNose({}, { source: 'iphone', mouthSensitivity: 1, screenRightSign: 1 });
  assert.deepEqual(zero, {
    mouthPress: 0,
    mouthShrug: 0,
    mouthUpperUp: 0,
    mouthLowerDown: 0,
    noseSneer: 0,
    asymmetricMouthX: 0,
  });

  // Lip press + roll (4 channels)
  const pressed = mapVBridgerFineMouthAndNose(
    { mouthPressLeft: 0.6, mouthPressRight: 0.6, mouthRollUpper: 0.5, mouthRollLower: 0.5 },
    { source: 'iphone', mouthSensitivity: 1, screenRightSign: 1 }
  );
  assert.ok(pressed.mouthPress > 0.7 && pressed.mouthPress <= 1, `expected strong mouthPress, got ${pressed.mouthPress}`);
  assert.equal(pressed.mouthShrug, 0);
  assert.equal(pressed.mouthUpperUp, 0);
  assert.equal(pressed.mouthLowerDown, 0);
  assert.equal(pressed.noseSneer, 0);

  // Lip shrug + jaw forward (3 channels)
  const shrugged = mapVBridgerFineMouthAndNose(
    { mouthShrugLower: 0.65, mouthShrugUpper: 0.4, jawForward: 0.5 },
    { source: 'iphone', mouthSensitivity: 1, screenRightSign: 1 }
  );
  assert.ok(shrugged.mouthShrug > 0.7 && shrugged.mouthShrug <= 1, `expected strong mouthShrug, got ${shrugged.mouthShrug}`);

  // Upper / lower lip reveal (4 channels) & nose sneer (2 channels)
  const revealed = mapVBridgerFineMouthAndNose(
    {
      mouthUpperUpLeft: 0.7,
      mouthUpperUpRight: 0.7,
      mouthLowerDownLeft: 0.6,
      mouthLowerDownRight: 0.6,
      noseSneerLeft: 0.55,
      noseSneerRight: 0.55,
    },
    { source: 'iphone', mouthSensitivity: 1, screenRightSign: 1 }
  );
  assert.ok(revealed.mouthUpperUp > 0.75);
  assert.ok(revealed.mouthLowerDown > 0.65);
  assert.ok(revealed.noseSneer > 0.6);
  assert.equal(revealed.asymmetricMouthX, 0);
});

test('mapVBridgerFineMouthAndNose suppresses noisy 2D webcam rest/cross-talk while staying responsive to intentional poses', () => {
  // Resting 2D MediaPipe jitter stays strictly 0
  const noisyRest = mapVBridgerFineMouthAndNose(
    {
      mouthPressLeft: 0.12,
      mouthPressRight: 0.1,
      mouthRollUpper: 0.11,
      mouthRollLower: 0.13,
      mouthShrugLower: 0.14,
      mouthShrugUpper: 0.12,
      jawForward: 0.15,
      mouthUpperUpLeft: 0.05,
      mouthUpperUpRight: 0.06,
      mouthLowerDownLeft: 0.05,
      mouthLowerDownRight: 0.06,
      noseSneerLeft: 0.07,
      noseSneerRight: 0.08,
    },
    { source: 'webcam', mouthSensitivity: 1, screenRightSign: 1 }
  );
  assert.equal(noisyRest.mouthPress, 0);
  assert.equal(noisyRest.mouthShrug, 0);
  assert.equal(noisyRest.mouthUpperUp, 0);
  assert.equal(noisyRest.mouthLowerDown, 0);
  assert.equal(noisyRest.noseSneer, 0);
  assert.equal(noisyRest.asymmetricMouthX, 0);

  // Open-mouth jawOpen dampens spurious webcam lip-roll press bleed
  const openMouthBleed = mapVBridgerFineMouthAndNose(
    { jawOpen: 0.9, mouthRollLower: 0.32, mouthRollUpper: 0.2 },
    { source: 'webcam', mouthSensitivity: 1, screenRightSign: 1 }
  );
  assert.equal(openMouthBleed.mouthPress, 0, `expected jawOpen to damp spurious webcam press, got ${openMouthBleed.mouthPress}`);

  // Pucker cross-talk dampens spurious webcam shrug bleed
  const puckerBleed = mapVBridgerFineMouthAndNose(
    { mouthPucker: 0.85, mouthShrugLower: 0.35 },
    { source: 'webcam', mouthSensitivity: 1, screenRightSign: 1 }
  );
  assert.equal(puckerBleed.mouthShrug, 0, `expected pucker to damp spurious webcam shrug, got ${puckerBleed.mouthShrug}`);

  // Deliberate webcam gestures still produce clear responses
  const intentional = mapVBridgerFineMouthAndNose(
    {
      mouthPressLeft: 0.65,
      mouthPressRight: 0.65,
      mouthShrugLower: 0.68,
      mouthUpperUpLeft: 0.6,
      mouthUpperUpRight: 0.6,
      mouthLowerDownLeft: 0.6,
      mouthLowerDownRight: 0.6,
      noseSneerLeft: 0.62,
      noseSneerRight: 0.62,
    },
    { source: 'webcam', mouthSensitivity: 1, screenRightSign: 1 }
  );
  assert.ok(intentional.mouthPress > 0.5);
  assert.ok(intentional.mouthShrug > 0.5);
  assert.ok(intentional.mouthUpperUp > 0.6);
  assert.ok(intentional.mouthLowerDown > 0.6);
  assert.ok(intentional.noseSneer > 0.6);
});

test('mapVBridgerFineMouthAndNose respects VTS iOS vs MediaPipe handedness for asymmetric snarl/sneer', () => {
  // User lifts screen-right upper lip & sneers right side:
  // - VTS iOS emits *Left for screen-right
  const iphoneRightMirror = mapVBridgerFineMouthAndNose(
    { mouthUpperUpLeft: 0.8, noseSneerLeft: 0.6 },
    { source: 'iphone', mouthSensitivity: 1, screenRightSign: 1 }
  );
  const iphoneRightDirect = mapVBridgerFineMouthAndNose(
    { mouthUpperUpLeft: 0.8, noseSneerLeft: 0.6 },
    { source: 'iphone', mouthSensitivity: 1, screenRightSign: -1 }
  );
  assert.ok(iphoneRightMirror.asymmetricMouthX > 0.1, `expected positive skew on mirrored iPhone, got ${iphoneRightMirror.asymmetricMouthX}`);
  assert.ok(iphoneRightDirect.asymmetricMouthX < -0.1, `expected negative skew on unmirrored iPhone, got ${iphoneRightDirect.asymmetricMouthX}`);
  assert.equal(iphoneRightMirror.asymmetricMouthX, -iphoneRightDirect.asymmetricMouthX);

  // - MediaPipe emits anatomical *Right for screen-right
  const webcamRightMirror = mapVBridgerFineMouthAndNose(
    { mouthUpperUpRight: 0.8, noseSneerRight: 0.6 },
    { source: 'webcam', mouthSensitivity: 1, screenRightSign: 1 }
  );
  const webcamRightDirect = mapVBridgerFineMouthAndNose(
    { mouthUpperUpRight: 0.8, noseSneerRight: 0.6 },
    { source: 'webcam', mouthSensitivity: 1, screenRightSign: -1 }
  );
  assert.ok(webcamRightMirror.asymmetricMouthX > 0.1);
  assert.ok(webcamRightDirect.asymmetricMouthX < -0.1);
  assert.equal(webcamRightMirror.asymmetricMouthX, -webcamRightDirect.asymmetricMouthX);
});

test('mapVBridgerFineMouthAndNose and renderer helpers clamp malformed, non-finite, and out-of-range inputs safely', () => {
  // Oversized mouthPucker (>1) must not over-subtract and wipe out a strong shrug on webcam
  const oversized = mapVBridgerFineMouthAndNose(
    {
      mouthPucker: 50,
      mouthShrugLower: 0.9,
      mouthPressLeft: Number.NaN,
      mouthRollUpper: -5,
      mouthUpperUpLeft: Number.POSITIVE_INFINITY,
      noseSneerRight: 99,
    },
    { source: 'webcam', mouthSensitivity: 1, screenRightSign: 1 }
  );
  assert.ok(oversized.mouthShrug > 0.5, `clamped pucker should not wipe out strong shrug, got ${oversized.mouthShrug}`);
  assert.equal(oversized.mouthPress, 0);
  assert.equal(oversized.mouthUpperUp, 0);
  assert.ok(oversized.noseSneer > 0 && oversized.noseSneer <= 1);
  for (const v of Object.values(oversized)) {
    assert.ok(Number.isFinite(v));
  }

  // Renderer helpers stay finite and clamped for NaN / negative / >1 inputs
  assert.equal(computeMouthPressOpacityScale(Number.NaN), 1);
  assert.equal(computeMouthPressOpacityScale(-2), 1);
  assert.equal(computeMouthPressOpacityScale(5), computeMouthPressOpacityScale(1));
  assert.equal(computeMouthTeethOpacityFactor(Number.NaN, Number.POSITIVE_INFINITY, 0, 0), 1);
  assert.equal(
    computeMouthTeethOpacityFactor(5, 5, 0, 0),
    computeMouthTeethOpacityFactor(1, 1, 0, 0)
  );
  assert.ok(computeFineMouthScaleY(Number.NaN, -1, 10, 1, 0, 0) > 0);
  assert.equal(
    computeFineMouthScaleY(0, 0, 10, 0, 0, 0),
    computeFineMouthScaleY(0, 0, 1, 0, 0, 0)
  );
  assert.equal(computeFineMouthCavityDeltaY(0.5, 0.5, Number.NaN, -1, Number.POSITIVE_INFINITY), 0);
  assert.equal(computeFineMouthCavityDeltaY(Number.NaN, 0.5, 1, 1, 1), 0);
  assert.equal(computeFineMouthCavityDeltaY(0.5, Number.POSITIVE_INFINITY, 1, 1, 1), 0);
  assert.equal(computeNoseSneerTipLiftY(Number.NaN), 0);
  assert.equal(computeNoseSneerTipLiftY(10), computeNoseSneerTipLiftY(1));

  const out = new Float32Array(2);
  computeNoseSneerLocalInPlace(430, 300, 432, 296, Number.NaN, out);
  assert.equal(out[0], 430);
  assert.equal(out[1], 300);
});

test('renderer fine-mouth and nose-sneer helpers preserve exact zero-identity, monotonicity, and non-inversion', () => {
  // Strict zero-identity checks (guarantees bit-identical legacy vowels, presets & rigs)
  assert.equal(computeMouthPressOpacityScale(0), 1);
  assert.equal(computeMouthTeethOpacityFactor(0.4, 0.2, 0, 0), Math.max(0.18, 1 - 0.4 * 0.65 - 0.2 * 0.35));
  assert.equal(computeFineMouthScaleY(0.5, 0.2, 0.3, 0, 0, 0), 0.24 + 0.5 * 0.92 + 0.2 * 0.24 - 0.3 * 0.16);
  assert.equal(computeFineMouthCavityDeltaY(0.5, 0.2, 0, 0, 0), 0);
  assert.equal(computeNoseSneerTipLiftY(0), 0);

  const out = new Float32Array(2);
  computeNoseSneerLocalInPlace(430, 300, 432, 296, 0, out);
  assert.equal(out[0], 430);
  assert.equal(out[1], 300);

  // Directional checks when active
  assert.ok(computeMouthPressOpacityScale(1) < 0.7);
  assert.ok(
    computeFineMouthScaleY(0.5, 0, 0, 1, 0, 0) < computeFineMouthScaleY(0.5, 0, 0, 0, 0, 0),
    'mouthPress should compress open mouth vertical scale'
  );

  // Upper lip reveal boosts teeth visibility; press suppresses it
  const baseTeeth = computeMouthTeethOpacityFactor(0.4, 0.5, 0, 0);
  const revealedTeeth = computeMouthTeethOpacityFactor(0.4, 0.5, 0, 0.9);
  const pressedTeeth = computeMouthTeethOpacityFactor(0, 0, 0.9, 0);
  assert.ok(revealedTeeth > baseTeeth, `expected upper-lip reveal to boost teeth opacity (${revealedTeeth} > ${baseTeeth})`);
  assert.ok(pressedTeeth < 0.6, `expected lip press to damp teeth opacity (${pressedTeeth})`);

  // Upper lip lifts top edge (-y), lower lip drops bottom edge (+y), shrug lifts center (-y)
  assert.ok(computeFineMouthCavityDeltaY(0.5, 0.0, 0, 1, 0) < -3);
  assert.ok(computeFineMouthCavityDeltaY(0.5, 1.0, 0, 0, 1) > 3);
  assert.ok(computeFineMouthCavityDeltaY(0.5, 0.5, 1, 0, 0) < -2);

  // Non-inversion regression test: even on a tiny 12px mouth at max mouthPress/pucker, y(v=1) > y(v=0)
  const smallMouthH = 12;
  const topY = 300 + smallMouthH * 0.24;
  for (const open of [0, 0.12, 0.5, 1]) {
    for (const pucker of [0, 1]) {
      for (const press of [0, 1]) {
        for (const shrug of [0, 1]) {
          for (const upperUp of [0, 1]) {
            for (const lowerDown of [0, 1]) {
              const scaleY = computeFineMouthScaleY(open, 0, pucker, press, upperUp, lowerDown);
              assert.ok(scaleY > 0, `expected strictly positive scaleY, got ${scaleY}`);
              const yTop = topY + (300 - topY) * scaleY + computeFineMouthCavityDeltaY(0.5, 0, shrug, upperUp, lowerDown);
              const yBot = topY + (300 + smallMouthH - topY) * scaleY + computeFineMouthCavityDeltaY(0.5, 1, shrug, upperUp, lowerDown);
              assert.ok(
                yBot > yTop,
                `mouth cavity inverted at open=${open}, pucker=${pucker}, press=${press}, shrug=${shrug}, up=${upperUp}, down=${lowerDown}: yTop=${yTop}, yBot=${yBot}`
              );
            }
          }
        }
      }
    }
  }

  // Nose sneer lifts nose tip (-y) and compresses vertically around boxCy while widening slightly
  computeNoseSneerLocalInPlace(438, 304, 432, 296, 1, out);
  assert.ok(out[0] > 438, `expected slight horizontal nose widening on sneer, got ${out[0]}`);
  assert.ok(out[1] < 304 - 3, `expected upward nose lift & compression on sneer, got ${out[1]}`);
  assert.ok(computeNoseSneerTipLiftY(1) < -3);
});

test('defaults, vowel/expression presets, and mirrorParams handle the 5 fine mouth/nose parameters coherently', () => {
  const defaults = createDefaultParams();
  assert.equal(defaults.ParamMouthPress, 0);
  assert.equal(defaults.ParamMouthShrug, 0);
  assert.equal(defaults.ParamMouthUpperUp, 0);
  assert.equal(defaults.ParamMouthLowerDown, 0);
  assert.equal(defaults.ParamNoseSneer, 0);

  for (const vowel of VOWEL_PRESETS) {
    assert.equal(vowel.params.ParamMouthPress, 0, `vowel ${vowel.id} should reset ParamMouthPress`);
    assert.equal(vowel.params.ParamMouthShrug, 0, `vowel ${vowel.id} should reset ParamMouthShrug`);
    assert.equal(vowel.params.ParamMouthUpperUp, 0, `vowel ${vowel.id} should reset ParamMouthUpperUp`);
    assert.equal(vowel.params.ParamMouthLowerDown, 0, `vowel ${vowel.id} should reset ParamMouthLowerDown`);
  }

  for (const expr of EXPRESSION_PRESETS) {
    assert.equal(expr.params.ParamMouthPress, 0, `expression ${expr.id} should reset ParamMouthPress`);
    assert.equal(expr.params.ParamMouthShrug, 0, `expression ${expr.id} should reset ParamMouthShrug`);
    assert.equal(expr.params.ParamMouthUpperUp, 0, `expression ${expr.id} should reset ParamMouthUpperUp`);
    assert.equal(expr.params.ParamMouthLowerDown, 0, `expression ${expr.id} should reset ParamMouthLowerDown`);
    assert.equal(expr.params.ParamNoseSneer, 0, `expression ${expr.id} should reset ParamNoseSneer`);
  }

  const src = createDefaultParams();
  src.ParamMouthPress = 0.6;
  src.ParamMouthShrug = 0.5;
  src.ParamMouthUpperUp = 0.7;
  src.ParamMouthLowerDown = 0.4;
  src.ParamNoseSneer = 0.8;
  src.ParamMouthX = 0.35;
  const mirrored = mirrorParams(src, createDefaultParams());
  assert.equal(mirrored.ParamMouthPress, 0.6);
  assert.equal(mirrored.ParamMouthShrug, 0.5);
  assert.equal(mirrored.ParamMouthUpperUp, 0.7);
  assert.equal(mirrored.ParamMouthLowerDown, 0.4);
  assert.equal(mirrored.ParamNoseSneer, 0.8);
  assert.equal(mirrored.ParamMouthX, -0.35);
});

test('AgentDriverEngine clears unkeyframed fine mouth params during speech lip-sync, preserves explicit keyframes, and blends out cleanly', async () => {
  const driver = new AgentDriverEngine({
    role: 'studio',
    getCanvas: () => null,
    getCapabilities: () => ({
      role: 'studio',
      characterId: 'langcore',
      availableCharacters: ['langcore'],
      expressions: ['default'],
      props: [],
      canRecord: false,
    }),
  });

  await driver.startClip({
    requestId: 'req-speech-fine',
    allowAudio: false,
    allowRecord: false,
    payload: {
      durationSec: 1.0,
      speech: { text: 'hello' },
      keyframes: [{ t: 0, params: { ParamMouthUpperUp: 0.72 } }],
    },
  });

  // Residual tracked fine mouth & nose values entering the frame
  const working = createDefaultParams();
  working.ParamMouthPress = 0.85;
  working.ParamMouthShrug = 0.65;
  working.ParamMouthUpperUp = 0.2;
  working.ParamMouthLowerDown = 0.55;
  working.ParamNoseSneer = 0.7;

  assert.equal(driver.sample(working, 0.016), true);
  // Unkeyframed fine mouth channels are cleared so lip-sync visemes aren't squished
  assert.equal(working.ParamMouthPress, 0);
  assert.equal(working.ParamMouthShrug, 0);
  assert.equal(working.ParamMouthLowerDown, 0);
  // Explicit keyframe on ParamMouthUpperUp is preserved; nose sneer is untouched by mouth lip-sync
  assert.equal(working.ParamMouthUpperUp, 0.72);
  assert.equal(working.ParamNoseSneer, 0.7);

  // Interrupt triggers smooth blend-out from the last applied frame (0) back toward tracked pose
  driver.interrupt('req-speech-fine');
  const postWorking = createDefaultParams();
  postWorking.ParamMouthPress = 0.8;
  postWorking.ParamMouthUpperUp = 0.0;
  assert.equal(driver.sample(postWorking, 0.05), true);
  assert.ok(
    postWorking.ParamMouthPress > 0 && postWorking.ParamMouthPress < 0.8,
    `expected smooth blend-out on ParamMouthPress, got ${postWorking.ParamMouthPress}`
  );
  assert.ok(
    postWorking.ParamMouthUpperUp > 0 && postWorking.ParamMouthUpperUp < 0.72,
    `expected smooth blend-out on ParamMouthUpperUp, got ${postWorking.ParamMouthUpperUp}`
  );

  driver.dispose();
});

test('buildRiggingPrompt documents the 5 fine mouth and nose-sneer parameters in zh-CN and en', () => {
  const baseInput = {
    characterName: 'LangCore',
    stem: 'langcore',
    canvas: { width: 864, height: 1152 },
    scale: 1,
    parts: [],
    params: [],
    expressions: [],
  };
  const zh = buildRiggingPrompt({ ...baseInput, locale: 'zh-CN' });
  const en = buildRiggingPrompt({ ...baseInput, locale: 'en' });
  assert.match(zh, /ParamMouthPress \/ Shrug \/ UpperUp \/ LowerDown/);
  assert.match(zh, /ParamNoseSneer/);
  assert.match(en, /ParamMouthPress \/ Shrug \/ UpperUp \/ LowerDown/);
  assert.match(en, /ParamNoseSneer/);
});
