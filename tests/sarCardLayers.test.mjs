import test from 'node:test';
import assert from 'node:assert/strict';
import { createSarLayers, renderPlateMask } from '../src/sarCard/sarLayers.ts';

const MW = 600;
const MH = 750;
const X0 = 88;
const Y0 = 110;
const CW = 824;
const CH = 1174;
const PX = 100;
const PY = 50;

class MockPath2D {
  constructor(d) {
    this.d = String(d);
  }
}

function intersectRect(a, b) {
  if (!a) return { ...b };
  const x0 = Math.max(a.x0, b.x0);
  const y0 = Math.max(a.y0, b.y0);
  const x1 = Math.min(a.x1, b.x1);
  const y1 = Math.min(a.y1, b.y1);
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : { x0: 0, y0: 0, x1: 0, y1: 0 };
}

/**
 * Minimal Canvas 2D mock honoring the HTML Canvas 2D spec rule that `setTransform`
 * does NOT reset the clipping region while `save()` / `restore()` does.
 */
function createMockCanvas(width = MW, height = MH, { throwOnDrawImage = false } = {}) {
  let w = width;
  let h = height;
  let data = new Uint8ClampedArray(w * h * 4);
  const stack = [];
  let state = { sx: 1, sy: 1, tx: 0, ty: 0, clip: null };
  let pendingRect = null;
  const drawEvents = [];

  const toCanvas = (x, y) => [x * state.sx + state.tx, y * state.sy + state.ty];

  const writePixel = (cx, cy, alpha = 255) => {
    const px = Math.round(cx);
    const py = Math.round(cy);
    if (px < 0 || px >= w || py < 0 || py >= h) return;
    if (state.clip) {
      if (px < state.clip.x0 || px >= state.clip.x1 || py < state.clip.y0 || py >= state.clip.y1) {
        return;
      }
    }
    data[(py * w + px) * 4 + 3] = alpha;
  };

  const paintRect = (x, y, rw, rh, alpha = 255) => {
    const [x0, y0] = toCanvas(x, y);
    const [x1, y1] = toCanvas(x + rw, y + rh);
    const minX = Math.max(0, Math.floor(Math.min(x0, x1)));
    const maxX = Math.min(w, Math.ceil(Math.max(x0, x1)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1)));
    const maxY = Math.min(h, Math.ceil(Math.max(y0, y1)));
    const cMinX = state.clip ? Math.max(minX, Math.ceil(state.clip.x0)) : minX;
    const cMaxX = state.clip ? Math.min(maxX, Math.floor(state.clip.x1)) : maxX;
    const cMinY = state.clip ? Math.max(minY, Math.ceil(state.clip.y0)) : minY;
    const cMaxY = state.clip ? Math.min(maxY, Math.floor(state.clip.y1)) : maxY;
    for (let py = cMinY; py < cMaxY; py++) {
      for (let px = cMinX; px < cMaxX; px++) {
        data[(py * w + px) * 4 + 3] = alpha;
      }
    }
  };

  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    filter: 'none',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingQuality: 'high',
    setTransform(a, _b, _c, d, e, f) {
      state.sx = a;
      state.sy = d;
      state.tx = e;
      state.ty = f;
    },
    scale(x, y) {
      state.sx *= x;
      state.sy *= y;
    },
    translate(x, y) {
      state.tx += x * state.sx;
      state.ty += y * state.sy;
    },
    rotate() {},
    transform() {},
    save() {
      stack.push({
        sx: state.sx,
        sy: state.sy,
        tx: state.tx,
        ty: state.ty,
        clip: state.clip ? { ...state.clip } : null,
      });
    },
    restore() {
      const prev = stack.pop();
      assert.ok(prev, 'restore() called with empty state stack');
      state = prev;
    },
    clearRect(x, y, rw, rh) {
      drawEvents.push({ op: 'clearRect', clip: state.clip ? { ...state.clip } : null });
      paintRect(x, y, rw, rh, 0);
    },
    fillRect(x, y, rw, rh) {
      paintRect(x, y, rw, rh, 255);
    },
    beginPath() {
      pendingRect = null;
    },
    rect(x, y, rw, rh) {
      const [x0, y0] = toCanvas(x, y);
      const [x1, y1] = toCanvas(x + rw, y + rh);
      pendingRect = {
        x0: Math.min(x0, x1),
        y0: Math.min(y0, y1),
        x1: Math.max(x0, x1),
        y1: Math.max(y0, y1),
      };
    },
    clip(path) {
      if (path) return;
      assert.ok(pendingRect, 'clip() called without a pending rect path');
      state.clip = intersectRect(state.clip, pendingRect);
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    measureText(s) {
      return { width: String(s).length * 10 };
    },
    fill(path) {
      drawEvents.push({
        op: 'fill',
        clip: state.clip ? { ...state.clip } : null,
      });
      if (!path?.d) return;
      // Paint every explicit M/L vertex of the SVG path into alpha respecting active clip/transform.
      for (const m of path.d.matchAll(/[ML]\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g)) {
        writePixel(...toCanvas(Number(m[1]), Number(m[2])), 255);
      }
    },
    stroke() {},
    fillText() {},
    drawImage(img, x, y, rw = w, rh = h) {
      drawEvents.push({ op: 'drawImage', clip: state.clip ? { ...state.clip } : null });
      if (throwOnDrawImage) throw new Error('broken frame image');
      if (typeof img?.__getData === 'function') {
        const srcData = img.__getData();
        const sw = img.width;
        const sh = img.height;
        const [x0, y0] = toCanvas(x, y);
        const [x1, y1] = toCanvas(x + rw, y + rh);
        const minX = Math.max(0, Math.floor(Math.min(x0, x1)));
        const maxX = Math.min(w, Math.ceil(Math.max(x0, x1)));
        const minY = Math.max(0, Math.floor(Math.min(y0, y1)));
        const maxY = Math.min(h, Math.ceil(Math.max(y0, y1)));
        const cMinX = state.clip ? Math.max(minX, Math.ceil(state.clip.x0)) : minX;
        const cMaxX = state.clip ? Math.min(maxX, Math.floor(state.clip.x1)) : maxX;
        const cMinY = state.clip ? Math.max(minY, Math.ceil(state.clip.y0)) : minY;
        const cMaxY = state.clip ? Math.min(maxY, Math.floor(state.clip.y1)) : maxY;
        const spanX = Math.max(1, maxX - minX);
        const spanY = Math.max(1, maxY - minY);
        for (let py = cMinY; py < cMaxY; py++) {
          const sy = Math.min(sh - 1, Math.floor(((py - minY) / spanY) * sh));
          for (let px = cMinX; px < cMaxX; px++) {
            const sx = Math.min(sw - 1, Math.floor(((px - minX) / spanX) * sw));
            data[(py * w + px) * 4 + 3] = srcData[(sy * sw + sx) * 4 + 3];
          }
        }
        return;
      }
      paintRect(x, y, rw, rh, 255);
    },
    createImageData(iw, ih) {
      return { width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) };
    },
    getImageData() {
      return { width: w, height: h, data: new Uint8ClampedArray(data) };
    },
    putImageData(imgData) {
      data = new Uint8ClampedArray(imgData.data);
    },
  };

  const canvas = {
    get width() {
      return w;
    },
    set width(next) {
      w = next;
      data = new Uint8ClampedArray(w * h * 4);
    },
    get height() {
      return h;
    },
    set height(next) {
      h = next;
      data = new Uint8ClampedArray(w * h * 4);
    },
    getContext(kind) {
      assert.equal(kind, '2d');
      return ctx;
    },
    __getData: () => data,
  };

  return {
    canvas,
    ctx,
    drawEvents,
    getState: () => ({ ...state, stackDepth: stack.length }),
  };
}

