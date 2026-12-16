import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STUDIO_TOOLTIP_ID,
  TOOLTIP_OPEN_DELAY_MS,
  TOOLTIP_SKIP_WINDOW_MS,
  computeTooltipPosition,
  createFastTooltipController,
  installFastTooltips,
  parseTooltipText,
} from '../src/utils/fastTooltip.ts';

test('parseTooltipText extracts genuine trailing keyboard shortcuts without misclassifying prose', () => {
  assert.deepEqual(parseTooltipText('线框模式 (W)'), { label: '线框模式', shortcut: 'W' });
  assert.deepEqual(parseTooltipText('Undo (⌘Z)'), { label: 'Undo', shortcut: '⌘Z' });
  assert.deepEqual(parseTooltipText('Redo (⌘⇧Z)'), { label: 'Redo', shortcut: '⌘⇧Z' });
  assert.deepEqual(parseTooltipText('Recenter (0)'), { label: 'Recenter', shortcut: '0' });
  assert.deepEqual(parseTooltipText('Command Palette (Ctrl+K)'), {
    label: 'Command Palette',
    shortcut: 'Ctrl+K',
  });
  assert.deepEqual(parseTooltipText('Help (F1)'), { label: 'Help', shortcut: 'F1' });
  assert.deepEqual(parseTooltipText('Custom Label', 'Shift+D'), {
    label: 'Custom Label',
    shortcut: 'Shift+D',
  });

  // Prose parentheticals must remain untouched.
  assert.deepEqual(parseTooltipText('View post on X (Twitter)'), {
    label: 'View post on X (Twitter)',
    shortcut: null,
  });
  assert.deepEqual(parseTooltipText('Recenter view (double-click)'), {
    label: 'Recenter view (double-click)',
    shortcut: null,
  });
  assert.deepEqual(parseTooltipText('Drag to resize proportionally (or scroll wheel)'), {
    label: 'Drag to resize proportionally (or scroll wheel)',
    shortcut: null,
  });
  assert.deepEqual(
    parseTooltipText(
      'Pop out an always-on-top Mini Stage (Chrome/Edge Document PiP with standard opaque window frame)'
    ),
    {
      label:
        'Pop out an always-on-top Mini Stage (Chrome/Edge Document PiP with standard opaque window frame)',
      shortcut: null,
    }
  );
});

test('computeTooltipPosition flips near viewport edges and clamps horizontally', () => {
  // Top toolbar button -> flips below anchor
  const topBarPos = computeTooltipPosition({
    anchor: { left: 1200, top: 18, right: 1234, bottom: 52, width: 34, height: 34 },
    tooltipWidth: 140,
    tooltipHeight: 28,
    viewportWidth: 1280,
    viewportHeight: 800,
  });
  assert.equal(topBarPos.side, 'bottom');
  assert.equal(topBarPos.y, 60); // 52 + 8 offset
  assert.equal(topBarPos.x, 1132); // clamped to 1280 - 140 - 8

  // Bottom HUD button -> stays above anchor
  const bottomHudPos = computeTooltipPosition({
    anchor: { left: 600, top: 744, right: 628, bottom: 772, width: 28, height: 28 },
    tooltipWidth: 100,
    tooltipHeight: 28,
    viewportWidth: 1280,
    viewportHeight: 800,
  });
  assert.equal(bottomHudPos.side, 'top');
  assert.equal(bottomHudPos.y, 708); // 744 - 28 - 8
  assert.equal(bottomHudPos.x, 564);

  // Far left button -> clamps to viewport padding
  const leftEdgePos = computeTooltipPosition({
    anchor: { left: 4, top: 20, right: 32, bottom: 48, width: 28, height: 28 },
    tooltipWidth: 120,
    tooltipHeight: 28,
    viewportWidth: 1280,
    viewportHeight: 800,
  });
  assert.equal(leftEdgePos.side, 'bottom');
  assert.equal(leftEdgePos.x, 8);
});

