'use strict';

const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, screen, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {
  getDefaultBounds,
  scaleBoundsFromBottomCenter,
  scaleBoundsFromTopLeft,
  validateBoundsOnDisplays,
} = require('./petBounds.cjs');
const {
  createPlatformInput,
  resolveLockedPassthroughState,
  shouldForwardLockedMouseEvents,
} = require('./petInput.cjs');

let platformInput = null;
let win32Api = null;
let lockedForwardFallback = false;

/**
 * Strip Windows 11 DWM non-client caption bar / border / rounded-corner artifacts
 * on transparent frameless Electron windows (forces WS_POPUP + DWMNCRP_DISABLED).
 */
function applyWin32FramelessFix(targetWin, forceDwm = false) {
  if (!win32Api || !targetWin || targetWin.isDestroyed()) return;
  try {
    const hwndBuf = targetWin.getNativeWindowHandle();
    const hwnd =
      hwndBuf.length === 8 ? hwndBuf.readBigUInt64LE(0) : BigInt(hwndBuf.readUInt32LE(0));

    const GWL_STYLE = -16;
    const GWL_EXSTYLE = -20;
    const WS_POPUP = 0x80000000;
    const REMOVE_STYLE = 0x00cf0000; // WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX
    const WS_EX_TOOLWINDOW = 0x00000080;
    const WS_EX_APPWINDOW = 0x00040000;
    const WS_EX_NOACTIVATE = 0x08000000;

    const curStyle = win32Api.GetWindowLongW(hwnd, GWL_STYLE) >>> 0;
    const desiredStyle = ((curStyle & ~REMOVE_STYLE) | WS_POPUP) >>> 0;
    let styleChanged = false;
    if (curStyle !== desiredStyle) {
      win32Api.SetWindowLongW(hwnd, GWL_STYLE, desiredStyle | 0);
      styleChanged = true;
    }

    const curEx = win32Api.GetWindowLongW(hwnd, GWL_EXSTYLE) >>> 0;
    const desiredEx = ((curEx & ~WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) >>> 0;
    if (curEx !== desiredEx) {
      win32Api.SetWindowLongW(hwnd, GWL_EXSTYLE, desiredEx | 0);
      styleChanged = true;
    }

    if (forceDwm || styleChanged) {
      win32Api.DwmSetWindowAttribute(hwnd, 2, [1], 4); // DWMWA_NCRENDERING_POLICY = DWMNCRP_DISABLED
      win32Api.DwmSetWindowAttribute(hwnd, 33, [1], 4); // DWMWA_WINDOW_CORNER_PREFERENCE = DWMWCP_DONOTROUND
      win32Api.DwmSetWindowAttribute(hwnd, 34, [0xfffffffe], 4); // DWMWA_BORDER_COLOR = DWMWA_COLOR_NONE
      win32Api.SetWindowPos(
        hwnd,
        0n,
        0,
        0,
        0,
        0,
        0x0020 | 0x0002 | 0x0001 | 0x0004 | 0x0010 // SWP_FRAMECHANGED | NOMOVE | NOSIZE | NOZORDER | NOACTIVATE
      );
    }
  } catch {
    // Ignore Win32 interop failures on unsupported platforms
  }
}

function getArgValue(prefix, fallback = '') {
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
}

const TARGET_URL = getArgValue('--url=', 'http://127.0.0.1:5173/?mode=pet');
const ALLOWED_ORIGIN = getArgValue('--origin=', 'http://127.0.0.1:5173');
const INITIAL_CHARACTER = getArgValue('--character=', 'langcore');
const CAPTURE_PROTECTION_SUPPORTED =
  process.platform === 'win32' || process.platform === 'darwin';

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

// Cross-platform optional FFI via koffi (Win32 user32/dwmapi, macOS CoreGraphics, Linux X11)
platformInput = createPlatformInput();
win32Api = platformInput.win32Api;
lockedForwardFallback = shouldForwardLockedMouseEvents({
  platform: process.platform,
  hasNativeControlPolling: platformInput.hasControlPolling,
});

let win = null;
let tray = null;
let cursorTimer = null;
let gestureTimer = null;
let saveBoundsTimer = null;
let isQuitting = false;
let currentPassthrough = true;
let currentForward = true;
let lastCtrlUnlockArmed = false;

let dragState = null;
let resizeState = null;

const trayState = {
  visible: true,
  clickThroughLocked: false,
  captureProtected: false,
  characterId: INITIAL_CHARACTER,
  characters: [],
  webcamActive: false,
  audioActive: false,
};

function getBoundsFilePath() {
  return path.join(app.getPath('userData'), 'pet-bounds.json');
}

function getAllWorkAreas() {
  return screen.getAllDisplays().map((d) => d.workArea);
}

function loadValidatedBounds() {
  const primaryArea = screen.getPrimaryDisplay().workArea;
  try {
    const raw = fs.readFileSync(getBoundsFilePath(), 'utf8');
    const parsed = JSON.parse(raw);
    return validateBoundsOnDisplays(parsed, getAllWorkAreas(), primaryArea);
  } catch {
    return getDefaultBounds(primaryArea);
  }
}

function flushSaveBoundsNow() {
  if (saveBoundsTimer) {
    clearTimeout(saveBoundsTimer);
    saveBoundsTimer = null;
  }
  if (!win || win.isDestroyed()) return;
  try {
    const bounds = win.getBounds();
    fs.writeFileSync(getBoundsFilePath(), JSON.stringify(bounds, null, 2), 'utf8');
  } catch {
    // Ignore disk write failures on restricted paths
  }
}

function scheduleSaveBounds() {
  if (!win || win.isDestroyed()) return;
  if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(() => {
    saveBoundsTimer = null;
    flushSaveBoundsNow();
  }, 300);
}

function applyWindowShape(targetWin, boundsOverride) {
  if (!targetWin || targetWin.isDestroyed()) return;
  try {
    const b = boundsOverride || targetWin.getBounds();
    // Setting an explicit rectangular SetWindowRgn disables Win11 DWM inactive caption bar artifacts
    targetWin.setShape([{ x: 0, y: 0, width: b.width, height: b.height }]);
  } catch {
    // Ignore on platforms where setShape is unavailable
  }
}

function sendMainAction(action) {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  win.webContents.send('pet:main-action', action);
}

function stopGestureLoop(shouldSave = false) {
  if (gestureTimer) {
    clearInterval(gestureTimer);
    gestureTimer = null;
  }
  const hadGesture = Boolean(dragState || resizeState);
  dragState = null;
  resizeState = null;
  if (shouldSave && hadGesture) {
    scheduleSaveBounds();
  }
}

function stepDragNow() {
  if (!win || win.isDestroyed() || !dragState) return;
  if (platformInput.hasLeftMousePolling && !platformInput.isLeftMousePressed()) {
    stopGestureLoop(true);
    return;
  }
  const cursor = screen.getCursorScreenPoint();
  if (cursor.x === dragState.lastCursorX && cursor.y === dragState.lastCursorY) return;
  dragState.lastCursorX = cursor.x;
  dragState.lastCursorY = cursor.y;
  const dx = cursor.x - dragState.startCursorX;
  const dy = cursor.y - dragState.startCursorY;
  win.setBounds(
    {
      x: Math.round(dragState.startWinX + dx),
      y: Math.round(dragState.startWinY + dy),
      width: dragState.startWidth,
      height: dragState.startHeight,
    },
    false
  );
}

function stepResizeNow() {
  if (!win || win.isDestroyed() || !resizeState) return;
  if (platformInput.hasLeftMousePolling && !platformInput.isLeftMousePressed()) {
    stopGestureLoop(true);
    return;
  }
  const cursor = screen.getCursorScreenPoint();
  if (cursor.x === resizeState.lastCursorX && cursor.y === resizeState.lastCursorY) return;
  resizeState.lastCursorX = cursor.x;
  resizeState.lastCursorY = cursor.y;
  const dx = cursor.x - resizeState.startCursorX;
  const dy = cursor.y - resizeState.startCursorY;
  const deltaWidth = Math.abs(dx) >= Math.abs(dy) ? dx : dy * (340 / 460);
  const next = scaleBoundsFromTopLeft(
    resizeState.startBounds,
    resizeState.startBounds.width + deltaWidth
  );
  win.setBounds(next, false);
  applyWindowShape(win, next);
}

function setWindowIgnoreMouseEvents(passthrough, forward) {
  if (!win || win.isDestroyed()) return;
  if (passthrough === currentPassthrough && forward === currentForward) return;
  currentPassthrough = passthrough;
  currentForward = forward;
  if (passthrough) {
    if (forward) {
      win.setIgnoreMouseEvents(true, { forward: true });
    } else {
      win.setIgnoreMouseEvents(true);
    }
  } else {
    win.setIgnoreMouseEvents(false);
  }
}

function applyPassthrough(passthrough, rendererCtrlArmed = false) {
  if (!win || win.isDestroyed()) return;
  const next = resolveLockedPassthroughState({
    clickThroughLocked: trayState.clickThroughLocked,
    hasNativeControlPolling: platformInput.hasControlPolling,
    nativeCtrlArmed: lastCtrlUnlockArmed,
    rendererCtrlArmed,
    allowForwardFallback: lockedForwardFallback,
    requestedPassthrough: passthrough,
  });
  setWindowIgnoreMouseEvents(next.passthrough, next.forward);
}

function setClickThroughLocked(locked) {
  const next = Boolean(locked);
  trayState.clickThroughLocked = next;
  if (next) {
    stopGestureLoop(false);
    lastCtrlUnlockArmed = false;
  }
  if (win && !win.isDestroyed()) {
    const forward = next ? lockedForwardFallback : true;
    currentPassthrough = true;
    currentForward = forward;
    if (forward) {
      win.setIgnoreMouseEvents(true, { forward: true });
    } else {
      win.setIgnoreMouseEvents(true);
    }
  }
  rebuildTrayMenu();
  sendMainAction({ type: 'lock-changed', locked: next });
}

function applyContentProtection(targetWin, enabled) {
  if (!CAPTURE_PROTECTION_SUPPORTED || !targetWin || targetWin.isDestroyed()) return;
  targetWin.setContentProtection(Boolean(enabled));
}

function setCaptureProtected(protectedState) {
  if (!CAPTURE_PROTECTION_SUPPORTED) {
    trayState.captureProtected = false;
    return;
  }
  const next = Boolean(protectedState);
  trayState.captureProtected = next;
  applyContentProtection(win, next);
  rebuildTrayMenu();
  sendMainAction({ type: 'capture-protection-changed', captureProtected: next });
}

function setWindowVisible(visible) {
  if (!win || win.isDestroyed()) return;
  const next = Boolean(visible);
  trayState.visible = next;
  if (next) {
    applyWin32FramelessFix(win, true);
    applyWindowShape(win);
    applyContentProtection(win, trayState.captureProtected);
    win.showInactive();
    win.setAlwaysOnTop(true, 'screen-saver');
    applyWin32FramelessFix(win, false);
    if (trayState.captureProtected) {
      applyContentProtection(win, true);
    }
    startCursorPolling();
  } else {
    stopGestureLoop(false);
    lastCtrlUnlockArmed = false;
    if (trayState.clickThroughLocked) {
      setWindowIgnoreMouseEvents(true, lockedForwardFallback);
    }
    win.hide();
    stopCursorPolling();
  }
  rebuildTrayMenu();
  sendMainAction({ type: 'visibility-changed', visible: next });
}

function resetWindowBounds() {
  if (!win || win.isDestroyed()) return;
  stopGestureLoop(false);
  const def = getDefaultBounds(screen.getPrimaryDisplay().workArea);
  win.setBounds(def, false);
  applyWindowShape(win, def);
  scheduleSaveBounds();
}

function startCursorPolling() {
  if (cursorTimer) return;
  cursorTimer = setInterval(() => {
    if (!win || win.isDestroyed() || !win.isVisible() || win.webContents.isDestroyed()) return;
    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    const display = screen.getDisplayNearestPoint(cursor);
    const radius = Math.max(display.bounds.width * 0.42, 480);

    const centerX = bounds.x + bounds.width * 0.5;
    const centerY = bounds.y + bounds.height * 0.42;
    const nx = Math.max(-1, Math.min(1, (cursor.x - centerX) / radius));
    const ny = Math.max(-1, Math.min(1, -(cursor.y - centerY) / (radius * 0.78)));

    const localX = cursor.x - bounds.x;
    const localY = cursor.y - bounds.y;
    const insideBounds =
      localX >= 0 && localY >= 0 && localX < bounds.width && localY < bounds.height;

    // Only poll Ctrl when cursor is inside the pet window bounds (zero interference elsewhere)
    let ctrlPressed = false;
    if (platformInput.hasControlPolling) {
      ctrlPressed = insideBounds && platformInput.isControlPressed();
      const ctrlUnlockArmed = trayState.clickThroughLocked && ctrlPressed;
      if (lastCtrlUnlockArmed && !ctrlUnlockArmed && trayState.clickThroughLocked) {
        // Ctrl released or cursor left while locked -> immediately restore pure click-through
        setWindowIgnoreMouseEvents(true, lockedForwardFallback);
      }
      lastCtrlUnlockArmed = ctrlUnlockArmed;
    } else if (!insideBounds && trayState.clickThroughLocked) {
      setWindowIgnoreMouseEvents(true, lockedForwardFallback);
    }

    win.webContents.send('pet:cursor-tick', {
      normalized: { x: nx, y: ny },
      local: { x: localX, y: localY, insideBounds },
      ctrlPressed,
      ctrlPollingAvailable: platformInput.hasControlPolling,
    });
  }, 33);
}

function stopCursorPolling() {
  if (!cursorTimer) return;
  clearInterval(cursorTimer);
  cursorTimer = null;
}

function gracefulQuit() {
  if (isQuitting) return;
  isQuitting = true;
  stopGestureLoop(false);
  stopCursorPolling();
  flushSaveBoundsNow();
  sendMainAction({ type: 'before-quit' });
  setTimeout(() => {
    if (tray) {
      tray.destroy();
      tray = null;
    }
    if (win && !win.isDestroyed()) {
      win.destroy();
    }
    app.quit();
  }, 80);
}

function buildPetContextMenu() {
  const hasMultipleCharacters =
    Array.isArray(trayState.characters) && trayState.characters.length > 1;
  const characterItems = hasMultipleCharacters
    ? trayState.characters.map((ch) => ({
        label: ch.name || ch.id,
        type: 'radio',
        checked: ch.id === trayState.characterId,
        click: () => {
          trayState.characterId = ch.id;
          rebuildTrayMenu();
          sendMainAction({ type: 'select-character', characterId: ch.id });
        },
      }))
    : [];

  return Menu.buildFromTemplate([
    {
      label: trayState.visible ? '隐藏桌宠' : '显示桌宠',
      click: () => setWindowVisible(!trayState.visible),
    },
    { type: 'separator' },
    {
      label: '摄像头面捕',
      type: 'checkbox',
      checked: Boolean(trayState.webcamActive),
      click: () => sendMainAction({ type: 'toggle-webcam' }),
    },
    {
      label: '校准面捕直视',
      enabled: Boolean(trayState.webcamActive),
      click: () => sendMainAction({ type: 'calibrate' }),
    },
    {
      label: '麦克风口型',
      type: 'checkbox',
      checked: Boolean(trayState.audioActive),
      click: () => sendMainAction({ type: 'toggle-audio' }),
    },
    { type: 'separator' },
    ...(hasMultipleCharacters
      ? [
          {
            label: '切换角色',
            submenu: characterItems,
          },
        ]
      : []),
    {
      label: '鼠标穿透 (Ctrl + 左键)',
      type: 'checkbox',
      checked: Boolean(trayState.clickThroughLocked),
      click: () => setClickThroughLocked(!trayState.clickThroughLocked),
    },
    ...(CAPTURE_PROTECTION_SUPPORTED
      ? [
          {
            label: '录屏/共享时隐藏桌宠',
            type: 'checkbox',
            checked: Boolean(trayState.captureProtected),
            click: () => setCaptureProtected(!trayState.captureProtected),
          },
        ]
      : []),
    {
      label: '重置位置与大小',
      click: () => resetWindowBounds(),
    },
    { type: 'separator' },
    {
      label: '召回并关闭桌宠',
      click: () => gracefulQuit(),
    },
  ]);
}

function rebuildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(buildPetContextMenu());
}

