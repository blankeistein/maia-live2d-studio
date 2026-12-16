import test from 'node:test';
import assert from 'node:assert/strict';

test('wrapAngleDelta wraps +/-180 deg seam cleanly without 360 deg spikes', async () => {
  const { wrapAngleDelta } = await import('../src/engine/gyroTracker.ts');

  assert.equal(wrapAngleDelta(0), 0);
  assert.equal(wrapAngleDelta(25), 25);
  assert.equal(wrapAngleDelta(-25), -25);
  assert.equal(wrapAngleDelta(350), -10);
  assert.equal(wrapAngleDelta(-350), 10);
  assert.equal(wrapAngleDelta(190), -170);
  assert.equal(wrapAngleDelta(-190), 170);
  assert.equal(wrapAngleDelta(Number.NaN), 0);
});

test('projectTiltToScreen rotates pitch/roll cleanly across portrait and landscape orientations', async () => {
  const { projectTiltToScreen, computeGravityTiltFromAccel, mapGyroTiltToLive2DParams } = await import('../src/engine/gyroTracker.ts');

  const portrait = projectTiltToScreen(20, 10, 0);
  assert.ok(Math.abs(portrait.pitchDeg - 20) < 1e-6);
  assert.ok(Math.abs(portrait.rollDeg - 10) < 1e-6);

  // Landscape-left (90 deg CCW, earpiece +Y on screen-left, +X at screen-top):
  // +beta lifts screen-left toward user (tilting right -> +rollDeg),
  // +gamma tilts screen-top away from user (looking up -> -pitchDeg).
  const landscapeLeft = projectTiltToScreen(20, 10, 90);
  assert.ok(Math.abs(landscapeLeft.rollDeg - 20) < 1e-6);
  assert.ok(Math.abs(landscapeLeft.pitchDeg - -10) < 1e-6);

  const upsideDown = projectTiltToScreen(20, 10, 180);
  assert.ok(Math.abs(upsideDown.pitchDeg - -20) < 1e-6);
  assert.ok(Math.abs(upsideDown.rollDeg - -10) < 1e-6);

  // Landscape-right (270 / -90 deg, earpiece +Y on screen-right, +X at screen-bottom):
  // +beta lifts screen-right toward user (tilting left -> -rollDeg),
  // +gamma tilts screen-top toward user (looking down -> +pitchDeg).
  const landscapeRight = projectTiltToScreen(20, 10, 270);
  assert.ok(Math.abs(landscapeRight.rollDeg - -20) < 1e-6);
  assert.ok(Math.abs(landscapeRight.pitchDeg - 10) < 1e-6);

  const legacyLandscapeRight = projectTiltToScreen(20, 10, -90);
  assert.ok(Math.abs(legacyLandscapeRight.rollDeg - -20) < 1e-6);
  assert.ok(Math.abs(legacyLandscapeRight.pitchDeg - 10) < 1e-6);

  const nonFiniteAngle = projectTiltToScreen(20, 10, Number.NaN);
  assert.ok(Math.abs(nonFiniteAngle.pitchDeg - 20) < 1e-6);
  assert.ok(Math.abs(nonFiniteAngle.rollDeg - 10) < 1e-6);

  // End-to-end physical check with gravity-vector fallback in landscape-left (90 deg):
  // Tilting screen right lowers -Y (gravity pulls toward -Y -> ay < 0) -> positive ParamAngleX & gravityX.
  const gravRightInLandscape90 = computeGravityTiltFromAccel(0, -4.9, -8.5);
  assert.ok(gravRightInLandscape90 !== null);
  const screenRight90 = projectTiltToScreen(gravRightInLandscape90.pitchDeg, gravRightInLandscape90.rollDeg, 90);
  assert.ok(screenRight90.rollDeg > 20 && screenRight90.rollDeg < 40);
  const mapped90 = mapGyroTiltToLive2DParams({ rollDeg: screenRight90.rollDeg, pitchDeg: screenRight90.pitchDeg });
  assert.ok(mapped90.params.ParamAngleX > 10);
  assert.ok(mapped90.externalForce.gravityX > 0.5);

  // Tilting screen right in landscape-right (270 deg) lowers +Y (gravity pulls toward +Y -> ay > 0) -> positive ParamAngleX.
  const gravRightInLandscape270 = computeGravityTiltFromAccel(0, 4.9, -8.5);
  assert.ok(gravRightInLandscape270 !== null);
  const screenRight270 = projectTiltToScreen(gravRightInLandscape270.pitchDeg, gravRightInLandscape270.rollDeg, 270);
  assert.ok(screenRight270.rollDeg > 20 && screenRight270.rollDeg < 40);
  const mapped270 = mapGyroTiltToLive2DParams({ rollDeg: screenRight270.rollDeg, pitchDeg: screenRight270.pitchDeg });
  assert.ok(mapped270.params.ParamAngleX > 10);
  assert.ok(mapped270.externalForce.gravityX > 0.5);
});

