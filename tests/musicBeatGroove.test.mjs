import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyBeatGrooveToParams,
  BeatGrooveProcessor,
  classifyPlaybackError,
  DEFAULT_BEAT_GROOVE_SETTINGS,
  foldBpmToHumanGroove,
  isCurrentAudioEventForSource,
  isDefaultBeatGrooveSettings,
  MusicBeatGrooveController,
  normalizeBeatGrooveSettings,
  resolveFaceTrackingActive,
  resolveModeGrooveScale,
  shouldAutoResumeOnGesture,
  ZERO_BEAT_GROOVE_SAMPLE,
} from '../src/engine/musicBeatGroove.ts';

const SAMPLE_RATE = 48000;
const FFT_SIZE = 2048;
const BIN_COUNT = FFT_SIZE / 2;

function createSyntheticSpectrum(kickLevel, midLevel = 0.08, highLevel = 0.05) {
  const spec = new Uint8Array(BIN_COUNT);
  const binHz = SAMPLE_RATE / FFT_SIZE;
  const kickLo = Math.max(1, Math.floor(42 / binHz));
  const kickHi = Math.min(BIN_COUNT - 1, Math.ceil(150 / binHz));
  const midLo = Math.max(kickHi + 1, Math.floor(200 / binHz));
  const midHi = Math.min(BIN_COUNT - 1, Math.ceil(1800 / binHz));
  const highLo = Math.max(midHi + 1, Math.floor(2800 / binHz));
  const highHi = Math.min(BIN_COUNT - 1, Math.ceil(7500 / binHz));

  const kByte = Math.round(Math.max(0, Math.min(1, kickLevel)) * 255);
  const mByte = Math.round(Math.max(0, Math.min(1, midLevel)) * 255);
  const hByte = Math.round(Math.max(0, Math.min(1, highLevel)) * 255);

  for (let i = kickLo; i <= kickHi; i++) spec[i] = kByte;
  for (let i = midLo; i <= midHi; i++) spec[i] = mByte;
  for (let i = highLo; i <= highHi; i++) spec[i] = hByte;
  return spec;
}

function simulateTrack(proc, bpm, durationSec, fps, levelScale = 1, jitter = false) {
  const beatPeriod = 60 / bpm;
  let elapsed = 0;
  let frame = 0;
  let last = ZERO_BEAT_GROOVE_SAMPLE;
  let maxAbsY = 0;
  let maxAbsBodyX = 0;

  while (elapsed < durationSec) {
    const baseDt = 1 / fps;
    const dt = jitter ? baseDt * (frame % 7 === 0 ? 2.1 : frame % 5 === 0 ? 0.65 : 1) : baseDt;
    elapsed += dt;
    frame++;
    const phaseInBeat = (elapsed % beatPeriod) / beatPeriod;
    const kickEnv = phaseInBeat < 0.14 ? Math.exp(-phaseInBeat * 22) : 0.04;
    const spec = createSyntheticSpectrum(
      Math.min(1, (0.14 + kickEnv * 0.84) * levelScale),
      Math.min(1, (0.16 + kickEnv * 0.35) * levelScale),
      Math.min(1, (0.09 + kickEnv * 0.22) * levelScale)
    );
    last = proc.step(spec, SAMPLE_RATE, FFT_SIZE, dt, true, 1.0);
    maxAbsY = Math.max(maxAbsY, Math.abs(last.angleY));
    maxAbsBodyX = Math.max(maxAbsBodyX, Math.abs(last.bodyAngleX));
  }
  return { last, maxAbsY, maxAbsBodyX };
}

function createMockAudioContextClass({ initialState = 'suspended', failCreateSource = false } = {}) {
  const instances = [];
  class MockAudioContext {
    constructor() {
      this.state = initialState;
      this.sampleRate = SAMPLE_RATE;
      this.destination = { id: 'dest' };
      this.resumeCalls = 0;
      this.getByteFrequencyDataCalls = 0;
      this.fillSpectrum = null;
      instances.push(this);
    }
    createAnalyser() {
      const ctx = this;
      return {
        fftSize: FFT_SIZE,
        frequencyBinCount: BIN_COUNT,
        smoothingTimeConstant: 0.5,
        minDecibels: -85,
        maxDecibels: -18,
        connect() {},
        getByteFrequencyData(arr) {
          ctx.getByteFrequencyDataCalls++;
          if (ctx.fillSpectrum) {
            ctx.fillSpectrum(arr);
          } else {
            arr.fill(180);
          }
        },
      };
    }
    createMediaElementSource() {
      if (failCreateSource) throw new Error('Audio graph blocked');
      return { connect() {} };
    }
    resume() {
      this.resumeCalls++;
      return new Promise((resolve) => {
        setTimeout(() => {
          if (this.state !== 'closed') this.state = 'running';
          resolve();
        }, 5);
      });
    }
  }
  return { MockAudioContext, instances };
}

