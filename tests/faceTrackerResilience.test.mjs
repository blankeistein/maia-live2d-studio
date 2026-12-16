import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AudioLipSyncAnalyzer,
  WebcamFaceTracker,
  computeMonotonicVideoTimestampMs,
  isVideoFrameReady,
} from '../src/engine/faceTracker.ts';
import { createDefaultTrackingConfig } from '../src/types/live2d.ts';

function createIdentityMatrix() {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, -40, 1,
  ]);
}

function createTurnedMatrix() {
  // Yaw -20 deg (screen-right in mirror mode), pitch -15 deg (look up)
  const rad = Math.PI / 180;
  const x = -15 * rad;
  const y = -20 * rad;
  const cx = Math.cos(x);
  const sx = Math.sin(x);
  const cy = Math.cos(y);
  const sy = Math.sin(y);
  return new Float32Array([
    cy, 0, -sy, 0,
    sy * sx, cx, cy * sx, 0,
    sy * cx, -sx, cy * cx, 0,
    0, 0, -40, 1,
  ]);
}

function createFakeStream() {
  const listeners = new Map();
  let stopped = false;
  const track = {
    stop() {
      stopped = true;
    },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    emitEnded() {
      listeners.get('ended')?.();
    },
    get stopped() {
      return stopped;
    },
  };
  return {
    track,
    stream: {
      getTracks: () => [track],
      getAudioTracks: () => [track],
    },
  };
}

function createMockAudioContextHarness(behavior = {}) {
  const instances = [];

  class MockAudioContext {
    constructor() {
      this.state = behavior.initialState ?? 'suspended';
      this.resumeCalls = 0;
      this.closeCalls = 0;
      this.connectedSources = 0;
      this.disconnectedSources = 0;
      this.disconnectedAnalysers = 0;
      behavior.trace?.push('ctx:new');
      instances.push(this);
    }

    resume() {
      this.resumeCalls += 1;
      behavior.trace?.push('ctx:resume');
      if (behavior.onResume) {
        return behavior.onResume(this, this.resumeCalls);
      }
      if (behavior.hangResume) {
        return new Promise(() => {});
      }
      if (behavior.keepSuspendedOnResume) {
        return Promise.resolve();
      }
      this.state = 'running';
      return Promise.resolve();
    }

    close() {
      this.closeCalls += 1;
      this.state = 'closed';
      behavior.trace?.push('ctx:close');
      return Promise.resolve();
    }

    createMediaStreamSource() {
      return {
        connect: () => {
          this.connectedSources += 1;
        },
        disconnect: () => {
          this.disconnectedSources += 1;
        },
      };
    }

    createAnalyser() {
      return {
        fftSize: 256,
        frequencyBinCount: 128,
        disconnect: () => {
          this.disconnectedAnalysers += 1;
        },
        getByteTimeDomainData(buf) {
          if (behavior.fillSamples) {
            behavior.fillSamples(buf);
          } else {
            buf.fill(128);
          }
        },
      };
    }
  }

  return { MockAudioContext, instances };
}

test('isVideoFrameReady rejects unready or zero-dimension video elements', () => {
  assert.equal(isVideoFrameReady(null), false);
  assert.equal(isVideoFrameReady({ readyState: 1, videoWidth: 640, videoHeight: 480 }), false);
  assert.equal(isVideoFrameReady({ readyState: 4, videoWidth: 0, videoHeight: 480 }), false);
  assert.equal(isVideoFrameReady({ readyState: 4, videoWidth: 640, videoHeight: 0 }), false);
  assert.equal(isVideoFrameReady({ readyState: 4, videoWidth: Number.NaN, videoHeight: 480 }), false);
  assert.equal(isVideoFrameReady({ readyState: 2, videoWidth: 640, videoHeight: 480 }), true);
});

