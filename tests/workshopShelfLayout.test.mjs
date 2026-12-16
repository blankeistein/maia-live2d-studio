import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORKSHOP_LAYOUT,
  buildWorkshopPanelStyle,
  computeWorkshopNumericLayout,
  isCompactMobileViewportHeight,
  resolveWorkshopEscapeAction,
  shouldDismissWorkshopOnOutsidePointerDown,
} from '../src/workshop/workshopShelfLayout.ts';

test('mobile portrait viewports preserve docked clearance above the bottom chrome without overflowing top', () => {
  const portrait = computeWorkshopNumericLayout({
    placement: 'mobile',
    viewportHeight: 844,
    safeAreaTop: 47,
    safeAreaBottom: 34,
  });

  assert.equal(portrait.compactMobile, false);
  assert.equal(portrait.bottomPx, 34 + WORKSHOP_LAYOUT.mobileDockedBottomOffsetPx);
  assert.equal(portrait.maxHeightPx, WORKSHOP_LAYOUT.mobileMaxHeightPx);
  assert.ok(portrait.minTopPx >= 47, `expected top >= 47, got ${portrait.minTopPx}`);

  const compactPortrait = computeWorkshopNumericLayout({
    placement: 'mobile',
    viewportHeight: 667,
    safeAreaTop: 0,
    safeAreaBottom: 0,
  });
  assert.equal(compactPortrait.compactMobile, false);
  assert.equal(compactPortrait.bottomPx, 134);
  assert.ok(compactPortrait.minTopPx >= WORKSHOP_LAYOUT.mobileMinTopMarginPx);
});

test('mobile landscape viewports switch to compact bottom offset and never overflow above y = 0', () => {
  const viewports = [
    { height: 430, safeTop: 0, safeBottom: 21 },
    { height: 390, safeTop: 0, safeBottom: 21 }, // iPhone 14/15 landscape
    { height: 375, safeTop: 0, safeBottom: 0 },  // iPhone SE landscape
    { height: 320, safeTop: 0, safeBottom: 21 }, // landscape with browser address bar
    { height: 240, safeTop: 12, safeBottom: 16 }, // extreme short split-screen
  ];

  for (const vp of viewports) {
    const layout = computeWorkshopNumericLayout({
      placement: 'mobile',
      viewportHeight: vp.height,
      safeAreaTop: vp.safeTop,
      safeAreaBottom: vp.safeBottom,
    });
    const expectedTopMargin = Math.max(WORKSHOP_LAYOUT.mobileMinTopMarginPx, vp.safeTop);
    const expectedBottom = Math.max(WORKSHOP_LAYOUT.mobileMinSafeBottomPx, vp.safeBottom);

    assert.equal(layout.compactMobile, true, `expected compact mode at height=${vp.height}`);
    assert.equal(layout.bottomPx, expectedBottom);
    assert.ok(layout.maxHeightPx > 0, `expected positive maxHeight at height=${vp.height}`);
    assert.ok(
      layout.minTopPx >= expectedTopMargin,
      `expected minTopPx (${layout.minTopPx}) >= ${expectedTopMargin} at height=${vp.height}`,
    );
  }
});

test('desktop placement clamps maxHeight below the top toolbar even on short windows', () => {
  const standard = computeWorkshopNumericLayout({
    placement: 'desktop',
    viewportHeight: 900,
  });
  assert.equal(standard.maxHeightPx, WORKSHOP_LAYOUT.desktopMaxHeightPx);
  assert.ok(standard.minTopPx >= WORKSHOP_LAYOUT.desktopTopClearancePx);

  const shortDesktop = computeWorkshopNumericLayout({
    placement: 'desktop',
    viewportHeight: 520,
  });
  assert.equal(
    shortDesktop.maxHeightPx,
    520 - WORKSHOP_LAYOUT.desktopBottomPx - WORKSHOP_LAYOUT.desktopTopClearancePx,
  );
  assert.equal(shortDesktop.minTopPx, WORKSHOP_LAYOUT.desktopTopClearancePx);

  const ultraShortDesktop = computeWorkshopNumericLayout({
    placement: 'desktop',
    viewportHeight: 300,
  });
  assert.equal(ultraShortDesktop.minTopPx, WORKSHOP_LAYOUT.desktopTopClearancePx);
  assert.ok(ultraShortDesktop.maxHeightPx > 0);
});