function createMockAudioEl(overrides = {}) {
  return {
    paused: false,
    ended: false,
    readyState: 4,
    error: null,
    ...overrides,
  };
}

function createZeroWorkingParams() {
  return {
    ParamAngleX: 0,
    ParamAngleY: 0,
    ParamAngleZ: 0,
    ParamBodyAngleX: 0,
    ParamBodyAngleY: 0,
    ParamBodyAngleZ: 0,
    ParamBreath: 0,
    ParamArmL: 0,
    ParamArmR: 0,
    ParamEyeBallX: 0,
    ParamEyeBallY: 0,
    ParamEyeLSmile: 0,
    ParamEyeRSmile: 0,
    ParamCheek: 0,
  };
}

test('foldBpmToHumanGroove folds extreme tempos into [76, 152]', () => {
  assert.equal(foldBpmToHumanGroove(60), 120);
  assert.equal(foldBpmToHumanGroove(240), 120);
  assert.equal(foldBpmToHumanGroove(128), 128);
  assert.equal(foldBpmToHumanGroove(Number.NaN), 112);
});

test('BPM estimation stays accurate across 24, 30, 60, 90, 120, 144 fps and frame drops', () => {
  const cases = [
    { bpm: 120, fps: 24 },
    { bpm: 120, fps: 30 },
    { bpm: 120, fps: 60 },
    { bpm: 120, fps: 90 },
    { bpm: 120, fps: 120 },
    { bpm: 120, fps: 144 },
    { bpm: 100, fps: 144 },
    { bpm: 126, fps: 24 },
    { bpm: 118, fps: 60, jitter: true },
  ];

  for (const c of cases) {
    const proc = new BeatGrooveProcessor();
    const { last, maxAbsY } = simulateTrack(proc, c.bpm, 12, c.fps, 1.0, Boolean(c.jitter));
    const detected = last.detectedBpm;
    assert.ok(
      Math.abs(detected - c.bpm) <= 4,
      `Expected ~${c.bpm} BPM at ${c.fps} fps${c.jitter ? ' (jitter)' : ''}, got ${detected}`
    );
    assert.ok(maxAbsY > 1.0, `Expected visible head groove at ${c.fps} fps`);
  }
});

test('24 fps multi-hop silence crossing LONG_SILENCE_RESET_SEC does not throw and settles cleanly', () => {
  const proc = new BeatGrooveProcessor();
  simulateTrack(proc, 120, 6, 24, 1.0);
  assert.ok(proc.getDetectedBpm() > 0);

  const silenceSpec = new Uint8Array(BIN_COUNT);
  let last = ZERO_BEAT_GROOVE_SAMPLE;
  assert.doesNotThrow(() => {
    for (let i = 0; i < 80; i++) {
      last = proc.step(silenceSpec, SAMPLE_RATE, FFT_SIZE, 1 / 24, true, 1.0);
    }
  });
  assert.equal(last.detectedBpm, 0);
  assert.ok(Math.abs(last.angleY) < 0.05);
  assert.ok(Math.abs(last.bodyAngleX) < 0.05);

  // Music returning after long silence recovers cleanly without crashing
  const recovered = simulateTrack(proc, 104, 8, 24, 1.0);
  assert.ok(Math.abs(recovered.last.detectedBpm - 104) <= 5);
});

test('silence stops predictive nodding while preserving gentle low-volume music', () => {
  const proc = new BeatGrooveProcessor();
  const active = simulateTrack(proc, 124, 7, 60, 1.0);
  assert.ok(active.maxAbsY > 2.0);
  assert.ok(active.last.detectedBpm > 0);

  const zeroSpec = new Uint8Array(BIN_COUNT);
  let last = active.last;
  for (let i = 0; i < 150; i++) {
    last = proc.step(zeroSpec, SAMPLE_RATE, FFT_SIZE, 1 / 60, true, 1.0);
  }
  assert.equal(last.detectedBpm, 0);
  assert.ok(Math.abs(last.angleY) < 0.02);
  assert.ok(Math.abs(last.bodyAngleX) < 0.02);

  // Gentle music (low but clearly audible) still produces restrained motion
  const quietProc = new BeatGrooveProcessor();
  const quiet = simulateTrack(quietProc, 108, 6, 60, 0.25);
  assert.ok(quiet.maxAbsY > 0.35, `Expected gentle motion on quiet music, got ${quiet.maxAbsY}`);
});