test('computeMonotonicVideoTimestampMs enforces strictly increasing non-negative integer timestamps', () => {
  assert.equal(computeMonotonicVideoTimestampMs(0, -1), 0);
  assert.equal(computeMonotonicVideoTimestampMs(-5, -1), 0);
  assert.equal(computeMonotonicVideoTimestampMs(100.9, -1), 100);
  assert.equal(computeMonotonicVideoTimestampMs(100.9, 100), 101);
  assert.equal(computeMonotonicVideoTimestampMs(95.2, 101), 102);
  assert.equal(computeMonotonicVideoTimestampMs(Number.NaN, 102), 103);
  assert.equal(computeMonotonicVideoTimestampMs(150.7, 103), 150);
  assert.equal(computeMonotonicVideoTimestampMs(100, 100.7), 101);
  assert.equal(computeMonotonicVideoTimestampMs(42.9, Number.NaN), 42);
});

test('WebcamFaceTracker skips zero-dimension frames without invoking detectForVideo or poisoning lastVideoTime', () => {
  const tracker = new WebcamFaceTracker();
  const cfg = createDefaultTrackingConfig({ mode: 'webcam', mirror: true });
  let detectCalls = 0;
  let videoWidth = 0;
  let videoHeight = 0;

  tracker.running = true;
  tracker.video = {
    readyState: 4,
    currentTime: 0,
    get videoWidth() {
      return videoWidth;
    },
    get videoHeight() {
      return videoHeight;
    },
  };
  tracker.landmarker = {
    detectForVideo: () => {
      detectCalls += 1;
      return {
        faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
        faceBlendshapes: [{ categories: [] }],
        facialTransformationMatrixes: [{ rows: 4, columns: 4, data: createIdentityMatrix() }],
      };
    },
  };

  const zeroDim = tracker.step(cfg);
  assert.equal(detectCalls, 0);
  assert.equal(zeroDim.params, null);
  assert.equal(zeroDim.telemetry.active, true);
  assert.equal(zeroDim.telemetry.faceDetected, false);

  // Once dimensions become valid (even at the same currentTime=0), inference proceeds immediately
  videoWidth = 640;
  videoHeight = 480;
  const ready = tracker.step(cfg);
  assert.equal(detectCalls, 1);
  assert.ok(ready.params);
  assert.equal(ready.telemetry.faceDetected, true);

  // Mid-stream transient zero-dimension drop clears cached frame AND invalidates lastVideoTime
  // so recovery at the same currentTime immediately resumes inference instead of returning idle
  videoWidth = 0;
  const dropped = tracker.step(cfg);
  assert.equal(detectCalls, 1);
  assert.equal(dropped.params, null);
  assert.equal(dropped.telemetry.faceDetected, false);

  videoWidth = 640;
  const recovered = tracker.step(cfg);
  assert.equal(detectCalls, 2);
  assert.ok(recovered.params);
  assert.equal(recovered.telemetry.faceDetected, true);
});

test('WebcamFaceTracker enforces strictly monotonic integer timestamps across coarse clocks and restarts', () => {
  const tracker = new WebcamFaceTracker();
  const cfg = createDefaultTrackingConfig({ mode: 'webcam', mirror: true });
  const seenTimestamps = [];
  let frameTime = 1.0;

  const originalNow = performance.now;
  let mockNow = 1000.9;
  performance.now = () => mockNow;
  try {
    tracker.running = true;
    tracker.video = {
      readyState: 4,
      videoWidth: 640,
      videoHeight: 480,
      get currentTime() {
        return frameTime;
      },
    };
    tracker.landmarker = {
      detectForVideo: (_video, ts) => {
        seenTimestamps.push(ts);
        return {
          faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
          faceBlendshapes: [{ categories: [] }],
          facialTransformationMatrixes: [{ rows: 4, columns: 4, data: createIdentityMatrix() }],
        };
      },
    };

    tracker.step(cfg);
    // Same coarse millisecond (Firefox/Safari timer quantization)
    frameTime = 2.0;
    mockNow = 1000.95;
    tracker.step(cfg);

    // Clock steps backwards slightly
    frameTime = 3.0;
    mockNow = 999.1;
    tracker.step(cfg);

    // stop() -> restart reusing the same cached landmarker must still keep timestamps monotonic
    tracker.stop();
    tracker.running = true;
    tracker.video = {
      readyState: 4,
      videoWidth: 640,
      videoHeight: 480,
      get currentTime() {
        return frameTime;
      },
    };
    mockNow = 1000.0;
    tracker.step(cfg);

    assert.deepEqual(seenTimestamps, [1000, 1001, 1002, 1003]);
    for (const ts of seenTimestamps) {
      assert.equal(Number.isInteger(ts), true);
    }
  } finally {
    performance.now = originalNow;
  }
});

