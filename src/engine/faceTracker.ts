import type { FaceLandmarker } from '@mediapipe/tasks-vision';
import type { FaceTrackingConfig, ParamId, ParamValues, TrackingTelemetry } from '../types/live2d.ts';
import { OneEuroFilter } from './bezierWarp.ts';
import { computeEyeAndGazeParams } from './petFaceCompensation.ts';
import { mapVBridgerFineMouthAndNose } from './vbridgerMouth.ts';
import { computeArkitMouthCheekParams } from './arkitMouthCheek.ts';

interface CalibrationOffsets {
  yaw: number;
  pitch: number;
  roll: number;
  mouthOpen: number;
  posX?: number;
  posY?: number;
  posZ?: number;
  gazeX?: number;
  gazeY?: number;
  blinkL?: number;
  blinkR?: number;
}

const WASM_LOCAL = './mediapipe/wasm';
const MODEL_LOCAL = './mediapipe/face_landmarker.task';
const DEFAULT_WEBCAM_DEPTH_Z = -40;
export const AUDIO_LIPSYNC_RESUME_TIMEOUT_MS = 1_500;
export const AUDIO_LIPSYNC_RESUME_RETRY_COOLDOWN_MS = 1_000;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo <= 0 && hi >= 0 ? 0 : lo;
  const clamped = Math.max(lo, Math.min(hi, v));
  return clamped === 0 ? 0 : clamped;
}

function createIdleTelemetry(active: boolean, fps: number): TrackingTelemetry {
  return {
    active,
    fps,
    faceDetected: false,
    confidence: 0,
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    jawOpen: 0,
    eyeBlinkL: 0,
    eyeBlinkR: 0,
  };
}

/**
 * Checks whether an HTMLVideoElement has decoded a non-empty frame that can be
 * safely passed to MediaPipe `detectForVideo()`.
 */
export function isVideoFrameReady(
  video: Pick<HTMLVideoElement, 'readyState' | 'videoWidth' | 'videoHeight'> | null | undefined
): boolean {
  if (!video || video.readyState < 2) return false;
  return (
    Number.isFinite(video.videoWidth) &&
    Number.isFinite(video.videoHeight) &&
    video.videoWidth > 0 &&
    video.videoHeight > 0
  );
}

/**
 * Computes a strictly increasing non-negative integer millisecond timestamp for
 * MediaPipe VIDEO-mode `detectForVideo()`, protecting against coarse clocks
 * (Firefox/Safari 1-2ms quantization) and reused landmarker instances across restarts.
 */
export function computeMonotonicVideoTimestampMs(nowMs: number, lastTimestampMs: number): number {
  const raw = Number.isFinite(nowMs) ? Math.floor(nowMs) : 0;
  if (!Number.isFinite(lastTimestampMs) || lastTimestampMs < 0) {
    return Math.max(0, raw);
  }
  return Math.max(raw, Math.floor(lastTimestampMs) + 1);
}

function isAudioContextRunning(ctx: AudioContext): boolean {
  return ctx.state === 'running';
}

function safeResumeAudioContext(ctx: AudioContext): Promise<void> {
  if (typeof ctx.resume !== 'function') return Promise.resolve();
  try {
    return Promise.resolve(ctx.resume()).catch(() => undefined);
  } catch {
    return Promise.resolve();
  }
}

function safeCloseAudioContext(ctx: AudioContext): void {
  if (typeof ctx.close !== 'function') return;
  try {
    void Promise.resolve(ctx.close()).catch(() => undefined);
  } catch {
    // Ignore synchronous close errors on already-closed contexts
  }
}

function applyDeadzone(delta: number, dz: number): number {
  if (!Number.isFinite(delta)) return 0;
  const abs = Math.abs(delta);
  if (abs <= dz) return 0;
  return Math.sign(delta) * (abs - dz);
}

/**
 * Extracts column-4 camera-space translation (cm, OpenGL +X image-right, +Y image-up, +Z toward camera)
 * from MediaPipe's 4x4 column-major facial transformation matrix.
 */
export function matrixToTranslation(
  m: Float32Array | number[]
): { x: number; y: number; z: number } {
  const valid = m.length >= 16;
  const x = valid && Number.isFinite(m[12]) ? m[12] : 0;
  const y = valid && Number.isFinite(m[13]) ? m[13] : 0;
  const z = valid && Number.isFinite(m[14]) && m[14] !== 0 ? m[14] : DEFAULT_WEBCAM_DEPTH_Z;
  return { x, y, z };
}

/**
 * Extract ZYX Euler angles (in degrees) from MediaPipe's 4x4 column-major
 * facial transformation matrix (+X image-right, +Y image-up, +Z toward camera).
 */