test('seek/replace reset(true) clears stale BPM/phase without snapping motion', () => {
  const proc = new BeatGrooveProcessor();
  const trackA = simulateTrack(proc, 128, 7, 60, 1.0);
  assert.ok(Math.abs(trackA.last.detectedBpm - 128) <= 4);

  proc.reset(true);
  assert.equal(proc.getDetectedBpm(), 0);

  const trackB = simulateTrack(proc, 92, 8, 60, 1.0);
  assert.ok(
    Math.abs(trackB.last.detectedBpm - 92) <= 4,
    `Expected clean 92 BPM after reset, got ${trackB.last.detectedBpm}`
  );
});

test('face tracking with overlay disabled hard-blocks ALL groove writes on Frame 1', () => {
  const proc = new BeatGrooveProcessor();
  const strong = simulateTrack(proc, 124, 6, 60, 1.0);
  assert.ok(Math.abs(strong.last.angleY) > 0.5 || Math.abs(strong.last.bodyAngleX) > 0.5);

  const settingsOff = normalizeBeatGrooveSettings({ allowDuringFaceTracking: false, intensity: 1.4 });
  const working = createZeroWorkingParams();
  working.ParamAngleX = 11.5;
  working.ParamAngleY = -4.2;
  working.ParamEyeBallX = 0.3;
  const snapshot = { ...working };

  const applied = applyBeatGrooveToParams(working, strong.last, {
    faceTrackingActive: true,
    settings: settingsOff,
  });
  assert.equal(applied, false);
  assert.deepEqual(working, snapshot);
});

test('disabling groove -> pause -> play still resumes bound AudioContext with 0 spectrum reads', async () => {
  const prevAudioContext = globalThis.AudioContext;
  const { MockAudioContext, instances } = createMockAudioContextClass({ initialState: 'running' });
  globalThis.AudioContext = MockAudioContext;

  try {
    const controller = new MusicBeatGrooveController();
    const audioEl = createMockAudioEl({ paused: false });

    // 1. User enables groove & plays: binds MediaElementAudioSource once
    assert.equal(controller.attach(audioEl), true);
    assert.equal(instances.length, 1);
    controller.sample(1 / 60, true, 1.0);
    assert.equal(controller.getAnalysisStats().spectrumReads, 1);

    // 2. User disables groove & pauses; browser or OS suspends the AudioContext
    audioEl.paused = true;
    instances[0].state = 'suspended';
    controller.resetTrack(true);
    for (let i = 0; i < 60; i++) controller.sample(1 / 60, false, 0);
    controller.resetAnalysisStats();

    // 3. User hits Play while groove stays OFF: resumeIfNeeded() must still wake AudioContext!
    audioEl.paused = false;
    controller.resumeIfNeeded();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(instances[0].state, 'running');

    // And while groove is OFF, sampling performs strictly 0 spectrum reads
    for (let i = 0; i < 30; i++) {
      const s = controller.sample(1 / 60, false, 1.0);
      assert.equal(s, ZERO_BEAT_GROOVE_SAMPLE);
    }
    const stats = controller.getAnalysisStats();
    assert.equal(stats.spectrumReads, 0);
    assert.equal(stats.autocorrRuns, 0);
    assert.equal(stats.ctxState, 'running');
  } finally {
    globalThis.AudioContext = prevAudioContext;
  }
});

test('strictly zero spectrum reads & autocorrelation across all 6 idle states', () => {
  const prevAudioContext = globalThis.AudioContext;
  const { MockAudioContext } = createMockAudioContextClass({ initialState: 'running' });
  globalThis.AudioContext = MockAudioContext;

  try {
    // 1. Never loaded
    const unattached = new MusicBeatGrooveController();
    for (let i = 0; i < 20; i++) unattached.sample(1 / 60, true, 1.0);
    assert.equal(unattached.getAnalysisStats().spectrumReads, 0);
    assert.equal(unattached.getAnalysisStats().autocorrRuns, 0);

    const controller = new MusicBeatGrooveController();
    const audioEl = createMockAudioEl();
    controller.attach(audioEl);

    const idleMutations = [
      () => { audioEl.paused = true; },
      () => { audioEl.paused = false; audioEl.ended = true; },
      () => { audioEl.ended = false; audioEl.error = { code: 4 }; },
      () => { audioEl.error = null; audioEl.readyState = 0; },
    ];
    for (const mutate of idleMutations) {
      mutate();
      controller.resetAnalysisStats();
      for (let i = 0; i < 30; i++) controller.sample(1 / 60, true, 1.0);
      assert.equal(controller.getAnalysisStats().spectrumReads, 0);
      assert.equal(controller.getAnalysisStats().autocorrRuns, 0);
    }

    // 6. Playing normally, but groove toggle is OFF
    audioEl.readyState = 4;
    controller.resetAnalysisStats();
    for (let i = 0; i < 30; i++) controller.sample(1 / 60, false, 1.0);
    assert.equal(controller.getAnalysisStats().spectrumReads, 0);
    assert.equal(controller.getAnalysisStats().autocorrRuns, 0);
  } finally {
    globalThis.AudioContext = prevAudioContext;
  }
});