test('buildWorkshopPanelStyle subtracts active bottom and top safe-area insets from 100dvh', () => {
  const mobilePortraitStyle = buildWorkshopPanelStyle('mobile', 844);
  assert.match(mobilePortraitStyle.bottom ?? '', /124px/);
  assert.match(mobilePortraitStyle.maxHeight, /100dvh/);
  assert.match(mobilePortraitStyle.maxHeight, /124px/);
  assert.match(mobilePortraitStyle.maxHeight, /safe-area-inset-top/);
  assert.match(mobilePortraitStyle.left ?? '', /safe-area-inset-left/);
  assert.match(mobilePortraitStyle.right ?? '', /safe-area-inset-right/);

  const mobileLandscapeStyle = buildWorkshopPanelStyle('mobile', 320);
  assert.equal(mobileLandscapeStyle.bottom, 'max(10px, env(safe-area-inset-bottom))');
  assert.doesNotMatch(mobileLandscapeStyle.maxHeight, /124px/);
  assert.match(mobileLandscapeStyle.maxHeight, /100dvh/);
  assert.match(mobileLandscapeStyle.maxHeight, /safe-area-inset-top/);

  const desktopStyle = buildWorkshopPanelStyle('desktop', 720);
  assert.equal(desktopStyle.bottom, undefined);
  assert.match(desktopStyle.maxHeight, /100dvh - 88px/);
});

test('isCompactMobileViewportHeight handles invalid and boundary values safely', () => {
  assert.equal(isCompactMobileViewportHeight(520), true);
  assert.equal(isCompactMobileViewportHeight(521), false);
  assert.equal(isCompactMobileViewportHeight(0), false);
  assert.equal(isCompactMobileViewportHeight(Number.NaN), false);
});

test('Escape dismiss logic prioritizes child copied dialog and respects IME / external modals', () => {
  assert.equal(
    resolveWorkshopEscapeAction({ open: true, promptOpen: false, key: 'Escape' }),
    'panel',
  );
  assert.equal(
    resolveWorkshopEscapeAction({ open: true, promptOpen: true, key: 'Escape' }),
    'prompt',
  );
  assert.equal(
    resolveWorkshopEscapeAction({
      open: true,
      promptOpen: false,
      key: 'Escape',
      isComposing: true,
    }),
    'none',
  );
  assert.equal(
    resolveWorkshopEscapeAction({
      open: true,
      promptOpen: false,
      key: 'Escape',
      hasExternalModal: true,
    }),
    'none',
  );
  assert.equal(
    resolveWorkshopEscapeAction({ open: false, promptOpen: false, key: 'Escape' }),
    'none',
  );
  assert.equal(
    resolveWorkshopEscapeAction({ open: true, promptOpen: false, key: 'Enter' }),
    'none',
  );
});

test('outside pointerdown dismiss ignores inside clicks, child prompt dialog, and external modals', () => {
  assert.equal(
    shouldDismissWorkshopOnOutsidePointerDown({
      open: true,
      promptOpen: false,
      isInsidePanel: false,
    }),
    true,
  );
  assert.equal(
    shouldDismissWorkshopOnOutsidePointerDown({
      open: true,
      promptOpen: false,
      isInsidePanel: true,
    }),
    false,
  );
  assert.equal(
    shouldDismissWorkshopOnOutsidePointerDown({
      open: true,
      promptOpen: true,
      isInsidePanel: false,
    }),
    false,
  );
  assert.equal(
    shouldDismissWorkshopOnOutsidePointerDown({
      open: true,
      promptOpen: false,
      isInsidePanel: false,
      hasExternalModal: true,
    }),
    false,
  );
  assert.equal(
    shouldDismissWorkshopOnOutsidePointerDown({
      open: false,
      promptOpen: false,
      isInsidePanel: false,
    }),
    false,
  );
});