function setupTray() {
  const iconPath = path.join(__dirname, 'tray-icon.png');
  let icon = nativeImage.createFromPath(fs.existsSync(iconPath) ? iconPath : path.join(__dirname, '../public/model/avatar.png'));
  if (icon.isEmpty()) {
    icon = nativeImage.createEmpty();
  }
  tray = new Tray(icon);
  tray.setToolTip('Live2D Desktop Pet');
  tray.on('click', () => {
    setWindowVisible(!trayState.visible);
  });
  rebuildTrayMenu();
}

function isAllowedLocalOrigin(urlString) {
  if (!urlString) return false;
  try {
    const parsed = new URL(urlString);
    const allowed = new URL(ALLOWED_ORIGIN);
    if (parsed.origin === allowed.origin) return true;
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1'
    );
  } catch {
    return false;
  }
}

function setupMediaPermissions() {
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    if (
      (permission === 'media' || permission === 'mediaKeySystem') &&
      isAllowedLocalOrigin(requestingOrigin)
    ) {
      return true;
    }
    return false;
  });

  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    const url = wc ? wc.getURL() : '';
    if (
      (permission === 'media' || permission === 'audioCapture' || permission === 'videoCapture') &&
      isAllowedLocalOrigin(url)
    ) {
      callback(true);
      return;
    }
    callback(false);
  });
}

