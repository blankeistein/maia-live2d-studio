import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BANGS_EFFECT_MIN_OPACITY,
  MAIN_PASS_MIN_OPACITY,
  createBangsPassPlan,
  isBangsEffectActive,
  isPartDrawnInMainPass,
  resolveBangsPassPlan,
  resolveBangsPassPlanInto,
} from '../src/engine/bangsPassPlan.ts';

function bangs(id, visible = true, liveOpacity = 1) {
  return { meta: { id, visible }, liveOpacity };
}

test('resolveBangsPassPlan handles empty and single-layer bangs rigs', () => {
  assert.deepEqual(resolveBangsPassPlan([]), {
    hasVisibleBangs: false,
    useExactBangsForShadow: false,
    overBangsTriggerPartId: null,
  });

  assert.deepEqual(resolveBangsPassPlan([bangs('hair_bangs', true, 1)]), {
    hasVisibleBangs: true,
    useExactBangsForShadow: true,
    overBangsTriggerPartId: 'hair_bangs',
  });

  assert.deepEqual(resolveBangsPassPlan([bangs('hair_bangs', false, 1)]), {
    hasVisibleBangs: false,
    useExactBangsForShadow: false,
    overBangsTriggerPartId: null,
  });

  assert.deepEqual(resolveBangsPassPlan([bangs('hair_bangs', true, 0)]), {
    hasVisibleBangs: false,
    useExactBangsForShadow: false,
    overBangsTriggerPartId: null,
  });
});

test('hiding or zeroing the last bangs layer keeps over-bangs active on earlier visible bangs', () => {
  const allVisible = resolveBangsPassPlan([
    bangs('hair_bangs', true, 1),
    bangs('hair_bangs_strand_top', true, 1),
  ]);
  assert.deepEqual(allVisible, {
    hasVisibleBangs: true,
    useExactBangsForShadow: true,
    overBangsTriggerPartId: 'hair_bangs_strand_top',
  });

  // Hide the highest-zIndex bangs layer
  const lastHidden = resolveBangsPassPlan([
    bangs('hair_bangs', true, 1),
    bangs('hair_bangs_strand_top', false, 1),
  ]);
  assert.deepEqual(lastHidden, {
    hasVisibleBangs: true,
    useExactBangsForShadow: true,
    overBangsTriggerPartId: 'hair_bangs',
  });

  // Or drag the highest-zIndex bangs layer opacity to 0%
  const lastZeroOpacity = resolveBangsPassPlan([
    bangs('hair_bangs', true, 1),
    bangs('hair_bangs_strand_top', true, 0),
  ]);
  assert.deepEqual(lastZeroOpacity, {
    hasVisibleBangs: true,
    useExactBangsForShadow: true,
    overBangsTriggerPartId: 'hair_bangs',
  });
});

test('hiding base hair_bangs falls back to visible sub-strands for both shadow and over-bangs', () => {
  const baseHidden = resolveBangsPassPlan([
    bangs('hair_bangs', false, 1),
    bangs('hair_bangs_L', true, 1),
    bangs('hair_bangs_R', true, 0.8),
  ]);
  assert.deepEqual(baseHidden, {
    hasVisibleBangs: true,
    useExactBangsForShadow: false,
    overBangsTriggerPartId: 'hair_bangs_R',
  });

  // Multi-strand rig without exact `hair_bangs`
  const subOnlyLastHidden = resolveBangsPassPlan([
    bangs('hair_bangs_L', true, 1),
    bangs('hair_bangs_center', true, 1),
    bangs('hair_bangs_R', false, 1),
  ]);
  assert.deepEqual(subOnlyLastHidden, {
    hasVisibleBangs: true,
    useExactBangsForShadow: false,
    overBangsTriggerPartId: 'hair_bangs_center',
  });
});

test('handles opacity thresholds between MAIN_PASS_MIN_OPACITY and BANGS_EFFECT_MIN_OPACITY', () => {
  assert.equal(isPartDrawnInMainPass(true, MAIN_PASS_MIN_OPACITY), false);
  assert.equal(isPartDrawnInMainPass(true, MAIN_PASS_MIN_OPACITY + 0.001), true);
  assert.equal(isBangsEffectActive(true, BANGS_EFFECT_MIN_OPACITY), false);
  assert.equal(isBangsEffectActive(true, BANGS_EFFECT_MIN_OPACITY + 0.001), true);
  assert.equal(isPartDrawnInMainPass(true, NaN), false);
  assert.equal(isBangsEffectActive(true, Infinity), false);

  // Only a sub-threshold 1% bangs layer: drawn in main pass, but does not trigger bangs effects
  assert.deepEqual(resolveBangsPassPlan([bangs('hair_bangs', true, 0.01)]), {
    hasVisibleBangs: false,
    useExactBangsForShadow: false,
    overBangsTriggerPartId: null,
  });

  // Visible base bangs + 1% top strand: trigger still runs after the drawn top strand,
  // while `isBangsEffectActive` excludes the 1% strand from stencil/shadow draws
  assert.deepEqual(
    resolveBangsPassPlan([
      bangs('hair_bangs', true, 1),
      bangs('hair_bangs_top', true, 0.01),
    ]),
    {
      hasVisibleBangs: true,
      useExactBangsForShadow: true,
      overBangsTriggerPartId: 'hair_bangs_top',
    }
  );
});

test('resolveBangsPassPlanInto resets all fields cleanly when reused across frames', () => {
  const scratch = createBangsPassPlan();

  resolveBangsPassPlanInto([bangs('hair_bangs', true, 1), bangs('hair_bangs_top', true, 1)], scratch);
  assert.deepEqual(scratch, {
    hasVisibleBangs: true,
    useExactBangsForShadow: true,
    overBangsTriggerPartId: 'hair_bangs_top',
  });

  resolveBangsPassPlanInto([bangs('hair_bangs', false, 1), bangs('hair_bangs_top', false, 1)], scratch);
  assert.deepEqual(scratch, {
    hasVisibleBangs: false,
    useExactBangsForShadow: false,
    overBangsTriggerPartId: null,
  });
});
