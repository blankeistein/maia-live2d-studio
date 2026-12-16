import { findCharacterPack } from '../characters/registry';
import type { CharacterId } from '../characters/types';
import {
  decodeCastWithResolver,
  encodeCast,
  type StageCast,
} from './castCore';

export {
  MAX_GUESTS,
  MAX_PARSED_GUESTS,
  OFFSET_X_RANGE,
  OFFSET_Y_RANGE,
  SCALE_MAX,
  SCALE_MIN,
  addGuest,
  applyActorView,
  applyLookShift,
  arrangeCast,
  createInitialCastHydrationPlan,
  createSoloCast,
  decodeCastWithResolver,
  encodeCast,
  hydratePendingCastStep,
  isEveryoneLinked,
  isRemoteCharacterFromRepo,
  isRemoteCharacterId,
  linkAll,
  linkOnly,
  mirrorParams,
  parseRawCast,
  patchActor,
  removeGuest,
  removeGuestsFromRepo,
  resolveParsedCast,
  shouldFlushCastStorageOnAutoLoadComplete,
  type GuestActor,
  type InitialCastHydrationPlan,
  type ParsedGuestSpec,
  type ParsedStageCast,
  type PendingCastHydration,
  type PendingCastHydrationStep,
  type PendingCastSource,
  type ResolvedCastResult,
  type StageActorLayout,
  type StageCast,
} from './castCore';

// ---------------------------------------------------------------------------
// Persistence: compact `cast=` URL value (share links, OBS browser sources) + localStorage.
// Format: actors joined by ",", fields joined by "~":  <charId|_>~x~y~scale~flags
// "_" is the main character; flags: l = linked, m = mirror, f = front.
// ---------------------------------------------------------------------------

const CAST_STORAGE_KEY = 'live2d-studio-stage-cast';

const resolveRegisteredPackId = (rawId: string): CharacterId | undefined =>
  findCharacterPack(rawId)?.id;

/** Returns null for anything malformed, so callers fall back to a solo cast. */
export function decodeCast(raw: string | null | undefined): StageCast | null {
  return decodeCastWithResolver(raw, resolveRegisteredPackId);
}

export function readRawStoredCast(): string | null {
  try {
    return window.localStorage.getItem(CAST_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function loadStoredCast(): StageCast | null {
  return decodeCast(readRawStoredCast());
}

export function storeCast(cast: StageCast): void {
  try {
    if (cast.guests.length === 0) window.localStorage.removeItem(CAST_STORAGE_KEY);
    else window.localStorage.setItem(CAST_STORAGE_KEY, encodeCast(cast));
  } catch {
    // ignore storage errors
  }
}
