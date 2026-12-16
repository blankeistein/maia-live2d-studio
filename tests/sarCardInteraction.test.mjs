import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applySarLostPointerCapture,
  applySarPointerCancel,
  applySarPointerDown,
  applySarPointerLeave,
  applySarPointerMove,
  applySarPointerUp,
  createSarPointerState,
  resetSarPointerState,
  resolveSarKeyAction,
  runSarVideoExport,
  shouldApplyInitialSarItem,
} from '../src/sarCard/sarCardInteraction.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('pointercancel, lostpointercapture, and resetSarPointerState clear stuck drag state while normal mouse up preserves hover', () => {
  const state = createSarPointerState();

  // Non-primary mouse clicks (e.g. right-click context menu) must not enter drag mode.
  assert.equal(applySarPointerDown(state, 5, 100, 120, 900, 'mouse', 2), false);
  assert.equal(state.dragging, false);

  assert.equal(applySarPointerDown(state, 7, 100, 120, 1000, 'mouse', 0), true);
  assert.equal(state.dragging, true);
  assert.equal(state.hovering, true);
  assert.equal(state.pointerId, 7);

  // Secondary pointer does not hijack or cancel active drag.
  assert.equal(applySarPointerDown(state, 9, 200, 220, 1010), false);
  assert.equal(applySarPointerMove(state, 9, 'touch'), false);
  assert.equal(applySarPointerCancel(state, 9), false);
  assert.equal(state.dragging, true);

  // pointercancel on active pointer clears drag + hover completely.
  assert.equal(applySarPointerCancel(state, 7), true);
  assert.equal(state.dragging, false);
  assert.equal(state.hovering, false);
  assert.equal(state.pointerId, null);
  assert.equal(state.down, null);

  // lostpointercapture while dragging also recovers.
  applySarPointerDown(state, 11, 50, 50, 2000);
  assert.equal(applySarLostPointerCapture(state, 11), true);
  assert.equal(state.dragging, false);
  assert.equal(state.hovering, false);

  // window blur reset clears active drag + hover unconditionally.
  applySarPointerDown(state, 14, 40, 40, 2500);
  resetSarPointerState(state);
  assert.equal(state.dragging, false);
  assert.equal(state.hovering, false);
  assert.equal(state.pointerId, null);

  // Quick mouse tap keeps hovering until pointerleave, and subsequent lostpointercapture is a no-op.
  applySarPointerDown(state, 12, 80, 90, 3000);
  const up = applySarPointerUp(state, 12, 'mouse', 82, 91, 3100);
  assert.deepEqual(up, { handled: true, isTap: true });
  assert.equal(state.dragging, false);
  assert.equal(state.hovering, true);
  assert.equal(applySarLostPointerCapture(state, 12), false);
  assert.equal(state.hovering, true);
  applySarPointerLeave(state);
  assert.equal(state.hovering, false);

  // Touch up clears hovering immediately.
  applySarPointerDown(state, 13, 10, 10, 4000);
  const touchUp = applySarPointerUp(state, 13, 'touch', 60, 60, 4500);
  assert.deepEqual(touchUp, { handled: true, isTap: false });
  assert.equal(state.hovering, false);
});

