'use strict';

// Windows Virtual-Key codes
const VK_LBUTTON = 0x01;
const VK_CONTROL = 0x11;

// macOS CoreGraphics constants (CGEventTypes.h / IOLLEvent.h)
const CG_EVENT_SOURCE_COMBINED_SESSION = 0; // kCGEventSourceStateCombinedSessionState
const CG_EVENT_FLAG_MASK_CONTROL = 0x00040000n; // kCGEventFlagMaskControl (NX_CONTROLMASK)
const CG_MOUSE_BUTTON_LEFT = 0; // kCGMouseButtonLeft

// Linux X11 modifier/button masks (X11/X.h)
const X11_CONTROL_MASK = 1 << 2; // ControlMask (0x0004)
const X11_BUTTON1_MASK = 1 << 8; // Button1Mask (0x0100)

function createNoopPlatformInput(platform) {
  return {
    platform,
    backend: 'none',
    hasControlPolling: false,
    hasLeftMousePolling: false,
    win32Api: null,
    isControlPressed() {
      return false;
    },
    isLeftMousePressed() {
      return false;
    },
    dispose() {},
  };
}

function createWin32Input(koffi) {
  const user32 = koffi.load('user32.dll');
  const dwmapi = koffi.load('dwmapi.dll');
  const win32Api = {
    GetAsyncKeyState: user32.func('short __stdcall GetAsyncKeyState(int vKey)'),
    GetWindowLongW: user32.func('int __stdcall GetWindowLongW(void* hWnd, int nIndex)'),
    SetWindowLongW: user32.func(
      'int __stdcall SetWindowLongW(void* hWnd, int nIndex, int dwNewLong)'
    ),
    SetWindowPos: user32.func(
      'int __stdcall SetWindowPos(void* hWnd, void* hWndInsertAfter, int X, int Y, int cx, int cy, uint32 uFlags)'
    ),
    DwmSetWindowAttribute: dwmapi.func(
      'long __stdcall DwmSetWindowAttribute(void* hWnd, uint32 dwAttribute, const uint32* pvAttribute, uint32 cbAttribute)'
    ),
  };

  function isKeyDown(vk) {
    try {
      return (win32Api.GetAsyncKeyState(vk) & 0x8000) !== 0;
    } catch {
      return false;
    }
  }

  return {
    platform: 'win32',
    backend: 'win32',
    hasControlPolling: true,
    hasLeftMousePolling: true,
    win32Api,
    isControlPressed() {
      return isKeyDown(VK_CONTROL);
    },
    isLeftMousePressed() {
      return isKeyDown(VK_LBUTTON);
    },
    dispose() {},
  };
}

function createDarwinInput(koffi) {
  const cg = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
  const CGEventSourceFlagsState = cg.func('uint64 CGEventSourceFlagsState(int32 stateID)');
  const CGEventSourceButtonState = cg.func(
    'bool CGEventSourceButtonState(int32 stateID, uint32 button)'
  );

  return {
    platform: 'darwin',
    backend: 'darwin-coregraphics',
    hasControlPolling: true,
    hasLeftMousePolling: true,
    win32Api: null,
    isControlPressed() {
      try {
        const flags = CGEventSourceFlagsState(CG_EVENT_SOURCE_COMBINED_SESSION);
        return (BigInt(flags) & CG_EVENT_FLAG_MASK_CONTROL) !== 0n;
      } catch {
        return false;
      }
    },
    isLeftMousePressed() {
      try {
        return Boolean(
          CGEventSourceButtonState(CG_EVENT_SOURCE_COMBINED_SESSION, CG_MOUSE_BUTTON_LEFT)
        );
      } catch {
        return false;
      }
    },
    dispose() {},
  };
}