const channelAtDesign = (rgba, designX, designY, channel) => {
  const px = Math.round((designX + PX) * 0.5);
  const py = Math.round((designY + PY) * 0.5);
  return rgba[(py * MW + px) * 4 + channel];
};

// Concrete vertices from painter().plate() in design space:
// - Top-left LC emblem vertex L46 0 transformed by translate(155, 211) + scale(0.66, 0.66) -> (185.36, 211)
// - Upper nameplate chevron tip L910 1011 -> (910, 1011), strictly above the 79% strip (y = 1037.46)
// - Lower nameplate vertex M89 1082 -> (89, 1082), inside the lower 21% strip
const EMBLEM_PT = [155 + 46 * 0.66, 211];
const UPPER_PLATE_PT = [910, 1011];
const LOWER_PLATE_PT = [89, 1082];
const OPEN_WINDOW_PT = [500, 500];

test('renderPlateMask restores clipping state after custom frames so default nameplate and emblem stay unclipped', (t) => {
  const prevPath2D = globalThis.Path2D;
  globalThis.Path2D = MockPath2D;
  t.after(() => {
    globalThis.Path2D = prevPath2D;
  });

  const mock = createMockCanvas();
  const fakeFrame1 = {};
  const fakeFrame2 = {};

  // 1. Initial default face: emblem, upper nameplate chevron, and lower plate are masked; window stays open.
  const initialMask = renderPlateMask(mock.ctx, null, '语核酱', 'SSR');
  assert.equal(mock.getState().clip, null);
  assert.equal(mock.getState().stackDepth, 0);
  assert.equal(channelAtDesign(initialMask, ...EMBLEM_PT, 3), 255);
  assert.equal(channelAtDesign(initialMask, ...UPPER_PLATE_PT, 3), 255);
  assert.equal(channelAtDesign(initialMask, ...LOWER_PLATE_PT, 3), 255);
  assert.equal(channelAtDesign(initialMask, ...OPEN_WINDOW_PT, 3), 0);

  // 2. Consecutive custom frames: clip drawImage to the lower 21% strip, then restore pc to unclipped state.
  for (const frame of [fakeFrame1, fakeFrame2]) {
    mock.drawEvents.length = 0;
    const customMask = renderPlateMask(mock.ctx, frame, 'Custom', 'SR');
    const clearEv = mock.drawEvents.find((ev) => ev.op === 'clearRect');
    const drawEv = mock.drawEvents.find((ev) => ev.op === 'drawImage');
    assert.equal(clearEv?.clip, null, 'clearRect must always run unclipped');
    assert.ok(drawEv?.clip, 'custom frame drawImage must be clipped to the lower 21% strip');
    assert.equal(drawEv.clip.x0, (X0 + PX) * 0.5);
    assert.equal(drawEv.clip.x1, (X0 + CW + PX) * 0.5);
    assert.ok(Math.abs(drawEv.clip.y0 - (Y0 + CH * 0.79 + PY) * 0.5) < 1e-6);
    assert.ok(Math.abs(drawEv.clip.y1 - (Y0 + CH + PY) * 0.5) < 1e-6);
    assert.equal(mock.getState().clip, null, 'pc clip must be restored after custom frame');
    assert.equal(mock.getState().stackDepth, 0);
    assert.equal(channelAtDesign(customMask, ...EMBLEM_PT, 3), 0);
    assert.equal(channelAtDesign(customMask, ...UPPER_PLATE_PT, 3), 0);
    assert.equal(channelAtDesign(customMask, ...OPEN_WINDOW_PT, 3), 0);
    assert.equal(channelAtDesign(customMask, ...LOWER_PLATE_PT, 3), 255);
  }

  // 3. Switching back to default face: full nameplate and top-left LC emblem render unclipped.
  mock.drawEvents.length = 0;
  const restoredMask = renderPlateMask(mock.ctx, null, '语核酱', 'SSR');
  assert.equal(mock.getState().clip, null);
  assert.equal(mock.getState().stackDepth, 0);
  assert.ok(
    mock.drawEvents.every((ev) => ev.clip === null),
    'default plate render after custom frame must not inherit any clip rect'
  );
  assert.equal(channelAtDesign(restoredMask, ...EMBLEM_PT, 3), 255);
  assert.equal(channelAtDesign(restoredMask, ...UPPER_PLATE_PT, 3), 255);
  assert.equal(channelAtDesign(restoredMask, ...LOWER_PLATE_PT, 3), 255);
  assert.equal(channelAtDesign(restoredMask, ...OPEN_WINDOW_PT, 3), 0);
  assert.deepEqual(restoredMask, initialMask);
});

