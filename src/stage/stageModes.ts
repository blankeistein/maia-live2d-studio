/**
 * Pure mode-exclusivity transition planners and main-loop execution policy for Studio's
 * full-stage modes (Holo Card, SAR Card, Desktop Pet, and Mini Stage / PiP).
 */

export interface HoloCardExitSettings {
  immersive: boolean;
  subjectMode: string;
  bgPreset: string;
}

export interface StageModeSnapshot {
  holoCardOpen: boolean;
  sarCardOpen: boolean;
  petOpen: boolean;
  miniStageOpen: boolean;
}

export interface HoloCardTogglePlan {
  action: 'exit' | 'enter';
  closeMiniStage: boolean;
  closePet: boolean;
  closeSarCard: boolean;
  dismissOverlays: boolean;
}

export interface SarCardTransitionPlan {
  action: 'close' | 'open';
  exitHoloCard: boolean;
  dismissOverlays: boolean;
}

export interface ExternalPetOpenPlan {
  exitHoloCard: boolean;
  dismissOverlays: boolean;
}

export interface PetStatusLike {
  open: boolean;
  visible: boolean;
}

export interface PetCloseResolution<T extends PetStatusLike> {
  closed: boolean;
  nextStatus: T | null;
}

export interface MainLoopPolicyInput {
  isObsMode: boolean;
  sarCardOpen: boolean;
  petOpen: boolean;
  miniStageOpen: boolean;
  obsMirrorStreaming: boolean;
  isBackgroundTick: boolean;
  documentHidden: boolean;
}

export interface MainLoopPolicy {
  /** Skip tracking, physics, rendering, and UI sync early when nothing visible needs main-stage ticks. */
  skipFrame: boolean;
  /** Render the main WebGL2 stage (normal Studio, Holo Card live source, mobile feedback, or guests). */
  renderMainStage: boolean;
  /** Forward the stepped frame to the floating Mini Stage PiP renderer. */
  renderMiniStage: boolean;
  /** Run the periodic React UI parameter and telemetry sync (`setUiParams` / `setTelemetry`). */
  syncUiState: boolean;
}

/**
 * Resets transient Holo Card settings whenever the card is exited — whether directly or
 * because another full-stage mode (SAR Card, Desktop Pet, Mini Stage, Tour) takes over.
 */
export function resetHoloCardExitSettings<T extends HoloCardExitSettings>(prev: T): T {
  const nextBg = prev.bgPreset === 'custom' ? 'prism_cosmos' : prev.bgPreset;
  if (!prev.immersive && prev.subjectMode === 'live2d' && nextBg === prev.bgPreset) {
    return prev;
  }
  return {
    ...prev,
    immersive: false,
    subjectMode: 'live2d',
    bgPreset: nextBg,
  };
}

/**
 * Plans a Holo Card toggle while preserving mutual exclusivity with Mini Stage, Desktop Pet,
 * and SAR Card.
 */
export function planHoloCardToggle(state: StageModeSnapshot): HoloCardTogglePlan {
  if (state.holoCardOpen) {
    return {
      action: 'exit',
      closeMiniStage: false,
      closePet: false,
      closeSarCard: false,
      dismissOverlays: false,
    };
  }
  return {
    action: 'enter',
    closeMiniStage: state.miniStageOpen,
    closePet: state.petOpen,
    closeSarCard: state.sarCardOpen,
    dismissOverlays: true,
  };
}

/**
 * Final invariant check before setting `holoCardOpen = true`: Holo Card must never become
 * active while Desktop Pet or Mini Stage owns the stage, because `<HoloCardStage>` stays
 * unmounted while `holoCardOpen` hides Studio chrome and blocks global shortcuts.
 */
export function canCommitEnterHoloCard(state: {
  petOpen: boolean;
  miniStageOpen: boolean;
}): boolean {
  return !state.petOpen && !state.miniStageOpen;
}

/**
 * Plans opening or toggling the full-screen SAR Card modal. Opening SAR always exits Holo Card
 * cleanly and dismisses Studio overlays so multiple full-screen WebGL editors never stack.
 */
export function planSarCardTransition(
  state: { sarCardOpen: boolean; holoCardOpen: boolean },
  mode: 'toggle' | 'open'
): SarCardTransitionPlan {
  if (mode === 'toggle' && state.sarCardOpen) {
    return {
      action: 'close',
      exitHoloCard: false,
      dismissOverlays: false,
    };
  }
  return {
    action: 'open',
    exitHoloCard: state.holoCardOpen,
    dismissOverlays: true,
  };
}