function createLinuxX11Input(koffi, env) {
  if (!env || !env.DISPLAY) {
    return null;
  }

  let x11 = null;
  try {
    x11 = koffi.load('libX11.so.6');
  } catch {
    x11 = koffi.load('libX11.so');
  }

  const XOpenDisplay = x11.func('void* XOpenDisplay(const char* display_name)');
  const XDefaultRootWindow = x11.func('ulong XDefaultRootWindow(void* display)');
  const XQueryPointer = x11.func(
    'int XQueryPointer(void* display, ulong w, _Out_ ulong* root_return, _Out_ ulong* child_return, _Out_ int* root_x_return, _Out_ int* root_y_return, _Out_ int* win_x_return, _Out_ int* win_y_return, _Out_ uint32* mask_return)'
  );
  const XCloseDisplay = x11.func('int XCloseDisplay(void* display)');

  let display = XOpenDisplay(null);
  if (!display) {
    return null;
  }
  let rootWindow;
  try {
    rootWindow = XDefaultRootWindow(display);
  } catch (err) {
    try {
      XCloseDisplay(display);
    } catch {
      // ignore close error during init failure
    }
    throw err;
  }
  const rootOut = [0];
  const childOut = [0];
  const rxOut = [0];
  const ryOut = [0];
  const wxOut = [0];
  const wyOut = [0];
  const maskOut = [0];

  function queryMask() {
    if (!display) return 0;
    try {
      maskOut[0] = 0;
      const ok = XQueryPointer(
        display,
        rootWindow,
        rootOut,
        childOut,
        rxOut,
        ryOut,
        wxOut,
        wyOut,
        maskOut
      );
      return ok ? maskOut[0] >>> 0 : 0;
    } catch {
      return 0;
    }
  }

  return {
    platform: 'linux',
    backend: 'linux-x11',
    hasControlPolling: true,
    hasLeftMousePolling: true,
    win32Api: null,
    isControlPressed() {
      return (queryMask() & X11_CONTROL_MASK) !== 0;
    },
    isLeftMousePressed() {
      return (queryMask() & X11_BUTTON1_MASK) !== 0;
    },
    dispose() {
      if (!display) return;
      const toClose = display;
      display = null;
      try {
        XCloseDisplay(toClose);
      } catch {
        // Ignore X11 teardown failures on exit
      }
    },
  };
}

/**
 * Creates a platform-native modifier/mouse-button state poller using optional `koffi` FFI:
 * - Windows: user32.dll GetAsyncKeyState (+ Win11 DWM frameless APIs)
 * - macOS: CoreGraphics.framework CGEventSourceFlagsState / CGEventSourceButtonState
 * - Linux (X11): libX11 XQueryPointer
 * Gracefully falls back to a no-op backend when `koffi` or the native library is unavailable.
 */
function createPlatformInput(options = {}) {
  const platform = options.platform || process.platform;
  const loadKoffi = options.loadKoffi || (() => require('koffi'));
  const env = options.env || process.env;

  let koffi;
  try {
    koffi = loadKoffi();
  } catch {
    return createNoopPlatformInput(platform);
  }
  if (!koffi || typeof koffi.load !== 'function') {
    return createNoopPlatformInput(platform);
  }

  try {
    if (platform === 'win32') {
      return createWin32Input(koffi);
    }
    if (platform === 'darwin') {
      return createDarwinInput(koffi);
    }
    if (platform === 'linux') {
      return createLinuxX11Input(koffi, env) || createNoopPlatformInput(platform);
    }
  } catch {
    // Fall back gracefully when native library lookup fails
  }
  return createNoopPlatformInput(platform);
}

/**
 * When native Ctrl polling is unavailable (e.g. optional `koffi` missing), macOS and Windows
 * can forward mousemove events while click-through locked so renderer `e.ctrlKey` still unlocks.
 */
function shouldForwardLockedMouseEvents(input) {
  if (input.hasNativeControlPolling) return false;
  return input.platform === 'darwin' || input.platform === 'win32';
}

/**
 * Resolves the exact `(passthrough, forward)` arguments for Electron's `setIgnoreMouseEvents`.
 */
function resolveLockedPassthroughState(input) {
  if (!input.clickThroughLocked) {
    const next = Boolean(input.requestedPassthrough);
    return { passthrough: next, forward: next };
  }

  const unlockArmed = input.hasNativeControlPolling
    ? Boolean(input.nativeCtrlArmed)
    : Boolean(input.allowForwardFallback && input.rendererCtrlArmed);

  if (unlockArmed && !input.requestedPassthrough) {
    return { passthrough: false, forward: false };
  }

  return {
    passthrough: true,
    forward: Boolean(input.allowForwardFallback),
  };
}

module.exports = {
  VK_LBUTTON,
  VK_CONTROL,
  CG_EVENT_SOURCE_COMBINED_SESSION,
  CG_EVENT_FLAG_MASK_CONTROL,
  CG_MOUSE_BUTTON_LEFT,
  X11_CONTROL_MASK,
  X11_BUTTON1_MASK,
  createPlatformInput,
  shouldForwardLockedMouseEvents,
  resolveLockedPassthroughState,
};
