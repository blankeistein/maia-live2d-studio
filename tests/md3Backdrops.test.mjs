import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeMd3BackdropParam,
  findMd3Backdrop,
  MD3_BACKDROPS,
  md3BackdropLabel,
  parseMd3BackdropParam,
} from '../src/stage/md3Backdrops.ts';

test('MD3 backdrops have unique ids and opaque hex colours', () => {
  const ids = MD3_BACKDROPS.map((backdrop) => backdrop.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const backdrop of MD3_BACKDROPS) {
    assert.match(backdrop.color, /^#[0-9A-F]{6}$/);
  }
});

test('findMd3Backdrop resolves known ids only', () => {
  assert.equal(findMd3Backdrop('primary-container-dark')?.color, '#4F378B');
  assert.equal(findMd3Backdrop('nope'), null);
  assert.equal(findMd3Backdrop(null), null);
  assert.equal(findMd3Backdrop(''), null);
});

test('md3BackdropLabel names the role and the tone', () => {
  assert.equal(md3BackdropLabel(MD3_BACKDROPS[0]), 'Surface · Light');
  assert.equal(
    md3BackdropLabel(findMd3Backdrop('tertiary-container-dark')),
    'Tertiary Container · Dark'
  );
});

test('share link bg values round-trip and reject anything else', () => {
  for (const backdrop of MD3_BACKDROPS) {
    assert.equal(parseMd3BackdropParam(encodeMd3BackdropParam(backdrop.id)), backdrop.id);
  }
  assert.equal(parseMd3BackdropParam('md3-unknown'), null);
  assert.equal(parseMd3BackdropParam('md3-'), null);
  assert.equal(parseMd3BackdropParam('dark'), null);
  assert.equal(parseMd3BackdropParam('surface-light'), null);
  assert.equal(parseMd3BackdropParam(null), null);
});
