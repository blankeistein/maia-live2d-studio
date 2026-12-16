import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FACE_TRACKING_CONFIG,
  createDefaultTrackingConfig,
  mergeTrackingConfig,
} from '../src/types/live2d.ts';
import {
  PRIVACY_OFF_WARN_DISMISSED_KEY,
  evaluateIphoneStatusAutoMode,
  isDockSourceTelemetryActive,
  planTrackingSourceSwitch,
  readPrivacyWarnDismissed,
  resolveEffectiveTrackingSource,
  resolveInitialTrackingSource,
  resolveWebcamUiActive,
  restorePrivacyModeConfig,
  shouldPromptBeforeDisablingPrivacy,
  shouldResetTelemetryOnModeChange,
  shouldRestorePrivacyOnModeChange,
  writePrivacyWarnDismissed,
} from '../src/engine/trackingSourceState.ts';

test('resolveEffectiveTrackingSource forces webcam on non-OBS mobile while preserving OBS and desktop', () => {
  assert.equal(
    resolveEffectiveTrackingSource({ trackingSource: 'iphone', isMobile: true, isObsMode: false }),
    'webcam'
  );
  assert.equal(
    resolveEffectiveTrackingSource({ trackingSource: 'webcam', isMobile: true, isObsMode: false }),
    'webcam'
  );
  // OBS Browser Sources are often narrower than 1024px and must keep iPhone tracking intact
  assert.equal(
    resolveEffectiveTrackingSource({ trackingSource: 'iphone', isMobile: true, isObsMode: true }),
    'iphone'
  );
  assert.equal(
    resolveEffectiveTrackingSource({ trackingSource: 'webcam', isMobile: true, isObsMode: true }),
    'webcam'
  );
  assert.equal(
    resolveEffectiveTrackingSource({ trackingSource: 'iphone', isMobile: false, isObsMode: false }),
    'iphone'
  );
});

test('resolveInitialTrackingSource ignores stale saved/query iphone source on mobile non-OBS', () => {
  // Saved desktop preference must not lock out mobile Track mode
  assert.equal(
    resolveInitialTrackingSource({
      querySource: null,
      obsMode: false,
      isMobile: true,
      savedSource: 'iphone',
    }),
    'webcam'
  );
  // Explicit ?source=iphone on non-OBS mobile also falls back to webcam
  assert.equal(
    resolveInitialTrackingSource({
      querySource: 'iphone',
      obsMode: false,
      isMobile: true,
      savedSource: null,
    }),
    'webcam'
  );
  // OBS mode defaults to iphone even in a narrow (<1024px) browser source
  assert.equal(
    resolveInitialTrackingSource({
      querySource: null,
      obsMode: true,
      isMobile: true,
      savedSource: 'webcam',
    }),
    'iphone'
  );
  // OBS mode honors explicit ?source=webcam
  assert.equal(
    resolveInitialTrackingSource({
      querySource: 'webcam',
      obsMode: true,
      isMobile: true,
      savedSource: 'iphone',
    }),
    'webcam'
  );
  // Desktop respects saved preference and query overrides
  assert.equal(
    resolveInitialTrackingSource({
      querySource: null,
      obsMode: false,
      isMobile: false,
      savedSource: 'iphone',
    }),
    'iphone'
  );
  assert.equal(
    resolveInitialTrackingSource({
      querySource: 'webcam',
      obsMode: false,
      isMobile: false,
      savedSource: 'iphone',
    }),
    'webcam'
  );
  assert.equal(
    resolveInitialTrackingSource({
      querySource: null,
      obsMode: false,
      isMobile: false,
      savedSource: 'invalid-value',
    }),
    'webcam'
  );
});

