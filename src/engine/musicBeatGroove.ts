/**
 * Real-time Musical Beat Detection & Organic Live2D Groove Engine (Stage 1).
 *
 * Pure client-side Web Audio DSP (zero runtime dependencies, zero external network requests):
 * - Fixed 50 Hz (20 ms hop) spectral-flux & comb-filter autocorrelation BPM engine
 *   decoupled from display refresh rate (consistent across 24–144+ fps and frame drops)
 * - Soft phase-locked loop (PLL) driving half-time torso sway and 1x BPM head/eye bounce
 *   through softly underdamped 2nd-order elastic springs (zeta ~0.64)
 * - Auto-calibrating linear-power dynamics for quiet verse vs. energetic chorus contrast
 * - True-silence detection with hysteresis (stops predictive nodding on silence while
 *   preserving gentle motion on quiet music)
 * - Strictly zero spectrum reads & zero autocorrelation when paused, stopped, ended,
 *   errored, disabled, or blocked during face tracking
 */

import type { ParamValues } from '../types/live2d';

export interface BeatGrooveSettings {
  /** Overall groove amplitude multiplier (0.2..1.6, default 1.0). */
  intensity: number;
  /** Whether beat groove motion may blend on top of active webcam / iPhone face tracking. */
  allowDuringFaceTracking: boolean;
}

