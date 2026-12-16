import { useCallback, useEffect, useRef, useState } from 'react';
import type { MusicChoice } from '../components/OptionMenu';
import {
  classifyPlaybackError,
  DEFAULT_BEAT_GROOVE_SETTINGS,
  isCurrentAudioEventForSource,
  MusicBeatGrooveController,
  normalizeBeatGrooveSettings,
  shouldAutoResumeOnGesture,
  type BeatGrooveSettings,
} from '../engine/musicBeatGroove';
import { useI18n } from '../i18n/translations';

const MUSIC_CONSENT_KEY = 'live2d-studio-bgm-consent';
const BEAT_GROOVE_ENABLED_KEY = 'live2d-studio-music-beat-groove';
const BEAT_GROOVE_SETTINGS_KEY = 'live2d-studio-music-beat-groove-settings';

function readMusicConsent(): 'on' | 'off' | null {
  try {
    const value = window.localStorage.getItem(MUSIC_CONSENT_KEY);
    return value === 'on' || value === 'off' ? value : null;
  } catch {
    return null;
  }
}

function writeMusicConsent(value: 'on' | 'off'): void {
  try {
    window.localStorage.setItem(MUSIC_CONSENT_KEY, value);
  } catch {
    // ignore storage errors
  }
}

function readBeatGrooveEnabled(): boolean {
  try {
    return window.localStorage.getItem(BEAT_GROOVE_ENABLED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeBeatGrooveEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(BEAT_GROOVE_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

function readBeatGrooveSettings(): BeatGrooveSettings {
  try {
    const raw = window.localStorage.getItem(BEAT_GROOVE_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_BEAT_GROOVE_SETTINGS };
    return normalizeBeatGrooveSettings(JSON.parse(raw) as Partial<BeatGrooveSettings>);
  } catch {
    return { ...DEFAULT_BEAT_GROOVE_SETTINGS };
  }
}

function writeBeatGrooveSettings(settings: BeatGrooveSettings): void {
  try {
    window.localStorage.setItem(BEAT_GROOVE_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

function formatTrackTitle(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '').trim() || fileName;
}

// Probe a candidate separately so bad files never replace working media.
export function validateMedia(url: string, type: 'image' | 'audio'): Promise<boolean> {
  return new Promise((resolve) => {
    const media = type === 'image' ? new Image() : new Audio();
    const timer = window.setTimeout(() => finish(false), 12_000);
    function finish(valid: boolean) {
      window.clearTimeout(timer);
      media.onerror = null;
      if (media instanceof HTMLAudioElement) {
        media.oncanplay = null;
        media.removeAttribute('src');
        media.load();
      } else {
        media.onload = null;
      }
      resolve(valid);
    }
    media.onerror = () => finish(false);
    if (media instanceof HTMLAudioElement) {
      media.preload = 'auto';
      media.oncanplay = () => finish(true);
    } else {
      media.onload = () => finish(media.naturalWidth > 0 && media.naturalHeight > 0);
    }
    media.src = url;
  });
}

const defaultBgm = `${import.meta.env.BASE_URL}bgm/default.m4a`;

export function useStudioMusic(isObsMode: boolean, notify: (message: string) => void) {
  const { t } = useI18n();
  const bgmRef = useRef<HTMLAudioElement>(null);
  const musicFileRef = useRef<HTMLInputElement>(null);
  const beatGrooveRef = useRef<MusicBeatGrooveController>(new MusicBeatGrooveController());

  const [musicChoice, setMusicChoice] = useState<MusicChoice>(() =>
    import.meta.env.HAS_DEFAULT_MUSIC && readMusicConsent() === 'on' ? 'default' : 'off'
  );
  const [customMusicUrl, setCustomMusicUrl] = useState<string | null>(null);
  const [customMusicTitle, setCustomMusicTitle] = useState<string>('');
  const [musicTrackKey, setMusicTrackKey] = useState<string>('default');
  const [musicPlaying, setMusicPlaying] = useState<boolean>(false);
  const [musicTime, setMusicTime] = useState<number>(0);
  const [musicDuration, setMusicDuration] = useState<number>(0);

  const [beatGrooveEnabled, setBeatGrooveEnabled] = useState<boolean>(() =>
    isObsMode ? false : readBeatGrooveEnabled()
  );
  const [beatGrooveSettings, setBeatGrooveSettings] = useState<BeatGrooveSettings>(() =>
    readBeatGrooveSettings()
  );
  const [beatGrooveBpm, setBeatGrooveBpm] = useState<number>(0);

  const choiceRef = useRef(musicChoice);
  const urlRef = useRef<string | null>(null);
  const expectedSrcRef = useRef<string | null>(null);
  const trackSeqRef = useRef(0);
  const loadId = useRef(0);
  const playbackId = useRef(0);
  const pendingAutoResumeRef = useRef(false);
  const lastBpmRef = useRef(0);

  const beatGrooveEnabledRef = useRef(beatGrooveEnabled);
  beatGrooveEnabledRef.current = beatGrooveEnabled;

  const beatGrooveSettingsRef = useRef(beatGrooveSettings);
  beatGrooveSettingsRef.current = beatGrooveSettings;

  const failureMessage = useRef(t.playbackFailed);
  failureMessage.current = t.playbackFailed;

  const isCurrentEvent = useCallback((el: HTMLAudioElement): boolean => {
    return isCurrentAudioEventForSource(
      choiceRef.current,
      expectedSrcRef.current,
      el.getAttribute('src')
    );
  }, []);

  const syncDetectedBpm = useCallback((bpm: number) => {
    const rounded = bpm > 0 ? Math.round(bpm) : 0;
    if (rounded !== lastBpmRef.current) {
      lastBpmRef.current = rounded;
      setBeatGrooveBpm(rounded);
    }
  }, []);

  const startPlaybackGuarded = useCallback(
    (audio: HTMLAudioElement, id: number, auto: boolean) => {
      // Only create & attach Web Audio graph lazily when beat groove is enabled,
      // but ALWAYS resume an already-bound AudioContext so BGM is never silenced
      // after toggling groove off -> pause -> play.
      if (beatGrooveEnabledRef.current) {
        beatGrooveRef.current.attach(audio);
      }
      beatGrooveRef.current.resumeIfNeeded();

      void audio.play().then(
        () => {
          if (id !== playbackId.current) return;
          pendingAutoResumeRef.current = false;
          setMusicPlaying(true);
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            setMusicDuration(audio.duration);
          }
          setMusicTime(Number.isFinite(audio.currentTime) ? audio.currentTime : 0);
        },
        (err: unknown) => {
          if (id !== playbackId.current) return;
          const kind = classifyPlaybackError(err, auto);
          if (kind === 'abort') return;
          if (kind === 'autoplay-blocked') {
            pendingAutoResumeRef.current = true;
            setMusicPlaying(false);
            return;
          }
          pendingAutoResumeRef.current = false;
          choiceRef.current = 'off';
          expectedSrcRef.current = null;
          setMusicChoice('off');
          setMusicPlaying(false);
          setMusicTime(0);
          setMusicDuration(0);
          beatGrooveRef.current.resetTrack(true);
          syncDetectedBpm(0);
          writeMusicConsent('off');
          notify(failureMessage.current);
        }
      );
    },
    [notify, syncDetectedBpm]
  );

  const applyMusic = useCallback(
    (choice: MusicChoice, auto = false) => {
      const audio = bgmRef.current;
      if (!audio || isObsMode) return;
      const id = ++playbackId.current;
      if (!auto) pendingAutoResumeRef.current = false;

      choiceRef.current = choice;
      setMusicChoice(choice);
      if (!auto) writeMusicConsent(choice === 'default' ? 'on' : 'off');

      if (choice === 'off') {
        expectedSrcRef.current = null;
        audio.pause();
        try {
          audio.currentTime = 0;
        } catch {
          // ignore if metadata not yet loaded
        }
        setMusicPlaying(false);
        setMusicTime(0);
        setMusicDuration(0);
        beatGrooveRef.current.resetTrack(true);
        syncDetectedBpm(0);
        return;
      }

      const src = choice === 'custom' && urlRef.current ? urlRef.current : defaultBgm;
      const srcChanged = audio.getAttribute('src') !== src;
      expectedSrcRef.current = src;

      if (srcChanged) {
        audio.pause();
        audio.src = src;
        try {
          audio.currentTime = 0;
        } catch {
          // ignore before metadata
        }
        setMusicTime(0);
        setMusicDuration(0);
        setMusicTrackKey(choice === 'custom' ? `custom:${++trackSeqRef.current}` : 'default');
        beatGrooveRef.current.resetTrack(true);
        syncDetectedBpm(0);
      }

      audio.volume = 0.5;
      startPlaybackGuarded(audio, id, auto);
    },
    [isObsMode, startPlaybackGuarded, syncDetectedBpm]
  );

  const handlePickMusic = useCallback(() => musicFileRef.current?.click(), []);

  const handleChangeMusic = useCallback(
    (choice: MusicChoice) => {
      ++loadId.current;
      if (choice === 'custom' && !urlRef.current) return handlePickMusic();
      applyMusic(choice);
    },
    [applyMusic, handlePickMusic]
  );

  const handleMusicFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      const id = ++loadId.current;
      const url = URL.createObjectURL(file);
      const isAudio =
        file.type.startsWith('audio/') || /\.(mp3|m4a|aac|wav|ogg|flac|webm)$/i.test(file.name);
      if (!isAudio || !(await validateMedia(url, 'audio')) || id !== loadId.current) {
        URL.revokeObjectURL(url);
        if (id === loadId.current) notify(t.invalidMusic);
        return;
      }
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = url;
      setCustomMusicUrl(url);
      setCustomMusicTitle(formatTrackTitle(file.name));
      applyMusic('custom');
    },
    [applyMusic, notify, t.invalidMusic]
  );

  const handleToggleMusicPlay = useCallback(() => {
    const audio = bgmRef.current;
    if (!audio || isObsMode || choiceRef.current === 'off') return;
    pendingAutoResumeRef.current = false;
    const id = ++playbackId.current;

    if (!audio.paused) {
      audio.pause();
      setMusicPlaying(false);
      beatGrooveRef.current.resetTrack(true);
      syncDetectedBpm(0);
      return;
    }

    const src = choiceRef.current === 'custom' && urlRef.current ? urlRef.current : defaultBgm;
    expectedSrcRef.current = src;
    if (audio.getAttribute('src') !== src) {
      audio.src = src;
      beatGrooveRef.current.resetTrack(true);
      syncDetectedBpm(0);
    }
    audio.volume = 0.5;
    startPlaybackGuarded(audio, id, false);
  }, [isObsMode, startPlaybackGuarded, syncDetectedBpm]);

  const handleSeekMusic = useCallback(
    (nextTimeSec: number) => {
      const audio = bgmRef.current;
      if (!audio || choiceRef.current === 'off') return;
      const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      const clamped = Math.max(0, duration > 0 ? Math.min(nextTimeSec, duration) : nextTimeSec);
      try {
        audio.currentTime = clamped;
      } catch {
        return;
      }
      setMusicTime(clamped);
      beatGrooveRef.current.resetTrack(true);
      syncDetectedBpm(0);
    },
    [syncDetectedBpm]
  );

  const handleStopMusic = useCallback(() => {
    ++loadId.current;
    applyMusic('off');
  }, [applyMusic]);

  const handleToggleBeatGroove = useCallback(() => {
    const next = !beatGrooveEnabledRef.current;
    beatGrooveEnabledRef.current = next;
    setBeatGrooveEnabled(next);
    writeBeatGrooveEnabled(next);

    const audio = bgmRef.current;
    if (next) {
      if (audio && choiceRef.current !== 'off' && !audio.paused) {
        beatGrooveRef.current.attach(audio);
        beatGrooveRef.current.resumeIfNeeded();
      }
    } else {
      beatGrooveRef.current.resetTrack(true);
      syncDetectedBpm(0);
    }
  }, [syncDetectedBpm]);

  const handleUpdateBeatGrooveSettings = useCallback((patch: Partial<BeatGrooveSettings>) => {
    const next = normalizeBeatGrooveSettings({ ...beatGrooveSettingsRef.current, ...patch });
    beatGrooveSettingsRef.current = next;
    setBeatGrooveSettings(next);
    writeBeatGrooveSettings(next);
  }, []);

  const handleResetBeatGrooveSettings = useCallback(() => {
    const next = { ...DEFAULT_BEAT_GROOVE_SETTINGS };
    beatGrooveSettingsRef.current = next;
    setBeatGrooveSettings(next);
    writeBeatGrooveSettings(next);
  }, []);

  // Native <audio> event handlers (guarded against late events from replaced/stopped tracks)
  const handleAudioPlay = useCallback(
    (el: HTMLAudioElement) => {
      if (!isCurrentEvent(el)) return;
      setMusicPlaying(true);
      if (beatGrooveEnabledRef.current) {
        beatGrooveRef.current.attach(el);
      }
      beatGrooveRef.current.resumeIfNeeded();
    },
    [isCurrentEvent]
  );

  const handleAudioPause = useCallback(
    (el: HTMLAudioElement) => {
      if (!isCurrentEvent(el)) return;
      setMusicPlaying(false);
      beatGrooveRef.current.resetTrack(true);
      syncDetectedBpm(0);
    },
    [isCurrentEvent, syncDetectedBpm]
  );

  const handleAudioEnded = useCallback(
    (el: HTMLAudioElement) => {
      if (!isCurrentEvent(el)) return;
      setMusicPlaying(false);
      beatGrooveRef.current.resetTrack(true);
      syncDetectedBpm(0);
    },
    [isCurrentEvent, syncDetectedBpm]
  );

  const handleAudioError = useCallback(
    (el: HTMLAudioElement) => {
      if (!isCurrentEvent(el)) return;
      setMusicPlaying(false);
      beatGrooveRef.current.resetTrack(true);
      syncDetectedBpm(0);
    },
    [isCurrentEvent, syncDetectedBpm]
  );

  const handleAudioTimeUpdate = useCallback(
    (el: HTMLAudioElement) => {
      if (!isCurrentEvent(el)) return;
      if (Number.isFinite(el.currentTime)) setMusicTime(el.currentTime);
      if (Number.isFinite(el.duration) && el.duration > 0) setMusicDuration(el.duration);
    },
    [isCurrentEvent]
  );

  const handleAudioLoadedMetadata = useCallback(
    (el: HTMLAudioElement) => {
      if (!isCurrentEvent(el)) return;
      if (Number.isFinite(el.duration) && el.duration > 0) setMusicDuration(el.duration);
      if (Number.isFinite(el.currentTime)) setMusicTime(el.currentTime);
    },
    [isCurrentEvent]
  );

  useEffect(() => {
    if (isObsMode) return;
    applyMusic(choiceRef.current, true);
    const onGesture = (event: Event) => {
      const insideMusicControl =
        event.target instanceof Element &&
        Boolean(event.target.closest('[data-testid="music-player-bar"]'));
      if (
        shouldAutoResumeOnGesture({
          pendingAutoResume: pendingAutoResumeRef.current,
          musicChoice: choiceRef.current,
          audioPaused: Boolean(bgmRef.current?.paused),
          insideMusicControl,
        })
      ) {
        pendingAutoResumeRef.current = false;
        applyMusic(choiceRef.current);
      }
    };
    window.addEventListener('pointerdown', onGesture);
    window.addEventListener('keydown', onGesture);
    return () => {
      ++playbackId.current;
      ++loadId.current;
      pendingAutoResumeRef.current = false;
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
      beatGrooveRef.current.dispose();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, [applyMusic, isObsMode]);

  const musicTitle =
    musicChoice === 'custom' && customMusicTitle ? customMusicTitle : t.musicDefault;

  return {
    bgmRef,
    musicFileRef,
    beatGrooveRef,
    musicChoice,
    customMusicUrl,
    musicTitle,
    musicTrackKey,
    musicPlaying,
    musicTime,
    musicDuration,
    beatGrooveEnabled,
    beatGrooveEnabledRef,
    beatGrooveSettings,
    beatGrooveSettingsRef,
    beatGrooveBpm,
    syncDetectedBpm,
    handleChangeMusic,
    handlePickMusic,
    handleMusicFile,
    handleToggleMusicPlay,
    handleSeekMusic,
    handleStopMusic,
    handleToggleBeatGroove,
    handleUpdateBeatGrooveSettings,
    handleResetBeatGrooveSettings,
    handleAudioPlay,
    handleAudioPause,
    handleAudioEnded,
    handleAudioError,
    handleAudioTimeUpdate,
    handleAudioLoadedMetadata,
  };
}
