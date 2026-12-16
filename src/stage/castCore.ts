import type { CharacterId } from '../characters/types.ts';
import type { ParamId, ParamValues, RenderOptions } from '../types/live2d.ts';

/**
 * Stage cast: the main character plus up to MAX_GUESTS guest characters that share one stage.
 *
 * Every actor carries a `linked` flag. The studio keeps producing ONE control frame per tick
 * (sliders, expressions, cursor, webcam / iPhone tracking, speech, agent driver); every linked
 * actor is driven by that frame at the same time, every unlinked actor holds the pose it had
 * when it was unlinked and keeps breathing / blinking on its own physics.
 */
export interface StageActorLayout {
  /** Horizontal offset in clip units at zoom 1 (scales with the stage zoom). */
  offsetX: number;
  /** Vertical offset in clip units at zoom 1 (scales with the stage zoom). */
  offsetY: number;
  /** Size multiplier on top of the stage zoom; the actor stays anchored at its bottom edge. */
  scale: number;
  /** Mirror left/right motion so two actors lean and look toward each other. */
  mirror: boolean;
  /** Follows the live control frame. */
  linked: boolean;
}

export interface GuestActor extends StageActorLayout {
  /** Stable key for React and the runtime registry (the same pack may appear more than once). */
  key: string;
  characterId: CharacterId;
  /** Drawn in front of the main character instead of behind it. */
  front: boolean;
}

export interface StageCast {
  main: StageActorLayout;
  guests: GuestActor[];
}

/** Each guest owns a WebGL2 context; browsers cap live contexts, and phones run out of GPU first. */
export const MAX_GUESTS = 3;
/** Upper bound on raw guest entries retained for deferred remote-package hydration. */
export const MAX_PARSED_GUESTS = MAX_GUESTS * 4;

export const OFFSET_X_RANGE = 1.4;
export const OFFSET_Y_RANGE = 0.6;
export const SCALE_MIN = 0.5;
export const SCALE_MAX = 1.5;

export type PendingCastSource = 'url' | 'storage';

export interface ParsedGuestSpec extends StageActorLayout {
  /** Stable key assigned once at parse time so hydrated guests keep identity across steps. */
  key: string;
  characterId: string;
  front: boolean;
}

export interface ParsedStageCast {
  main: StageActorLayout;
  guests: ParsedGuestSpec[];
}

export interface ResolvedCastResult {
  cast: StageCast;
  /** Number of unresolved `gh:` guests that can still claim one of the `MAX_GUESTS` stage slots. */
  unresolvedRemoteCount: number;
  /** True when at least one remote `gh:` guest resolved into `cast.guests`. */
  hasResolvedRemote: boolean;
}

export interface PendingCastHydration {
  source: PendingCastSource;
  parsed: ParsedStageCast;
  hydratedAny: boolean;
}

export interface InitialCastHydrationPlan {
  initialCast: StageCast;
  pending: PendingCastHydration | null;
}

export interface PendingCastHydrationStep {
  cast: StageCast;
  changed: boolean;
  nextPending: PendingCastHydration | null;
}

const SOLO_LAYOUT: StageActorLayout = { offsetX: 0, offsetY: 0, scale: 1, mirror: false, linked: true };

export function createSoloCast(): StageCast {
  return { main: { ...SOLO_LAYOUT }, guests: [] };
}

let guestKeySeq = 0;
export function nextGuestKey(): string {
  guestKeySeq += 1;
  return `guest-${Date.now().toString(36)}-${guestKeySeq}`;
}