test('planTrackingSourceSwitch clears stale iPhone telemetry when switching back to Webcam', () => {
  // Issue #90 primary desktop bug: switching iPhone VTS -> Webcam while iPhone is connected
  assert.deepEqual(
    planTrackingSourceSwitch({
      nextSource: 'webcam',
      webcamRunning: false,
      webcamStarting: false,
      iphoneConnected: true,
      petOpen: false,
    }),
    { stopWebcam: false, resetTelemetry: true }
  );

  // If local webcam is already running, switching to webcam does not clear live webcam telemetry
  assert.deepEqual(
    planTrackingSourceSwitch({
      nextSource: 'webcam',
      webcamRunning: true,
      webcamStarting: false,
      iphoneConnected: false,
      petOpen: false,
    }),
    { stopWebcam: false, resetTelemetry: false }
  );

  // Switching Webcam -> iPhone stops active webcam and clears telemetry if iPhone is disconnected
  assert.deepEqual(
    planTrackingSourceSwitch({
      nextSource: 'iphone',
      webcamRunning: true,
      webcamStarting: false,
      iphoneConnected: false,
      petOpen: false,
    }),
    { stopWebcam: true, resetTelemetry: true }
  );

  // Switching Webcam (starting) -> iPhone while iPhone is already connected stops webcam and lets iPhone feed resume
  assert.deepEqual(
    planTrackingSourceSwitch({
      nextSource: 'iphone',
      webcamRunning: false,
      webcamStarting: true,
      iphoneConnected: true,
      petOpen: false,
    }),
    { stopWebcam: true, resetTelemetry: false }
  );

  // When Desktop Pet owns telemetry, Studio source switch must not wipe Pet telemetry
  assert.deepEqual(
    planTrackingSourceSwitch({
      nextSource: 'webcam',
      webcamRunning: false,
      webcamStarting: false,
      iphoneConnected: true,
      petOpen: true,
    }),
    { stopWebcam: false, resetTelemetry: false }
  );
  assert.deepEqual(
    planTrackingSourceSwitch({
      nextSource: 'iphone',
      webcamRunning: false,
      webcamStarting: false,
      iphoneConnected: false,
      petOpen: true,
    }),
    { stopWebcam: false, resetTelemetry: false }
  );
});

test('shouldResetTelemetryOnModeChange resets stale iPhone telemetry when leaving webcam mode', () => {
  for (const nextMode of /** @type {const} */ (['cursor', 'demo', 'manual', 'gyro'])) {
    assert.equal(
      shouldResetTelemetryOnModeChange({
        nextMode,
        petOpen: false,
        webcamRunning: false,
        webcamStarting: false,
        telemetryActive: true,
      }),
      true
    );
  }

  // Staying in webcam mode never wipes telemetry
  assert.equal(
    shouldResetTelemetryOnModeChange({
      nextMode: 'webcam',
      petOpen: false,
      webcamRunning: false,
      webcamStarting: false,
      telemetryActive: true,
    }),
    false
  );

  // Already idle -> no redundant reset
  assert.equal(
    shouldResetTelemetryOnModeChange({
      nextMode: 'cursor',
      petOpen: false,
      webcamRunning: false,
      webcamStarting: false,
      telemetryActive: false,
    }),
    false
  );

  // Desktop Pet open -> preserve Pet-owned telemetry
  assert.equal(
    shouldResetTelemetryOnModeChange({
      nextMode: 'cursor',
      petOpen: true,
      webcamRunning: false,
      webcamStarting: false,
      telemetryActive: true,
    }),
    false
  );
});