/** Minimal mock DOM harness to test delegated controller behavior with zero external libs */
function createMockEnv() {
  const docListeners = new Map();
  const winListeners = new Map();

  class FakeElement {
    constructor(tagName, rect = { left: 200, top: 200, right: 232, bottom: 232, width: 32, height: 32 }) {
      this.tagName = tagName.toUpperCase();
      this.id = '';
      this.className = '';
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.hidden = false;
      this.textContent = '';
      this.children = [];
      this.parentNode = null;
      this.parentElement = null;
      this.isConnected = true;
      this.offsetWidth = 96;
      this.offsetHeight = 28;
      this._rect = rect;
      this._focusVisible = false;
    }

    setAttribute(name, value) {
      this.attrs.set(name, String(value));
    }

    getAttribute(name) {
      return this.attrs.has(name) ? this.attrs.get(name) : null;
    }

    hasAttribute(name) {
      return this.attrs.has(name);
    }

    removeAttribute(name) {
      this.attrs.delete(name);
    }

    appendChild(child) {
      child.parentNode = this;
      child.parentElement = this;
      child.isConnected = this.isConnected;
      this.children.push(child);
      return child;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      child.isConnected = false;
      return child;
    }

    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    closest(selector) {
      if (selector !== '[data-tooltip]') return null;
      let cur = this;
      while (cur) {
        if (cur.attrs && cur.attrs.has('data-tooltip')) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    matches(selector) {
      if (selector === ':focus-visible') return this._focusVisible;
      return false;
    }

    getBoundingClientRect() {
      return this._rect;
    }
  }

  const body = new FakeElement('body', { left: 0, top: 0, right: 1280, bottom: 800, width: 1280, height: 800 });

  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of winListeners.get(type) ?? []) fn(event);
    },
  };

  const doc = {
    body,
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    defaultView: win,
    createElement(tag) {
      return new FakeElement(tag);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of docListeners.get(type) ?? []) fn(event);
    },
  };

  const makeButton = (tooltip, rect) => {
    const btn = new FakeElement('button', rect);
    if (tooltip !== undefined) btn.setAttribute('data-tooltip', tooltip);
    body.appendChild(btn);
    return btn;
  };

  return { doc, win, body, docListeners, winListeners, makeButton };
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('controller opens after delay, skips delay on adjacent hover, and stays silent on touch/drag', async () => {
  const { doc, body, makeButton } = createMockEnv();
  let clock = 1000;

  const btnA = makeButton('Wireframe (W)', { left: 500, top: 20, right: 534, bottom: 54, width: 34, height: 34 });
  const btnB = makeButton('Snapshot', { left: 542, top: 20, right: 576, bottom: 54, width: 34, height: 34 });

  const dispose = createFastTooltipController(/** @type {any} */ (doc), {
    openDelayMs: 35,
    skipWindowMs: 250,
    hideCleanupMs: 20,
    now: () => clock,
  });

  try {
    // 1. Touch pointer and active drag (buttons !== 0) never create or open tooltip
    doc.dispatch('pointerover', { target: btnA, pointerType: 'touch', buttons: 0 });
    doc.dispatch('pointerover', { target: btnA, pointerType: 'mouse', buttons: 1 });
    await wait(50);
    assert.equal(body.children.find((c) => c.id === STUDIO_TOOLTIP_ID), undefined);

    // 2. Brief brush across btnA cancels before delay and does NOT arm skip window
    doc.dispatch('pointerover', { target: btnA, pointerType: 'mouse', buttons: 0 });
    await wait(10);
    doc.dispatch('pointerout', { target: btnA, relatedTarget: body, pointerType: 'mouse' });
    await wait(40);
    assert.equal(body.children.find((c) => c.id === STUDIO_TOOLTIP_ID), undefined);

    // Moving to btnB immediately after a cancelled brush still waits full openDelayMs
    doc.dispatch('pointerover', { target: btnB, pointerType: 'mouse', buttons: 0 });
    assert.equal(body.children.find((c) => c.id === STUDIO_TOOLTIP_ID), undefined);
    await wait(50);

    const tooltip = body.children.find((c) => c.id === STUDIO_TOOLTIP_ID);
    assert.ok(tooltip, 'tooltip element lazily created on first open');
    assert.equal(tooltip.dataset.state, 'open');
    assert.equal(tooltip.dataset.side, 'bottom'); // top bar flipped below
    assert.equal(tooltip.children[0].children[0].textContent, 'Snapshot');
    assert.equal(tooltip.children[0].children[1].hidden, true);
    assert.equal(btnB.getAttribute('aria-describedby'), STUDIO_TOOLTIP_ID);

    // 3. Move off btnB and onto btnA within skip window -> opens in 0ms with shortcut kbd
    clock += 100;
    doc.dispatch('pointerout', { target: btnB, relatedTarget: body, pointerType: 'mouse' });
    assert.equal(tooltip.dataset.state, 'closed');
    assert.equal(btnB.getAttribute('aria-describedby'), null);

    clock += 120; // <= 250ms skipWindowMs
    doc.dispatch('pointerover', { target: btnA, pointerType: 'mouse', buttons: 0 });
    assert.equal(tooltip.dataset.state, 'open');
    assert.equal(tooltip.dataset.instant, 'true');
    assert.equal(tooltip.children[0].children[0].textContent, 'Wireframe');
    assert.equal(tooltip.children[0].children[1].textContent, 'W');
    assert.equal(tooltip.children[0].children[1].hidden, false);

    // 4. Clicking hides immediately and resets skip window
    doc.dispatch('pointerdown', { target: btnA });
    assert.equal(tooltip.dataset.state, 'closed');

    // Moving to btnB after a click must NOT instant-open
    doc.dispatch('pointerout', { target: btnA, relatedTarget: body, pointerType: 'mouse' });
    doc.dispatch('pointerover', { target: btnB, pointerType: 'mouse', buttons: 0 });
    assert.equal(tooltip.dataset.state, 'closed');
  } finally {
    dispose();
  }

  assert.equal(body.children.find((c) => c.id === STUDIO_TOOLTIP_ID), undefined);
});

