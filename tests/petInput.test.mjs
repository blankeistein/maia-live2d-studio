import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { shouldSuppressPetContextMenu } from '../src/types/petBridge.ts';

const require = createRequire(import.meta.url);
const petInput = require('../electron/petInput.cjs');

test('createPlatformInput wires macOS CoreGraphics Control and Left-Mouse state safely (including BigInt flags)', () => {
  let mockFlags = 0;
  let mockLeftDown = false;
  const loadedLibs = [];

  const input = petInput.createPlatformInput({
    platform: 'darwin',
    loadKoffi: () => ({
      load(libPath) {
        loadedLibs.push(libPath);
        return {
          func(sig) {
            if (sig.includes('CGEventSourceFlagsState')) {
              return (stateId) => {
                assert.equal(stateId, petInput.CG_EVENT_SOURCE_COMBINED_SESSION);
                return mockFlags;
              };
            }
            if (sig.includes('CGEventSourceButtonState')) {
              return (stateId, btn) => {
                assert.equal(stateId, petInput.CG_EVENT_SOURCE_COMBINED_SESSION);
                assert.equal(btn, petInput.CG_MOUSE_BUTTON_LEFT);
                return mockLeftDown;
              };
            }
            throw new Error(`Unexpected signature: ${sig}`);
          },
        };
      },
    }),
  });

  assert.equal(input.backend, 'darwin-coregraphics');
  assert.equal(input.hasControlPolling, true);
  assert.equal(input.hasLeftMousePolling, true);
  assert.equal(input.win32Api, null);
  assert.deepEqual(loadedLibs, ['/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics']);

  assert.equal(input.isControlPressed(), false);
  assert.equal(input.isLeftMousePressed(), false);

  mockFlags = Number(petInput.CG_EVENT_FLAG_MASK_CONTROL);
  mockLeftDown = true;
  assert.equal(input.isControlPressed(), true);
  assert.equal(input.isLeftMousePressed(), true);

  // Handles BigInt flags with upper 64-bit bits set without mixing Number/BigInt
  mockFlags = (1n << 56n) | petInput.CG_EVENT_FLAG_MASK_CONTROL;
  assert.equal(input.isControlPressed(), true);
  mockFlags = 1n << 56n;
  assert.equal(input.isControlPressed(), false);

  input.dispose();
});

test('createPlatformInput wires Linux X11 ControlMask / Button1Mask and disposes display cleanly', () => {
  let mockMask = 0;
  let queryOk = 1;
  let closedDisplay = null;
  const fakeDisplay = { ptr: 'x11-display' };

  const input = petInput.createPlatformInput({
    platform: 'linux',
    env: { DISPLAY: ':0' },
    loadKoffi: () => ({
      load(libName) {
        assert.equal(libName, 'libX11.so.6');
        return {
          func(sig) {
            if (sig.includes('XOpenDisplay')) return () => fakeDisplay;
            if (sig.includes('XDefaultRootWindow')) return () => 42;
            if (sig.includes('XQueryPointer')) {
              return (_disp, _root, _r, _c, _rx, _ry, _wx, _wy, maskOut) => {
                maskOut[0] = mockMask;
                return queryOk;
              };
            }
            if (sig.includes('XCloseDisplay')) {
              return (disp) => {
                closedDisplay = disp;
                return 0;
              };
            }
            throw new Error(`Unexpected signature: ${sig}`);
          },
        };
      },
    }),
  });

  assert.equal(input.backend, 'linux-x11');
  assert.equal(input.hasControlPolling, true);
  assert.equal(input.hasLeftMousePolling, true);
  assert.equal(input.isControlPressed(), false);
  assert.equal(input.isLeftMousePressed(), false);

  mockMask = petInput.X11_CONTROL_MASK;
  assert.equal(input.isControlPressed(), true);
  assert.equal(input.isLeftMousePressed(), false);

  mockMask = petInput.X11_CONTROL_MASK | petInput.X11_BUTTON1_MASK;
  assert.equal(input.isControlPressed(), true);
  assert.equal(input.isLeftMousePressed(), true);

  queryOk = 0;
  assert.equal(input.isControlPressed(), false);

  input.dispose();
  assert.equal(closedDisplay, fakeDisplay);
  // Polling after dispose is a safe no-op
  queryOk = 1;
  assert.equal(input.isControlPressed(), false);
  // Second dispose is idempotent
  closedDisplay = null;
  input.dispose();
  assert.equal(closedDisplay, null);
});