test('resolveSarKeyAction ignores IME composition and nested dialogs, blocks busy leaks, and enforces Escape/Space precedence', () => {
  // CJK IME composition (isComposing or legacy keyCode 229) must never cancel editors or close stage.
  assert.equal(
    resolveSarKeyAction({
      key: 'Escape',
      code: 'Escape',
      isComposing: true,
      busy: false,
      hasVideo: false,
      hasPanel: true,
      isClean: false,
      isStageKeyTarget: false,
    }),
    'ignore'
  );
  assert.equal(
    resolveSarKeyAction({
      key: 'Escape',
      code: 'Escape',
      isComposing: false,
      keyCode: 229,
      busy: false,
      hasVideo: false,
      hasPanel: true,
      isClean: false,
      isStageKeyTarget: false,
    }),
    'ignore'
  );

  // Nested <dialog open> (e.g. CardGuide) owns its own Escape and Space keys, even while busy.
  assert.equal(
    resolveSarKeyAction({
      key: 'Escape',
      code: 'Escape',
      hasNestedDialog: true,
      busy: true,
      hasVideo: false,
      hasPanel: false,
      isClean: false,
      isStageKeyTarget: true,
    }),
    'ignore'
  );

  // While exporting (busy), Escape and stage-target Space are blocked (preventDefault + stopPropagation).
  assert.equal(
    resolveSarKeyAction({
      key: 'Escape',
      code: 'Escape',
      busy: true,
      hasVideo: false,
      hasPanel: false,
      isClean: false,
      isStageKeyTarget: true,
    }),
    'block'
  );
  assert.equal(
    resolveSarKeyAction({
      key: ' ',
      code: 'Space',
      busy: true,
      hasVideo: false,
      hasPanel: false,
      isClean: false,
      isStageKeyTarget: true,
    }),
    'block'
  );

  // Held key repeats on Escape / Space are blocked so one long-press never cascade-closes layers or flickers playback.
  assert.equal(
    resolveSarKeyAction({
      key: 'Escape',
      code: 'Escape',
      repeat: true,
      busy: false,
      hasVideo: false,
      hasPanel: true,
      isClean: false,
      isStageKeyTarget: true,
    }),
    'block'
  );
  assert.equal(
    resolveSarKeyAction({
      key: ' ',
      code: 'Space',
      repeat: true,
      busy: false,
      hasVideo: false,
      hasPanel: false,
      isClean: false,
      isStageKeyTarget: true,
    }),
    'block'
  );

  // Escape precedence: video -> clean -> panel -> narrow library drawer -> stage.
  assert.equal(
    resolveSarKeyAction({
      key: 'Escape',
      code: 'Escape',
      busy: false,
      hasVideo: true,
      isClean: true,
      hasPanel: true,
      hasNarrowLibrary: true,
      isStageKeyTarget: true,
    }),
    'close-video'
  );
  assert.equal(
    resolveSarKeyAction({
      key: 'Escape',
      code: 'Escape',
      busy: false,
      hasVideo: false,
      isClean: true,
      hasPanel: true,
      hasNarrowLibrary: true,
      isStageKeyTarget: true,
    }),
    'exit-clean'
  );
  assert.equal(
    resolveSarKeyAction({
      key: 'Escape',
      code: 'Escape',
      busy: false,
      hasVideo: false,
      isClean: false,
      hasPanel: true,
      hasNarrowLibrary: true,
      isStageKeyTarget: true,
    }),
    'cancel-panel'
  );
  assert.equal(
    resolveSarKeyAction({
      key: 'Escape',
      code: 'Escape',
      busy: false,
      hasVideo: false,
      isClean: false,
      hasPanel: false,
      hasNarrowLibrary: true,
      isStageKeyTarget: true,
    }),
    'close-library'
  );
  assert.equal(
    resolveSarKeyAction({
      key: 'Escape',
      code: 'Escape',
      busy: false,
      hasVideo: false,
      isClean: false,
      hasPanel: false,
      hasNarrowLibrary: false,
      isStageKeyTarget: true,
    }),
    'close-stage'
  );

  // Space toggles play only on dialog/body target without modifiers when idle and video modal is closed.
  assert.equal(
    resolveSarKeyAction({
      key: ' ',
      code: 'Space',
      hasModifier: true,
      busy: false,
      hasVideo: false,
      hasPanel: false,
      isClean: false,
      isStageKeyTarget: true,
    }),
    'ignore'
  );
  assert.equal(
    resolveSarKeyAction({
      key: ' ',
      code: 'Space',
      busy: false,
      hasVideo: false,
      hasPanel: false,
      isClean: false,
      isStageKeyTarget: true,
    }),
    'toggle-play'
  );
  assert.equal(
    resolveSarKeyAction({
      key: ' ',
      code: 'Space',
      busy: false,
      hasVideo: true,
      hasPanel: false,
      isClean: false,
      isStageKeyTarget: true,
    }),
    'block'
  );
  assert.equal(
    resolveSarKeyAction({
      key: ' ',
      code: 'Space',
      busy: false,
      hasVideo: false,
      hasPanel: false,
      isClean: false,
      isStageKeyTarget: false,
    }),
    'ignore'
  );
});