/**
 * Plans cleanup when Desktop Pet reports `open: true` externally (initial bridge sync or
 * WebSocket status push), matching manual Desktop Pet activation.
 */
export function planExternalPetOpened(state: {
  holoCardOpen: boolean;
}): ExternalPetOpenPlan {
  return {
    exitHoloCard: state.holoCardOpen,
    dismissOverlays: true,
  };
}

/**
 * Resolves a `/api/pet/close` response into a consistent `{ closed, nextStatus }` pair.
 * If the server confirms `ok: true` without echoing a `status` payload, synthesizes a
 * closed status so `petOpenRef` and React state never desync from the confirmed close.
 */
export function resolvePetCloseResult<T extends PetStatusLike>(
  res: { ok: boolean; status?: T },
  prevStatus: T
): PetCloseResolution<T> {
  if (res.status) {
    return {
      closed: !res.status.open,
      nextStatus: res.status,
    };
  }
  if (res.ok) {
    return {
      closed: true,
      nextStatus: { ...prevStatus, open: false, visible: false },
    };
  }
  if (!prevStatus.open) {
    return {
      closed: true,
      nextStatus: null,
    };
  }
  return {
    closed: false,
    nextStatus: null,
  };
}

/**
 * Decides whether Studio may execute interactive voice/keyword stage commands (character
 * transform, expression switch, prop toggle). Blocked in OBS mode and whenever a mutually
 * exclusive full-stage mode (Holo Card, SAR Card, Desktop Pet) owns the stage.
 */
export function canAcceptStageInteractiveCommand(input: {
  isObsMode: boolean;
  holoCardOpen: boolean;
  sarCardOpen: boolean;
  petOpen: boolean;
}): boolean {
  return !input.isObsMode && !input.holoCardOpen && !input.sarCardOpen && !input.petOpen;
}

/**
 * Decides whether the Studio Agent Driver client should report itself paused to the bridge.
 * Matches every non-OBS condition where Studio skips `agentDriver.sample(...)` (Desktop Pet
 * active, or SAR Card modal pausing the hidden main loop without PiP / OBS streaming).
 */
export function shouldPauseStudioAgentDriver(input: {
  petOpen: boolean;
  sarCardOpen: boolean;
  miniStageOpen: boolean;
  obsMirrorStreaming: boolean;
}): boolean {
  return input.petOpen || (input.sarCardOpen && !input.miniStageOpen && !input.obsMirrorStreaming);
}

/**
 * Decides what the main Studio `requestAnimationFrame` loop should execute on a given tick.
 *
 * In OBS Browser Source mode (`isObsMode`):
 * - The main WebGL2 stage always renders regardless of Studio overlay flags, while ~15Hz React
 *   `setUiParams` / `setTelemetry` commits are disabled (`syncUiState: false`) because Studio
 *   UI chrome is unmounted in OBS mode.
 *
 * When the full-screen SAR Card modal covers Studio (`sarCardOpen && !isObsMode`):
 * - Hidden main-stage rendering and ~15Hz React `setUiParams` updates are always paused so
 *   `SarCardStage` and `SarLibraryPanel` do not re-render behind the modal.
 * - If neither Mini Stage PiP nor an active OBS mirror stream needs frames, the entire frame
 *   step is skipped early.
 */
export function resolveMainLoopPolicy(input: MainLoopPolicyInput): MainLoopPolicy {
  if (input.isObsMode) {
    return {
      skipFrame: false,
      renderMainStage: true,
      renderMiniStage: false,
      syncUiState: false,
    };
  }

  if (input.petOpen) {
    return {
      skipFrame: input.sarCardOpen,
      renderMainStage: false,
      renderMiniStage: false,
      syncUiState: !input.sarCardOpen,
    };
  }

  if (input.sarCardOpen) {
    const keepStepping = input.miniStageOpen || input.obsMirrorStreaming;
    return {
      skipFrame: !keepStepping,
      renderMainStage: false,
      renderMiniStage: input.miniStageOpen,
      syncUiState: false,
    };
  }

  if (input.isBackgroundTick && input.documentHidden && !input.miniStageOpen) {
    return {
      skipFrame: false,
      renderMainStage: false,
      renderMiniStage: false,
      syncUiState: false,
    };
  }

  return {
    skipFrame: false,
    renderMainStage: !input.miniStageOpen,
    renderMiniStage: input.miniStageOpen,
    syncUiState: true,
  };
}
