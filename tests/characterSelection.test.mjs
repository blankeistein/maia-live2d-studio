import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { resolveCharacterSelection } from '../src/characters/selection.ts';

test('an initial load can retry without offering a nonexistent previous character', () => {
  const initial = resolveCharacterSelection('a', null, false);
  assert.equal(initial.activeId, 'a');
  assert.equal(initial.isInitialLoading, true);
  const failure = resolveCharacterSelection('a', null, true);
  assert.equal(failure.isInitialLoading, false);
  assert.equal(failure.canReturn, false);
});

test('a replacement becomes active only after it loads, including after retry', () => {
  const loading = resolveCharacterSelection('b', 'a', false);
  assert.equal(loading.activeId, 'a');
  assert.equal(loading.isSwitchingCharacter, true);
  const failed = resolveCharacterSelection('b', 'a', true);
  assert.equal(failed.activeId, 'a');
  assert.equal(failed.isSwitchingCharacter, false);
  assert.equal(failed.canReturn, true);
  for (const id of ['a', 'b']) {
    const done = resolveCharacterSelection(id, id, false);
    assert.equal(done.activeId, id);
    assert.equal(done.isSwitchingCharacter, false);
    assert.equal(done.canReturn, false);
  }
});

test('late textures cannot activate a cancelled rig, even before another load starts', async (t) => {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const { Live2DWebGLRenderer } = await vite.ssrLoadModule('/src/engine/webglRenderer.ts');
  const renderer = Object.create(Live2DWebGLRenderer.prototype);
  const installed = [];
  renderer.loadVersion = 0;
  renderer.rigCache = [];
  renderer.activateRigEntry = entry => installed.push(entry.key);
  const oldImage = globalThis.Image;
  t.after(() => {
    if (oldImage === undefined) delete globalThis.Image;
    else globalThis.Image = oldImage;
  });
  let finish;
  globalThis.Image = class {
    set src(url) {
      assert.equal(url, 'slow.png');
      finish = () => this.onload();
    }
  };
  const manifest = { packId: 'b', contentHash: 'v1', parts: [{ src: 'slow.png' }] };
  const controller = new AbortController();
  const pending = renderer.loadRig(manifest, undefined, controller.signal);
  controller.abort();
  // A cache hit on the second lookup would activate a cancelled rig without the guard.
  renderer.rigCache.push({ key: renderer.getRigCacheKey(manifest) });
  finish();
  await pending;
  await renderer.loadRig(manifest, undefined, controller.signal);
  assert.deepEqual(installed, []);
  await renderer.loadRig(manifest);
  assert.deepEqual(installed, [renderer.getRigCacheKey(manifest)]);
});