export function clampCastValue(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Evenly spread slots across the stage, left to right, for `count` actors. */
export function slotOffsets(count: number): { xs: number[]; scale: number } {
  if (count <= 1) return { xs: [0], scale: 1 };
  if (count === 2) return { xs: [-0.34, 0.34], scale: 1 };
  if (count === 3) return { xs: [-0.6, 0, 0.6], scale: 0.92 };
  return { xs: [-0.84, -0.28, 0.28, 0.84], scale: 0.82 };
}

/**
 * Re-space every actor. The main character keeps the centre-most slot; guests fill the rest in
 * order, alternating right / left so the first guest lands on the main character's right.
 */
export function arrangeCast(cast: StageCast): StageCast {
  const count = cast.guests.length + 1;
  const { xs, scale } = slotOffsets(count);
  const mainSlot = count === 2 ? 0 : Math.floor((count - 1) / 2);
  const rest = xs.map((_, i) => i).filter((i) => i !== mainSlot);
  // Nearest slots first, right side before left.
  rest.sort((a, b) => Math.abs(a - mainSlot) - Math.abs(b - mainSlot) || b - a);
  return {
    main: { ...cast.main, offsetX: xs[mainSlot], offsetY: 0, scale },
    guests: cast.guests.map((g, i) => ({ ...g, offsetX: xs[rest[i]], offsetY: 0, scale })),
  };
}

export function addGuest(cast: StageCast, characterId: CharacterId): StageCast {
  if (cast.guests.length >= MAX_GUESTS) return cast;
  const guest: GuestActor = {
    ...SOLO_LAYOUT,
    key: nextGuestKey(),
    characterId,
    front: false,
  };
  return arrangeCast({ main: cast.main, guests: [...cast.guests, guest] });
}

function recoverIfUnlinked(cast: StageCast): StageCast {
  if (!cast.main.linked && cast.guests.every((g) => !g.linked)) {
    return linkAll(cast);
  }
  return cast;
}

export function removeGuest(cast: StageCast, key: string): StageCast {
  const guests = cast.guests.filter((g) => g.key !== key);
  if (guests.length === cast.guests.length) return cast;
  if (guests.length === 0) return createSoloCast();
  return recoverIfUnlinked(arrangeCast({ main: cast.main, guests }));
}

const REMOTE_CHARACTER_ID_RE = /^gh:[^/:\s]+\/[^:\s]+:[^/:\s]+$/;

/** Returns true when `characterId` belongs to a remote GitHub package namespace (`gh:<owner>/<repo>[@<ref>]:<id>`). */
export function isRemoteCharacterId(characterId: string): boolean {
  return REMOTE_CHARACTER_ID_RE.test(characterId);
}

/** Returns true when `characterId` is a remote GitHub character registered by `repoSpec`. */
export function isRemoteCharacterFromRepo(characterId: string, repoSpec: string): boolean {
  const trimmed = repoSpec.trim();
  if (!trimmed) return false;
  return characterId.startsWith(`gh:${trimmed}:`);
}

// ---------------------------------------------------------------------------
// Wire codec & deferred remote-guest hydration:
// Format: actors joined by ",", fields joined by "~":  <charId|_>~x~y~scale~flags
// "_" is the main character; flags: l = linked, m = mirror, f = front.
// ---------------------------------------------------------------------------

function encodeLayout(id: string, a: StageActorLayout, front: boolean): string {
  const flags = `${a.linked ? 'l' : ''}${a.mirror ? 'm' : ''}${front ? 'f' : ''}`;
  return [id, a.offsetX.toFixed(2), a.offsetY.toFixed(2), a.scale.toFixed(2), flags].join('~');
}

export function encodeCast(cast: StageCast): string {
  return [
    encodeLayout('_', cast.main, false),
    ...cast.guests.map((g) => encodeLayout(g.characterId, g, g.front)),
  ].join(',');
}

function decodeLayout(fields: string[]): (StageActorLayout & { front: boolean }) | null {
  const x = Number.parseFloat(fields[1] ?? '');
  const y = Number.parseFloat(fields[2] ?? '');
  const s = Number.parseFloat(fields[3] ?? '');
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(s)) return null;
  const flags = fields[4] ?? '';
  return {
    offsetX: clampCastValue(x, -OFFSET_X_RANGE, OFFSET_X_RANGE),
    offsetY: clampCastValue(y, -OFFSET_Y_RANGE, OFFSET_Y_RANGE),
    scale: clampCastValue(s, SCALE_MIN, SCALE_MAX),
    linked: flags.includes('l'),
    mirror: flags.includes('m'),
    front: flags.includes('f'),
  };
}