test('WebcamFaceTracker catches detectForVideo exceptions without crashing and recovers on the next frame', () => {
  const tracker = new WebcamFaceTracker();
  const cfg = createDefaultTrackingConfig({ mode: 'webcam', mirror: true });
  let frameTime = 1.0;
  let shouldThrow = true;
  let calls = 0;

  tracker.running = true;
  tracker.video = {
    readyState: 4,
    videoWidth: 640,
    videoHeight: 480,
    get currentTime() {
      return frameTime;
    },
  };
  tracker.landmarker = {
    detectForVideo: () => {
      calls += 1;
      if (shouldThrow) throw new Error('Transient MediaPipe GPU error');
      return {
        faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
        faceBlendshapes: [{ categories: [] }],
        facialTransformationMatrixes: [{ rows: 4, columns: 4, data: createTurnedMatrix() }],
      };
    },
  };

  // Throwing frame degrades safely to idle telemetry instead of throwing uncaught into RAF
  const failed = tracker.step(cfg);
  assert.equal(calls, 1);
  assert.equal(failed.params, null);
  assert.equal(failed.telemetry.active, true);
  assert.equal(failed.telemetry.faceDetected, false);
  assert.equal(failed.telemetry.headYaw, 0);
  assert.deepEqual(tracker.getLandmarks(), []);

  // Duplicate RAF tick on the same failed video frame does not re-hammer detectForVideo
  const failedDup = tracker.step(cfg);
  assert.equal(calls, 1);
  assert.equal(failedDup.params, null);
  assert.equal(failedDup.telemetry.faceDetected, false);

  // Next video frame recovers cleanly
  shouldThrow = false;
  frameTime = 2.0;
  const recovered = tracker.step(cfg);
  assert.equal(calls, 2);
  assert.ok(recovered.params);
  assert.equal(recovered.telemetry.faceDetected, true);
  assert.ok(recovered.telemetry.headYaw > 15);
});