export function matrixToEulerDeg(
  m: Float32Array | number[]
): { yaw: number; pitch: number; roll: number } {
  // Column-major 4x4 layout: element (row, col) lives at m[col * 4 + row].
  const r00 = m[0];
  const r10 = m[1];
  const r20 = m[2];
  const r11 = m[5];
  const r21 = m[6];
  const r12 = m[9];
  const r22 = m[10];

  const sy = Math.sqrt(r00 * r00 + r10 * r10);
  const singular = sy < 1e-6;
  let pitch: number;
  let yaw: number;
  let roll: number;

  if (!singular) {
    pitch = Math.atan2(r21, r22);
    yaw = Math.atan2(-r20, sy);
    roll = Math.atan2(r10, r00);
  } else {
    pitch = Math.atan2(-r12, r11);
    yaw = Math.atan2(-r20, sy);
    roll = 0;
  }

  const rad2deg = 180 / Math.PI;
  return { yaw: yaw * rad2deg, pitch: pitch * rad2deg, roll: roll * rad2deg };
}

export interface WebcamHeadAngles {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
}

/**
 * Maps calibrated MediaPipe Euler angles (deg, unflipped webcam frame, OpenGL +X right / +Y up / +Z out)
 * to Live2D head parameters (+X screen-right, +Y up, +Z clockwise/screen-right tilt).
 */
export function mapWebcamHeadAngles(
  raw: { yaw: number; pitch: number; roll: number },
  calibration: { yaw: number; pitch: number; roll: number },
  headSensitivity: number,
  mirror: boolean
): WebcamHeadAngles {
  // Unflipped raw camera: turning head screen-right yields rawYaw < 0, while tilting head
  // toward right shoulder (top toward image-left / CCW in +Y-up space) yields rawRoll > 0.
  const mirrorSign = mirror ? -1 : 1;
  const screenRightSign = mirror ? 1 : -1;
  return {
    yawDeg: clamp((raw.yaw - calibration.yaw) * 1.18 * headSensitivity * mirrorSign, -30, 30),
    pitchDeg: clamp(-(raw.pitch - calibration.pitch) * 1.28 * headSensitivity, -30, 30),
    rollDeg: clamp((raw.roll - calibration.roll) * 1.08 * headSensitivity * screenRightSign, -30, 30),
  };
}

export interface WebcamBodyPosition {
  posX: number;
  posY: number;
  posZ: number;
}

/**
 * Maps calibrated MediaPipe 3D camera-space translation (unflipped webcam frame, OpenGL +X right,
 * +Y up, +Z toward camera with faces at z < 0) into normalized 6DoF body parameters
 * (`ParamBodyPosX`: +1 screen-right, `ParamBodyPosY`: +1 up, `ParamBodyPosZ`: +1 lean forward).
 *
 * Uses perspective-normalized X/Y deltas and symmetric log-distance depth so sensitivity stays
 * consistent regardless of initial seating distance, with yaw damping to suppress PnP Z drift.
 */
export function mapWebcamBodyPosition(
  raw: { x: number; y: number; z: number },
  calibration: { posX?: number; posY?: number; posZ?: number },
  headSensitivity: number,
  mirror: boolean,
  headYawDeg = 0
): WebcamBodyPosition {
  const calX = Number.isFinite(calibration.posX) ? (calibration.posX as number) : 0;
  const calY = Number.isFinite(calibration.posY) ? (calibration.posY as number) : 0;
  const calZRaw =
    Number.isFinite(calibration.posZ) && (calibration.posZ as number) !== 0
      ? (calibration.posZ as number)
      : DEFAULT_WEBCAM_DEPTH_Z;
  const calDist = Math.max(15, Math.abs(calZRaw));

  const rx = Number.isFinite(raw.x) ? raw.x : calX;
  const ry = Number.isFinite(raw.y) ? raw.y : calY;
  const curDist =
    Number.isFinite(raw.z) && raw.z !== 0 ? Math.max(10, Math.abs(raw.z)) : calDist;

  // Unflipped camera: moving screen-right shifts face toward image-left (rx < calX).
  const mirrorSign = mirror ? -1 : 1;
  const sens = Number.isFinite(headSensitivity) ? clamp(headSensitivity, 0.25, 2.5) : 1;
  const sensGain = 0.55 + 0.45 * sens;

  const relX = ((rx - calX) / calDist) * mirrorSign;
  const relY = (ry - calY) / calDist;
  const relZ = Math.log(calDist / curDist);

  const absYaw = Number.isFinite(headYawDeg) ? Math.abs(headYawDeg) : 0;
  const yawDamp = 1 - Math.min(0.45, Math.max(0, (absYaw - 12) / 18) * 0.45);

  const dx = applyDeadzone(relX, 0.025);
  const dy = applyDeadzone(relY, 0.025);
  const dz = applyDeadzone(relZ, 0.035);

  return {
    posX: clamp(Math.tanh((dx / 0.24) * sensGain), -1, 1),
    posY: clamp(Math.tanh((dy / 0.20) * sensGain), -1, 1),
    posZ: clamp(Math.tanh((dz / 0.30) * sensGain * yawDamp), -1, 1),
  };
}