test('WeakMap reuse, closed AudioContext quarantine, and init failure isolation', () => {
  const prevAudioContext = globalThis.AudioContext;
  const { MockAudioContext, instances } = createMockAudioContextClass({ initialState: 'running' });
  globalThis.AudioContext = MockAudioContext;

  try {
    const sharedAudio = createMockAudioEl();
    const c1 = new MusicBeatGrooveController();
    const c2 = new MusicBeatGrooveController();
    assert.equal(c1.attach(sharedAudio), true);
    assert.equal(c2.attach(sharedAudio), true);
    assert.equal(instances.length, 1, 'Expected cached audio graph reuse via WeakMap');

    // Closed AudioContext is quarantined instead of throwing
    instances[0].state = 'closed';
    assert.equal(c1.attach(sharedAudio), false);
    assert.equal(c1.attach(sharedAudio), false);
  } finally {
    globalThis.AudioContext = prevAudioContext;
  }

  // Init failure quarantines element cleanly
  const { MockAudioContext: FailingCtx } = createMockAudioContextClass({ failCreateSource: true });
  globalThis.AudioContext = FailingCtx;
  try {
    const brokenAudio = createMockAudioEl();
    const c = new MusicBeatGrooveController();
    assert.equal(c.attach(brokenAudio), false);
    assert.equal(c.attach(brokenAudio), false);
  } finally {
    globalThis.AudioContext = prevAudioContext;
  }
});

test('playback error classification, gesture auto-resume guard, late events, and lean settings', () => {
  assert.equal(classifyPlaybackError({ name: 'AbortError' }, false), 'abort');
  assert.equal(classifyPlaybackError({ name: 'NotAllowedError' }, true), 'autoplay-blocked');
  assert.equal(classifyPlaybackError({ name: 'NotAllowedError' }, false), 'fatal');
  assert.equal(classifyPlaybackError(new Error('decode failed'), true), 'fatal');

  // Clicking MusicPlayerBar Play button must NOT be hijacked by global onGesture
  assert.equal(
    shouldAutoResumeOnGesture({
      pendingAutoResume: true,
      musicChoice: 'default',
      audioPaused: true,
      insideMusicControl: true,
    }),
    false
  );
  assert.equal(
    shouldAutoResumeOnGesture({
      pendingAutoResume: true,
      musicChoice: 'default',
      audioPaused: true,
      insideMusicControl: false,
    }),
    true
  );
  assert.equal(
    shouldAutoResumeOnGesture({
      pendingAutoResume: false,
      musicChoice: 'default',
      audioPaused: true,
      insideMusicControl: false,
    }),
    false
  );

  assert.equal(isCurrentAudioEventForSource('off', 'a.m4a', 'a.m4a'), false);
  assert.equal(isCurrentAudioEventForSource('custom', 'blob:new', 'blob:old'), false);
  assert.equal(isCurrentAudioEventForSource('custom', 'blob:new', 'blob:new'), true);

  const normalized = normalizeBeatGrooveSettings({ intensity: 99, allowDuringFaceTracking: false });
  assert.equal(normalized.intensity, 1.6);
  assert.equal(normalized.allowDuringFaceTracking, false);
  assert.equal(isDefaultBeatGrooveSettings(DEFAULT_BEAT_GROOVE_SETTINGS), true);
  assert.equal(isDefaultBeatGrooveSettings(normalized), false);

  assert.equal(
    resolveFaceTrackingActive({
      trackingMode: 'webcam',
      mockTrackingActive: false,
      webcamRunning: false,
      iphoneReceiving: false,
    }),
    false
  );
  assert.equal(
    resolveFaceTrackingActive({
      trackingMode: 'webcam',
      mockTrackingActive: true,
      webcamRunning: false,
      iphoneReceiving: false,
    }),
    true
  );
  assert.ok(
    resolveModeGrooveScale('webcam', true, DEFAULT_BEAT_GROOVE_SETTINGS) <
      resolveModeGrooveScale('cursor', false, DEFAULT_BEAT_GROOVE_SETTINGS)
  );
});