test('shouldApplyInitialSarItem runs once per openItemId so remoteItems updates do not overwrite edits', () => {
  assert.equal(shouldApplyInitialSarItem({ ready: false, openItemId: 'a', appliedItemId: null }), false);
  assert.equal(shouldApplyInitialSarItem({ ready: true, openItemId: undefined, appliedItemId: null }), false);
  assert.equal(shouldApplyInitialSarItem({ ready: true, openItemId: 'a', appliedItemId: null }), true);
  assert.equal(shouldApplyInitialSarItem({ ready: true, openItemId: 'a', appliedItemId: 'a' }), false);
  assert.equal(shouldApplyInitialSarItem({ ready: true, openItemId: 'b', appliedItemId: 'a' }), true);
});

test('runSarVideoExport recovers cleanly when dynamic mediabunny import fails or export starts already aborted', async () => {
  // Case 1: dynamic import rejection still calls onError and onFinally (never locks busy)
  const busyStates = [];
  const errors = [];
  let createdUrls = 0;
  let finallyCalled = false;

  const outcome = await runSarVideoExport({
    isAborted: () => false,
    labels: { preparing: 'preparing', rendering: (p) => `rendering:${p}`, muxing: 'muxing' },
    startSession: async () => {
      throw new Error('Failed to fetch dynamically imported module: mediabunny');
    },
    renderFrame: () => {},
    createObjectUrl: () => {
      createdUrls += 1;
      return 'blob:should-not-create';
    },
    onBusy: (label) => busyStates.push(label),
    onComplete: () => {
      assert.fail('onComplete must not run on import failure');
    },
    onError: (err) => errors.push(err),
    onFinally: () => {
      finallyCalled = true;
    },
  });

  assert.equal(outcome, 'failed');
  assert.deepEqual(busyStates, ['preparing']);
  assert.equal(errors.length, 1);
  assert.equal(createdUrls, 0);
  assert.equal(finallyCalled, true);

  // Case 2: already aborted before start skips onBusy/startSession and still runs onFinally
  let preAbortedBusy = 0;
  let preAbortedFinally = false;
  const preAborted = await runSarVideoExport({
    isAborted: () => true,
    labels: { preparing: 'preparing', rendering: (p) => `rendering:${p}`, muxing: 'muxing' },
    startSession: async () => assert.fail('startSession must not run when already aborted'),
    renderFrame: () => {},
    createObjectUrl: () => 'blob:never',
    onBusy: () => {
      preAbortedBusy += 1;
    },
    onComplete: () => assert.fail('onComplete must not run when aborted'),
    onError: () => assert.fail('onError must not run when aborted'),
    onFinally: () => {
      preAbortedFinally = true;
    },
  });
  assert.equal(preAborted, 'aborted');
  assert.equal(preAbortedBusy, 0);
  assert.equal(preAbortedFinally, true);
});

test('runSarVideoExport cancels encoder and never leaks Blob URL when unmounted mid-export or post-finalize', async () => {
  // Case 1: unmounted mid-frame-loop
  let aborted = false;
  let cancelled = 0;
  let finalized = 0;
  let createdUrls = 0;
  let finallyCalled = false;

  const midLoop = await runSarVideoExport({
    isAborted: () => aborted,
    labels: { preparing: 'preparing', rendering: (p) => `rendering:${p}`, muxing: 'muxing' },
    startSession: async () => ({
      ext: 'mp4',
      frameCount: 10,
      addFrame: async (i) => {
        if (i === 2) aborted = true;
      },
      finalize: async () => {
        finalized += 1;
        return new ArrayBuffer(16);
      },
      cancel: async () => {
        cancelled += 1;
      },
    }),
    renderFrame: () => {},
    createObjectUrl: () => {
      createdUrls += 1;
      return 'blob:leak';
    },
    onBusy: () => {},
    onComplete: () => assert.fail('onComplete must not run when aborted'),
    onError: () => assert.fail('onError must not run when aborted'),
    onFinally: () => {
      finallyCalled = true;
    },
    yieldFrame: async () => {},
  });

  assert.equal(midLoop, 'aborted');
  assert.equal(cancelled, 1);
  assert.equal(finalized, 0);
  assert.equal(createdUrls, 0);
  assert.equal(finallyCalled, true);

  // Case 2: unmounted while finalize() is in flight -> must NOT allocate Blob URL
  let abortedAtFinalize = false;
  let createdUrls2 = 0;
  const postFinalize = await runSarVideoExport({
    isAborted: () => abortedAtFinalize,
    labels: { preparing: 'preparing', rendering: (p) => `rendering:${p}`, muxing: 'muxing' },
    startSession: async () => ({
      ext: 'webm',
      frameCount: 2,
      addFrame: async () => {},
      finalize: async () => {
        abortedAtFinalize = true;
        return new ArrayBuffer(32);
      },
      cancel: async () => {},
    }),
    renderFrame: () => {},
    createObjectUrl: () => {
      createdUrls2 += 1;
      return 'blob:leak-2';
    },
    onBusy: () => {},
    onComplete: () => assert.fail('onComplete must not run when unmounted during finalize'),
    onError: () => assert.fail('onError must not run when aborted'),
    onFinally: () => {},
    yieldFrame: async () => {},
  });

  assert.equal(postFinalize, 'aborted');
  assert.equal(createdUrls2, 0);
});