/**
 * Parses a raw `cast=` URL or localStorage payload without discarding unregistered `gh:` remote
 * guest IDs, assigning stable guest keys once so progressive hydration never remounts existing actors.
 * Returns null for anything malformed.
 */
export function parseRawCast(raw: string | null | undefined): ParsedStageCast | null {
  if (!raw) return null;
  let main: StageActorLayout = { ...SOLO_LAYOUT };
  const guests: ParsedGuestSpec[] = [];
  let sawMain = false;
  for (const chunk of raw.split(',')) {
    const fields = chunk.split('~');
    const layout = decodeLayout(fields);
    if (!layout) return null;
    const { front, ...rest } = layout;
    const id = fields[0] ?? '';
    if (id === '_') {
      main = rest;
      sawMain = true;
      continue;
    }
    if (!id || guests.length >= MAX_PARSED_GUESTS) continue;
    guests.push({ ...rest, key: nextGuestKey(), characterId: id, front });
  }
  if (!sawMain) return null;
  return { main, guests };
}

/**
 * Materializes a parsed cast against currently registered character packs, keeping exact guest
 * order/layouts and reporting how many unresolved remote `gh:` guests can still claim a stage slot.
 */
export function resolveParsedCast(
  parsed: ParsedStageCast | null,
  resolvePackId: (rawId: string) => CharacterId | undefined
): ResolvedCastResult {
  if (!parsed) {
    return { cast: createSoloCast(), unresolvedRemoteCount: 0, hasResolvedRemote: false };
  }
  const guests: GuestActor[] = [];
  let resolvedSlots = 0;
  let unresolvedRemoteCount = 0;
  let hasResolvedRemote = false;

  for (const entry of parsed.guests) {
    const resolvedId = resolvePackId(entry.characterId);
    if (resolvedId) {
      if (guests.length < MAX_GUESTS) {
        guests.push({
          key: entry.key,
          characterId: resolvedId,
          offsetX: entry.offsetX,
          offsetY: entry.offsetY,
          scale: entry.scale,
          mirror: entry.mirror,
          linked: entry.linked,
          front: entry.front,
        });
        if (isRemoteCharacterId(resolvedId)) hasResolvedRemote = true;
      }
      resolvedSlots += 1;
    } else if (isRemoteCharacterId(entry.characterId) && resolvedSlots < MAX_GUESTS) {
      unresolvedRemoteCount += 1;
    }
  }

  if (guests.length === 0) {
    return { cast: createSoloCast(), unresolvedRemoteCount, hasResolvedRemote: false };
  }
  const cast = recoverIfUnlinked({ main: { ...parsed.main }, guests });
  return { cast, unresolvedRemoteCount, hasResolvedRemote };
}

/** Decodes a raw cast string synchronously against `resolvePackId`. Returns null if malformed. */
export function decodeCastWithResolver(
  raw: string | null | undefined,
  resolvePackId: (rawId: string) => CharacterId | undefined
): StageCast | null {
  const parsed = parseRawCast(raw);
  if (!parsed) return null;
  return resolveParsedCast(parsed, resolvePackId).cast;
}

/**
 * Builds the startup stage cast plus any deferred remote-guest hydration plan.
 * URL `cast=` always takes precedence over `localStorage`; OBS never reads `localStorage`.
 */
export function createInitialCastHydrationPlan(input: {
  rawUrlCast: string | null | undefined;
  rawStoredCast: string | null | undefined;
  isObsMode: boolean;
  hasInitialPackages: boolean;
  resolvePackId: (rawId: string) => CharacterId | undefined;
}): InitialCastHydrationPlan {
  const urlParsed = parseRawCast(input.rawUrlCast);
  if (urlParsed) {
    const resolved = resolveParsedCast(urlParsed, input.resolvePackId);
    const pending: PendingCastHydration | null =
      input.hasInitialPackages && resolved.unresolvedRemoteCount > 0
        ? { source: 'url', parsed: urlParsed, hydratedAny: resolved.hasResolvedRemote }
        : null;
    return { initialCast: resolved.cast, pending };
  }

  if (input.isObsMode) {
    return { initialCast: createSoloCast(), pending: null };
  }

  const storedParsed = parseRawCast(input.rawStoredCast);
  if (!storedParsed) {
    return { initialCast: createSoloCast(), pending: null };
  }
  const resolved = resolveParsedCast(storedParsed, input.resolvePackId);
  const pending: PendingCastHydration | null =
    input.hasInitialPackages && resolved.unresolvedRemoteCount > 0
      ? { source: 'storage', parsed: storedParsed, hydratedAny: resolved.hasResolvedRemote }
      : null;
  return { initialCast: resolved.cast, pending };
}