export const DEFAULT_BEAT_GROOVE_SETTINGS: Readonly<BeatGrooveSettings> = {
  intensity: 1.0,
  allowDuringFaceTracking: true,
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function normalizeBeatGrooveSettings(
  raw?: Partial<BeatGrooveSettings> | null
): BeatGrooveSettings {
  const d = DEFAULT_BEAT_GROOVE_SETTINGS;
  return {
    intensity:
      typeof raw?.intensity === 'number' && Number.isFinite(raw.intensity)
        ? Math.round(clamp(raw.intensity, 0.2, 1.6) * 20) / 20
        : d.intensity,
    allowDuringFaceTracking:
      typeof raw?.allowDuringFaceTracking === 'boolean'
        ? raw.allowDuringFaceTracking
        : d.allowDuringFaceTracking,
  };
}

export function isDefaultBeatGrooveSettings(s: BeatGrooveSettings): boolean {
  const d = DEFAULT_BEAT_GROOVE_SETTINGS;
  return (
    Math.abs(s.intensity - d.intensity) < 0.01 &&
    s.allowDuringFaceTracking === d.allowDuringFaceTracking
  );
}

/** Single source of truth for whether live face tracking is active (shared by RAF loop & UI). */
export function resolveFaceTrackingActive(input: {
  trackingMode: string;
  mockTrackingActive: boolean;
  webcamRunning: boolean;
  iphoneReceiving: boolean;
}): boolean {
  return (
    input.trackingMode === 'webcam' &&
    Boolean(input.mockTrackingActive || input.webcamRunning || input.iphoneReceiving)
  );
}

export interface BeatGrooveSample {
  angleX: number;
  angleY: number;
  angleZ: number;
  bodyAngleX: number;
  bodyAngleY: number;
  bodyAngleZ: number;
  breath: number;
  armL: number;
  armR: number;
  eyeBallX: number;
  eyeBallY: number;
  smileBoost: number;
  cheekBoost: number;
  detectedBpm: number;
  beatPulse: number;
  energy: number;
  dynamicsScale: number;
  confidence: number;
}

export interface BeatGrooveAnalysisStats {
  spectrumReads: number;
  processorFrames: number;
  autocorrRuns: number;
  attached: boolean;
  ctxState: string;
}

export const ZERO_BEAT_GROOVE_SAMPLE: Readonly<BeatGrooveSample> = Object.freeze({
  angleX: 0,
  angleY: 0,
  angleZ: 0,
  bodyAngleX: 0,
  bodyAngleY: 0,
  bodyAngleZ: 0,
  breath: 0,
  armL: 0,
  armR: 0,
  eyeBallX: 0,
  eyeBallY: 0,
  smileBoost: 0,
  cheekBoost: 0,
  detectedBpm: 0,
  beatPulse: 0,
  energy: 0,
  dynamicsScale: 1,
  confidence: 0,
});

const WEBCAM_GROOVE_SCALE = 0.35;
const WEBCAM_EYE_GROOVE_SCALE = 0.22;
const DEMO_GROOVE_SCALE = 0.55;

export function resolveModeGrooveScale(
  mode: string,
  faceTrackingActive: boolean,
  settings: BeatGrooveSettings
): number {
  const modeBase = faceTrackingActive
    ? WEBCAM_GROOVE_SCALE
    : mode === 'demo'
      ? DEMO_GROOVE_SCALE
      : 1.0;
  return modeBase * clamp(settings.intensity, 0.2, 1.6);
}

/**
 * Applies beat groove additive offsets onto `working`.
 * Hard-blocks ALL parameter writes on Frame 1 when face tracking disables overlay.
 */
export function applyBeatGrooveToParams(
  working: ParamValues,
  groove: BeatGrooveSample,
  options: {
    faceTrackingActive: boolean;
    settings: BeatGrooveSettings;
  }
): boolean {
  if (options.faceTrackingActive && !options.settings.allowDuringFaceTracking) {
    return false;
  }
  const hasMotion =
    Math.abs(groove.angleX) > 1e-4 ||
    Math.abs(groove.angleY) > 1e-4 ||
    Math.abs(groove.angleZ) > 1e-4 ||
    Math.abs(groove.bodyAngleX) > 1e-4 ||
    Math.abs(groove.bodyAngleY) > 1e-4 ||
    Math.abs(groove.bodyAngleZ) > 1e-4 ||
    Math.abs(groove.eyeBallX) > 1e-4 ||
    Math.abs(groove.eyeBallY) > 1e-4 ||
    Math.abs(groove.breath) > 1e-4 ||
    Math.abs(groove.armL) > 1e-4 ||
    Math.abs(groove.armR) > 1e-4 ||
    Math.abs(groove.smileBoost) > 1e-4 ||
    Math.abs(groove.cheekBoost) > 1e-4;
  if (!hasMotion) return false;

  working.ParamAngleX = clamp(working.ParamAngleX + groove.angleX, -30, 30);
  working.ParamAngleY = clamp(working.ParamAngleY + groove.angleY, -30, 30);
  working.ParamAngleZ = clamp(working.ParamAngleZ + groove.angleZ, -30, 30);
  working.ParamBodyAngleX = clamp(working.ParamBodyAngleX + groove.bodyAngleX, -15, 15);
  working.ParamBodyAngleY = clamp(working.ParamBodyAngleY + groove.bodyAngleY, -10, 10);
  working.ParamBodyAngleZ = clamp(working.ParamBodyAngleZ + groove.bodyAngleZ, -10, 10);
  working.ParamBreath = clamp(working.ParamBreath + groove.breath, 0, 1);
  working.ParamArmL = clamp(working.ParamArmL + groove.armL, -1, 1);
  working.ParamArmR = clamp(working.ParamArmR + groove.armR, -1, 1);

  const eyeMult = options.faceTrackingActive ? WEBCAM_EYE_GROOVE_SCALE : 1.0;
  working.ParamEyeBallX = clamp(working.ParamEyeBallX + groove.eyeBallX * eyeMult, -1, 1);
  working.ParamEyeBallY = clamp(working.ParamEyeBallY + groove.eyeBallY * eyeMult, -1, 1);

  if (!options.faceTrackingActive) {
    working.ParamEyeLSmile = clamp(working.ParamEyeLSmile + groove.smileBoost, 0, 1);
    working.ParamEyeRSmile = clamp(working.ParamEyeRSmile + groove.smileBoost, 0, 1);
    working.ParamCheek = clamp(working.ParamCheek + groove.cheekBoost, 0, 1);
  }

  return true;
}

/** Fold any raw onset BPM by octaves into comfortable song tempo range [76, 152]. */
export function foldBpmToHumanGroove(rawBpm: number): number {
  if (!Number.isFinite(rawBpm) || rawBpm <= 0) return 112;
  let bpm = rawBpm;
  while (bpm < 76) bpm *= 2;
  while (bpm > 152) bpm *= 0.5;
  return clamp(bpm, 76, 152);
}

function phaseErrorToNearestBeat(phase: number): number {
  const nearest = Math.round(phase / Math.PI) * Math.PI;
  let err = nearest - phase;
  while (err > Math.PI * 0.5) err -= Math.PI;
  while (err < -Math.PI * 0.5) err += Math.PI;
  return err;
}

// Fixed 50 Hz audio analysis clock decoupled from display refresh rate (24..144+ fps)
const ANALYSIS_HZ = 50;
const ANALYSIS_HOP_SEC = 1 / ANALYSIS_HZ;
const FLUX_HIST_LEN = 40; // 0.80 s rolling flux window
const ONSET_BUF_LEN = 200; // 4.00 s autocorrelation window
const AUTOCORR_MIN_FILLED = 85; // 1.70 s warm-up
const AUTOCORR_INTERVAL_HOPS = 12; // 0.24 s between autocorrelation searches
const SILENCE_HOLD_SEC = 0.16;
const LONG_SILENCE_RESET_SEC = 1.8;
const PHYSICS_MAX_SUBSTEP_SEC = 0.02;

// Calibrated human groove defaults
const HEAD_NOD_DOWN_MAX = 16;
const HEAD_LIFT_UP_MAX = 6;
const HEAD_TILT_AMP = 7.6;
const EYE_VERTICAL_AMP = 0.48;
const BODY_SWAY_AMP = 6.2;
const ENERGY_CONTRAST = 1.15;

/** Pure DSP + organic motion state machine (decoupled from Web Audio & render FPS). */
export class BeatGrooveProcessor {
  private prevSpectrum: Float32Array | null = null;
  private holdSpectrum: Float32Array | null = null;
  private hasHoldSpectrum = false;
  private analysisAccumSec = 0;
  private hopsSinceAutocorr = 0;

  private readonly fluxHistory = new Float32Array(FLUX_HIST_LEN);
  private fluxHead = 0;
  private fluxFilled = 0;

  private readonly onsetBuf = new Float32Array(ONSET_BUF_LEN);
  private onsetHead = 0;
  private onsetFilled = 0;

  private estimatedBpm = 112;
  private tempoConfidence = 0;
  private lastOnsetSec = -10;
  private analysisElapsedSec = 0;
  private elapsedSec = 0;
  private silenceSec = 10;
  private clearedForLongSilence = true;

  private lastPerceptualPower = 0;
  private lastHighEnergy = 0;

  private fullBeatPhase = 0;
  private lastFullBeatIndex = 0;
  private lastHeavyBeatIndex = 0;

  private powerEnv = 0;
  private songAvgPower = 0;
  private powerPeak = 0;
  private dynamicsScaleEnv = 0.85;
  private activeGate = 0;
  private beatPulseEnv = 0;
  private highShimmerEnv = 0;

  // Softly underdamped 2nd-order elastic bounce springs (zeta ~0.64)
  private nodPos = 0;
  private nodVel = 0;
  private eyeYPos = 0;
  private eyeYVel = 0;
  private bodyBouncePos = 0;
  private bodyBounceVel = 0;
  private swaySmooth = 0;
  private headLagSway = 0;

  private analysisFrames = 0;
  private autocorrRuns = 0;

  public reset(preserveMotionDecay = false): void {
    this.prevSpectrum = null;
    this.holdSpectrum = null;
    this.hasHoldSpectrum = false;
    this.analysisAccumSec = 0;
    this.hopsSinceAutocorr = 0;
    this.fluxHistory.fill(0);
    this.fluxHead = 0;
    this.fluxFilled = 0;
    this.onsetBuf.fill(0);
    this.onsetHead = 0;
    this.onsetFilled = 0;
    this.estimatedBpm = 112;
    this.tempoConfidence = 0;
    this.lastOnsetSec = -10;
    this.analysisElapsedSec = 0;
    this.fullBeatPhase = 0;
    this.lastFullBeatIndex = 0;
    this.lastHeavyBeatIndex = 0;
    this.powerEnv = 0;
    this.songAvgPower = 0;
    this.powerPeak = 0;
    this.dynamicsScaleEnv = 0.85;
    this.beatPulseEnv = 0;
    this.highShimmerEnv = 0;
    this.lastPerceptualPower = 0;
    this.lastHighEnergy = 0;
    this.nodVel = 0;
    this.eyeYVel = 0;
    this.bodyBounceVel = 0;
    this.silenceSec = 10;
    this.clearedForLongSilence = true;

    if (!preserveMotionDecay) {
      this.activeGate = 0;
      this.nodPos = 0;
      this.eyeYPos = 0;
      this.bodyBouncePos = 0;
      this.swaySmooth = 0;
      this.headLagSway = 0;
    }
  }

  public isSettledIdle(): boolean {
    return (
      this.activeGate < 0.001 &&
      Math.abs(this.nodPos) < 0.001 &&
      Math.abs(this.nodVel) < 0.001 &&
      Math.abs(this.eyeYPos) < 0.001 &&
      Math.abs(this.eyeYVel) < 0.001 &&
      Math.abs(this.bodyBouncePos) < 0.001 &&
      Math.abs(this.bodyBounceVel) < 0.001 &&
      Math.abs(this.swaySmooth) < 0.001 &&
      Math.abs(this.headLagSway) < 0.001
    );
  }

  public getDetectedBpm(): number {
    if (this.tempoConfidence < 0.25 || this.activeGate < 0.1 || this.silenceSec >= SILENCE_HOLD_SEC) {
      return 0;
    }
    return Math.round(this.estimatedBpm);
  }

  public getAnalysisFrameCount(): number {
    return this.analysisFrames;
  }

  public getAutocorrRunCount(): number {
    return this.autocorrRuns;
  }

  public resetAnalysisCounters(): void {
    this.analysisFrames = 0;
    this.autocorrRuns = 0;
  }

  private clearAnalysisHistory(): void {
    this.prevSpectrum = null;
    this.holdSpectrum = null;
    this.hasHoldSpectrum = false;
    this.fluxHistory.fill(0);
    this.fluxHead = 0;
    this.fluxFilled = 0;
    this.onsetBuf.fill(0);
    this.onsetHead = 0;
    this.onsetFilled = 0;
    this.hopsSinceAutocorr = 0;
    this.tempoConfidence = 0;
    this.lastOnsetSec = -10;
    this.songAvgPower = 0;
    this.powerPeak = 0;
  }

  private estimateTempoAutocorr(): { bpm: number; strength: number } | null {
    if (this.onsetFilled < AUTOCORR_MIN_FILLED) return null;
    this.autocorrRuns++;

    const N = this.onsetFilled;
    const minLag = Math.max(8, Math.floor((60 / 195) * ANALYSIS_HZ));
    const maxLag = Math.min(Math.floor(N * 0.58), Math.ceil((60 / 60) * ANALYSIS_HZ));
    if (maxLag <= minLag) return null;

    let mean = 0;
    for (let i = 0; i < N; i++) {
      const idx = (this.onsetHead - N + i + ONSET_BUF_LEN) % ONSET_BUF_LEN;
      mean += this.onsetBuf[idx];
    }
    mean /= N;
    if (mean < 0.001) return null;

    let energy0 = 0;
    for (let i = 0; i < N; i++) {
      const idx = (this.onsetHead - N + i + ONSET_BUF_LEN) % ONSET_BUF_LEN;
      const d = this.onsetBuf[idx] - mean;
      energy0 += d * d;
    }
    if (energy0 < 1e-6) return null;

    const scores = new Float32Array(maxLag + 2);
    let bestLag = minLag;
    let bestScore = -1;

    for (let lag = minLag; lag <= maxLag; lag++) {
      let sum = 0;
      const count = N - lag;
      for (let i = 0; i < count; i++) {
        const a = (this.onsetHead - 1 - i + ONSET_BUF_LEN) % ONSET_BUF_LEN;
        const b = (this.onsetHead - 1 - i - lag + ONSET_BUF_LEN) % ONSET_BUF_LEN;
        sum += (this.onsetBuf[a] - mean) * (this.onsetBuf[b] - mean);
      }
      let score = sum / (energy0 * (count / N));
      if (lag * 2 < N - 4) {
        let sum2 = 0;
        const c2 = N - lag * 2;
        for (let i = 0; i < c2; i++) {
          const a = (this.onsetHead - 1 - i + ONSET_BUF_LEN) % ONSET_BUF_LEN;
          const b = (this.onsetHead - 1 - i - lag * 2 + ONSET_BUF_LEN) % ONSET_BUF_LEN;
          sum2 += (this.onsetBuf[a] - mean) * (this.onsetBuf[b] - mean);
        }
        score += 0.35 * (sum2 / (energy0 * (c2 / N)));
      }
      const candBpm = (60 * ANALYSIS_HZ) / lag;
      const prior = Math.exp(-Math.pow((candBpm - 116) / 48, 2));
      score *= 0.8 + 0.2 * prior;
      scores[lag] = score;
      if (score > bestScore) {
        bestScore = score;
        bestLag = lag;
      }
    }

    if (bestScore < 0.14) return null;

    // 3-point parabolic interpolation for sub-hop BPM precision
    let refinedLag = bestLag;
    if (bestLag > minLag && bestLag < maxLag) {
      const yL = scores[bestLag - 1];
      const yC = scores[bestLag];
      const yR = scores[bestLag + 1];
      const denom = yL - 2 * yC + yR;
      if (denom < -1e-6) {
        refinedLag = bestLag + clamp(0.5 * (yL - yR) / denom, -0.5, 0.5);
      }
    }

    const rawBpm = (60 * ANALYSIS_HZ) / refinedLag;
    return {
      bpm: foldBpmToHumanGroove(rawBpm),
      strength: clamp((bestScore - 0.14) / 0.55, 0, 1),
    };
  }

  private processAnalysisHop(
    spec: Float32Array,
    sampleRate: number,
    fftSize: number,
    suppressFlux: boolean
  ): { onsetImpulse: number; clearedHistory: boolean } {
    this.analysisFrames++;
    this.analysisElapsedSec += ANALYSIS_HOP_SEC;

    const binHz = sampleRate / Math.max(256, fftSize);
    const n = spec.length;
    if (!this.prevSpectrum || this.prevSpectrum.length !== n) {
      this.prevSpectrum = new Float32Array(n);
      this.prevSpectrum.set(spec);
    }

    const kickLo = Math.max(1, Math.floor(38 / binHz));
    const kickHi = Math.min(n - 1, Math.ceil(160 / binHz));
    const midLo = Math.max(kickHi + 1, Math.floor(170 / binHz));
    const midHi = Math.min(n - 1, Math.ceil(2200 / binHz));
    const highLo = Math.max(midHi + 1, Math.floor(2400 / binHz));
    const highHi = Math.min(n - 1, Math.ceil(8000 / binHz));

    let kickFlux = 0;
    let midFlux = 0;
    let energySum = 0;
    let peakBin = 0;
    let kickPowSum = 0;
    let midPowSum = 0;
    let highPowSum = 0;
    let highSum = 0;
    let kickCount = 0;
    let midCount = 0;
    let highCount = 0;

    for (let i = kickLo; i <= kickHi; i++) {
      const v = spec[i];
      const diff = v - this.prevSpectrum[i];
      if (!suppressFlux && diff > 0) kickFlux += diff;
      energySum += v;
      if (v > peakBin) peakBin = v;
      kickPowSum += Math.pow(10, (v - 1) * 3.35);
      kickCount++;
      this.prevSpectrum[i] = v;
    }
    for (let i = midLo; i <= midHi; i++) {
      const v = spec[i];
      const diff = v - this.prevSpectrum[i];
      if (!suppressFlux && diff > 0) midFlux += diff;
      energySum += v;
      if (v > peakBin) peakBin = v;
      midPowSum += Math.pow(10, (v - 1) * 3.35);
      midCount++;
      this.prevSpectrum[i] = v;
    }
    for (let i = highLo; i <= highHi; i++) {
      const v = spec[i];
      highSum += v;
      if (v > peakBin) peakBin = v;
      highPowSum += Math.pow(10, (v - 1) * 3.35);
      highCount++;
      this.prevSpectrum[i] = v;
    }

    const normKickFlux = kickCount > 0 ? kickFlux / kickCount : 0;
    const normMidFlux = midCount > 0 ? midFlux / midCount : 0;
    const combinedFlux = suppressFlux ? 0 : normKickFlux * 0.72 + normMidFlux * 0.28;

    const kickPow = kickCount > 0 ? kickPowSum / kickCount : 0;
    const midPow = midCount > 0 ? midPowSum / midCount : 0;
    const highPow = highCount > 0 ? highPowSum / highCount : 0;

    const rawEnergy = kickCount + midCount > 0 ? energySum / (kickCount + midCount) : 0;
    const perceptualPower = kickPow * 0.24 + midPow * 0.42 + highPow * 0.34;
    const highEnergy = highCount > 0 ? highSum / highCount : 0;

    this.lastPerceptualPower = perceptualPower;
    this.lastHighEnergy = highEnergy;

    const instantAudio = rawEnergy > 0.015 || peakBin > 0.055 || perceptualPower > 0.0012;
    if (instantAudio) {
      this.silenceSec = 0;
      this.clearedForLongSilence = false;
    } else {
      this.silenceSec = Math.min(30, this.silenceSec + ANALYSIS_HOP_SEC);
      if (this.silenceSec >= LONG_SILENCE_RESET_SEC && !this.clearedForLongSilence) {
        this.clearAnalysisHistory();
        this.clearedForLongSilence = true;
        return { onsetImpulse: 0, clearedHistory: true };
      }
    }

    const soundPresent = this.silenceSec < SILENCE_HOLD_SEC;

    this.fluxHistory[this.fluxHead] = combinedFlux;
    this.fluxHead = (this.fluxHead + 1) % FLUX_HIST_LEN;
    if (this.fluxFilled < FLUX_HIST_LEN) this.fluxFilled++;

    let fluxMean = 0;
    for (let i = 0; i < this.fluxFilled; i++) fluxMean += this.fluxHistory[i];
    fluxMean /= Math.max(1, this.fluxFilled);

    let fluxVar = 0;
    for (let i = 0; i < this.fluxFilled; i++) {
      const d = this.fluxHistory[i] - fluxMean;
      fluxVar += d * d;
    }
    const fluxStd = Math.sqrt(fluxVar / Math.max(1, this.fluxFilled));

    const onsetVal = soundPresent ? Math.max(0, combinedFlux - fluxMean * 0.92) : 0;
    this.onsetBuf[this.onsetHead] = onsetVal;
    this.onsetHead = (this.onsetHead + 1) % ONSET_BUF_LEN;
    if (this.onsetFilled < ONSET_BUF_LEN) this.onsetFilled++;

    let onsetImpulse = 0;
    const onsetThresh = Math.max(0.016, fluxMean + fluxStd * 1.15);
    const minBeatInterval = clamp((60 / this.estimatedBpm) * 0.56, 0.24, 0.5);
    if (
      soundPresent &&
      combinedFlux > onsetThresh &&
      this.analysisElapsedSec - this.lastOnsetSec >= minBeatInterval
    ) {
      this.lastOnsetSec = this.analysisElapsedSec;
      onsetImpulse = clamp((combinedFlux - fluxMean) / Math.max(0.04, fluxStd * 2.5), 0.3, 1.0);
      const err = phaseErrorToNearestBeat(this.fullBeatPhase);
      this.fullBeatPhase += err * (0.28 + 0.16 * onsetImpulse);
    }

    this.hopsSinceAutocorr++;
    if (soundPresent && this.hopsSinceAutocorr >= AUTOCORR_INTERVAL_HOPS) {
      this.hopsSinceAutocorr = 0;
      const tempo = this.estimateTempoAutocorr();
      if (tempo) {
        const diff = Math.abs(tempo.bpm - this.estimatedBpm);
        const blend = this.tempoConfidence < 0.35 ? 0.45 : diff > 14 ? 0.14 : 0.28;
        this.estimatedBpm += (tempo.bpm - this.estimatedBpm) * blend;
        this.tempoConfidence = clamp(
          this.tempoConfidence + (tempo.strength - this.tempoConfidence) * 0.3,
          0,
          1
        );
      } else {
        this.tempoConfidence = Math.max(0, this.tempoConfidence - 0.08);
      }
    } else if (!soundPresent) {
      this.tempoConfidence = Math.max(0, this.tempoConfidence - ANALYSIS_HOP_SEC * 0.75);
    }

    return { onsetImpulse, clearedHistory: false };
  }

  public step(
    spectrum: Uint8Array | null,
    sampleRate: number,
    fftSize: number,
    dt: number,
    isPlaying: boolean,
    intensity = 1.0
  ): BeatGrooveSample {
    const rawDt = Number.isFinite(dt) && dt > 0 ? dt : 1 / 60;
    const analysisDt = clamp(rawDt, 0.001, 0.25);
    const physDt = clamp(rawDt, 0.001, 0.12);
    this.elapsedSec += physDt;

    const hasValidSpectrum = Boolean(isPlaying && spectrum && spectrum.length > 16);
    let onsetImpulse = 0;

    if (hasValidSpectrum && spectrum) {
      const n = spectrum.length;
      if (!this.holdSpectrum || this.holdSpectrum.length !== n) {
        this.holdSpectrum = new Float32Array(n);
        this.hasHoldSpectrum = false;
      }
      if (!this.hasHoldSpectrum) {
        for (let i = 0; i < n; i++) this.holdSpectrum[i] = spectrum[i] / 255;
        this.hasHoldSpectrum = true;
      } else {
        for (let i = 0; i < n; i++) {
          const v = spectrum[i] / 255;
          if (v > this.holdSpectrum[i]) this.holdSpectrum[i] = v;
        }
      }

      this.analysisAccumSec += analysisDt;
      const hopsToRun = Math.min(8, Math.floor(this.analysisAccumSec / ANALYSIS_HOP_SEC));
      if (hopsToRun > 0) {
        this.analysisAccumSec -= hopsToRun * ANALYSIS_HOP_SEC;
        for (let h = 0; h < hopsToRun; h++) {
          const hopSpec = this.holdSpectrum;
          if (!hopSpec) break;
          const { onsetImpulse: imp, clearedHistory } = this.processAnalysisHop(
            hopSpec,
            sampleRate,
            fftSize,
            h > 0
          );
          if (imp > onsetImpulse) onsetImpulse = imp;
          if (clearedHistory) {
            // Long-silence reset invalidated holdSpectrum; stop further hops in this frame cleanly
            this.analysisAccumSec = 0;
            break;
          }
        }
        this.hasHoldSpectrum = false;
      }
    } else {
      this.hasHoldSpectrum = false;
      this.analysisAccumSec = 0;
      this.lastPerceptualPower = 0;
      this.lastHighEnergy = 0;
      this.silenceSec = Math.min(30, this.silenceSec + analysisDt);
      this.tempoConfidence = Math.max(0, this.tempoConfidence - analysisDt * 0.75);
    }

    const soundPresent = hasValidSpectrum && this.silenceSec < SILENCE_HOLD_SEC;
    const perceptualPower = soundPresent ? this.lastPerceptualPower : 0;
    const highEnergy = soundPresent ? this.lastHighEnergy : 0;

    // Auto-calibrating verse-vs-chorus dynamics envelope
    const envRate = perceptualPower > this.powerEnv ? 1 - Math.exp(-physDt * 9) : 1 - Math.exp(-physDt * 4.5);
    this.powerEnv += (perceptualPower - this.powerEnv) * envRate;
    if (soundPresent) {
      if (this.songAvgPower < 1e-4) {
        this.songAvgPower = Math.max(0.004, perceptualPower);
      } else {
        this.songAvgPower += (perceptualPower - this.songAvgPower) * (1 - Math.exp(-physDt * 0.2));
      }
      if (perceptualPower > this.powerPeak) {
        this.powerPeak += (perceptualPower - this.powerPeak) * (1 - Math.exp(-physDt * 6));
      } else {
        this.powerPeak = Math.max(
          this.songAvgPower * 1.15,
          this.powerPeak * Math.exp(-physDt * 0.045)
        );
      }
    } else {
      this.powerPeak *= Math.exp(-physDt * 0.25);
    }

    const dynDenom = Math.max(0.008, this.powerPeak - 0.0005);
    const normPower = clamp((this.powerEnv - 0.0005) / dynDenom, 0, 1);
    const relRatio = this.songAvgPower > 1e-4 ? this.powerEnv / this.songAvgPower : 1.0;
    const relativeBoost = clamp((relRatio - 0.55) / 1.15, 0, 1);
    const loudness = clamp(normPower * 0.58 + relativeBoost * 0.42, 0, 1);

    const floorScale = clamp(1.0 - 0.52 * ENERGY_CONTRAST, 0.24, 1.0);
    const ceilScale = 1.0 + 0.34 * ENERGY_CONTRAST;
    const targetDynScale = floorScale + (ceilScale - floorScale) * Math.pow(loudness, 1.18);
    this.dynamicsScaleEnv +=
      (targetDynScale - this.dynamicsScaleEnv) * (1 - Math.exp(-physDt * 3.4));
    this.highShimmerEnv += (highEnergy - this.highShimmerEnv) * (1 - Math.exp(-physDt * 6));

    const gateTarget = soundPresent ? clamp(intensity, 0, 1.8) * this.dynamicsScaleEnv : 0;
    const gateTau = gateTarget > this.activeGate ? 0.24 : 0.2;
    this.activeGate += (gateTarget - this.activeGate) * (1 - Math.exp(-physDt / gateTau));

    const effectiveBpm = this.estimatedBpm;
    const fullOmega = (effectiveBpm / 60) * Math.PI;
    let fullBeatHit = false;
    let heavyBeatHit = false;
    if (soundPresent) {
      this.fullBeatPhase += fullOmega * physDt;
      const fullIdx = Math.floor(this.fullBeatPhase / Math.PI);
      if (fullIdx > this.lastFullBeatIndex) {
        this.lastFullBeatIndex = fullIdx;
        fullBeatHit = true;
      }
      const heavyIdx = Math.floor((this.fullBeatPhase * 0.5) / Math.PI);
      if (heavyIdx > this.lastHeavyBeatIndex) {
        this.lastHeavyBeatIndex = heavyIdx;
        heavyBeatHit = true;
      }
    }

    const headKick = soundPresent && (fullBeatHit || onsetImpulse > 0.36);
    if (headKick) {
      const punch = Math.max(onsetImpulse, 0.52 + loudness * 0.48);
      this.beatPulseEnv = Math.max(this.beatPulseEnv, punch);
      this.nodVel -= (7.2 + punch * 5.2) * (0.65 + loudness * 0.65);
      this.eyeYVel -= (4.8 + punch * 3.8) * (0.62 + loudness * 0.62);
    }
    if (soundPresent && (heavyBeatHit || (fullBeatHit && onsetImpulse > 0.68))) {
      const bodyPunch = Math.max(onsetImpulse, 0.5 + loudness * 0.5);
      this.bodyBounceVel += 3.8 + bodyPunch * 3.2;
    }
    this.beatPulseEnv *= Math.exp(-physDt * 8.5);

    // Sub-stepped softly underdamped 2nd-order elastic bounce springs (zeta ~0.64)
    const subSteps = Math.max(1, Math.ceil(physDt / PHYSICS_MAX_SUBSTEP_SEC));
    const subDt = physDt / subSteps;
    for (let s = 0; s < subSteps; s++) {
      this.nodVel += (-148 * this.nodPos - 15.5 * this.nodVel) * subDt;
      this.nodPos = clamp(this.nodPos + this.nodVel * subDt, -1.65, 1.1);

      this.eyeYVel += (-172 * this.eyeYPos - 17.5 * this.eyeYVel) * subDt;
      this.eyeYPos = clamp(this.eyeYPos + this.eyeYVel * subDt, -1.5, 1.15);

      this.bodyBounceVel += (-132 * this.bodyBouncePos - 15.0 * this.bodyBounceVel) * subDt;
      this.bodyBouncePos = clamp(this.bodyBouncePos + this.bodyBounceVel * subDt, -1.0, 1.4);
    }

    // Half-time heavy-beat sway for torso, 1x BPM head nod & eye bounce
    const bodyPhase = this.fullBeatPhase * 0.5;
    const headPhase = this.fullBeatPhase;
    const phraseMod = 0.88 + 0.14 * Math.sin(bodyPhase * 0.25) + 0.05 * Math.cos(this.elapsedSec * 0.37);
    const swayRaw = Math.sin(bodyPhase) + 0.08 * Math.sin(bodyPhase * 2);
    const headSwayRaw = Math.sin(headPhase) + 0.07 * Math.sin(headPhase * 2);
    const swayTarget = soundPresent ? swayRaw * phraseMod : 0;
    const headLagTarget = soundPresent ? headSwayRaw * phraseMod : 0;
    this.swaySmooth += (swayTarget - this.swaySmooth) * (1 - Math.exp(-physDt * 9.5));
    this.headLagSway += (headLagTarget - this.headLagSway) * (1 - Math.exp(-physDt * 8.2));

    if (!soundPresent && this.activeGate < 0.002) {
      this.activeGate = 0;
      this.swaySmooth *= Math.exp(-physDt * 12);
      this.headLagSway *= Math.exp(-physDt * 12);
      if (Math.abs(this.swaySmooth) < 1e-4) this.swaySmooth = 0;
      if (Math.abs(this.headLagSway) < 1e-4) this.headLagSway = 0;
    }

    const g = this.activeGate;
    const bodyAngleX = clamp(this.swaySmooth * BODY_SWAY_AMP * g, -12, 12);
    const bodyAngleZ = clamp(-this.swaySmooth * BODY_SWAY_AMP * 0.72 * g, -9, 9);
    const bodyAngleY = clamp(
      (-this.bodyBouncePos * 2.5 + Math.cos(bodyPhase * 2) * 0.85) * g,
      -5,
      5
    );

    const headVerticalWave = Math.sin(headPhase - 0.35);
    const rawNod =
      (this.nodPos * 8.5 +
        (headVerticalWave >= 0
          ? headVerticalWave * HEAD_LIFT_UP_MAX * 0.82
          : headVerticalWave * HEAD_NOD_DOWN_MAX * 0.46) +
        Math.sin(headPhase * 0.5) * 0.8) *
      g;
    const angleY = clamp(rawNod, -HEAD_NOD_DOWN_MAX, HEAD_LIFT_UP_MAX);

    const angleZ = clamp(
      (this.headLagSway * HEAD_TILT_AMP + Math.sin(bodyPhase * 0.5) * 0.75) * g,
      -15,
      15
    );
    const angleX = clamp(
      (this.headLagSway * HEAD_TILT_AMP * 0.45 + Math.sin(bodyPhase * 0.35 + 0.6) * 1.4) * g,
      -10,
      10
    );

    const eyeBallX = clamp(-this.headLagSway * 0.26 * g, -0.45, 0.45);
    const eyeBallY = clamp(
      (this.eyeYPos * 0.32 + Math.sin(headPhase - 0.25) * 0.52) * EYE_VERTICAL_AMP * 1.15 * g,
      -EYE_VERTICAL_AMP,
      EYE_VERTICAL_AMP
    );

    const breath = clamp((this.bodyBouncePos * 0.14 + Math.max(0, Math.sin(bodyPhase)) * 0.07) * g, 0, 0.22);
    const armL = clamp((this.swaySmooth * 0.09 + this.bodyBouncePos * 0.045) * g, -0.24, 0.24);
    const armR = clamp((-this.swaySmooth * 0.09 - this.bodyBouncePos * 0.045) * g, -0.24, 0.24);

    const chorusWarmth = clamp((normPower - 0.32) * 1.35, 0, 1) * clamp(g, 0, 1.35);
    const smileBoost = clamp(chorusWarmth * 0.1 + this.highShimmerEnv * 0.05 * g, 0, 0.15);
    const cheekBoost = clamp(chorusWarmth * 0.08, 0, 0.1);

    return {
      angleX,
      angleY,
      angleZ,
      bodyAngleX,
      bodyAngleY,
      bodyAngleZ,
      breath,
      armL,
      armR,
      eyeBallX,
      eyeBallY,
      smileBoost,
      cheekBoost,
      detectedBpm: this.getDetectedBpm(),
      beatPulse: this.beatPulseEnv * clamp(g, 0, 1),
      energy: normPower * clamp(g, 0, 1),
      dynamicsScale: this.dynamicsScaleEnv,
      confidence: this.tempoConfidence,
    };
  }
}

interface CachedMediaAudioGraph {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  analyser: AnalyserNode;
  audioEl: HTMLAudioElement;
}

const MEDIA_AUDIO_GRAPH_CACHE = new WeakMap<HTMLAudioElement, CachedMediaAudioGraph>();
const UNUSABLE_AUDIO_ELEMENTS = new WeakSet<HTMLAudioElement>();

/**
 * Browser Web Audio adapter attaching lazily (at most once per `<audio>`) to Studio BGM.
 * Keeps cached AudioContext alive across pause/disable so playback is never silenced.
 */
export class MusicBeatGrooveController {
  private graph: CachedMediaAudioGraph | null = null;
  private spectrum: Uint8Array<ArrayBuffer> | null = null;
  private readonly processor = new BeatGrooveProcessor();
  private spectrumReadCount = 0;

  public attach(audioEl: HTMLAudioElement): boolean {
    if (UNUSABLE_AUDIO_ELEMENTS.has(audioEl)) return false;

    if (this.graph && this.graph.audioEl === audioEl) {
      if (this.graph.ctx.state === 'closed') {
        UNUSABLE_AUDIO_ELEMENTS.add(audioEl);
        MEDIA_AUDIO_GRAPH_CACHE.delete(audioEl);
        this.graph = null;
        this.spectrum = null;
        return false;
      }
      this.resumeIfNeeded();
      return true;
    }

    const cached = MEDIA_AUDIO_GRAPH_CACHE.get(audioEl);
    if (cached) {
      if (cached.ctx.state === 'closed') {
        UNUSABLE_AUDIO_ELEMENTS.add(audioEl);
        MEDIA_AUDIO_GRAPH_CACHE.delete(audioEl);
        return false;
      }
      this.graph = cached;
      this.spectrum = new Uint8Array(new ArrayBuffer(cached.analyser.frequencyBinCount));
      this.resumeIfNeeded();
      return true;
    }

    try {
      const host = globalThis as unknown as {
        AudioContext?: typeof AudioContext;
        webkitAudioContext?: typeof AudioContext;
      };
      const Ctor = host.AudioContext ?? host.webkitAudioContext;
      if (!Ctor) return false;

      const ctx = new Ctor();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.55;
      analyser.minDecibels = -85;
      analyser.maxDecibels = -18;

      const source = ctx.createMediaElementSource(audioEl);
      source.connect(analyser);
      analyser.connect(ctx.destination);

      const graph: CachedMediaAudioGraph = { ctx, source, analyser, audioEl };
      MEDIA_AUDIO_GRAPH_CACHE.set(audioEl, graph);

      this.graph = graph;
      this.spectrum = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      this.resumeIfNeeded();
      return true;
    } catch {
      UNUSABLE_AUDIO_ELEMENTS.add(audioEl);
      return false;
    }
  }

  /**
   * Always call on playback start/resume (even when groove is disabled!) once an AudioContext
   * has been bound to `<audio>`, so a suspended context can never silently mute BGM.
   */
  public resumeIfNeeded(): void {
    if (this.graph && this.graph.ctx.state === 'suspended') {
      void this.graph.ctx.resume().catch(() => undefined);
    }
  }

  public resetTrack(preserveMotionDecay = true): void {
    this.processor.reset(preserveMotionDecay);
  }

  /** Immediately zeroes all groove springs & gate (used when face tracking disables overlay). */
  public suppressImmediate(): void {
    this.processor.reset(false);
  }

  public sample(dt: number, enabled: boolean, intensity = 1.0): BeatGrooveSample {
    const graph = this.graph;
    const el = graph?.audioEl ?? null;
    const canAnalyze = Boolean(
      enabled &&
        intensity > 0 &&
        graph &&
        el &&
        !el.paused &&
        !el.ended &&
        el.readyState >= 2 &&
        !el.error &&
        this.spectrum &&
        graph.ctx.state === 'running'
    );

    if (canAnalyze && graph && this.spectrum) {
      graph.analyser.getByteFrequencyData(this.spectrum);
      this.spectrumReadCount++;
      return this.processor.step(
        this.spectrum,
        graph.ctx.sampleRate,
        graph.analyser.fftSize,
        dt,
        true,
        intensity
      );
    }

    if (this.processor.isSettledIdle()) {
      return ZERO_BEAT_GROOVE_SAMPLE;
    }

    return this.processor.step(null, 48000, 2048, dt, false, 0);
  }

  public getDetectedBpm(): number {
    return this.processor.getDetectedBpm();
  }

  public getAnalysisStats(): BeatGrooveAnalysisStats {
    return {
      spectrumReads: this.spectrumReadCount,
      processorFrames: this.processor.getAnalysisFrameCount(),
      autocorrRuns: this.processor.getAutocorrRunCount(),
      attached: Boolean(this.graph && this.graph.ctx.state !== 'closed'),
      ctxState: this.graph?.ctx.state ?? 'unattached',
    };
  }

  public resetAnalysisStats(): void {
    this.spectrumReadCount = 0;
    this.processor.resetAnalysisCounters();
  }

  public dispose(): void {
    this.graph = null;
    this.spectrum = null;
    this.processor.reset(false);
  }
}

export type PlaybackErrorKind = 'abort' | 'autoplay-blocked' | 'fatal';

/** Distinguish interrupted play() (`AbortError`) & autoplay block (`NotAllowedError`) from real failures. */
export function classifyPlaybackError(err: unknown, auto: boolean): PlaybackErrorKind {
  const name =
    err && typeof err === 'object' && 'name' in err && typeof (err as { name: unknown }).name === 'string'
      ? (err as { name: string }).name
      : '';
  if (name === 'AbortError') return 'abort';
  if (auto && name === 'NotAllowedError') return 'autoplay-blocked';
  return 'fatal';
}

/** Auto-resume on first user gesture only when initial restore was blocked and the gesture is outside the player bar. */
export function shouldAutoResumeOnGesture(input: {
  pendingAutoResume: boolean;
  musicChoice: 'off' | 'default' | 'custom';
  audioPaused: boolean;
  insideMusicControl: boolean;
}): boolean {
  return (
    input.pendingAutoResume &&
    input.musicChoice !== 'off' &&
    input.audioPaused &&
    !input.insideMusicControl
  );
}

/** Ignore stale `<audio>` DOM events fired for a previous source after track switch or stop. */
export function isCurrentAudioEventForSource(
  musicChoice: 'off' | 'default' | 'custom',
  expectedSrc: string | null,
  actualSrcAttr: string | null
): boolean {
  if (musicChoice === 'off' || !expectedSrc) return false;
  return actualSrcAttr === expectedSrc;
}