test('controller handles focus-visible, Escape dismiss, aria-haspopup suppression, and idempotent install', () => {
  const { doc, body, docListeners, winListeners, makeButton } = createMockEnv();
  const btn = makeButton('Toggle theme (D)', { left: 400, top: 400, right: 434, bottom: 434, width: 34, height: 34 });
  btn.setAttribute('aria-describedby', 'existing-desc');

  const cleanup1 = installFastTooltips(/** @type {any} */ (doc));
  const cleanup2 = installFastTooltips(/** @type {any} */ (doc));
  assert.equal(cleanup1, cleanup2);

  try {
    // Keyboard focus-visible opens immediately and preserves existing aria-describedby
    btn._focusVisible = true;
    doc.dispatch('focusin', { target: btn });
    const tooltip = body.children.find((c) => c.id === STUDIO_TOOLTIP_ID);
    assert.ok(tooltip);
    assert.equal(tooltip.dataset.state, 'open');
    assert.equal(btn.getAttribute('aria-describedby'), `existing-desc ${STUDIO_TOOLTIP_ID}`);

    // Stray pointerout on an unrelated element must NOT dismiss a keyboard-focused tooltip
    const unrelated = makeButton(undefined);
    doc.dispatch('pointerout', { target: unrelated, relatedTarget: body, pointerType: 'mouse' });
    assert.equal(tooltip.dataset.state, 'open');

    // Leaving a previously clicked pointer target must NOT dismiss a newly Tab-focused tooltip
    const clickedBtn = makeButton('Wireframe (W)', { left: 100, top: 100, right: 134, bottom: 134, width: 34, height: 34 });
    doc.dispatch('pointerover', { target: clickedBtn, pointerType: 'mouse', buttons: 0 });
    doc.dispatch('pointerdown', { target: clickedBtn });
    doc.dispatch('focusin', { target: btn });
    assert.equal(tooltip.dataset.state, 'open');
    doc.dispatch('pointerout', { target: clickedBtn, relatedTarget: body, pointerType: 'mouse' });
    assert.equal(tooltip.dataset.state, 'open');

    // Escape dismisses tooltip and restores aria-describedby cleanly
    doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(tooltip.dataset.state, 'closed');
    assert.equal(btn.getAttribute('aria-describedby'), 'existing-desc');

    // Dismissing a keyboard-focused tooltip via Escape or clicking empty canvas must NOT suppress future mouse hover
    doc.dispatch('focusin', { target: btn });
    assert.equal(tooltip.dataset.state, 'open');
    doc.dispatch('pointerdown', { target: body });
    assert.equal(tooltip.dataset.state, 'closed');
    // Subsequent pointerover on btn should schedule/open normally (not stuck in suppressedTarget)
    const zeroDelayEnv = createMockEnv();
    const zBtn = zeroDelayEnv.makeButton('Recenter (0)', { left: 200, top: 200, right: 234, bottom: 234, width: 34, height: 34 });
    zBtn._focusVisible = true;
    const zDispose = createFastTooltipController(/** @type {any} */ (zeroDelayEnv.doc), { openDelayMs: 0 });
    try {
      zeroDelayEnv.doc.dispatch('focusin', { target: zBtn });
      const zTip = zeroDelayEnv.body.children.find((c) => c.id === STUDIO_TOOLTIP_ID);
      assert.equal(zTip?.dataset.state, 'open');
      zeroDelayEnv.doc.dispatch('keydown', { key: 'Escape' });
      assert.equal(zTip?.dataset.state, 'closed');
      zeroDelayEnv.doc.dispatch('pointerover', { target: zBtn, pointerType: 'mouse', buttons: 0 });
      assert.equal(zTip?.dataset.state, 'open');

      // Clicking empty canvas while keyboard-focused also must not suppress next hover
      zeroDelayEnv.doc.dispatch('pointerout', { target: zBtn, relatedTarget: zeroDelayEnv.body, pointerType: 'mouse' });
      zeroDelayEnv.doc.dispatch('focusin', { target: zBtn });
      assert.equal(zTip?.dataset.state, 'open');
      zeroDelayEnv.doc.dispatch('pointerdown', { target: zeroDelayEnv.body });
      assert.equal(zTip?.dataset.state, 'closed');
      zeroDelayEnv.doc.dispatch('pointerover', { target: zBtn, pointerType: 'mouse', buttons: 0 });
      assert.equal(zTip?.dataset.state, 'open');
    } finally {
      zDispose();
    }

    // Duplicate aria-label without shortcut must NOT link aria-describedby (prevents double speech)
    const dupBtn = makeButton('Share link', { left: 300, top: 300, right: 334, bottom: 334, width: 34, height: 34 });
    dupBtn.setAttribute('aria-label', 'Share link');
    dupBtn._focusVisible = true;
    doc.dispatch('focusin', { target: dupBtn });
    assert.equal(tooltip.dataset.state, 'open');
    assert.equal(dupBtn.getAttribute('aria-describedby'), null);
    doc.dispatch('focusout', { target: dupBtn, relatedTarget: body });
    assert.equal(tooltip.dataset.state, 'closed');

    // Dropdown trigger with aria-expanded="true" + aria-haspopup suppresses tooltip
    const menuBtn = makeButton('Language');
    menuBtn.setAttribute('aria-haspopup', 'listbox');
    menuBtn.setAttribute('aria-expanded', 'true');
    menuBtn._focusVisible = true;
    doc.dispatch('focusin', { target: menuBtn });
    assert.equal(tooltip.dataset.state, 'closed');
  } finally {
    cleanup1();
  }

  // Verify zero dangling listeners after cleanup
  for (const set of docListeners.values()) assert.equal(set.size, 0);
  for (const set of winListeners.values()) assert.equal(set.size, 0);
  assert.ok(TOOLTIP_OPEN_DELAY_MS >= 250 && TOOLTIP_OPEN_DELAY_MS <= 300);
  assert.ok(TOOLTIP_SKIP_WINDOW_MS >= 350 && TOOLTIP_SKIP_WINDOW_MS <= 400);
});