test('computeGravityTiltFromAccel derives stable fallback angles and rejects invalid/zero vectors', async () => {
  const { computeGravityTiltFromAccel } = await import('../src/engine/gyroTracker.ts');

  assert.equal(computeGravityTiltFromAccel(null, 0, -9.8), null);
  assert.equal(computeGravityTiltFromAccel(0, 0, 0), null);

  // Phone lying flat face-up: gravity along -Z (~ -9.8) -> near zero pitch & roll
  const flat = computeGravityTiltFromAccel(0, 0, -9.81);
  assert.ok(flat !== null);
  assert.ok(Math.abs(flat.pitchDeg) < 1e-3);
  assert.ok(Math.abs(flat.rollDeg) < 1e-3);

  // Tilted right (+X gravity component) -> positive rollDeg
  const rightTilt = computeGravityTiltFromAccel(4.9, 0, -8.5);
  assert.ok(rightTilt !== null && rightTilt.rollDeg > 20 && rightTilt.rollDeg < 40);
});

test('mapGyroTiltToLive2DParams keeps pose within anatomy bounds, applies deadzone, and clamps impulses', async () => {
  const { mapGyroTiltToLive2DParams } = await import('../src/engine/gyroTracker.ts');

  // Inside micro-tremor deadzone -> exact rest pose
  const rest = mapGyroTiltToLive2DParams({ rollDeg: 0.4, pitchDeg: -0.5 });
  assert.equal(rest.params.ParamAngleX, 0);
  assert.equal(rest.params.ParamAngleY, 0);
  assert.equal(rest.externalForce.gravityX, 0);

  // Moderate right tilt -> positive head yaw, negative roll, rightward eye gaze & gravity
  const tilted = mapGyroTiltToLive2DParams({ rollDeg: 25, pitchDeg: -15, sensitivity: 1.15 });
  assert.ok(tilted.params.ParamAngleX > 12 && tilted.params.ParamAngleX <= 24);
  assert.ok(tilted.params.ParamAngleY > 8 && tilted.params.ParamAngleY <= 18);
  assert.ok(tilted.params.ParamAngleZ < -4 && tilted.params.ParamAngleZ >= -10.5);
  assert.ok(tilted.externalForce.gravityX > 0.5 && tilted.externalForce.gravityX <= 1);

  // Extreme tilt and huge shake spike stay strictly bounded
  const extreme = mapGyroTiltToLive2DParams({
    rollDeg: 140,
    pitchDeg: -140,
    accelX: 999,
    accelY: -999,
    sensitivity: 2.0,
  });
  assert.ok(Math.abs(extreme.params.ParamAngleX) <= 24);
  assert.ok(Math.abs(extreme.params.ParamAngleY) <= 18);
  assert.ok(Math.abs(extreme.params.ParamBodyAngleZ) <= 6.5);
  assert.ok(Math.abs(extreme.externalForce.impulseX) <= 1.2);
  assert.ok(Math.abs(extreme.externalForce.impulseY) <= 1.2);
});

