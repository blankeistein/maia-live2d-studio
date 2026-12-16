import type { ParamValues } from '../types/live2d';

export interface EyeGazeAnchor {
  x: number;
  y: number;
  radiusX: number;
  radiusY: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface CursorGazeTargets {
  eyeTargetX: number;
  eyeTargetY: number;
  headTargetX: number;
  headTargetY: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Resolve normalized eye and head/body cursor gaze targets.
 * Anchors to the rendered eye midpoint when pointer client coordinates and an eye anchor
 * are both available, and zeros head/body targets when `eyesOnly` is enabled.
 */
export function computeCursorGazeTargets(input: {
  cursorTarget: Point2D;
  pointerClient: Point2D | null;
  eyeAnchor: EyeGazeAnchor | null;
  eyesOnly: boolean;
}): CursorGazeTargets {
  let eyeTargetX = clamp(input.cursorTarget.x, -1, 1);
  let eyeTargetY = clamp(input.cursorTarget.y, -1, 1);
  let headTargetX = eyeTargetX;
  let headTargetY = eyeTargetY;

  if (input.pointerClient && input.eyeAnchor) {
    const rx = Math.max(1, input.eyeAnchor.radiusX);
    const ry = Math.max(1, input.eyeAnchor.radiusY);
    const dx = input.pointerClient.x - input.eyeAnchor.x;
    const dy = -(input.pointerClient.y - input.eyeAnchor.y);
    eyeTargetX = Math.tanh((dx / rx) * 1.32) || 0;
    eyeTargetY = Math.tanh((dy / ry) * 1.32) || 0;
    headTargetX = Math.tanh((dx / (rx * 1.45)) * 1.12) || 0;
    headTargetY = Math.tanh((dy / (ry * 1.45)) * 1.12) || 0;
  }

  if (input.eyesOnly) {
    headTargetX = 0;
    headTargetY = 0;
  }

  return { eyeTargetX, eyeTargetY, headTargetX, headTargetY };
}

/** Smoothly advance eye and head/body cursor states with decoupled time constants. */
export function stepCursorGaze(
  eyeSmooth: Point2D,
  headSmooth: Point2D,
  targets: CursorGazeTargets,
  dt: number
): void {
  const safeDt = Math.max(0, dt);
  const eyeAlpha = 1 - Math.exp(-15.5 * safeDt);
  const headAlpha = 1 - Math.exp(-6.8 * safeDt);
  eyeSmooth.x = lerp(eyeSmooth.x, targets.eyeTargetX, eyeAlpha);
  eyeSmooth.y = lerp(eyeSmooth.y, targets.eyeTargetY, eyeAlpha);
  headSmooth.x = lerp(headSmooth.x, targets.headTargetX, headAlpha);
  headSmooth.y = lerp(headSmooth.y, targets.headTargetY, headAlpha);
}

/** Apply smoothed eye and head/body cursor gaze offsets onto a working parameter frame. */
export function applyCursorGazeParams(
  working: ParamValues,
  eyeSmooth: Point2D,
  headSmooth: Point2D
): void {
  working.ParamEyeBallX = clamp(eyeSmooth.x * 0.96, -1, 1);
  working.ParamEyeBallY = clamp(eyeSmooth.y * 0.92, -1, 1);

  const hx = headSmooth.x;
  const hy = headSmooth.y;
  if (Math.abs(hx) > 0.0005 || Math.abs(hy) > 0.0005) {
    working.ParamAngleX = clamp(working.ParamAngleX + hx * 22, -30, 30);
    working.ParamAngleY = clamp(working.ParamAngleY + hy * 16, -30, 30);
    working.ParamAngleZ = clamp(working.ParamAngleZ + hx * -6.5, -30, 30);
    working.ParamBodyAngleX = clamp(working.ParamBodyAngleX + hx * 8.5, -15, 15);
    working.ParamBodyAngleY = clamp(working.ParamBodyAngleY + hy * 4.0, -10, 10);
    working.ParamBodyAngleZ = clamp(working.ParamBodyAngleZ + hx * -4.8, -12, 12);
    working.ParamArmL = clamp(working.ParamArmL - hx * 0.12 + hy * 0.06, -1, 1);
    working.ParamArmR = clamp(working.ParamArmR + hx * 0.12 + hy * 0.06, -1, 1);
  }
}
