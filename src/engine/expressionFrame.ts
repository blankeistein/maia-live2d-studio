import type { ParsedRigManifest } from '../characters/types.ts';
import { evalBezierPath1D } from './bezierWarp.ts';
import { PartRole } from './partRole.ts';

interface Axis {
  readonly cos: number;
  readonly sin: number;
}

function axis(radians: number): Axis {
  return { cos: Math.cos(radians), sin: Math.sin(radians) };
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

/** 眼线决定脸部横轴，张口与闭口素材分别标定。每次载入只计算一次。 */
export function expressionFrame(rig: ParsedRigManifest) {
  const { eyeLCenter: left, eyeRCenter: right, expressionAxes: angles } = rig;
  if (!angles) return null;
  return {
    face: axis(Math.atan2(left[1] - right[1], left[0] - right[0])),
    closed: axis(angles.closedMouth * Math.PI / 180),
    open: axis(angles.openMouth * Math.PI / 180),
    mouth: rig.mouthCenter,
    left,
    right,
  };
}

export type ExpressionFrame = NonNullable<ReturnType<typeof expressionFrame>>;

/** 先把点投影到原画局部坐标，再沿面部方向缩放。所有口腔图层共享同一锚点。 */
export function scaleExpressionPoint(
  out: Float64Array, source: Axis, face: Axis, center: readonly [number, number],
  x: number, y: number, scaleX: number, scaleY: number, offsetX: number, offsetY: number
): void {
  const dx = x - center[0];
  const dy = y - center[1];
  const u = (dx * source.cos + dy * source.sin) * scaleX + offsetX;
  const v = (dy * source.cos - dx * source.sin) * scaleY + offsetY;
  out[0] = center[0] + u * face.cos - v * face.sin;
  out[1] = center[1] + u * face.sin + v * face.cos;
}

export function isExpressionMouthRole(role: PartRole): boolean {
  return (
    role === PartRole.MOUTH_CAVITY ||
    role === PartRole.MOUTH_TEETH ||
    role === PartRole.MOUTH_TONGUE ||
    role === PartRole.MOUTH_TONGUE_OUT ||
    role === PartRole.MOUTH_CLOSED ||
    role === PartRole.MOUTH_POUT
  );
}

export function isExpressionLidRole(role: PartRole, lashBends: boolean): boolean {
  return (
    role === PartRole.EYE_SCLERA ||
    role === PartRole.EYE_CREASE ||
    (!lashBends && (role === PartRole.EYE_LASHES_LOWER || role === PartRole.EYE_LASHES_UPPER))
  );
}

/** 口腔图层在标定面部坐标系 `(u, v)` 下的顶点变形（无临时分配）。 */
export function deformExpressionMouthPoint(
  out: Float64Array,
  frame: ExpressionFrame,
  role: PartRole,
  x: number,
  y: number,
  u: number,
  v: number,
  boundsHeight: number,
  mouthOpen: number,
  mouthForm: number,
  mouthFunnel: number,
  mouthPucker: number,
  mouthX: number,
  mouthPress: number,
  mouthScaleX: number,
  mouthScaleY: number,
  mouthShiftX: number,
  tongueOut: number,
  isFallbackTongue: boolean
): void {
  if (role === PartRole.MOUTH_TONGUE_OUT) {
    const t = clamp01(tongueOut);
    const vClamped = clamp01(v);
    const width = Math.max(0.55, mouthScaleX * 0.96) * (0.76 + t * 0.24);
    const height = 0.32 + t * 0.72;
    const offsetX = mouthShiftX * 0.96 + mouthX * 4.5 * t * vClamped * vClamped;
    const offsetY = t * 3.0 * vClamped - mouthX * (u - 0.5) * 2.4;
    scaleExpressionPoint(out, frame.open, frame.face, frame.mouth, x, y, width, height, offsetX, offsetY);
    return;
  }

  const closed = role === PartRole.MOUTH_CLOSED;
  const pout = role === PartRole.MOUTH_POUT;
  const press = clamp01(mouthPress);
  const source = closed ? frame.closed : pout ? frame.face : frame.open;
  let width = closed
    ? Math.max(0.45, 0.92 + mouthForm * 0.22 - mouthPucker * 0.36 - press * 0.14)
    : pout
      ? Math.max(0.42, 0.72 + mouthFunnel * 0.4 - mouthPucker * 0.2 - press * 0.14)
      : Math.max(0.42, mouthScaleX);
  const height = closed
    ? 1 - press * 0.42
    : pout
      ? (0.52 + mouthOpen * 0.68 + mouthFunnel * 0.16) * (1 - press * 0.30)
      : mouthScaleY;
  const lift = pout
    ? 0
    : mouthForm * evalBezierPath1D(u, 1, 0, 0, 1) * (closed ? 3.2 * (1 - press * 0.35) : 2.3);
  const tongue = role === PartRole.MOUTH_TONGUE ? 1.3 * mouthOpen * mouthOpen : 0;
  let offsetX = mouthShiftX;
  let offsetY = tongue - lift - mouthX * (u - 0.5) * 4.8;

  if (isFallbackTongue) {
    const t = clamp01(tongueOut);
    if (t > 0) {
      const vClamped = clamp01(v);
      const vPow = Math.pow(vClamped, 1.35);
      width *= 1 - t * (0.14 + 0.16 * vPow);
      offsetX += mouthX * 4.5 * t * vPow;
      offsetY += t * boundsHeight * 0.12 * (1 - vClamped) + t * (boundsHeight * 0.52 + 8.0) * vPow;
    }
  }

  scaleExpressionPoint(out, source, frame.face, frame.mouth, x, y, width, height, offsetX, offsetY);
}

/** 眼睑/眼白图层在标定面部坐标系 `(u, v)` 下的顶点变形（复用 `axParallax` 与虹膜透视同步）。 */
export function deformExpressionLidPoint(
  out: Float64Array,
  frame: ExpressionFrame,
  role: PartRole,
  isLeftPart: boolean,
  x: number,
  y: number,
  u: number,
  open: number,
  smile: number,
  axParallax: number,
  eyeBlinkScale: number,
  lashWiggle: number
): void {
  const center = isLeftPart ? frame.left : frame.right;
  const height = 0.05 + Math.max(0.04, open) * 0.95;
  const width = 1 - Math.max(0, isLeftPart ? -axParallax : axParallax) * 0.10;
  const drop = (1 - height) * 3.0 * eyeBlinkScale;
  const wing = role === PartRole.EYE_LASHES_UPPER ? lashWiggle * (isLeftPart ? u : 1 - u) : 0;
  scaleExpressionPoint(out, frame.face, frame.face, center, x, y, width, height, 0, drop + wing - smile * 1.6);
}