test('WebcamFaceTracker keeps duplicate-frame telemetry consistent on wide eyes (no negative eyeBlink) and face loss (no stale oscillation)', () => {
  const tracker = new WebcamFaceTracker();
  const cfg = createDefaultTrackingConfig({ mode: 'webcam', mirror: true, eyeSensitivity: 1 });
  let frameTime = 1.0;
  let facePresent = true;

  tracker.running = true;
  tracker.video = {
    readyState: 4,
    videoWidth: 640,
    videoHeight: 480,
    get currentTime() {
      return frameTime;
    },
  };
  tracker.landmarker = {
    detectForVideo: () => {
      if (!facePresent) {
        return { faceLandmarks: [], faceBlendshapes: [], facialTransformationMatrixes: [] };
      }
      return {
        faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
        faceBlendshapes: [
          {
            categories: [
              { categoryName: 'eyeWideLeft', score: 0.9 },
              { categoryName: 'eyeWideRight', score: 0.9 },
              { categoryName: 'eyeBlinkLeft', score: 0.05 },
              { categoryName: 'eyeBlinkRight', score: 0.4 },
              { categoryName: 'jawOpen', score: 0.45 },
            ],
          },
        ],
        facialTransformationMatrixes: [{ rows: 4, columns: 4, data: createTurnedMatrix() }],
      };
    },
  };

  // Fresh frame with wide-open eyes (ParamEyeROpen > 1.0)
  const fresh = tracker.step(cfg);
  assert.ok(fresh.params);
  assert.ok(fresh.params.ParamEyeROpen > 1.0, 'expected wide eye > 1.0 to exercise historical negative blink path');
  assert.equal(fresh.telemetry.faceDetected, true);
  assert.equal(fresh.telemetry.eyeBlinkL, 0.05);
  assert.equal(fresh.telemetry.eyeBlinkR, 0.4);

  // Mutating the returned telemetry object must not corrupt cached duplicate-frame telemetry
  const originalHeadYaw = fresh.telemetry.headYaw;
  fresh.telemetry.headYaw = -999;

  // Duplicate RAF tick at the same currentTime must match fresh telemetry (non-negative, same L/R convention)
  const duplicate = tracker.step(cfg);
  assert.ok(duplicate.params);
  assert.equal(duplicate.telemetry.faceDetected, true);
  assert.equal(duplicate.telemetry.eyeBlinkL, 0.05);
  assert.equal(duplicate.telemetry.eyeBlinkR, 0.4);
  assert.ok(duplicate.telemetry.eyeBlinkL >= 0 && duplicate.telemetry.eyeBlinkR >= 0);
  assert.equal(duplicate.telemetry.headYaw, originalHeadYaw);
  assert.equal(duplicate.telemetry.headPitch, fresh.telemetry.headPitch);
  assert.equal(duplicate.telemetry.jawOpen, fresh.telemetry.jawOpen);

  // Face disappears on next video frame
  facePresent = false;
  frameTime = 2.0;
  const lostFresh = tracker.step(cfg);
  assert.equal(lostFresh.params, null);
  assert.equal(lostFresh.telemetry.faceDetected, false);
  assert.equal(lostFresh.telemetry.headYaw, 0);
  assert.equal(lostFresh.telemetry.jawOpen, 0);

  // Subsequent duplicate RAF tick while face is still missing must NOT replay stale pose/params
  const lostDuplicate = tracker.step(cfg);
  assert.equal(lostDuplicate.params, null);
  assert.equal(lostDuplicate.telemetry.faceDetected, false);
  assert.equal(lostDuplicate.telemetry.headYaw, 0);
  assert.equal(lostDuplicate.telemetry.headPitch, 0);
  assert.equal(lostDuplicate.telemetry.headRoll, 0);
  assert.equal(lostDuplicate.telemetry.jawOpen, 0);
  assert.equal(lostDuplicate.telemetry.eyeBlinkL, 0);
  assert.equal(lostDuplicate.telemetry.eyeBlinkR, 0);
});

test('WebcamFaceTracker treats empty inner landmark lists ([[]]) as no face consistently across fresh and duplicate ticks', () => {
  const tracker = new WebcamFaceTracker();
  const cfg = createDefaultTrackingConfig({ mode: 'webcam', mirror: true });
  tracker.running = true;
  tracker.video = { readyState: 4, videoWidth: 640, videoHeight: 480, currentTime: 1.0 };
  tracker.landmarker = {
    detectForVideo: () => ({
      faceLandmarks: [[]],
      faceBlendshapes: [],
      facialTransformationMatrixes: [],
    }),
  };

  const fresh = tracker.step(cfg);
  assert.equal(fresh.params, null);
  assert.equal(fresh.telemetry.faceDetected, false);
  const dup = tracker.step(cfg);
  assert.equal(dup.params, null);
  assert.equal(dup.telemetry.faceDetected, false);
});