function setupIpc() {
  ipcMain.on('pet:set-passthrough', (_event, passthrough, ctrlUnlockArmed) => {
    applyPassthrough(passthrough, Boolean(ctrlUnlockArmed));
  });

  ipcMain.on('pet:drag-start', () => {
    if (!win || win.isDestroyed() || trayState.clickThroughLocked) return;
    stopGestureLoop(false);
    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    dragState = {
      startCursorX: cursor.x,
      startCursorY: cursor.y,
      lastCursorX: cursor.x,
      lastCursorY: cursor.y,
      startWinX: bounds.x,
      startWinY: bounds.y,
      startWidth: bounds.width,
      startHeight: bounds.height,
    };
    gestureTimer = setInterval(stepDragNow, 8);
  });

  ipcMain.on('pet:drag-move', () => {
    stepDragNow();
  });

  ipcMain.on('pet:drag-end', () => {
    stopGestureLoop(true);
  });

  ipcMain.on('pet:wheel-zoom', (_event, deltaY) => {
    if (!win || win.isDestroyed() || trayState.clickThroughLocked) return;
    const factor = deltaY < 0 ? 1.08 : 1 / 1.08;
    const next = scaleBoundsFromBottomCenter(win.getBounds(), factor);
    win.setBounds(next, false);
    applyWindowShape(win, next);
    scheduleSaveBounds();
  });

  ipcMain.on('pet:resize-start', () => {
    if (!win || win.isDestroyed() || trayState.clickThroughLocked) return;
    stopGestureLoop(false);
    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    resizeState = {
      startCursorX: cursor.x,
      startCursorY: cursor.y,
      lastCursorX: cursor.x,
      lastCursorY: cursor.y,
      startBounds: bounds,
    };
    gestureTimer = setInterval(stepResizeNow, 8);
  });

  ipcMain.on('pet:resize-move', () => {
    stepResizeNow();
  });

  ipcMain.on('pet:resize-end', () => {
    stopGestureLoop(true);
  });

  ipcMain.on('pet:reset-bounds', () => {
    resetWindowBounds();
  });

  ipcMain.on('pet:set-visible', (_event, visible) => {
    setWindowVisible(visible);
  });

  ipcMain.handle('pet:get-main-state', () => ({
    visible: trayState.visible,
    clickThroughLocked: trayState.clickThroughLocked,
    captureProtected: trayState.captureProtected,
    captureProtectionSupported: CAPTURE_PROTECTION_SUPPORTED,
  }));

  ipcMain.on('pet:set-locked', (_event, locked) => {
    setClickThroughLocked(locked);
  });

  ipcMain.on('pet:show-context-menu', () => {
    if (!win || win.isDestroyed()) return;
    stopGestureLoop(false);
    const menu = buildPetContextMenu();
    menu.popup({ window: win });
  });

  ipcMain.on('pet:close', () => {
    gracefulQuit();
  });

  ipcMain.on('pet:sync-tray', (_event, payload) => {
    if (!payload || typeof payload !== 'object') return;
    // visible, clickThroughLocked, and captureProtected are owned strictly by main process
    if (typeof payload.characterId === 'string') trayState.characterId = payload.characterId;
    if (Array.isArray(payload.characters)) trayState.characters = payload.characters;
    if (typeof payload.webcamActive === 'boolean') trayState.webcamActive = payload.webcamActive;
    if (typeof payload.audioActive === 'boolean') trayState.audioActive = payload.audioActive;
    rebuildTrayMenu();
  });
}