test('createPlatformInput falls back from libX11.so.6 to libX11.so and closes display if init throws', () => {
  const attempted = [];
  let closedOnErr = null;
  const fakeDisplay = { ptr: 'fallback-display' };

  const fallbackInput = petInput.createPlatformInput({
    platform: 'linux',
    env: { DISPLAY: ':1' },
    loadKoffi: () => ({
      load(libName) {
        attempted.push(libName);
        if (libName === 'libX11.so.6') {
          throw new Error('libX11.so.6 not found');
        }
        return {
          func(sig) {
            if (sig.includes('XOpenDisplay')) return () => fakeDisplay;
            if (sig.includes('XDefaultRootWindow')) return () => 1;
            if (sig.includes('XQueryPointer')) return () => 0;
            if (sig.includes('XCloseDisplay')) return () => 0;
            throw new Error(`Unexpected signature: ${sig}`);
          },
        };
      },
    }),
  });
  assert.deepEqual(attempted, ['libX11.so.6', 'libX11.so']);
  assert.equal(fallbackInput.backend, 'linux-x11');
  fallbackInput.dispose();

  const failedInit = petInput.createPlatformInput({
    platform: 'linux',
    env: { DISPLAY: ':1' },
    loadKoffi: () => ({
      load() {
        return {
          func(sig) {
            if (sig.includes('XOpenDisplay')) return () => fakeDisplay;
            if (sig.includes('XDefaultRootWindow')) {
              return () => {
                throw new Error('bad root window');
              };
            }
            if (sig.includes('XQueryPointer')) return () => 0;
            if (sig.includes('XCloseDisplay')) {
              return (disp) => {
                closedOnErr = disp;
                return 0;
              };
            }
            throw new Error(`Unexpected signature: ${sig}`);
          },
        };
      },
    }),
  });
  assert.equal(failedInit.backend, 'none');
  assert.equal(closedOnErr, fakeDisplay);
});

test('createPlatformInput skips X11 when DISPLAY is unset and degrades gracefully when koffi is unavailable', () => {
  let loadCalled = false;
  const noDisplay = petInput.createPlatformInput({
    platform: 'linux',
    env: {},
    loadKoffi: () => ({
      load() {
        loadCalled = true;
        throw new Error('should not load libX11 without DISPLAY');
      },
    }),
  });
  assert.equal(loadCalled, false);
  assert.equal(noDisplay.backend, 'none');
  assert.equal(noDisplay.hasControlPolling, false);
  assert.equal(noDisplay.isControlPressed(), false);

  const missingKoffi = petInput.createPlatformInput({
    platform: 'darwin',
    loadKoffi: () => {
      throw new Error('Cannot find module koffi');
    },
  });
  assert.equal(missingKoffi.backend, 'none');
  assert.equal(missingKoffi.hasControlPolling, false);
  assert.equal(missingKoffi.hasLeftMousePolling, false);
  assert.equal(missingKoffi.isControlPressed(), false);
  assert.equal(missingKoffi.isLeftMousePressed(), false);
});

test('createPlatformInput wires Win32 GetAsyncKeyState and exposes win32Api', () => {
  const keyState = new Map();
  const input = petInput.createPlatformInput({
    platform: 'win32',
    loadKoffi: () => ({
      load() {
        return {
          func(sig) {
            if (sig.includes('GetAsyncKeyState')) {
              return (vk) => keyState.get(vk) || 0;
            }
            return () => 0;
          },
        };
      },
    }),
  });

  assert.equal(input.backend, 'win32');
  assert.equal(input.hasControlPolling, true);
  assert.ok(input.win32Api);
  assert.equal(input.isControlPressed(), false);

  keyState.set(petInput.VK_CONTROL, 0x8000);
  keyState.set(petInput.VK_LBUTTON, 0x8001);
  assert.equal(input.isControlPressed(), true);
  assert.equal(input.isLeftMousePressed(), true);
});

