import test from 'node:test';
import assert from 'node:assert/strict';
import { hairRootBand, hairRootWeight } from '../src/engine/hairRoots.ts';

const bangs = { x: 343, y: 84, w: 177, h: 137 };
const back = { x: 261, y: 84, w: 343, h: 537 };
const band = hairRootBand(bangs, back, 189);

test('a shared rest-pose crown covers both the ornament and temple on differently sized meshes', () => {
  assert.ok(band);
  for (const y of [84, 110, 165, 180, 189]) {
    for (const bounds of [bangs, back, { y: 180, h: 122 }]) {
      const v = Math.max(0, (y - bounds.y) / bounds.h);
      assert.equal(hairRootWeight(band, y, v), 1);
    }
  }
});

test('the common projection releases smoothly along the parent strand and never locks a short tip', () => {
  let previous = 1;
  for (let y = 84; y <= 621; y++) {
    const value = hairRootWeight(band, y, (y - 84) / 537);
    assert.ok(value <= previous && value >= 0 && previous - value < 0.03);
    previous = value;
  }
  assert.equal(previous, 0);
  assert.equal(hairRootWeight(band, 300, 0.45), 0);
  assert.equal(hairRootWeight(band, 180, 1), 0);
  assert.ok(Math.abs(hairRootWeight(band, 180, 0.9) - 0.5) < 1e-6);
});

test('projection is independent of the pack origin and canvas scale', () => {
  const scale = ({ x, y, w, h }) => ({ x: x * 2 + 40, y: y * 2 + 5, w: w * 2, h: h * 2 });
  const larger = hairRootBand(scale(bangs), scale(back), 383);
  for (const y of [84, 189, 220, 235, 300]) {
    assert.equal(hairRootWeight(larger, y * 2 + 5, 0.5), hairRootWeight(band, y, 0.5));
  }
});

test('missing, disjoint or below-eye hair layers retain the authored parallax', () => {
  for (const original of [
    hairRootBand(undefined, back, 189),
    hairRootBand(bangs, undefined, 189),
    hairRootBand(bangs, { ...back, x: 520 }, 189),
    hairRootBand(bangs, { ...back, y: 222 }, 260),
    hairRootBand(bangs, { ...back, y: 190 }, 189),
    hairRootBand(bangs, back, Number.NaN),
  ]) {
    assert.equal(original, null);
    assert.equal(hairRootWeight(original, 100, 0), 0);
  }
});