test('resolveWebcamUiActive decouples Webcam controls from iPhone telemetry.active', () => {
  // Even if iPhone telemetry were active, webcam button must remain inactive when local webcam is off
  assert.equal(
    resolveWebcamUiActive({
      petOpen: false,
      petWebcamActive: false,
      webcamRunning: false,
      mockTrackingActive: false,
    }),
    false
  );

  assert.equal(
    resolveWebcamUiActive({
      petOpen: false,
      petWebcamActive: false,
      webcamRunning: true,
      mockTrackingActive: false,
    }),
    true
  );

  assert.equal(
    resolveWebcamUiActive({
      petOpen: false,
      petWebcamActive: false,
      webcamRunning: false,
      mockTrackingActive: true,
    }),
    true
  );

  // When Desktop Pet is open, reflect Pet webcam status instead of Studio local webcam state
  assert.equal(
    resolveWebcamUiActive({
      petOpen: true,
      petWebcamActive: true,
      webcamRunning: false,
      mockTrackingActive: false,
    }),
    true
  );
  assert.equal(
    resolveWebcamUiActive({
      petOpen: true,
      petWebcamActive: false,
      webcamRunning: true,
      mockTrackingActive: true,
    }),
    false
  );
});

test('evaluateIphoneStatusAutoMode scopes rising-edge auto-enter to active iPhone source', () => {
  // Receiving while on Webcam tab does NOT arm/consume the rising edge
  const onWebcam = evaluateIphoneStatusAutoMode({
    isObsMode: false,
    petOpen: false,
    effectiveSource: 'webcam',
    trackingMode: 'cursor',
    receiving: true,
    wasIphoneReceiving: false,
  });
  assert.deepEqual(onWebcam, { nextIphoneReceiving: false, shouldEnterWebcamMode: false });

  // Switching to iPhone tab while already streaming triggers a one-time auto-enter
  const switchedToIphone = evaluateIphoneStatusAutoMode({
    isObsMode: false,
    petOpen: false,
    effectiveSource: 'iphone',
    trackingMode: 'cursor',
    receiving: true,
    wasIphoneReceiving: onWebcam.nextIphoneReceiving,
  });
  assert.deepEqual(switchedToIphone, { nextIphoneReceiving: true, shouldEnterWebcamMode: true });

  // After user explicitly leaves webcam mode (e.g. clicks Cursor), 1s heartbeats must NOT yank back
  const heartbeatAfterCursor = evaluateIphoneStatusAutoMode({
    isObsMode: false,
    petOpen: false,
    effectiveSource: 'iphone',
    trackingMode: 'cursor',
    receiving: true,
    wasIphoneReceiving: switchedToIphone.nextIphoneReceiving,
  });
  assert.deepEqual(heartbeatAfterCursor, { nextIphoneReceiving: true, shouldEnterWebcamMode: false });

  // Desktop Pet open or OBS mode never mutate Studio trackingMode
  assert.deepEqual(
    evaluateIphoneStatusAutoMode({
      isObsMode: false,
      petOpen: true,
      effectiveSource: 'iphone',
      trackingMode: 'cursor',
      receiving: true,
      wasIphoneReceiving: false,
    }),
    { nextIphoneReceiving: true, shouldEnterWebcamMode: false }
  );
  assert.deepEqual(
    evaluateIphoneStatusAutoMode({
      isObsMode: true,
      petOpen: false,
      effectiveSource: 'iphone',
      trackingMode: 'cursor',
      receiving: true,
      wasIphoneReceiving: false,
    }),
    { nextIphoneReceiving: true, shouldEnterWebcamMode: false }
  );
});

test('isDockSourceTelemetryActive prevents cross-source telemetry leaks on both tabs', () => {
  // Webcam tab ignores stale iPhone telemetry when local camera is off
  assert.equal(
    isDockSourceTelemetryActive({
      trackingSource: 'webcam',
      cameraActive: false,
      iphoneConnected: true,
      iphoneReceiving: true,
      telemetryActive: true,
    }),
    false
  );
  assert.equal(
    isDockSourceTelemetryActive({
      trackingSource: 'webcam',
      cameraActive: true,
      iphoneConnected: false,
      iphoneReceiving: false,
      telemetryActive: true,
    }),
    true
  );

  // iPhone tab ignores Desktop Pet webcam telemetry when iPhone is disconnected
  assert.equal(
    isDockSourceTelemetryActive({
      trackingSource: 'iphone',
      cameraActive: true,
      iphoneConnected: false,
      iphoneReceiving: false,
      telemetryActive: true,
    }),
    false
  );

  // iPhone tab shows telemetry only when connected/receiving AND telemetry is active
  assert.equal(
    isDockSourceTelemetryActive({
      trackingSource: 'iphone',
      cameraActive: false,
      iphoneConnected: true,
      iphoneReceiving: false,
      telemetryActive: true,
    }),
    true
  );
  assert.equal(
    isDockSourceTelemetryActive({
      trackingSource: 'iphone',
      cameraActive: false,
      iphoneConnected: true,
      iphoneReceiving: true,
      telemetryActive: false,
    }),
    false
  );
});