test('shouldForwardLockedMouseEvents enables forward fallback only when native polling is absent on darwin/win32', () => {
  assert.equal(
    petInput.shouldForwardLockedMouseEvents({ platform: 'darwin', hasNativeControlPolling: true }),
    false
  );
  assert.equal(
    petInput.shouldForwardLockedMouseEvents({ platform: 'darwin', hasNativeControlPolling: false }),
    true
  );
  assert.equal(
    petInput.shouldForwardLockedMouseEvents({ platform: 'win32', hasNativeControlPolling: false }),
    true
  );
  assert.equal(
    petInput.shouldForwardLockedMouseEvents({ platform: 'linux', hasNativeControlPolling: false }),
    false
  );
});

test('resolveLockedPassthroughState arms Ctrl unlock in native and forward-fallback modes cleanly', () => {
  // Unlocked: passthrough requests mirror { forward: passthrough }
  assert.deepEqual(
    petInput.resolveLockedPassthroughState({
      clickThroughLocked: false,
      hasNativeControlPolling: true,
      nativeCtrlArmed: false,
      rendererCtrlArmed: false,
      allowForwardFallback: false,
      requestedPassthrough: true,
    }),
    { passthrough: true, forward: true }
  );
  assert.deepEqual(
    petInput.resolveLockedPassthroughState({
      clickThroughLocked: false,
      hasNativeControlPolling: true,
      nativeCtrlArmed: false,
      rendererCtrlArmed: false,
      allowForwardFallback: false,
      requestedPassthrough: false,
    }),
    { passthrough: false, forward: false }
  );

  // Locked with native polling: stays pure click-through until nativeCtrlArmed is true
  assert.deepEqual(
    petInput.resolveLockedPassthroughState({
      clickThroughLocked: true,
      hasNativeControlPolling: true,
      nativeCtrlArmed: false,
      rendererCtrlArmed: true,
      allowForwardFallback: false,
      requestedPassthrough: false,
    }),
    { passthrough: true, forward: false }
  );
  assert.deepEqual(
    petInput.resolveLockedPassthroughState({
      clickThroughLocked: true,
      hasNativeControlPolling: true,
      nativeCtrlArmed: true,
      rendererCtrlArmed: false,
      allowForwardFallback: false,
      requestedPassthrough: false,
    }),
    { passthrough: false, forward: false }
  );

  // Locked without native polling (darwin/win32 forward fallback): keeps forward:true when idle, lifts when rendererCtrlArmed
  assert.deepEqual(
    petInput.resolveLockedPassthroughState({
      clickThroughLocked: true,
      hasNativeControlPolling: false,
      nativeCtrlArmed: false,
      rendererCtrlArmed: false,
      allowForwardFallback: true,
      requestedPassthrough: false,
    }),
    { passthrough: true, forward: true }
  );
  assert.deepEqual(
    petInput.resolveLockedPassthroughState({
      clickThroughLocked: true,
      hasNativeControlPolling: false,
      nativeCtrlArmed: false,
      rendererCtrlArmed: true,
      allowForwardFallback: true,
      requestedPassthrough: false,
    }),
    { passthrough: false, forward: false }
  );
});

test('shouldSuppressPetContextMenu suppresses macOS Control+Click context menu without blocking normal right-click', () => {
  assert.equal(
    shouldSuppressPetContextMenu({ ctrlKey: true, nowMs: 1000, suppressUntilMs: 0 }),
    true
  );
  assert.equal(
    shouldSuppressPetContextMenu({ ctrlKey: false, nowMs: 1200, suppressUntilMs: 1500 }),
    true
  );
  assert.equal(
    shouldSuppressPetContextMenu({ ctrlKey: false, nowMs: 1500, suppressUntilMs: 1500 }),
    false
  );
  assert.equal(
    shouldSuppressPetContextMenu({ ctrlKey: false, nowMs: 2000, suppressUntilMs: 1500 }),
    false
  );
});

test('real macOS host loads CoreGraphics backend cleanly via createPlatformInput', { skip: process.platform !== 'darwin' }, (t) => {
  try {
    require('koffi');
  } catch {
    t.skip('optional koffi dependency not installed');
    return;
  }
  const realInput = petInput.createPlatformInput();
  try {
    assert.equal(realInput.backend, 'darwin-coregraphics');
    assert.equal(realInput.hasControlPolling, true);
    assert.equal(realInput.hasLeftMousePolling, true);
    assert.equal(typeof realInput.isControlPressed(), 'boolean');
    assert.equal(typeof realInput.isLeftMousePressed(), 'boolean');
  } finally {
    realInput.dispose();
  }
});