test('AudioLipSyncAnalyzer creates and resumes AudioContext synchronously before getUserMedia (Safari/iOS gesture unlock)', async () => {
  const trace = [];
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'suspended',
    trace,
    fillSamples(buf) {
      // Strong oscillating signal around 128 so RMS > 0.018
      for (let i = 0; i < buf.length; i++) {
        buf[i] = i % 2 === 0 ? 188 : 68;
      }
    },
  });

  let resolveMic;
  const fake = createFakeStream();
  const analyzer = new AudioLipSyncAnalyzer({
    audioContextCtor: MockAudioContext,
    audioResumeTimeoutMs: 40,
    getUserMedia: () => {
      trace.push('gum:called');
      return new Promise((resolve) => {
        resolveMic = () => resolve(fake.stream);
      });
    },
  });

  const startPromise = analyzer.start();
  // Synchronously inside start() before getUserMedia settles
  assert.deepEqual(trace, ['ctx:new', 'ctx:resume', 'gum:called']);
  assert.equal(instances.length, 1);
  assert.equal(instances[0].resumeCalls, 1);

  resolveMic();
  await startPromise;

  assert.equal(analyzer.isRunning(), true);
  assert.equal(instances[0].state, 'running');
  assert.equal(instances[0].connectedSources, 1);
  // First sample ramps via 0.38 EMA factor (0.38), second sample crosses 0.5 (>0.61)
  assert.ok(analyzer.getMouthOpen() > 0.3);
  assert.ok(analyzer.getMouthOpen() > 0.5);

  analyzer.stop();
  assert.equal(analyzer.isRunning(), false);
  assert.equal(fake.track.stopped, true);
  assert.equal(instances[0].disconnectedSources, 1);
  assert.equal(instances[0].disconnectedAnalysers, 1);
  assert.equal(instances[0].closeCalls, 1);
});

test('AudioLipSyncAnalyzer retries ctx.resume() after getUserMedia when pre-permission resume stays suspended (Desktop Pet IPC)', async () => {
  let micGranted = false;
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'suspended',
    onResume(ctx) {
      if (micGranted) {
        ctx.state = 'running';
      }
      return Promise.resolve();
    },
  });

  const fake = createFakeStream();
  const analyzer = new AudioLipSyncAnalyzer({
    audioContextCtor: MockAudioContext,
    audioResumeTimeoutMs: 40,
    resumeRetryCooldownMs: 0,
    getUserMedia: async () => {
      micGranted = true;
      return fake.stream;
    },
  });

  await analyzer.start();
  assert.equal(instances.length, 1);
  assert.equal(instances[0].resumeCalls, 2);
  assert.equal(instances[0].state, 'running');
  assert.equal(analyzer.isRunning(), true);

  // Mid-session interruption (e.g. iOS audio interruption): getMouthOpen() triggers a deduplicated resume
  instances[0].state = 'suspended';
  assert.equal(analyzer.getMouthOpen(), 0);
  assert.equal(instances[0].resumeCalls, 3);
  assert.equal(instances[0].state, 'running');

  analyzer.stop();
});

test('AudioLipSyncAnalyzer throttles suspended getMouthOpen() resume retries and avoids duplicating hanging start() resume', async () => {
  // 1. Settling-but-still-suspended resume must respect cooldown instead of spamming at 60 Hz
  const originalNow = performance.now;
  let mockNow = 10_000;
  performance.now = () => mockNow;
  try {
    const throttled = createMockAudioContextHarness({
      initialState: 'suspended',
      keepSuspendedOnResume: true,
    });
    const fake = createFakeStream();
    const analyzer = new AudioLipSyncAnalyzer({
      audioContextCtor: throttled.MockAudioContext,
      audioResumeTimeoutMs: 25,
      resumeRetryCooldownMs: 1_000,
      getUserMedia: async () => fake.stream,
    });

    await analyzer.start();
    // start() tried pre-getUserMedia + post-getUserMedia (both settled while suspended)
    assert.equal(throttled.instances[0].resumeCalls, 2);

    // Rapid 60 Hz polls within cooldown must not spam ctx.resume()
    for (let i = 0; i < 10; i++) {
      mockNow += 16;
      assert.equal(analyzer.getMouthOpen(), 0);
    }
    assert.equal(throttled.instances[0].resumeCalls, 2);

    // Once cooldown elapses, a single retry is triggered
    mockNow += 1_000;
    assert.equal(analyzer.getMouthOpen(), 0);
    assert.equal(throttled.instances[0].resumeCalls, 3);
    analyzer.stop();
  } finally {
    performance.now = originalNow;
  }

  // 2. While start()'s resume is still hanging in-flight, getMouthOpen() must not start duplicate resumes
  const hanging = createMockAudioContextHarness({
    initialState: 'suspended',
    hangResume: true,
  });
  const fake2 = createFakeStream();
  const analyzer2 = new AudioLipSyncAnalyzer({
    audioContextCtor: hanging.MockAudioContext,
    audioResumeTimeoutMs: 20,
    resumeRetryCooldownMs: 0,
    getUserMedia: async () => fake2.stream,
  });
  await analyzer2.start();
  // start() tries once before getUserMedia and once after capture grant within one timeout window
  assert.equal(hanging.instances[0].resumeCalls, 2);
  assert.equal(analyzer2.getMouthOpen(), 0);
  assert.equal(analyzer2.getMouthOpen(), 0);
  assert.equal(hanging.instances[0].resumeCalls, 2);
  analyzer2.stop();
});