test('createDefaultTrackingConfig enables privacyMode by default across Studio and Pet configs', () => {
  assert.equal(Object.isFrozen(DEFAULT_FACE_TRACKING_CONFIG), true);
  assert.equal(DEFAULT_FACE_TRACKING_CONFIG.privacyMode, true);

  const studioDefaults = createDefaultTrackingConfig();
  assert.equal(studioDefaults.privacyMode, true);
  assert.equal(studioDefaults.showLandmarks, true);
  assert.equal(studioDefaults.mirror, true);

  // Desktop Pet overrides showLandmarks while keeping privacyMode enabled by default
  const petDefaults = createDefaultTrackingConfig({ showLandmarks: false });
  assert.equal(petDefaults.privacyMode, true);
  assert.equal(petDefaults.showLandmarks, false);

  // Each call returns an independent object so mutations cannot leak across consumers
  studioDefaults.privacyMode = false;
  assert.equal(createDefaultTrackingConfig().privacyMode, true);

  // Undefined override values must not unset default privacyMode
  const withUndefined = createDefaultTrackingConfig({ privacyMode: undefined, smoothing: 0.5 });
  assert.equal(withUndefined.privacyMode, true);
  assert.equal(withUndefined.smoothing, 0.5);
});

test('mergeTrackingConfig preserves privacyMode default on partial/malformed syncs while allowing explicit opt-out', () => {
  const base = createDefaultTrackingConfig();

  // Empty, nullish, or partial bridge/control payloads keep privacyMode enabled
  assert.equal(mergeTrackingConfig(base, null).privacyMode, true);
  assert.equal(mergeTrackingConfig(base, undefined).privacyMode, true);
  assert.equal(mergeTrackingConfig(base, {}).privacyMode, true);
  assert.equal(mergeTrackingConfig(base, { smoothing: 0.6 }).privacyMode, true);
  assert.equal(
    mergeTrackingConfig(base, { privacyMode: undefined, headSensitivity: 1.4 }).privacyMode,
    true
  );

  // Malformed JSON types (null, wrong types, NaN, invalid mode) must not corrupt config or unset privacyMode
  const malformed = mergeTrackingConfig(base, /** @type {any} */ ({
    mode: 'invalid-mode',
    mirror: 'false',
    privacyMode: null,
    smoothing: Number.NaN,
    headSensitivity: Number.POSITIVE_INFINITY,
    eyeSensitivity: '1.5',
    mouthSensitivity: null,
    showLandmarks: 0,
    audioLipSync: 'yes',
  }));
  assert.deepEqual(malformed, base);

  // Incremental partial sync preserves previously synced fields (PetApp partial state:sync case)
  const synced = mergeTrackingConfig(base, { smoothing: 0.72, headSensitivity: 1.45, mirror: false });
  const partialFollowUp = mergeTrackingConfig(synced, { audioLipSync: true });
  assert.equal(partialFollowUp.privacyMode, true);
  assert.equal(partialFollowUp.smoothing, 0.72);
  assert.equal(partialFollowUp.headSensitivity, 1.45);
  assert.equal(partialFollowUp.mirror, false);
  assert.equal(partialFollowUp.audioLipSync, true);

  // Explicit user opt-out and opt-back-in are honored
  const optedOut = mergeTrackingConfig(base, { privacyMode: false });
  assert.equal(optedOut.privacyMode, false);
  assert.equal(mergeTrackingConfig(optedOut, { smoothing: 0.45 }).privacyMode, false);
  assert.equal(mergeTrackingConfig(optedOut, { privacyMode: true }).privacyMode, true);
});