/**
 * Commercial VBridger-style ARKit 52 Blendshape Tracker powered by MediaPipe + One-Euro Filters.
 */
export class WebcamFaceTracker {
  private landmarker: FaceLandmarker | null = null;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private sessionSeq = 0;
  private lastVideoTime = -1;
  private lastDetectTimestampMs = -1;
  private lastStepMs = performance.now();
  private frameCounter = 0;
  private fpsTimestamp = performance.now();
  private currentFps = 0;
  private lastTelemetry: TrackingTelemetry | null = null;

  private calibration: CalibrationOffsets = { yaw: 0, pitch: 0, roll: 0, mouthOpen: 0 };
  private lastRawPose: {
    yaw: number;
    pitch: number;
    roll: number;
    mouthOpen: number;
    posX: number;
    posY: number;
    posZ?: number;
    gazeX: number;
    gazeY: number;
    blinkL: number;
    blinkR: number;
  } = {
    yaw: 0,
    pitch: 0,
    roll: 0,
    mouthOpen: 0,
    posX: 0,
    posY: 0,
    posZ: undefined,
    gazeX: 0,
    gazeY: 0,
    blinkL: 0,
    blinkR: 0,
  };
  private filters = new Map<ParamId, OneEuroFilter>();
  private smoothed: Partial<ParamValues> = {};
  private latestLandmarks: Array<{ x: number; y: number; z: number }> = [];
  private hasPoseSample = false;
  private posZAutoSeeded = false;