test('renderPlateMask restores pc clipping state even if custom frame drawImage throws', (t) => {
  const prevPath2D = globalThis.Path2D;
  globalThis.Path2D = MockPath2D;
  t.after(() => {
    globalThis.Path2D = prevPath2D;
  });

  const mock = createMockCanvas(MW, MH, { throwOnDrawImage: true });
  assert.throws(() => renderPlateMask(mock.ctx, {}, 'Broken', 'SSR'), /broken frame image/);
  assert.equal(mock.getState().clip, null, 'clip must be restored in finally on drawImage error');
  assert.equal(mock.getState().stackDepth, 0);

  const fallbackMask = renderPlateMask(mock.ctx, null, '语核酱', 'SSR');
  assert.equal(channelAtDesign(fallbackMask, ...EMBLEM_PT, 3), 255);
  assert.equal(channelAtDesign(fallbackMask, ...UPPER_PLATE_PT, 3), 255);
});

test('createSarLayers.setFace preserves default emblem and upper-nameplate breakout occlusion after a custom frame', (t) => {
  const prevPath2D = globalThis.Path2D;
  const prevDocument = globalThis.document;
  globalThis.Path2D = MockPath2D;
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return createMockCanvas(1, 1).canvas;
    },
  };
  t.after(() => {
    globalThis.Path2D = prevPath2D;
    globalThis.document = prevDocument;
  });

  const fakeImg = { width: 1000, height: 1400, naturalWidth: 1000, naturalHeight: 1400 };
  const fakeFit = { scale: 1.2, x: 0, y: 0 };
  const layers = createSarLayers({
    renderer: { updatePartState() {}, render() {}, getPartPositions: () => null },
    actor: createMockCanvas(800, 800).canvas,
    manifest: { parts: [], canvasHeight: 1024 },
    city: fakeImg,
    body: fakeImg,
  });

  // 1. Default frame + full-card static character: map.g (breakout) is 0 behind emblem/plate and 255 in open window.
  layers.setFace({ title: '语核酱', rarity: 'SSR', background: null, frame: null, character: fakeImg, fit: fakeFit });
  const initialMap = layers.paintChar(0, 0, 0, 0, 80).map.__getData();
  assert.equal(channelAtDesign(initialMap, ...OPEN_WINDOW_PT, 1), 255);
  assert.equal(channelAtDesign(initialMap, ...EMBLEM_PT, 1), 0);
  assert.equal(channelAtDesign(initialMap, ...UPPER_PLATE_PT, 1), 0);
  assert.equal(channelAtDesign(initialMap, ...LOWER_PLATE_PT, 1), 0);

  // 2. Apply custom frame: emblem & upper plate areas are no longer occluded (map.g === 255), lower 21% still is.
  layers.setFace({ title: 'Custom', rarity: 'SR', background: null, frame: fakeImg, character: fakeImg, fit: fakeFit });
  const customMap = layers.paintChar(0, 0, 0, 0, 80).map.__getData();
  assert.equal(channelAtDesign(customMap, ...OPEN_WINDOW_PT, 1), 255);
  assert.equal(channelAtDesign(customMap, ...EMBLEM_PT, 1), 255);
  assert.equal(channelAtDesign(customMap, ...UPPER_PLATE_PT, 1), 255);
  assert.equal(channelAtDesign(customMap, ...LOWER_PLATE_PT, 1), 0);

  // 3. Switch back to default frame: emblem & upper nameplate occlusion (map.g === 0) must be fully restored.
  layers.setFace({ title: '语核酱', rarity: 'SSR', background: null, frame: null, character: fakeImg, fit: fakeFit });
  const restoredMap = layers.paintChar(0, 0, 0, 0, 80).map.__getData();
  assert.equal(channelAtDesign(restoredMap, ...OPEN_WINDOW_PT, 1), 255);
  assert.equal(channelAtDesign(restoredMap, ...EMBLEM_PT, 1), 0, 'LC emblem must occlude breakout after custom frame');
  assert.equal(
    channelAtDesign(restoredMap, ...UPPER_PLATE_PT, 1),
    0,
    'upper nameplate chevron must occlude breakout after custom frame'
  );
  assert.equal(channelAtDesign(restoredMap, ...LOWER_PLATE_PT, 1), 0);
});
