import assert from 'node:assert/strict';
import test from 'node:test';
import { headDirections, stepHead } from '../src/components/headDirections.ts';

test('head presets run from upper left to lower right and only set yaw and pitch', () => {
  const poses = [];
  for (const y of [30, 0, -30]) {
    for (const x of [-30, 0, 30]) poses.push({ ParamAngleX: x, ParamAngleY: y });
  }
  assert.deepEqual(headDirections, poses);
  assert.deepEqual(stepHead('Home', 12, -9), poses[4]);
});

test('arrow keys move one slider step and respect both limits', () => {
  for (const [key, dx, dy] of [
    ['ArrowLeft', -0.5, 0], ['ArrowRight', 0.5, 0],
    ['ArrowDown', 0, -0.5], ['ArrowUp', 0, 0.5],
  ]) {
    assert.deepEqual(stepHead(key, 1, -2), { ParamAngleX: 1 + dx, ParamAngleY: -2 + dy });
    const x = Math.sign(dx) * 30;
    const y = Math.sign(dy) * 30;
    assert.deepEqual(stepHead(key, x, y), { ParamAngleX: x, ParamAngleY: y });
  }
  assert.equal(stepHead('Tab', 0, 0), undefined);
});
