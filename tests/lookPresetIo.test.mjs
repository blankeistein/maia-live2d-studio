import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOOK_PRESET_VERSION,
  MAX_LOOK_BYTES,
  fitLookToRig,
  parsePreset,
  serializePreset,
} from '../src/engine/lookPresetIo.ts';

function makePreset() {
  return {
    label: 'My look',
    params: { paramAngleX: 12.5, paramEyeLOpen: 1, paramMouthOpenY: 0 },
    activeExpressionId: 'smile',
    activeVowelId: 'A',
    partStates: {
      'hair_01': { visible: true, opacity: 1 },
      'cat_ear_l': { visible: false, opacity: 0.5 },
    },
    physicsConfig: {
      enabled: true,
      hairStiffness: 0.6,
      hairDamping: 0.5,
      eyeJellyIntensity: 0.5,
      clothIntensity: 0.5,
      earBounce: 0.5,
      bustIntensity: 0.5,
      bustSoftness: 0.5,
      breathEnabled: true,
      breathSpeed: 1,
      breathAmp: 0.25,
      autoBlink: true,
      blinkInterval: 4,
      ledPulse: false,
    },
  };
}

test('round-trip: serialize then parse preserves all fields', () => {
  const preset = makePreset();
  const parsed = parsePreset(serializePreset(preset));
  assert.deepEqual(parsed, preset);
});

test('serialized JSON carries the version field', () => {
  const json = JSON.parse(serializePreset(makePreset()));
  assert.equal(json.version, LOOK_PRESET_VERSION);
  assert.ok(json.preset);
});

test('parses a preset with null vowel and empty label falls back to Untitled', () => {
  const preset = { ...makePreset(), activeVowelId: null, label: '   ' };
  const parsed = parsePreset(serializePreset(preset));
  assert.equal(parsed.activeVowelId, null);
  assert.equal(parsed.label, 'Untitled');
});

test('rejects non-string input and invalid JSON', () => {
  assert.throws(() => parsePreset(null), /must be text/);
  assert.throws(() => parsePreset('{ not json'), /not valid JSON/);
  assert.throws(() => parsePreset('[]'), /root must be an object/);
});

test('rejects wrong or missing version', () => {
  const json = JSON.parse(serializePreset(makePreset()));
  json.version = 999;
  assert.throws(() => parsePreset(JSON.stringify(json)), /Unsupported preset version/);
  delete json.version;
  assert.throws(() => parsePreset(JSON.stringify(json)), /Unsupported preset version/);
});

test('rejects malformed preset payload and fields', () => {
  const json = JSON.parse(serializePreset(makePreset()));
  delete json.preset;
  assert.throws(() => parsePreset(JSON.stringify(json)), /payload is missing/);

  json.preset = makePreset();
  json.preset.params = null;
  assert.throws(() => parsePreset(JSON.stringify(json)), /params must be an object/);

  json.preset = makePreset();
  json.preset.partStates['x'] = { visible: 'yes', opacity: 1 };
  assert.throws(() => parsePreset(JSON.stringify(json)), /visible must be a boolean/);

  json.preset = makePreset();
  json.preset.activeVowelId = 'XX';
  assert.throws(() => parsePreset(JSON.stringify(json)), /activeVowelId/);
});

test('rejects NaN / Infinity and clamps numeric ranges', () => {
  const json = JSON.parse(serializePreset(makePreset()));
  json.preset.params.paramAngleX = null; // JSON turns Infinity/NaN into null
  assert.throws(() => parsePreset(JSON.stringify(json)), /finite number/);

  json.preset = makePreset();
  json.preset.params.paramAngleX = 99999;
  json.preset.partStates['hair_01'].opacity = 5;
  const parsed = parsePreset(JSON.stringify(json));
  assert.equal(parsed.params.paramAngleX, 1000);
  assert.equal(parsed.partStates['hair_01'].opacity, 1);
});

test('rejects oversized files', () => {
  assert.throws(() => parsePreset('x'.repeat(MAX_LOOK_BYTES + 1)), /too large/);
});

test('cross-character import only updates common layers and supported parameters within rig limits', () => {
  const current = makePreset();
  const incoming = {
    ...makePreset(),
    params: { paramAngleX: -130, paramEyeLOpen: 2, unknown: 100 },
    partStates: { hair_01: { visible: false, opacity: 0.4 }, hat: { visible: true, opacity: 1 } },
  };
  const { preset, adapted } = fitLookToRig(incoming, current, [
    { id: 'paramAngleX', min: -30, max: 30 }, { id: 'paramEyeLOpen', min: 0, max: 1.25 },
  ]);
  assert.equal(adapted, true);
  assert.deepEqual(preset.params, { paramAngleX: -30, paramEyeLOpen: 1.25, paramMouthOpenY: 0 });
  assert.deepEqual(preset.partStates, { hair_01: incoming.partStates.hair_01, cat_ear_l: current.partStates.cat_ear_l });
  assert.deepEqual(current, makePreset());
  assert.equal(fitLookToRig(current, current, []).adapted, false);
});
