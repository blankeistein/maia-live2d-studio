import test from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { buildPoseChecks } from '../src/export/poseChecks.ts';
import { PARAM_DEFINITIONS } from '../src/types/live2d.ts';

test('pose checks are repeatable, sparse absolute inputs over the Studio defaults', () => {
  const checks = buildPoseChecks(PARAM_DEFINITIONS);
  assert.deepEqual(checks, buildPoseChecks(PARAM_DEFINITIONS));
  assert.equal(checks.version, 1);
  assert.equal(checks.reset, 'parameters.json:default');
  assert.equal(checks.physics, 'paused');
  assert.equal(checks.framing, 'full-canvas');

  const poses = new Map(checks.cases.map(({ id, values }) => [id, values]));
  assert.equal(poses.size, checks.cases.length);
  assert.deepEqual(poses.get('neutral'), {});
  assert.deepEqual(poses.get('blink.half'), { ParamEyeLOpen: 0.5, ParamEyeROpen: 0.5 });
  assert.deepEqual(poses.get('yaw.pos30.blink.speak'), {
    ParamAngleX: 30, ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamMouthOpenY: 0.75,
  });
  const defaults = Object.fromEntries(PARAM_DEFINITIONS.map((p) => [p.id, p.defaultValue]));
  const resolved = checks.cases.map(({ values }) => ({ ...defaults, ...values }));
  function expectPose(values) {
    const expected = { ...defaults, ...values };
    assert.ok(resolved.some((p) => isDeepStrictEqual(p, expected)), JSON.stringify(values));
  }
  for (const y of [-30, 0, 30]) {
    for (const x of y === 0 ? [-30, -15, 0, 15, 30] : [-30, 0, 30]) {
      const angles = { ParamAngleX: x, ParamAngleY: y };
      expectPose(angles);
      expectPose({ ...angles, ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamMouthOpenY: 0.75 });
    }
  }
  expectPose({ ParamEyeBallX: -1 });
  expectPose({ ParamEyeBallX: 1 });
  expectPose({ ParamAngleX: 18, ParamAngleY: -12, ParamBodyAngleZ: 10 });
  expectPose({ ParamAngleX: 18, ParamAngleY: -12, ParamBodyAngleZ: -10 });
});

test('invalid pose inputs fail explicitly instead of being silently clamped or dropped', () => {
  assert.throws(() => buildPoseChecks([...PARAM_DEFINITIONS, PARAM_DEFINITIONS[0]]), /Duplicate/);
  const withoutYaw = PARAM_DEFINITIONS.filter((p) => p.id !== 'ParamAngleX');
  assert.throws(() => buildPoseChecks(withoutYaw), /ParamAngleX/);
  for (const change of [{ max: 20 }, { readOnlyPhysics: true }]) {
    const defs = PARAM_DEFINITIONS.map((p) => p.id === 'ParamAngleX' ? { ...p, ...change } : p);
    assert.throws(() => buildPoseChecks(defs), /ParamAngleX/);
  }
});
