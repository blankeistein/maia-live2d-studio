import assert from 'node:assert/strict';
import test from 'node:test';
import {
  composePartStates,
  resolveEffectivePartVisibility,
} from '../src/characters/partVisibility.ts';

const RIG_DEFAULTS = {
  arm_R: true,
  arm_L: true,
  sleeve_R_forearm: true,
  hand_R: true,
  hand_R_nails: true,
  hand_L: true,
  sleeve_R_pose_peace: false,
  hand_R_peace: false,
  prop_hand_phone_R: false,
  prop_hand_item_L: false,
  prop_head_halo: false,
  prop_shoulder_plush: false,
};

const PROPS = [
  {
    id: 'prop_hand_phone_R',
    attach: 'hand_R',
    hidesParts: ['hand_R', 'hand_R_nails'],
  },
  {
    id: 'prop_hand_item_L',
    attach: 'hand_L',
    hidesParts: ['hand_L'],
  },
  {
    id: 'prop_head_halo',
    attach: 'head',
  },
  {
    id: 'prop_shoulder_plush',
    attach: 'shoulder_L',
  },
];

const EXPRESSIONS = {
  default: undefined,
  wink_peace: {
    arm_R: false,
    sleeve_R_forearm: false,
    hand_R: false,
    hand_R_nails: false,
    sleeve_R_pose_peace: true,
    hand_R_peace: true,
  },
  left_pose: {
    arm_L: false,
    hand_L: false,
    prop_head_halo: true,
  },
};

function assertRightHandInvariant(effective, context) {
  const visibleRightHands = [
    effective.hand_R,
    effective.hand_R_peace,
    effective.prop_hand_phone_R,
  ].filter(Boolean).length;
  assert.equal(
    visibleRightHands,
    1,
    `Expected exactly 1 active right-hand representation (${context}), got ${visibleRightHands}: ${JSON.stringify(effective)}`
  );
  if (effective.arm_R === false) {
    assert.equal(
      effective.prop_hand_phone_R,
      false,
      `Right-hand prop must never float when arm_R is hidden (${context})`
    );
  }
}

test('resolveEffectivePartVisibility suppresses hand props when anchor arm is hidden and preserves non-hand props', () => {
  const effective = resolveEffectivePartVisibility({
    rigDefaults: RIG_DEFAULTS,
    baseVisibility: {
      ...RIG_DEFAULTS,
      prop_hand_phone_R: true,
      prop_head_halo: true,
      prop_shoulder_plush: true,
    },
    expressionVisibility: EXPRESSIONS.wink_peace,
    props: PROPS,
  });

  assert.equal(effective.arm_R, false);
  assert.equal(effective.hand_R, false);
  assert.equal(effective.hand_R_nails, false);
  assert.equal(effective.hand_R_peace, true);
  assert.equal(effective.prop_hand_phone_R, false);
  assert.equal(effective.prop_head_halo, true);
  assert.equal(effective.prop_shoulder_plush, true);
  assertRightHandInvariant(effective, 'phone ON + wink_peace');
});

test('resolveEffectivePartVisibility suppresses hand_L prop when arm_L is hidden', () => {
  const effective = resolveEffectivePartVisibility({
    rigDefaults: RIG_DEFAULTS,
    baseVisibility: {
      ...RIG_DEFAULTS,
      prop_hand_item_L: true,
    },
    expressionVisibility: EXPRESSIONS.left_pose,
    props: PROPS,
  });

  assert.equal(effective.arm_L, false);
  assert.equal(effective.hand_L, false);
  assert.equal(effective.prop_hand_item_L, false);
  assert.equal(effective.prop_head_halo, true);
});