test('AudioLipSyncAnalyzer unlocks immediately after getUserMedia even when pre-permission resume parked (Desktop Pet IPC)', async () => {
  let micGranted = false;
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'suspended',
    onResume(ctx) {
      if (!micGranted) {
        // Real Chromium/Safari autoplay policy parks resume() outside a user gesture
        return new Promise(() => {});
      }
      ctx.state = 'running';
      return Promise.resolve();
    },
  });

  const fake = createFakeStream();
  const analyzer = new AudioLipSyncAnalyzer({
    audioContextCtor: MockAudioContext,
    audioResumeTimeoutMs: 5_000,
    getUserMedia: async () => {
      micGranted = true;
      return fake.stream;
    },
  });

  const t0 = performance.now();
  await analyzer.start();
  assert.ok(performance.now() - t0 < 250, 'post-getUserMedia resume should unlock immediately without waiting on parked initial resume');
  assert.equal(instances[0].resumeCalls, 2);
  assert.equal(instances[0].state, 'running');
  assert.equal(analyzer.isRunning(), true);
  analyzer.stop();
});

test('AudioLipSyncAnalyzer attaches a gesture unlock fallback when start() times out suspended and cleans up listeners on unlock/stop', async () => {
  const listeners = new Map();
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prevWindow = globalThis.window;
  globalThis.window = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
  };

  try {
    let gesturePhase = false;
    const { MockAudioContext, instances } = createMockAudioContextHarness({
      initialState: 'suspended',
      onResume(ctx) {
        if (!gesturePhase) {
          return new Promise(() => {});
        }
        ctx.state = 'running';
        return Promise.resolve();
      },
      fillSamples(buf) {
        for (let i = 0; i < buf.length; i++) {
          buf[i] = i % 2 === 0 ? 188 : 68;
        }
      },
    });

    const fake = createFakeStream();
    const analyzer = new AudioLipSyncAnalyzer({
      audioContextCtor: MockAudioContext,
      audioResumeTimeoutMs: 20,
      getUserMedia: async () => fake.stream,
    });

    await analyzer.start();
    assert.equal(instances[0].state, 'suspended');
    assert.equal(listeners.get('pointerdown')?.size, 1);
    assert.equal(listeners.get('touchend')?.size, 1);
    assert.equal(listeners.get('keydown')?.size, 1);

    // Held-key repeat events are not user activation gestures and must be ignored
    const callsBeforeRepeat = instances[0].resumeCalls;
    for (const fn of [...listeners.get('keydown')]) {
      fn({ type: 'keydown', repeat: true });
    }
    assert.equal(instances[0].resumeCalls, callsBeforeRepeat);

    // Next user interaction unlocks AudioContext and removes all window gesture listeners
    gesturePhase = true;
    for (const fn of [...listeners.get('pointerdown')]) {
      fn({ type: 'pointerdown' });
    }
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(instances[0].state, 'running');
    assert.equal(listeners.get('pointerdown')?.size, 0);
    assert.equal(listeners.get('touchend')?.size, 0);
    assert.equal(listeners.get('keydown')?.size, 0);
    assert.ok(analyzer.getMouthOpen() > 0.3);
    analyzer.stop();

    // Also verify stop() detaches gesture listeners when never unlocked
    gesturePhase = false;
    const fake2 = createFakeStream();
    const analyzer2 = new AudioLipSyncAnalyzer({
      audioContextCtor: MockAudioContext,
      audioResumeTimeoutMs: 20,
      getUserMedia: async () => fake2.stream,
    });
    await analyzer2.start();
    assert.equal(listeners.get('pointerdown')?.size, 1);
    analyzer2.stop();
    assert.equal(listeners.get('pointerdown')?.size, 0);
    assert.equal(listeners.get('touchend')?.size, 0);
    assert.equal(listeners.get('keydown')?.size, 0);
  } finally {
    if (hadWindow) globalThis.window = prevWindow;
    else delete globalThis.window;
  }
});