function setupParentIpcBridge() {
  process.on('message', (msg) => {
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'show') {
      setWindowVisible(true);
    } else if (msg.type === 'quit') {
      gracefulQuit();
    } else if (msg.type === 'command') {
      if (msg.action === 'toggle-visible') {
        setWindowVisible(!trayState.visible);
      } else if (msg.action === 'toggle-lock') {
        setClickThroughLocked(!trayState.clickThroughLocked);
      } else if (msg.action === 'toggle-capture-protection') {
        setCaptureProtected(!trayState.captureProtected);
      } else if (msg.action === 'reset-bounds') {
        resetWindowBounds();
      } else if (msg.action === 'show') {
        setWindowVisible(true);
      } else if (msg.action === 'quit') {
        gracefulQuit();
      }
    }
  });

  // Fires only when parent Vite dev server exits/disconnects (safe on Windows GUI Electron)
  process.on('disconnect', () => {
    gracefulQuit();
  });
}

function createPetWindow() {
  const initialBounds = loadValidatedBounds();
  Menu.setApplicationMenu(null);

  win = new BrowserWindow({
    show: false,
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    title: '',
    transparent: true,
    frame: false,
    thickFrame: false,
    roundedCorners: false,
    backgroundMaterial: 'none',
    autoHideMenuBar: true,
    focusable: false,
    alwaysOnTop: true,
    hasShadow: false,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'pet-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  applyWin32FramelessFix(win, true);
  applyWindowShape(win, initialBounds);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true, { forward: true });
  currentPassthrough = true;
  currentForward = true;

  win.once('ready-to-show', () => {
    if (!win || win.isDestroyed()) return;
    applyWin32FramelessFix(win, true);
    applyWindowShape(win);
    applyContentProtection(win, trayState.captureProtected);
    win.showInactive();
    win.setAlwaysOnTop(true, 'screen-saver');
    applyWin32FramelessFix(win, false);
    if (trayState.captureProtected) {
      applyContentProtection(win, true);
    }
    startCursorPolling();
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedLocalOrigin(url)) {
      event.preventDefault();
    }
  });
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    process.stderr.write(`[pet-main] did-fail-load ${errorCode} ${errorDescription} (${validatedURL})\n`);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    stopGestureLoop(false);
    process.stderr.write(`[pet-main] render-process-gone: ${details.reason}\n`);
  });

  win.on('moved', scheduleSaveBounds);
  win.on('resized', scheduleSaveBounds);
  win.on('closed', () => {
    stopGestureLoop(false);
    stopCursorPolling();
    win = null;
  });

  void win.loadURL(TARGET_URL);
}

app.on('second-instance', () => {
  if (win && !win.isDestroyed()) {
    setWindowVisible(true);
  }
});

app.whenReady().then(() => {
  setupMediaPermissions();
  setupIpc();
  setupTray();
  createPetWindow();
  setupParentIpcBridge();
});

app.on('before-quit', () => {
  stopGestureLoop(false);
  stopCursorPolling();
  flushSaveBoundsNow();
  platformInput?.dispose();
  if (tray) {
    tray.destroy();
    tray = null;
  }
});

app.on('window-all-closed', () => {
  if (tray) {
    tray.destroy();
    tray = null;
  }
  app.quit();
});
