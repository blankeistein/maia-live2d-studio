import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  FolderOpen,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import {
  isDefaultBeatGrooveSettings,
  type BeatGrooveSettings,
} from '../engine/musicBeatGroove';
import { useI18n } from '../i18n/translations';
import { StudioSlider } from './StudioSlider';

interface MusicPlayerBarProps {
  title: string;
  trackKey: string;
  playing: boolean;
  currentTime: number;
  duration: number;
  beatGrooveEnabled: boolean;
  beatGrooveBpm: number;
  beatGrooveSettings: BeatGrooveSettings;
  faceTrackingActive: boolean;
  isMobile: boolean;
  inspectorOpen: boolean;
  mobileSheetOpen: boolean;
  onTogglePlay: () => void;
  onSeek: (timeSec: number) => void;
  onReplaceTrack: () => void;
  onToggleBeatGroove: () => void;
  onUpdateBeatGrooveSettings: (patch: Partial<BeatGrooveSettings>) => void;
  onResetBeatGrooveSettings: () => void;
  onStop: () => void;
}

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export const MusicPlayerBar: React.FC<MusicPlayerBarProps> = React.memo(
  ({
    title,
    trackKey,
    playing,
    currentTime,
    duration,
    beatGrooveEnabled,
    beatGrooveBpm,
    beatGrooveSettings,
    faceTrackingActive,
    isMobile,
    inspectorOpen,
    mobileSheetOpen,
    onTogglePlay,
    onSeek,
    onReplaceTrack,
    onToggleBeatGroove,
    onUpdateBeatGrooveSettings,
    onResetBeatGrooveSettings,
    onStop,
  }) => {
    const { t } = useI18n();
    const [tuningOpen, setTuningOpen] = useState(false);
    const [scrubValue, setScrubValue] = useState<number | null>(null);
    const scrubRef = useRef({ active: false, committed: false, value: 0 });

    const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
    const seekable = safeDuration > 0;

    // Cancel any in-flight scrub cleanly if the track changes or becomes non-seekable.
    useEffect(() => {
      scrubRef.current = { active: false, committed: true, value: 0 };
      setScrubValue(null);
    }, [trackKey, seekable]);

    useEffect(() => {
      if (!beatGrooveEnabled) setTuningOpen(false);
    }, [beatGrooveEnabled]);

    const commitScrub = useCallback(() => {
      const s = scrubRef.current;
      if (!s.active || s.committed) return;
      s.committed = true;
      s.active = false;
      setScrubValue(null);
      if (seekable) {
        onSeek(Math.max(0, Math.min(safeDuration, s.value)));
      }
    }, [onSeek, safeDuration, seekable]);

    const cancelScrub = useCallback(() => {
      scrubRef.current = { active: false, committed: true, value: 0 };
      setScrubValue(null);
    }, []);

    const displayTime = Math.max(
      0,
      Math.min(safeDuration || Number.MAX_SAFE_INTEGER, scrubValue ?? currentTime)
    );
    const progressPct = seekable ? Math.max(0, Math.min(100, (displayTime / safeDuration) * 100)) : 0;
    const grooveMutedByFace =
      beatGrooveEnabled && faceTrackingActive && !beatGrooveSettings.allowDuringFaceTracking;
    const isDefaultSettings = isDefaultBeatGrooveSettings(beatGrooveSettings);

    // On mobile without a bottom sheet, anchor cleanly above Dock (10px), Quick Mode Switcher
    // (+68px), and WorkshopShelf (+124px) so controls never overlap.
    const positionClass = isMobile
      ? 'fixed left-2.5 right-2.5 z-30'
      : inspectorOpen
        ? 'fixed top-[76px] right-[332px] z-30 w-[316px]'
        : 'fixed top-[128px] right-3 z-30 w-[308px]';

    const positionStyle: React.CSSProperties | undefined = isMobile
      ? mobileSheetOpen
        ? { top: 'calc(max(8px, env(safe-area-inset-top)) + 60px)' }
        : { bottom: 'calc(max(10px, env(safe-area-inset-bottom)) + 182px)' }
      : undefined;

    return (
      <div
        data-testid="music-player-bar"
        className={`pointer-events-auto rounded-2xl hig-material-elevated px-2.5 py-2 flex flex-col gap-1.5 ${positionClass}`}
        style={positionStyle}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            data-testid="music-play-toggle"
            onClick={onTogglePlay}
            aria-label={playing ? t.musicPause : t.musicPlay}
            title={playing ? t.musicPause : t.musicPlay}
            className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center shrink-0 cursor-pointer"
            style={{
              background: 'var(--md-sys-color-primary-container)',
              color: 'var(--md-sys-color-on-primary-container)',
            }}
          >
            {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
          </button>

          <span
            data-testid="music-track-title"
            className="text-[11px] font-medium truncate flex-1 min-w-0"
            style={{ color: 'var(--md-sys-color-on-surface)' }}
            title={title}
          >
            {title}
          </span>

          <button
            type="button"
            data-testid="music-groove-toggle"
            onClick={onToggleBeatGroove}
            aria-pressed={beatGrooveEnabled}
            aria-label={t.musicBeatGroove}
            title={t.musicBeatGroove}
            className="md3-interactive h-7 px-2 rounded-full flex items-center gap-1 text-[10px] font-semibold shrink-0 cursor-pointer"
            style={{
              background: grooveMutedByFace
                ? 'var(--md-sys-color-surface-container-high)'
                : beatGrooveEnabled
                  ? 'var(--md-sys-color-primary-container)'
                  : 'var(--md-sys-color-surface-container-high)',
              color: grooveMutedByFace
                ? 'var(--md-sys-color-on-surface-variant)'
                : beatGrooveEnabled
                  ? 'var(--md-sys-color-on-primary-container)'
                  : 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            <Activity className="w-3 h-3 shrink-0" />
            <span className="font-mono-num">
              {grooveMutedByFace
                ? t.musicBeatFaceMutedTag
                : beatGrooveEnabled && beatGrooveBpm > 0
                  ? `${beatGrooveBpm}`
                  : t.musicBeatGroove}
            </span>
          </button>

          {beatGrooveEnabled && (
            <button
              type="button"
              data-testid="music-tune-toggle"
              onClick={() => setTuningOpen((v) => !v)}
              aria-expanded={tuningOpen}
              aria-label={t.musicBeatTune}
              title={t.musicBeatTune}
              className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center shrink-0 cursor-pointer"
              style={{
                background: tuningOpen
                  ? 'var(--md-sys-color-secondary-container)'
                  : 'transparent',
                color: tuningOpen
                  ? 'var(--md-sys-color-on-secondary-container)'
                  : 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            data-testid="music-replace-btn"
            onClick={onReplaceTrack}
            aria-label={t.musicReplace}
            title={t.musicReplace}
            className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center shrink-0 cursor-pointer"
            style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
          >
            <FolderOpen className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            data-testid="music-stop-btn"
            onClick={onStop}
            aria-label={t.musicStop}
            title={t.musicStop}
            className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center shrink-0 cursor-pointer"
            style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
          >
            <Square className="w-3 h-3" />
          </button>
        </div>

        <div className="flex items-center gap-2">
          <span
            className="font-mono-num text-[10px] w-8 text-left shrink-0"
            style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
          >
            {formatClock(displayTime)}
          </span>

          <div className="relative flex-1 flex items-center h-5">
            <div
              className="pointer-events-none absolute left-0 right-0 h-[5px] rounded-full overflow-hidden"
              style={{ background: 'var(--md-sys-color-surface-container-highest)' }}
            >
              <div
                className="absolute top-0 bottom-0 left-0 rounded-full"
                style={{
                  width: `${progressPct}%`,
                  background: 'var(--md-sys-color-primary)',
                }}
              />
            </div>

            <input
              type="range"
              data-testid="music-seek-slider"
              aria-label={t.musicSeek}
              aria-valuetext={`${formatClock(displayTime)} / ${formatClock(safeDuration)}`}
              className="studio-slider studio-slider--overlay relative z-10 touch-none"
              min={0}
              max={seekable ? safeDuration : 1}
              step={0.1}
              value={seekable ? displayTime : 0}
              disabled={!seekable}
              onPointerDown={(e) => {
                if (!seekable) return;
                const val = Number.parseFloat(e.currentTarget.value);
                scrubRef.current = {
                  active: true,
                  committed: false,
                  value: Number.isFinite(val) ? val : displayTime,
                };
                setScrubValue(scrubRef.current.value);
              }}
              onChange={(e) => {
                if (!seekable) return;
                const val = Number.parseFloat(e.target.value);
                if (!Number.isFinite(val)) return;
                if (scrubRef.current.active) {
                  scrubRef.current.value = val;
                  setScrubValue(val);
                } else {
                  onSeek(Math.max(0, Math.min(safeDuration, val)));
                }
              }}
              onPointerUp={commitScrub}
              onPointerCancel={cancelScrub}
              onLostPointerCapture={() => {
                if (scrubRef.current.active && !scrubRef.current.committed) {
                  cancelScrub();
                }
              }}
              onBlur={commitScrub}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && scrubRef.current.active) {
                  e.preventDefault();
                  cancelScrub();
                }
              }}
            />
          </div>

          <span
            className="font-mono-num text-[10px] w-8 text-right shrink-0"
            style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
          >
            {formatClock(safeDuration)}
          </span>
        </div>

        {beatGrooveEnabled && tuningOpen && (
          <div
            data-testid="music-tuning-drawer"
            className="pt-2 mt-0.5 border-t flex flex-col gap-2"
            style={{ borderColor: 'var(--hig-separator)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="text-[11px] font-semibold"
                style={{ color: 'var(--md-sys-color-on-surface)' }}
              >
                {t.musicBeatTune}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={onResetBeatGrooveSettings}
                  disabled={isDefaultSettings}
                  aria-label={t.musicBeatReset}
                  title={t.musicBeatReset}
                  className="md3-interactive h-6 px-2 rounded-full flex items-center gap-1 text-[10px] font-medium cursor-pointer disabled:opacity-40 disabled:cursor-default"
                  style={{
                    background: 'var(--md-sys-color-surface-container-high)',
                    color: 'var(--md-sys-color-on-surface-variant)',
                  }}
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>{t.musicBeatReset}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTuningOpen(false)}
                  aria-label={t.closePanel}
                  className="md3-interactive w-6 h-6 rounded-full flex items-center justify-center cursor-pointer"
                  style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <StudioSlider
              label={t.musicBeatIntensity}
              value={beatGrooveSettings.intensity}
              min={0.2}
              max={1.6}
              step={0.05}
              defaultValue={1.0}
              unit="×"
              onChange={(val) => onUpdateBeatGrooveSettings({ intensity: val })}
            />

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <div className="min-w-0">
                <div
                  className="text-[11px] font-medium truncate"
                  style={{ color: 'var(--md-sys-color-on-surface)' }}
                >
                  {t.musicBeatFaceOverlay}
                </div>
                <div
                  className="text-[10px] leading-tight"
                  style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
                >
                  {t.musicBeatFaceOverlayHint}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                data-testid="music-face-overlay-toggle"
                aria-checked={beatGrooveSettings.allowDuringFaceTracking}
                onClick={() =>
                  onUpdateBeatGrooveSettings({
                    allowDuringFaceTracking: !beatGrooveSettings.allowDuringFaceTracking,
                  })
                }
                className="relative w-9 h-5 rounded-full shrink-0 transition-colors cursor-pointer"
                style={{
                  background: beatGrooveSettings.allowDuringFaceTracking
                    ? 'var(--md-sys-color-primary)'
                    : 'var(--md-sys-color-surface-container-highest)',
                }}
              >
                <span
                  className="block w-3.5 h-3.5 rounded-full transition-transform"
                  style={{
                    background: beatGrooveSettings.allowDuringFaceTracking
                      ? 'var(--md-sys-color-on-primary)'
                      : 'var(--md-sys-color-outline)',
                    transform: beatGrooveSettings.allowDuringFaceTracking
                      ? 'translateX(19px)'
                      : 'translateX(3px)',
                  }}
                />
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }
);