test('order-independence across every permutation of (toggle prop <-> switch expression <-> toggle all props)', () => {
  // Simulate pure reducer actions on (baseVisibility, expressionId) and assert:
  // 1. Every intermediate state satisfies the 1-right-hand & no-floating-phone invariant.
  // 2. Final effective visibility depends ONLY on the final (baseVisibility, expressionId), never on action order.
  const applySequence = (actions) => {
    let base = { ...RIG_DEFAULTS };
    let exprId = 'default';
    for (const action of actions) {
      if (action.type === 'toggleProp') {
        base = { ...base, [action.id]: !base[action.id] };
      } else if (action.type === 'toggleAllProps') {
        const next = { ...base };
        for (const prop of PROPS) next[prop.id] = action.visible;
        base = next;
      } else if (action.type === 'setExpr') {
        exprId = action.id;
      }
      const eff = resolveEffectivePartVisibility({
        rigDefaults: RIG_DEFAULTS,
        baseVisibility: base,
        expressionVisibility: EXPRESSIONS[exprId],
        props: PROPS,
      });
      assertRightHandInvariant(eff, JSON.stringify({ action, exprId }));
    }
    return resolveEffectivePartVisibility({
      rigDefaults: RIG_DEFAULTS,
      baseVisibility: base,
      expressionVisibility: EXPRESSIONS[exprId],
      props: PROPS,
    });
  };

  // Path A: equip phone -> wink_peace -> back to default (phone stays equipped, normal hand hidden)
  const pathA = applySequence([
    { type: 'toggleProp', id: 'prop_hand_phone_R' },
    { type: 'setExpr', id: 'wink_peace' },
    { type: 'setExpr', id: 'default' },
  ]);
  // Path B: wink_peace -> equip phone -> back to default
  const pathB = applySequence([
    { type: 'setExpr', id: 'wink_peace' },
    { type: 'toggleProp', id: 'prop_hand_phone_R' },
    { type: 'setExpr', id: 'default' },
  ]);
  assert.deepEqual(pathA, pathB);
  assert.equal(pathA.prop_hand_phone_R, true);
  assert.equal(pathA.hand_R, false);
  assert.equal(pathA.hand_R_nails, false);
  assert.equal(pathA.hand_R_peace, false);

  // Path C: equip phone -> wink_peace -> unequip phone -> back to default (must restore normal hand, never 0 hands!)
  const pathC = applySequence([
    { type: 'toggleProp', id: 'prop_hand_phone_R' },
    { type: 'setExpr', id: 'wink_peace' },
    { type: 'toggleProp', id: 'prop_hand_phone_R' },
    { type: 'setExpr', id: 'default' },
  ]);
  // Path D: wink_peace -> toggle all props ON -> toggle all props OFF -> back to default
  const pathD = applySequence([
    { type: 'setExpr', id: 'wink_peace' },
    { type: 'toggleAllProps', visible: true },
    { type: 'toggleAllProps', visible: false },
    { type: 'setExpr', id: 'default' },
  ]);
  assert.deepEqual(pathC, RIG_DEFAULTS);
  assert.deepEqual(pathD, RIG_DEFAULTS);

  // Path E: toggle all props ON while wink_peace active -> phone suppressed, halo/plush visible, then default -> phone appears!
  const pathE = applySequence([
    { type: 'setExpr', id: 'wink_peace' },
    { type: 'toggleAllProps', visible: true },
    { type: 'setExpr', id: 'default' },
  ]);
  assert.equal(pathE.prop_hand_phone_R, true);
  assert.equal(pathE.prop_hand_item_L, true);
  assert.equal(pathE.hand_R, false);
  assert.equal(pathE.hand_L, false);
  assert.equal(pathE.prop_head_halo, true);
});

test('composePartStates preserves per-part opacity while projecting effective visibility', () => {
  const base = {
    arm_R: { visible: true, opacity: 0.9 },
    hand_R: { visible: true, opacity: 0.75 },
    prop_hand_phone_R: { visible: true, opacity: 0.8 },
  };
  const effective = {
    arm_R: true,
    hand_R: false,
    prop_hand_phone_R: true,
    extra_part: false,
  };
  const composed = composePartStates(base, effective, { extra_part: 0.6 });
  assert.deepEqual(composed, {
    arm_R: { visible: true, opacity: 0.9 },
    hand_R: { visible: false, opacity: 0.75 },
    prop_hand_phone_R: { visible: true, opacity: 0.8 },
    extra_part: { visible: false, opacity: 0.6 },
  });
});

test('exprPartOverrides allows toggling off an expression-forced prop while still enforcing kinematic arm suppression', () => {
  // Expression forces prop_head_halo: true while base has prop_head_halo: false
  const withExprOnly = resolveEffectivePartVisibility({
    rigDefaults: RIG_DEFAULTS,
    baseVisibility: RIG_DEFAULTS,
    expressionVisibility: EXPRESSIONS.left_pose,
    props: PROPS,
  });
  assert.equal(withExprOnly.prop_head_halo, true);

  // User clicks the Halo chip to toggle it OFF while expression stays active -> exprPartOverrides wins over expressionVisibility
  const toggledOff = resolveEffectivePartVisibility({
    rigDefaults: RIG_DEFAULTS,
    baseVisibility: RIG_DEFAULTS,
    expressionVisibility: EXPRESSIONS.left_pose,
    exprPartOverrides: { prop_head_halo: false },
    props: PROPS,
  });
  assert.equal(toggledOff.prop_head_halo, false);
  assert.equal(toggledOff.arm_L, false);

  // Even if exprPartOverrides tries to force a hand_R prop ON while arm_R is hidden, Pass 4 still suppresses floating hand props
  const attemptedFloatingPhone = resolveEffectivePartVisibility({
    rigDefaults: RIG_DEFAULTS,
    baseVisibility: RIG_DEFAULTS,
    expressionVisibility: EXPRESSIONS.wink_peace,
    exprPartOverrides: { prop_hand_phone_R: true },
    props: PROPS,
  });
  assert.equal(attemptedFloatingPhone.arm_R, false);
  assert.equal(attemptedFloatingPhone.prop_hand_phone_R, false);
  assertRightHandInvariant(attemptedFloatingPhone, 'exprPartOverrides phone ON + wink_peace');
});