test('DeviceGyroTracker handles insecure contexts, iOS permission flow, calibration, and gravity fallback', async () => {
  const { DeviceGyroTracker } = await import('../src/engine/gyroTracker.ts');

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  try {
    // 1. Insecure context rejected cleanly
    globalThis.window = { isSecureContext: false };
    globalThis.document = { hidden: false };
    const tracker = new DeviceGyroTracker();
    const insecure = await tracker.start();
    assert.deepEqual(insecure, { ok: false, reason: 'insecure_context' });

    // 2. iOS permission denied rejected cleanly
    globalThis.window = {
      isSecureContext: true,
      DeviceOrientationEvent: { requestPermission: async () => 'denied' },
      DeviceMotionEvent: { requestPermission: async () => 'denied' },
    };
    const denied = await tracker.start();
    assert.deepEqual(denied, { ok: false, reason: 'denied' });

    // 3. Full active session: orientation + neutral auto-calibration + recenter + motion shake
    const listeners = new Map();
    globalThis.window = {
      isSecureContext: true,
      screen: { orientation: { angle: 0 } },
      DeviceOrientationEvent: { requestPermission: async () => 'granted' },
      DeviceMotionEvent: { requestPermission: async () => 'granted' },
      addEventListener: (type, fn) => listeners.set(type, fn),
      removeEventListener: (type) => listeners.delete(type),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };

    const started = await tracker.start({ timeoutMs: 5000 });
    assert.deepEqual(started, { ok: true });
    assert.equal(tracker.isRunning(), true);

    const onOrient = listeners.get('deviceorientation');
    const onMotion = listeners.get('devicemotion');
    assert.ok(typeof onOrient === 'function');
    assert.ok(typeof onMotion === 'function');

    // First reading establishes comfortable holding posture (beta=50, gamma=0) -> neutral pose
    onOrient({ beta: 50, gamma: 0 });
    let sample = tracker.step(0.05, 1.0);
    assert.equal(sample.params.ParamAngleX, 0);
    assert.equal(sample.params.ParamAngleY, 0);

    // Tilt right +25 deg and add a horizontal shake -> positive yaw, gravity, and shake impulse
    onOrient({ beta: 50, gamma: 25 });
    onMotion({ acceleration: { x: 6, y: 2, z: 0 } });
    for (let i = 0; i < 12; i++) {
      sample = tracker.step(0.03, 1.0);
    }
    assert.ok(sample.params.ParamAngleX > 10, `expected positive yaw, got ${sample.params.ParamAngleX}`);
    assert.ok(sample.externalForce.gravityX > 0.4, `expected positive gravityX, got ${sample.externalForce.gravityX}`);

    // Recenter neutral to current tilted angle -> pose smoothly returns toward 0
    tracker.calibrateNeutral();
    for (let i = 0; i < 35; i++) {
      sample = tracker.step(0.03, 1.0);
    }
    assert.ok(Math.abs(sample.params.ParamAngleX) < 1.0, `expected recentered yaw near 0, got ${sample.params.ParamAngleX}`);

    tracker.stop();
    assert.equal(tracker.isRunning(), false);
    assert.equal(listeners.size, 0);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
});

test('DeviceGyroTracker cancels pending iOS permission prompts cleanly on stop() and concurrent start()', async () => {
  const { DeviceGyroTracker } = await import('../src/engine/gyroTracker.ts');

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  try {
    globalThis.document = { hidden: false };

    const makeDeferred = () => {
      let resolve;
      const promise = new Promise((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };

    // 1. Calling stop() while iOS requestPermission() is pending must attach zero listeners/timers
    //    even after permission later resolves to 'granted'.
    const listeners = new Map();
    const screenListeners = new Map();
    let addCalls = 0;
    let screenAddCalls = 0;
    let watchdogCalls = 0;
    const orientPerm1 = makeDeferred();
    const motionPerm1 = makeDeferred();

    globalThis.window = {
      isSecureContext: true,
      screen: {
        orientation: {
          angle: 90,
          addEventListener: (type, fn) => {
            screenAddCalls += 1;
            screenListeners.set(type, fn);
          },
          removeEventListener: (type, fn) => {
            if (screenListeners.get(type) === fn) screenListeners.delete(type);
          },
        },
      },
      DeviceOrientationEvent: { requestPermission: () => orientPerm1.promise },
      DeviceMotionEvent: { requestPermission: () => motionPerm1.promise },
      addEventListener: (type, fn) => {
        addCalls += 1;
        listeners.set(type, fn);
      },
      removeEventListener: (type, fn) => {
        if (listeners.get(type) === fn) listeners.delete(type);
      },
      setTimeout: (fn, ms) => {
        watchdogCalls += 1;
        return globalThis.setTimeout(fn, ms);
      },
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };

    const tracker = new DeviceGyroTracker();
    let unavailableCalled = false;
    const pendingStart = tracker.start({
      timeoutMs: 25,
      onUnavailable: () => {
        unavailableCalled = true;
      },
    });

    // User switches away or component unmounts while prompt is still open
    tracker.stop();
    orientPerm1.resolve('granted');
    motionPerm1.resolve('granted');

    const cancelledRes = await pendingStart;
    assert.deepEqual(cancelledRes, { ok: false, reason: 'cancelled' });
    assert.equal(tracker.isRunning(), false);
    assert.equal(addCalls, 0);
    assert.equal(screenAddCalls, 0);
    assert.equal(watchdogCalls, 0);
    assert.equal(listeners.size, 0);
    assert.equal(screenListeners.size, 0);
    assert.equal(unavailableCalled, false);

    // 1b. Calling stop() while pending still returns 'cancelled' (not 'denied') if prompt is later denied
    const deniedPerm = makeDeferred();
    globalThis.window.DeviceOrientationEvent = { requestPermission: () => deniedPerm.promise };
    globalThis.window.DeviceMotionEvent = {};
    const cancelledBeforeDeny = tracker.start({ timeoutMs: 25 });
    tracker.stop();
    deniedPerm.resolve('denied');
    assert.deepEqual(await cancelledBeforeDeny, { ok: false, reason: 'cancelled' });
    assert.equal(addCalls, 0);
    assert.equal(watchdogCalls, 0);

    // 2. Concurrent start() calls (order A): newer session activates first, then stale start resolves 'granted'
    //    without cancelling or duplicating listeners on the active session.
    const permQueue = [makeDeferred(), makeDeferred()];
    let callIdx = 0;
    globalThis.window.DeviceOrientationEvent = {
      requestPermission: () => permQueue[callIdx++].promise,
    };
    globalThis.window.DeviceMotionEvent = {};

    const firstStart = tracker.start({ timeoutMs: 5000 });
    const secondStart = tracker.start({ timeoutMs: 5000 });

    // Newer start resolves first and attaches listeners
    permQueue[1].resolve('granted');
    assert.deepEqual(await secondStart, { ok: true });
    assert.equal(tracker.isRunning(), true);
    assert.equal(addCalls, 3);
    assert.equal(screenAddCalls, 1);
    assert.equal(listeners.size, 3);
    assert.equal(screenListeners.size, 1);

    // Stale first start resolves afterwards -> cancelled without disturbing active session
    permQueue[0].resolve('granted');
    assert.deepEqual(await firstStart, { ok: false, reason: 'cancelled' });
    assert.equal(tracker.isRunning(), true);
    assert.equal(addCalls, 3);
    assert.equal(screenAddCalls, 1);
    assert.equal(listeners.size, 3);
    assert.equal(screenListeners.size, 1);

    // Verify active landscape-left (90 deg) session maps +beta (tilt right) -> +ParamAngleX
    // and +gamma from upright neutral (-45 -> -30, tilt top away) -> +ParamAngleY (look up).
    const onOrient = listeners.get('deviceorientation');
    onOrient({ beta: 0, gamma: -45 });
    onOrient({ beta: 25, gamma: -30 });
    let sample;
    for (let i = 0; i < 12; i++) {
      sample = tracker.step(0.03, 1.0);
    }
    assert.ok(sample.params.ParamAngleX > 10, `expected positive landscape-90 yaw, got ${sample.params.ParamAngleX}`);
    assert.ok(sample.params.ParamAngleY > 6, `expected positive landscape-90 pitch up, got ${sample.params.ParamAngleY}`);
    assert.ok(sample.externalForce.gravityX > 0.4, `expected positive landscape-90 gravityX, got ${sample.externalForce.gravityX}`);

    // Verify landscape-right (270 deg) session maps -beta (tilt right) -> +ParamAngleX
    // and -gamma from upright neutral (+45 -> +30, tilt top away) -> +ParamAngleY (look up).
    globalThis.window.screen.orientation.angle = 270;
    const onScreenChange = screenListeners.get('change');
    onScreenChange();
    onOrient({ beta: 0, gamma: 45 });
    onOrient({ beta: -25, gamma: 30 });
    for (let i = 0; i < 15; i++) {
      sample = tracker.step(0.03, 1.0);
    }
    assert.ok(sample.params.ParamAngleX > 10, `expected positive landscape-270 yaw, got ${sample.params.ParamAngleX}`);
    assert.ok(sample.params.ParamAngleY > 6, `expected positive landscape-270 pitch up, got ${sample.params.ParamAngleY}`);

    tracker.stop();
    assert.equal(tracker.isRunning(), false);
    assert.equal(listeners.size, 0);
    assert.equal(screenListeners.size, 0);

    // 2b. Concurrent start() calls (order B): stale start resolves 'granted' before newer start settles.
    const permQueueB = [makeDeferred(), makeDeferred()];
    let callIdxB = 0;
    const addBeforeB = addCalls;
    globalThis.window.DeviceOrientationEvent = {
      requestPermission: () => permQueueB[callIdxB++].promise,
    };
    const staleFirst = tracker.start({ timeoutMs: 5000 });
    const latestSecond = tracker.start({ timeoutMs: 5000 });

    permQueueB[0].resolve('granted');
    assert.deepEqual(await staleFirst, { ok: false, reason: 'cancelled' });
    assert.equal(tracker.isRunning(), false);
    assert.equal(addCalls, addBeforeB);

    permQueueB[1].resolve('granted');
    assert.deepEqual(await latestSecond, { ok: true });
    assert.equal(tracker.isRunning(), true);
    assert.equal(listeners.size, 3);
    assert.equal(screenListeners.size, 1);

    tracker.stop();
    assert.equal(tracker.isRunning(), false);
    assert.equal(listeners.size, 0);
    assert.equal(screenListeners.size, 0);

    // 3. Synchronous requestPermission() throw is treated cleanly as 'denied' when nothing grants,
    //    and succeeds when the other sensor permission grants.
    globalThis.window.DeviceOrientationEvent = {
      requestPermission: () => {
        throw new Error('NotAllowedError');
      },
    };
    globalThis.window.DeviceMotionEvent = {};
    assert.deepEqual(await tracker.start(), { ok: false, reason: 'denied' });
    assert.equal(tracker.isRunning(), false);

    globalThis.window.DeviceOrientationEvent = {
      requestPermission: async () => 'granted',
    };
    globalThis.window.DeviceMotionEvent = {
      requestPermission: () => {
        throw new Error('NotAllowedError');
      },
    };
    assert.deepEqual(await tracker.start({ timeoutMs: 5000 }), { ok: true });
    assert.equal(tracker.isRunning(), true);
    tracker.stop();
    assert.equal(tracker.isRunning(), false);
    assert.equal(listeners.size, 0);
    assert.equal(screenListeners.size, 0);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
});