test('AudioLipSyncAnalyzer stop() and track ended interrupt waitForResume immediately without leaking', async () => {
  // 1. Explicit stop() while start() is waiting on a long hanging resume settles immediately
  const hangingStop = createMockAudioContextHarness({
    initialState: 'suspended',
    hangResume: true,
  });
  const fake1 = createFakeStream();
  const analyzer1 = new AudioLipSyncAnalyzer({
    audioContextCtor: hangingStop.MockAudioContext,
    audioResumeTimeoutMs: 5_000,
    getUserMedia: async () => fake1.stream,
  });

  const t0 = performance.now();
  const startPromise1 = analyzer1.start();
  await Promise.resolve();
  await Promise.resolve();
  analyzer1.stop();
  await startPromise1;
  assert.ok(performance.now() - t0 < 250, 'stop() should unblock waitForResume immediately');
  assert.equal(analyzer1.isRunning(), false);
  assert.equal(fake1.track.stopped, true);
  assert.equal(hangingStop.instances[0].closeCalls, 1);

  // 2. Track ended while waiting on resume fires onEnded once and settles start() immediately
  const hangingEnded = createMockAudioContextHarness({
    initialState: 'suspended',
    hangResume: true,
  });
  const fake2 = createFakeStream();
  let endedCount = 0;
  const analyzer2 = new AudioLipSyncAnalyzer({
    audioContextCtor: hangingEnded.MockAudioContext,
    audioResumeTimeoutMs: 5_000,
    getUserMedia: async () => fake2.stream,
  });

  const t1 = performance.now();
  const startPromise2 = analyzer2.start(() => {
    endedCount += 1;
  });
  await Promise.resolve();
  await Promise.resolve();
  fake2.track.emitEnded();
  await startPromise2;
  assert.ok(performance.now() - t1 < 250, 'track ended should unblock waitForResume immediately');
  assert.equal(endedCount, 1);
  assert.equal(analyzer2.isRunning(), false);
  assert.equal(fake2.track.stopped, true);
  assert.equal(hangingEnded.instances[0].closeCalls, 1);
});