test('restorePrivacyModeConfig restores privacyMode to true after tracking stops and preserves other fields', () => {
  const active = createDefaultTrackingConfig({ smoothing: 0.55 });
  // Already in privacy mode -> returns same reference (no-op)
  assert.equal(restorePrivacyModeConfig(active), active);

  // Manually opted out -> restored to privacyMode: true while preserving sensitivity/mirror settings
  const optedOut = mergeTrackingConfig(active, { privacyMode: false, mirror: false });
  const restored = restorePrivacyModeConfig(optedOut);
  assert.equal(restored.privacyMode, true);
  assert.equal(restored.mirror, false);
  assert.equal(restored.smoothing, 0.55);
});

test('shouldPromptBeforeDisablingPrivacy prompts only on privacy true -> false when not dismissed', () => {
  // Turning privacy OFF when not yet dismissed -> prompt required
  assert.equal(
    shouldPromptBeforeDisablingPrivacy({
      currentPrivacyMode: true,
      requestedPrivacyMode: false,
      warnDismissed: false,
    }),
    true
  );

  // Already dismissed via "Don't show again" -> skip prompt
  assert.equal(
    shouldPromptBeforeDisablingPrivacy({
      currentPrivacyMode: true,
      requestedPrivacyMode: false,
      warnDismissed: true,
    }),
    false
  );

  // Re-enabling privacy, already off, or unrelated config patch -> never prompt
  assert.equal(
    shouldPromptBeforeDisablingPrivacy({
      currentPrivacyMode: false,
      requestedPrivacyMode: true,
      warnDismissed: false,
    }),
    false
  );
  assert.equal(
    shouldPromptBeforeDisablingPrivacy({
      currentPrivacyMode: false,
      requestedPrivacyMode: false,
      warnDismissed: false,
    }),
    false
  );
  assert.equal(
    shouldPromptBeforeDisablingPrivacy({
      currentPrivacyMode: true,
      requestedPrivacyMode: undefined,
      warnDismissed: false,
    }),
    false
  );
});

test('readPrivacyWarnDismissed / writePrivacyWarnDismissed persist cleanly and survive storage errors', () => {
  const store = new Map();
  const mockStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, val) => {
      store.set(key, val);
    },
  };

  assert.equal(readPrivacyWarnDismissed(mockStorage), false);
  writePrivacyWarnDismissed(mockStorage);
  assert.equal(store.get(PRIVACY_OFF_WARN_DISMISSED_KEY), '1');
  assert.equal(readPrivacyWarnDismissed(mockStorage), true);

  // Null or throwing storage (private browsing / quota errors) never throw and fail closed (still prompt)
  assert.equal(readPrivacyWarnDismissed(null), false);
  assert.doesNotThrow(() => writePrivacyWarnDismissed(null));

  const throwingStorage = {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };
  assert.equal(readPrivacyWarnDismissed(throwingStorage), false);
  assert.doesNotThrow(() => writePrivacyWarnDismissed(throwingStorage));
});

test('shouldRestorePrivacyOnModeChange restores privacy on all non-webcam modes and preserves pre-start webcam toggle', () => {
  for (const mode of /** @type {const} */ (['cursor', 'demo', 'manual', 'gyro'])) {
    assert.equal(shouldRestorePrivacyOnModeChange(mode), true);
  }
  assert.equal(shouldRestorePrivacyOnModeChange('webcam'), false);
});