  public async start(
    videoEl: HTMLVideoElement,
    unsupportedMessage = 'Camera access is unavailable.',
    onEnded?: () => void
  ): Promise<void> {
    this.stop();
    const session = this.sessionSeq;
    this.video = videoEl;

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error(unsupportedMessage);
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          facingMode: 'user',
          frameRate: { ideal: 30 },
        },
        audio: false,
      });
      if (session !== this.sessionSeq) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      this.stream = stream;
      for (const track of stream.getVideoTracks()) {
        track.addEventListener('ended', () => {
          if (this.sessionSeq !== session) return;
          this.stop();
          onEnded?.();
        }, { once: true });
      }
      await this.attachVideo(this.video);
      if (session !== this.sessionSeq) return;

      if (!this.landmarker) {
        const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
        if (session !== this.sessionSeq) return;
        const fileset = await FilesetResolver.forVisionTasks(WASM_LOCAL);
        if (session !== this.sessionSeq) return;

        const createLandmarker = (delegate: 'GPU' | 'CPU') =>
          FaceLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: MODEL_LOCAL, delegate },
            outputFaceBlendshapes: true,
            outputFacialTransformationMatrixes: true,
            runningMode: 'VIDEO',
            numFaces: 1,
          });

        let landmarker: FaceLandmarker;
        try {
          landmarker = await createLandmarker('GPU');
        } catch {
          if (session !== this.sessionSeq) return;
          landmarker = await createLandmarker('CPU');
        }
        if (session !== this.sessionSeq) {
          landmarker.close();
          return;
        }
        this.landmarker = landmarker;
      }

      this.running = true;
      this.lastStepMs = performance.now();
      this.fpsTimestamp = this.lastStepMs;
      this.frameCounter = 0;
      this.currentFps = 0;
    } catch (err) {
      if (session !== this.sessionSeq) return;
      this.stop();
      throw err;
    }
  }

  public async attachVideo(videoEl: HTMLVideoElement): Promise<void> {
    if (this.video !== videoEl) {
      if (this.video) this.video.srcObject = null;
      this.video = videoEl;
    }

    const stream = this.stream;
    if (!stream || videoEl.srcObject === stream) return;
    this.lastVideoTime = -1;
    videoEl.srcObject = stream;
    try {
      await videoEl.play();
    } catch (err) {
      // Detaching a video during a stop or layout switch can interrupt play().
      if (this.video === videoEl && this.stream === stream) throw err;
    }
  }

  public stop(): void {
    this.sessionSeq++;
    this.running = false;
    this.lastVideoTime = -1;
    this.latestLandmarks = [];
    this.lastTelemetry = null;
    this.filters.clear();
    this.smoothed = {};
    this.hasPoseSample = false;
    this.lastRawPose.posZ = undefined;
    if (this.posZAutoSeeded) {
      this.calibration.posZ = undefined;
      this.posZAutoSeeded = false;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
  }

  public calibrateNeutral(): void {
    if (!this.hasPoseSample) return;
    this.calibration = { ...this.lastRawPose };
    if (this.lastRawPose.posZ !== undefined) {
      this.posZAutoSeeded = false;
    }
  }

  public getLandmarks(): Array<{ x: number; y: number; z: number }> {
    return this.latestLandmarks;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public step(
    config: FaceTrackingConfig,
    options?: { petEyeCompensation?: boolean }
  ): { params: Partial<ParamValues> | null; telemetry: TrackingTelemetry } {
    if (!this.running || !this.video || !this.landmarker || !isVideoFrameReady(this.video)) {
      this.lastVideoTime = -1;
      this.latestLandmarks = [];
      this.lastTelemetry = null;
      this.smoothed = {};
      return {
        params: null,
        telemetry: createIdleTelemetry(this.running, this.running ? this.currentFps : 0),
      };
    }

    const now = performance.now();
    if (this.video.currentTime === this.lastVideoTime) {
      if (this.latestLandmarks.length === 0 || !this.lastTelemetry) {
        return {
          params: null,
          telemetry: createIdleTelemetry(true, this.currentFps),
        };
      }
      return {
        params: Object.keys(this.smoothed).length ? this.smoothed : null,
        telemetry: {
          ...this.lastTelemetry,
          active: true,
          fps: this.currentFps,
        },
      };
    }

    const dt = Math.min(Math.max((now - this.lastStepMs) / 1000, 0.004), 0.1);
    this.lastStepMs = now;
    this.lastVideoTime = this.video.currentTime;

    const detectTimestampMs = computeMonotonicVideoTimestampMs(now, this.lastDetectTimestampMs);
    this.lastDetectTimestampMs = detectTimestampMs;

    let result: ReturnType<FaceLandmarker['detectForVideo']>;
    try {
      result = this.landmarker.detectForVideo(this.video, detectTimestampMs);
    } catch {
      this.latestLandmarks = [];
      this.lastTelemetry = null;
      this.smoothed = {};
      return {
        params: null,
        telemetry: createIdleTelemetry(true, this.currentFps),
      };
    }

    this.frameCounter++;
    if (now - this.fpsTimestamp >= 1000) {
      this.currentFps = Math.round((this.frameCounter * 1000) / (now - this.fpsTimestamp));
      this.frameCounter = 0;
      this.fpsTimestamp = now;
    }

    const hasFace = Boolean(
      Array.isArray(result?.faceLandmarks?.[0]) && result.faceLandmarks[0].length > 0
    );

    if (!hasFace) {
      this.latestLandmarks = [];
      this.lastTelemetry = null;
      this.smoothed = {};
      return {
        params: null,
        telemetry: createIdleTelemetry(true, this.currentFps),
      };
    }

    this.latestLandmarks = result.faceLandmarks[0];

    const bs: Record<string, number> = {};
    if (result.faceBlendshapes && result.faceBlendshapes[0]) {
      for (const cat of result.faceBlendshapes[0].categories) {
        bs[cat.categoryName] = cat.score;
      }
    }

    let rawYaw = 0;
    let rawPitch = 0;
    let rawRoll = 0;
    let rawPosX = this.calibration.posX ?? 0;
    let rawPosY = this.calibration.posY ?? 0;
    let rawPosZ: number | undefined = this.calibration.posZ;
    if (result.facialTransformationMatrixes && result.facialTransformationMatrixes[0]) {
      const mat = result.facialTransformationMatrixes[0].data;
      if (mat && mat.length >= 16) {
        const euler = matrixToEulerDeg(mat);
        if (Number.isFinite(euler.yaw)) rawYaw = euler.yaw;
        if (Number.isFinite(euler.pitch)) rawPitch = euler.pitch;
        if (Number.isFinite(euler.roll)) rawRoll = euler.roll;
        const trans = matrixToTranslation(mat);
        if (Number.isFinite(mat[12])) rawPosX = trans.x;
        if (Number.isFinite(mat[13])) rawPosY = trans.y;
        if (Number.isFinite(mat[14]) && mat[14] !== 0) {
          rawPosZ = trans.z;
          // Auto-baseline initial seating depth on the first valid matrix frame so startup stays neutral at 0.
          if (this.calibration.posZ === undefined) {
            this.calibration.posZ = rawPosZ;
            this.posZAutoSeeded = true;
          }
        }
      }
    }

    const rawJaw = bs.jawOpen ?? 0;

    const headSens = config.headSensitivity;
    const eyeSens = config.eyeSensitivity;
    const mouthSens = config.mouthSensitivity;

    const { yawDeg, pitchDeg, rollDeg } = mapWebcamHeadAngles(
      { yaw: rawYaw, pitch: rawPitch, roll: rawRoll },
      this.calibration,
      headSens,
      config.mirror
    );
    const { posX: bodyPosX, posY: bodyPosY, posZ: bodyPosZ } = mapWebcamBodyPosition(
      { x: rawPosX, y: rawPosY, z: rawPosZ ?? DEFAULT_WEBCAM_DEPTH_Z },
      this.calibration,
      headSens,
      config.mirror,
      yawDeg
    );

    // Eyes & Gaze (optional pet-mode downward-gaze anti-squint & centering compensation)
    const blinkL = bs.eyeBlinkLeft ?? 0;
    const blinkR = bs.eyeBlinkRight ?? 0;
    const wideL = bs.eyeWideLeft ?? 0;
    const wideR = bs.eyeWideRight ?? 0;
    const lookOutL = bs.eyeLookOutLeft ?? 0;
    const lookInL = bs.eyeLookInLeft ?? 0;
    const lookOutR = bs.eyeLookOutRight ?? 0;
    const lookInR = bs.eyeLookInRight ?? 0;
    const lookUp = ((bs.eyeLookUpLeft ?? 0) + (bs.eyeLookUpRight ?? 0)) * 0.5;
    const lookDownL = bs.eyeLookDownLeft ?? 0;
    const lookDownR = bs.eyeLookDownRight ?? 0;
    const lookDown = (lookDownL + lookDownR) * 0.5;

    const eyeGaze = computeEyeAndGazeParams({
      blinkL,
      blinkR,
      wideL,
      wideR,
      lookOutL,
      lookInL,
      lookOutR,
      lookInR,
      lookUp,
      lookDown,
      lookDownL,
      lookDownR,
      eyeSensitivity: eyeSens,
      mirror: config.mirror,
      petMode: Boolean(options?.petEyeCompensation),
      calibrationGazeX: this.calibration.gazeX,
      calibrationGazeY: this.calibration.gazeY,
      calibrationBlinkL: this.calibration.blinkL,
      calibrationBlinkR: this.calibration.blinkR,
    });

    this.lastRawPose = {
      yaw: rawYaw,
      pitch: rawPitch,
      roll: rawRoll,
      mouthOpen: rawJaw,
      posX: rawPosX,
      posY: rawPosY,
      posZ: rawPosZ,
      gazeX: eyeGaze.rawGazeX,
      gazeY: eyeGaze.rawGazeY,
      blinkL,
      blinkR,
    };
    this.hasPoseSample = true;

    const mappedEyeLOpen = eyeGaze.eyeLOpen;
    const mappedEyeROpen = eyeGaze.eyeROpen;
    const gazeX = eyeGaze.gazeX;
    const gazeY = eyeGaze.gazeY;

    // Eyebrows (Y + Angle + Form)
    const browUpInner = bs.browInnerUp ?? 0;
    const browUpL = bs.browOuterUpLeft ?? 0;
    const browUpR = bs.browOuterUpRight ?? 0;
    const browDownL = bs.browDownLeft ?? 0;
    const browDownR = bs.browDownRight ?? 0;
    const rawBrowLY = clamp((browUpL * 0.72 + browUpInner * 0.52 - browDownL * 1.15) * 1.28, -1, 1);
    const rawBrowRY = clamp((browUpR * 0.72 + browUpInner * 0.52 - browDownR * 1.15) * 1.28, -1, 1);
    const rawBrowLAngle = clamp((browUpInner - browDownL) * 0.95, -1, 1);
    const rawBrowRAngle = clamp((browUpInner - browDownR) * 0.95, -1, 1);
    const rawBrowLForm = clamp((browUpL + browUpInner * 0.5 - browDownL) * 0.85, -1, 1);
    const rawBrowRForm = clamp((browUpR + browUpInner * 0.5 - browDownR) * 0.85, -1, 1);

    // Mouth, Jaw, Cheek & Eye-Smile ARKit Channels (parity-aligned with iPhone tracker)
    const mouthCheek = computeArkitMouthCheekParams({
      profile: 'webcam',
      blendShapes: bs,
      calibratedJawOpen: this.calibration.mouthOpen,
      mouthSensitivity: mouthSens,
      mirror: config.mirror,
    });
    const mouthOpenY = mouthCheek.mouthOpenY;
    const fineMouth = mapVBridgerFineMouthAndNose(bs, {
      source: 'webcam',
      mouthSensitivity: mouthSens,
      screenRightSign: config.mirror ? 1 : -1,
    });

    const target: Partial<ParamValues> = {
      ParamAngleX: yawDeg,
      ParamAngleY: pitchDeg,
      ParamAngleZ: rollDeg,
      ParamBodyAngleX: clamp(yawDeg * 0.36, -15, 15),
      ParamBodyAngleY: clamp(pitchDeg * 0.22, -10, 10),
      ParamBodyAngleZ: clamp(rollDeg * 0.4, -12, 12),
      ParamBodyPosX: bodyPosX,
      ParamBodyPosY: bodyPosY,
      ParamBodyPosZ: bodyPosZ,
      ParamEyeLOpen: mappedEyeLOpen,
      ParamEyeROpen: mappedEyeROpen,
      ParamEyeLSmile: mouthCheek.eyeLSmile,
      ParamEyeRSmile: mouthCheek.eyeRSmile,
      ParamEyeBallX: gazeX,
      ParamEyeBallY: gazeY,
      ParamBrowLY: config.mirror ? rawBrowRY : rawBrowLY,
      ParamBrowRY: config.mirror ? rawBrowLY : rawBrowRY,
      ParamBrowLAngle: config.mirror ? rawBrowRAngle : rawBrowLAngle,
      ParamBrowRAngle: config.mirror ? rawBrowLAngle : rawBrowRAngle,
      ParamBrowLForm: config.mirror ? rawBrowRForm : rawBrowLForm,
      ParamBrowRForm: config.mirror ? rawBrowLForm : rawBrowRForm,
      ParamMouthOpenY: mouthCheek.mouthOpenY,
      ParamMouthForm: mouthCheek.mouthForm,
      ParamMouthFunnel: mouthCheek.mouthFunnel,
      ParamMouthPucker: mouthCheek.mouthPucker,
      ParamMouthX: clamp(mouthCheek.mouthX + fineMouth.asymmetricMouthX, -1, 1),
      ParamCheekPuff: mouthCheek.cheekPuff,
      ParamCheek: mouthCheek.cheek,
      ParamMouthPress: fineMouth.mouthPress,
      ParamMouthShrug: fineMouth.mouthShrug,
      ParamMouthUpperUp: fineMouth.mouthUpperUp,
      ParamMouthLowerDown: fineMouth.mouthLowerDown,
      ParamNoseSneer: fineMouth.noseSneer,
    };

    // Per-channel One-Euro Adaptive Low-Pass Filtering
    // Higher config.smoothing -> lower minCutoff (silky steady), lower smoothing -> higher minCutoff (snappy)
    const baseMinCutoff = 0.65 + (1 - config.smoothing) * 3.8;
    const baseBeta = 0.02 + (1 - config.smoothing) * 0.14;

    for (const key of Object.keys(target) as ParamId[]) {
      const val = target[key]!;
      let f = this.filters.get(key);
      const isPos = key.startsWith('ParamBodyPos');
      // 2D depth-ambiguous lip press/roll/shrug/jawForward need heavier smoothing to avoid jitter.
      const isHeavySmooth = key === 'ParamMouthPress' || key === 'ParamMouthShrug';
      const isModerateMouth = key === 'ParamMouthUpperUp' || key === 'ParamMouthLowerDown';
      const isSnappy =
        !isHeavySmooth && !isModerateMouth && (key.includes('Eye') || key.includes('Mouth'));
      const minC = isHeavySmooth
        ? baseMinCutoff * 0.78
        : isModerateMouth
          ? baseMinCutoff * 1.35
          : isSnappy
            ? baseMinCutoff * 1.65
            : isPos ? baseMinCutoff * 0.65 : baseMinCutoff;
      const beta = isHeavySmooth
        ? baseBeta * 0.72
        : isModerateMouth
          ? baseBeta * 1.4
          : isSnappy
            ? baseBeta * 1.8
            : isPos ? baseBeta * 0.6 : baseBeta;
      if (!f) {
        f = new OneEuroFilter(minC, beta);
        this.filters.set(key, f);
      } else {
        f.setParams(minC, beta);
      }
      this.smoothed[key] = f.filter(val, dt);
    }

    const telemetry: TrackingTelemetry = {
      active: true,
      fps: this.currentFps,
      faceDetected: true,
      confidence: 0.97,
      headYaw: yawDeg,
      headPitch: pitchDeg,
      headRoll: rollDeg,
      jawOpen: mouthOpenY,
      eyeBlinkL: clamp(blinkL, 0, 1),
      eyeBlinkR: clamp(blinkR, 0, 1),
    };
    this.lastTelemetry = telemetry;

    return {
      params: this.smoothed,
      telemetry: { ...telemetry },
    };
  }
}

export interface AudioLipSyncAnalyzerOptions {
  audioContextCtor?: typeof AudioContext;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  audioResumeTimeoutMs?: number;
  resumeRetryCooldownMs?: number;
}

export class AudioLipSyncAnalyzer {
  private ctx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private data: Uint8Array<ArrayBuffer> | null = null;
  private smoothVol = 0;
  private sessionSeq = 0;
  private resumeToken = 0;
  private resumeInFlight = false;
  private lastResumeAttemptMs = -Infinity;
  private cancelResumeWait: (() => void) | null = null;
  private removeGestureUnlock: (() => void) | null = null;
  private readonly audioContextCtor?: typeof AudioContext;
  private readonly getUserMediaImpl?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  private readonly audioResumeTimeoutMs: number;
  private readonly resumeRetryCooldownMs: number;

  constructor(options?: AudioLipSyncAnalyzerOptions) {
    this.audioContextCtor = options?.audioContextCtor;
    this.getUserMediaImpl = options?.getUserMedia;
    this.audioResumeTimeoutMs =
      options?.audioResumeTimeoutMs !== undefined &&
      Number.isFinite(options.audioResumeTimeoutMs) &&
      options.audioResumeTimeoutMs >= 0
        ? options.audioResumeTimeoutMs
        : AUDIO_LIPSYNC_RESUME_TIMEOUT_MS;
    this.resumeRetryCooldownMs =
      options?.resumeRetryCooldownMs !== undefined &&
      Number.isFinite(options.resumeRetryCooldownMs) &&
      options.resumeRetryCooldownMs >= 0
        ? options.resumeRetryCooldownMs
        : AUDIO_LIPSYNC_RESUME_RETRY_COOLDOWN_MS;
  }

  private resolveAudioContextCtor(): typeof AudioContext | null {
    if (this.audioContextCtor) return this.audioContextCtor;
    const host = (typeof window !== 'undefined' ? window : globalThis) as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    return host.AudioContext ?? host.webkitAudioContext ?? null;
  }

  private triggerContextResume(ctx: AudioContext): Promise<void> {
    const token = ++this.resumeToken;
    this.resumeInFlight = true;
    this.lastResumeAttemptMs = performance.now();
    return safeResumeAudioContext(ctx).finally(() => {
      if (this.ctx === ctx && this.resumeToken === token) {
        this.resumeInFlight = false;
      }
      if (this.ctx === ctx && isAudioContextRunning(ctx)) {
        this.detachGestureUnlock();
      }
    });
  }

  private detachGestureUnlock(): void {
    if (this.removeGestureUnlock) {
      this.removeGestureUnlock();
      this.removeGestureUnlock = null;
    }
  }

  private attachGestureUnlock(ctx: AudioContext, seq: number): void {
    if (this.removeGestureUnlock || seq !== this.sessionSeq || this.ctx !== ctx) return;
    if (ctx.state === 'closed' || isAudioContextRunning(ctx)) return;
    const host = typeof window !== 'undefined' ? window : null;
    if (
      !host ||
      typeof host.addEventListener !== 'function' ||
      typeof host.removeEventListener !== 'function'
    ) {
      return;
    }
    const events: Array<keyof WindowEventMap> = ['pointerdown', 'touchend', 'keydown'];
    const onGesture = (event?: Event) => {
      if (event?.type === 'keydown' && (event as KeyboardEvent).repeat) return;
      if (
        seq !== this.sessionSeq ||
        this.ctx !== ctx ||
        ctx.state === 'closed' ||
        isAudioContextRunning(ctx)
      ) {
        this.detachGestureUnlock();
        return;
      }
      void this.triggerContextResume(ctx);
    };
    for (const event of events) {
      host.addEventListener(event, onGesture, { capture: true, passive: true });
    }
    this.removeGestureUnlock = () => {
      for (const event of events) {
        host.removeEventListener(event, onGesture, { capture: true });
      }
    };
  }

  private waitForResume(promise: Promise<void>, seq: number): Promise<void> {
    if (seq !== this.sessionSeq) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(timer);
        if (this.cancelResumeWait === finish) {
          this.cancelResumeWait = null;
        }
        resolve();
      };
      const timer = globalThis.setTimeout(finish, this.audioResumeTimeoutMs);
      this.cancelResumeWait = finish;
      void promise.finally(finish);
    });
  }

  public async start(onEnded?: () => void): Promise<void> {
    this.stop();
    const seq = ++this.sessionSeq;

    const requestUserMedia =
      this.getUserMediaImpl ??
      (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia
        ? (constraints: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(constraints)
        : null);
    if (!requestUserMedia) {
      throw new Error('Microphone access is unavailable.');
    }

    const Ctor = this.resolveAudioContextCtor();
    if (!Ctor) {
      throw new Error('AudioContext is unavailable.');
    }

    // Create and pre-unlock the AudioContext synchronously inside the user-gesture
    // stack before awaiting getUserMedia() so Safari/iOS does not leave it suspended.
    const ctx = new Ctor();
    this.ctx = ctx;

    let initialResumeSettled = false;
    let initialResumePromise: Promise<void> | null = null;
    if (ctx.state !== 'running') {
      initialResumePromise = this.triggerContextResume(ctx).finally(() => {
        initialResumeSettled = true;
      });
    }

    try {
      const stream = await requestUserMedia({ audio: true, video: false });
      if (seq !== this.sessionSeq) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', () => {
          if (seq !== this.sessionSeq) return;
          this.stop();
          onEnded?.();
        }, { once: true });
      }
      const src = ctx.createMediaStreamSource(this.stream);
      this.sourceNode = src;
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 256;
      src.connect(this.analyser);
      this.data = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));

      if (ctx.state !== 'closed' && !isAudioContextRunning(ctx)) {
        // Retry once after getUserMedia() granted microphone capture (even if the
        // pre-permission resume parked outside a user gesture, e.g. Desktop Pet IPC),
        // waiting within one bounded timeout window.
        const postGumResume = this.triggerContextResume(ctx);
        const resumeReady =
          initialResumePromise && !initialResumeSettled
            ? new Promise<void>((resolve) => {
                void initialResumePromise.finally(() => {
                  if (isAudioContextRunning(ctx)) resolve();
                });
                void postGumResume.finally(resolve);
              })
            : postGumResume;
        await this.waitForResume(resumeReady, seq);
        if (seq !== this.sessionSeq) return;
        if (!isAudioContextRunning(ctx)) {
          this.attachGestureUnlock(ctx, seq);
        }
      }
    } catch (err) {
      if (seq === this.sessionSeq) {
        this.stop();
      }
      throw err;
    }
  }

  public isRunning(): boolean {
    return this.stream !== null && this.analyser !== null;
  }

  public stop(): void {
    this.sessionSeq++;
    this.resumeToken++;
    this.detachGestureUnlock();
    if (this.cancelResumeWait) {
      this.cancelResumeWait();
      this.cancelResumeWait = null;
    }
    this.resumeInFlight = false;
    this.lastResumeAttemptMs = -Infinity;
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore disconnect errors on already-torn-down nodes
      }
      this.sourceNode = null;
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // Ignore disconnect errors on already-torn-down nodes
      }
      this.analyser = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      safeCloseAudioContext(ctx);
    }
    this.data = null;
    this.smoothVol = 0;
  }

  public getMouthOpen(): number {
    if (!this.analyser || !this.data) return 0;
    if (this.ctx && this.ctx.state !== 'running') {
      if (this.ctx.state !== 'closed') {
        this.attachGestureUnlock(this.ctx, this.sessionSeq);
        const now = performance.now();
        if (
          !this.resumeInFlight &&
          now - this.lastResumeAttemptMs >= this.resumeRetryCooldownMs
        ) {
          void this.triggerContextResume(this.ctx);
        }
      } else {
        this.detachGestureUnlock();
      }
      this.smoothVol *= 0.62;
      if (this.smoothVol < 1e-3) {
        this.smoothVol = 0;
        return 0;
      }
      return this.smoothVol;
    }
    if (this.ctx && isAudioContextRunning(this.ctx)) {
      this.resumeInFlight = false;
    }
    if (this.removeGestureUnlock) {
      this.detachGestureUnlock();
    }
    this.analyser.getByteTimeDomainData(this.data);
    let sum = 0;
    for (let i = 0; i < this.data.length; i++) {
      const n = (this.data[i] - 128) / 128;
      sum += n * n;
    }
    const rms = Math.sqrt(sum / this.data.length);
    const raw = clamp((rms - 0.018) * 6.5, 0, 1);
    this.smoothVol += (raw - this.smoothVol) * 0.38;
    return this.smoothVol;
  }
}