test('runSarVideoExport completes happy path and reports progress', async () => {
  const busyStates = [];
  const rendered = [];
  let completed = null;
  let finallyCalled = false;

  const outcome = await runSarVideoExport({
    isAborted: () => false,
    labels: { preparing: 'preparing', rendering: (p) => `rendering:${p}`, muxing: 'muxing' },
    startSession: async () => ({
      ext: 'mp4',
      frameCount: 5,
      addFrame: async () => {},
      finalize: async () => new ArrayBuffer(64),
      cancel: async () => assert.fail('cancel must not run on success'),
    }),
    renderFrame: (n) => rendered.push(n),
    createObjectUrl: (_buf, ext) => `blob:ok.${ext}`,
    onBusy: (label) => busyStates.push(label),
    onComplete: (url, ext) => {
      completed = { url, ext };
    },
    onError: (e) => assert.fail(`unexpected error: ${e}`),
    onFinally: () => {
      finallyCalled = true;
    },
    yieldFrame: async () => {},
  });

  assert.equal(outcome, 'completed');
  assert.equal(rendered.length, 5);
  assert.deepEqual(busyStates, ['preparing', 'rendering:0', 'rendering:80', 'muxing']);
  assert.deepEqual(completed, { url: 'blob:ok.mp4', ext: 'mp4' });
  assert.equal(finallyCalled, true);
});

test('SarCardStage and App wire pointer cancel, blur reset, nested dialog & stale guards, and global shortcut isolation', () => {
  const stageSrc = fs.readFileSync(path.join(ROOT, 'src/sarCard/SarCardStage.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');

  assert.match(stageSrc, /onPointerCancel=\{onPointerCancel\}/);
  assert.match(stageSrc, /onLostPointerCapture=\{onLostPointerCapture\}/);
  assert.doesNotMatch(stageSrc, /onPointerCancel=\{onPointerLeave\}/);
  assert.match(stageSrc, /window\.addEventListener\('blur',\s*onBlur\)/);
  assert.match(stageSrc, /fit:\s*faceFitRef\.current/);
  assert.match(stageSrc, /\.catch\(\(e:\s*unknown\)\s*=>\s*\{\s*if\s*\(stale\)\s*return;/);
  assert.match(stageSrc, /shouldApplyInitialSarItem\(/);
  assert.match(stageSrc, /attemptedLocalIdRef/);
  assert.match(stageSrc, /runSarVideoExport\(/);
  assert.match(stageSrc, /resolveSarKeyAction\(/);
  assert.match(stageSrc, /hasNestedDialog:\s*Boolean\(dialog\.current\?\.querySelector\('dialog\[open\]'\)\)/);
  assert.match(stageSrc, /isStageKeyTarget:\s*e\.target === dialog\.current \|\| e\.target === document\.body/);
  assert.match(appSrc, /if\s*\(isObsMode\s*\|\|\s*sarCardOpen\)\s*return;/);
});