test('AudioLipSyncAnalyzer bounds hanging resume(), cleans up on getUserMedia failure, and handles stop() during pending start', async () => {
  // 1. Hanging resume() completes within one bounded timeout window (never hangs start())
  const hanging = createMockAudioContextHarness({
    initialState: 'suspended',
    hangResume: true,
  });
  const fake1 = createFakeStream();
  const analyzer1 = new AudioLipSyncAnalyzer({
    audioContextCtor: hanging.MockAudioContext,
    audioResumeTimeoutMs: 30,
    getUserMedia: async () => fake1.stream,
  });
  const t0 = performance.now();
  await analyzer1.start();
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 250, `hanging resume should finish within bounded timeout, took ${elapsed}ms`);
  assert.equal(hanging.instances[0].resumeCalls, 2);
  analyzer1.stop();
  assert.equal(hanging.instances[0].closeCalls, 1);

  // 2. getUserMedia() rejection closes the pre-created AudioContext (zero leak)
  const failing = createMockAudioContextHarness({ initialState: 'suspended' });
  const analyzer2 = new AudioLipSyncAnalyzer({
    audioContextCtor: failing.MockAudioContext,
    audioResumeTimeoutMs: 30,
    getUserMedia: async () => {
      throw new Error('NotAllowedError');
    },
  });
  await assert.rejects(() => analyzer2.start(), /NotAllowedError/);
  assert.equal(failing.instances.length, 1);
  assert.equal(failing.instances[0].closeCalls, 1);
  assert.equal(analyzer2.isRunning(), false);

  // 3. stop() during pending getUserMedia() closes ctx immediately and stops late-arriving tracks
  const cancelled = createMockAudioContextHarness({ initialState: 'suspended' });
  let resolveLateMic;
  const lateFake = createFakeStream();
  const analyzer3 = new AudioLipSyncAnalyzer({
    audioContextCtor: cancelled.MockAudioContext,
    audioResumeTimeoutMs: 30,
    getUserMedia: () =>
      new Promise((resolve) => {
        resolveLateMic = () => resolve(lateFake.stream);
      }),
  });
  const pendingStart = analyzer3.start();
  analyzer3.stop();
  assert.equal(cancelled.instances[0].closeCalls, 1);
  resolveLateMic();
  await pendingStart;
  assert.equal(lateFake.track.stopped, true);
  assert.equal(analyzer3.isRunning(), false);

  // 4. Stale rejection from a superseded start() must not tear down a newer active session
  const concurrent = createMockAudioContextHarness({ initialState: 'suspended' });
  let rejectFirstMic;
  const secondFake = createFakeStream();
  let gumAttempt = 0;
  const analyzer4 = new AudioLipSyncAnalyzer({
    audioContextCtor: concurrent.MockAudioContext,
    audioResumeTimeoutMs: 30,
    getUserMedia: () => {
      gumAttempt += 1;
      if (gumAttempt === 1) {
        return new Promise((_resolve, reject) => {
          rejectFirstMic = () => reject(new Error('StalePermissionError'));
        });
      }
      return Promise.resolve(secondFake.stream);
    },
  });
  const firstStart = analyzer4.start();
  const secondStart = analyzer4.start();
  await secondStart;
  assert.equal(analyzer4.isRunning(), true);
  assert.equal(concurrent.instances.length, 2);
  assert.equal(concurrent.instances[0].closeCalls, 1);
  assert.equal(concurrent.instances[1].closeCalls, 0);

  rejectFirstMic();
  await assert.rejects(() => firstStart, /StalePermissionError/);
  assert.equal(analyzer4.isRunning(), true);
  assert.equal(secondFake.track.stopped, false);
  assert.equal(concurrent.instances[1].closeCalls, 0);
  analyzer4.stop();
  assert.equal(concurrent.instances[1].closeCalls, 1);
});

test('AudioLipSyncAnalyzer falls back to global webkitAudioContext when AudioContext is absent', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'suspended',
  });
  const hadAudioContext = Object.prototype.hasOwnProperty.call(globalThis, 'AudioContext');
  const hadWebkit = Object.prototype.hasOwnProperty.call(globalThis, 'webkitAudioContext');
  const prevAudioContext = globalThis.AudioContext;
  const prevWebkit = globalThis.webkitAudioContext;

  globalThis.AudioContext = undefined;
  globalThis.webkitAudioContext = MockAudioContext;
  try {
    const fake = createFakeStream();
    const analyzer = new AudioLipSyncAnalyzer({
      audioResumeTimeoutMs: 30,
      getUserMedia: async () => fake.stream,
    });
    await analyzer.start();
    assert.equal(instances.length, 1);
    assert.equal(instances[0].state, 'running');
    assert.equal(analyzer.isRunning(), true);
    analyzer.stop();
    assert.equal(instances[0].closeCalls, 1);
  } finally {
    if (hadAudioContext) globalThis.AudioContext = prevAudioContext;
    else delete globalThis.AudioContext;
    if (hadWebkit) globalThis.webkitAudioContext = prevWebkit;
    else delete globalThis.webkitAudioContext;
  }
});