function actorLayoutEquals(a: StageActorLayout, b: StageActorLayout): boolean {
  return (
    a.offsetX === b.offsetX &&
    a.offsetY === b.offsetY &&
    a.scale === b.scale &&
    a.mirror === b.mirror &&
    a.linked === b.linked
  );
}

function stageCastEquals(a: StageCast, b: StageCast): boolean {
  if (!actorLayoutEquals(a.main, b.main)) return false;
  if (a.guests.length !== b.guests.length) return false;
  for (let i = 0; i < a.guests.length; i++) {
    const ga = a.guests[i];
    const gb = b.guests[i];
    if (
      ga.key !== gb.key ||
      ga.characterId !== gb.characterId ||
      ga.front !== gb.front ||
      !actorLayoutEquals(ga, gb)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Re-evaluates a pending cast after a remote package registers characters.
 * Returns the updated cast (preserving `currentCast` reference when nothing changed) and
 * clears `nextPending` once all slot-eligible remote guests have resolved.
 */
export function hydratePendingCastStep(
  pending: PendingCastHydration | null,
  currentCast: StageCast,
  resolvePackId: (rawId: string) => CharacterId | undefined
): PendingCastHydrationStep {
  if (!pending) {
    return { cast: currentCast, changed: false, nextPending: null };
  }
  const resolved = resolveParsedCast(pending.parsed, resolvePackId);
  const changed = !stageCastEquals(currentCast, resolved.cast);
  const nextPending: PendingCastHydration | null =
    resolved.unresolvedRemoteCount > 0
      ? { ...pending, hydratedAny: pending.hydratedAny || changed }
      : null;
  return {
    cast: changed ? resolved.cast : currentCast,
    changed,
    nextPending,
  };
}

/**
 * Decides whether `localStorage` should be flushed to the resolved cast when initial `?pkg=`
 * auto-loading completes with unresolved remote entries still remaining.
 * Preserves stored casts across transient package fetch errors while cleaning truly deleted entries.
 */
export function shouldFlushCastStorageOnAutoLoadComplete(
  source: PendingCastSource,
  hadError: boolean,
  hydratedAny: boolean
): boolean {
  if (!hadError) return true;
  return source === 'url' && hydratedAny;
}

/**
 * Removes every guest actor belonging to an unloaded GitHub package repository,
 * re-spacing remaining actors (or falling back to a solo cast when none remain).
 */
export function removeGuestsFromRepo(cast: StageCast, repoSpec: string): StageCast {
  const trimmed = repoSpec.trim();
  if (!trimmed || cast.guests.length === 0) return cast;
  const guests = cast.guests.filter((g) => !isRemoteCharacterFromRepo(g.characterId, trimmed));
  if (guests.length === cast.guests.length) return cast;
  if (guests.length === 0) return createSoloCast();
  return recoverIfUnlinked(arrangeCast({ main: cast.main, guests }));
}

/** `key === null` addresses the main character. */
export function patchActor(
  cast: StageCast,
  key: string | null,
  patch: Partial<StageActorLayout> & { front?: boolean }
): StageCast {
  const clean: Partial<StageActorLayout> & { front?: boolean } = { ...patch };
  if (clean.offsetX !== undefined) clean.offsetX = clampCastValue(clean.offsetX, -OFFSET_X_RANGE, OFFSET_X_RANGE);
  if (clean.offsetY !== undefined) clean.offsetY = clampCastValue(clean.offsetY, -OFFSET_Y_RANGE, OFFSET_Y_RANGE);
  if (clean.scale !== undefined) clean.scale = clampCastValue(clean.scale, SCALE_MIN, SCALE_MAX);
  if (key === null) {
    const { front: _front, ...layout } = clean;
    return { ...cast, main: { ...cast.main, ...layout } };
  }
  return { ...cast, guests: cast.guests.map((g) => (g.key === key ? { ...g, ...clean } : g)) };
}

/** Link every actor: one control frame drives the whole cast. */
export function linkAll(cast: StageCast): StageCast {
  return {
    main: { ...cast.main, linked: true },
    guests: cast.guests.map((g) => ({ ...g, linked: true })),
  };
}

/** Link only one actor (`null` = main); everyone else holds their current pose. */
export function linkOnly(cast: StageCast, key: string | null): StageCast {
  return {
    main: { ...cast.main, linked: key === null },
    guests: cast.guests.map((g) => ({ ...g, linked: g.key === key })),
  };
}

export function isEveryoneLinked(cast: StageCast): boolean {
  return cast.main.linked && cast.guests.every((g) => g.linked);
}

/**
 * Write the actor's own view into `out` (no allocation). Offsets are multiplied by the stage zoom
 * so the whole cast zooms and pans as one picture; a scaled actor keeps its bottom edge in place.
 */
export function applyActorView(base: RenderOptions, layout: StageActorLayout, out: RenderOptions): RenderOptions {
  out.showMeshWireframe = base.showMeshWireframe;
  out.showPivots = base.showPivots;
  out.showBounds = base.showBounds;
  out.head9AxisEnabled = base.head9AxisEnabled;
  out.backgroundStyle = base.backgroundStyle;
  out.zoom = base.zoom * layout.scale;
  out.panX = base.panX + layout.offsetX * base.zoom;
  out.panY = base.panY + (layout.offsetY - (1 - layout.scale)) * base.zoom;
  return out;
}

const NEGATE_ON_MIRROR: readonly ParamId[] = [
  'ParamAngleX',
  'ParamAngleZ',
  'ParamBodyAngleX',
  'ParamBodyAngleZ',
  'ParamBodyPosX',
  'ParamEyeBallX',
  // Horizontal vergence (`ParamEyeBallDiffX`) stays invariant under horizontal flip (inward stays inward),
  // whereas vertical L/R offset (`ParamEyeBallDiffY`) swaps eyes and therefore negates.
  'ParamEyeBallDiffY',
  'ParamMouthX',
];

const SWAP_ON_MIRROR: ReadonlyArray<readonly [ParamId, ParamId]> = [
  ['ParamEyeLOpen', 'ParamEyeROpen'],
  ['ParamEyeLSmile', 'ParamEyeRSmile'],
  ['ParamBrowLY', 'ParamBrowRY'],
  ['ParamBrowLAngle', 'ParamBrowRAngle'],
  ['ParamBrowLForm', 'ParamBrowRForm'],
  ['ParamArmL', 'ParamArmR'],
];

/** Copy `src` into `out` with left/right motion mirrored. `out` must not alias `src`. */
export function mirrorParams(src: ParamValues, out: ParamValues): ParamValues {
  Object.assign(out, src);
  for (const id of NEGATE_ON_MIRROR) out[id] = -src[id];
  for (const [l, r] of SWAP_ON_MIRROR) {
    out[l] = src[r];
    out[r] = src[l];
  }
  return out;
}

/**
 * In cursor-follow mode every actor should look at the pointer from where it stands. `shift` is
 * the actor's horizontal stage position in clip units; the gains match the cursor mapping in App.
 */
export function applyLookShift(params: ParamValues, shift: number): void {
  if (shift === 0) return;
  const s = clampCastValue(-shift, -1, 1);
  params.ParamAngleX = clampCastValue(params.ParamAngleX + s * 24, -30, 30);
  params.ParamAngleZ = clampCastValue(params.ParamAngleZ + s * -7.5, -30, 30);
  params.ParamBodyAngleX = clampCastValue(params.ParamBodyAngleX + s * 9.5, -15, 15);
  params.ParamBodyAngleZ = clampCastValue(params.ParamBodyAngleZ + s * -5.5, -10, 10);
  params.ParamEyeBallX = clampCastValue(params.ParamEyeBallX + s * 0.88, -1, 1);
}
