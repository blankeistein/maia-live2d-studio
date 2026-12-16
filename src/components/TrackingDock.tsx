import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Crosshair,
  FlipHorizontal2,
  Mic,
  MicOff,
  Smile,
  Video,
  VideoOff,
  AlertCircle,
  CheckCircle2,
  Shield,
  Shirt,
  Eye,
  Smartphone,
  Copy,
  Lock,
  Unlock,
  Wifi,
  WifiOff,
  SlidersHorizontal,
  RotateCcw,
} from 'lucide-react';
import type { ObsBridgeStatus } from '../types/obsBridge';
import {
  VOWEL_PRESETS,
  type FaceTrackingConfig,
  type IPhoneBridgeStatus,
  type TrackingSource,
  type TrackingTelemetry,
  type VowelPreset,
} from '../types/live2d';
import { StudioSlider } from './StudioSlider';
import { useI18n } from '../i18n/translations';
import type {
  CharacterExpressionSpec,
  CharacterHairstyleSpec,
  CharacterPropSpec,
  CharacterTransformSpec,
} from '../characters/types';
import {
  resolveHairstyleLabel,
  resolvePropLabel,
  resolveTransformLabel,
} from '../characters/registry';
import { formatExpressionLabel, listExpressionPresets } from '../characters/expressions';
import { useStudioExtras } from './studioI18nExtras';
import { isDockSourceTelemetryActive } from '../engine/trackingSourceState';
import { countWornOutfitAccessories } from '../characters/outfitAccessories';

interface TrackingDockProps {
  activeExpressionId: string;
  onSelectExpression: (id: string) => void;
  extraExpressions?: readonly CharacterExpressionSpec[];
  transformSpec?: CharacterTransformSpec;
  onTransform?: () => void;
  activeVowelId: VowelPreset['id'] | null;
  onSelectVowel: (vowel: VowelPreset) => void;
  characterProps: readonly CharacterPropSpec[];
  hairstyles: readonly CharacterHairstyleSpec[];
  onSelectHairstyle: (styleId: string) => void;
  outfits: readonly CharacterHairstyleSpec[];
  onSelectOutfit: (outfitId: string) => void;
  partStates: Record<string, { visible: boolean; opacity: number; offsetX?: number; offsetY?: number; scale?: number }>;
  onToggleProp: (propId: string) => void;
  onToggleAllProps: (visible: boolean) => void;
  onChangePropTransform?: (propId: string, patch: { offsetX?: number; offsetY?: number; scale?: number }) => void;
  onResetPropTransform?: (propId: string) => void;
  outfitAccessoryIds: readonly string[];
  onToggleOutfitAccessories: () => void;
  trackingConfig: FaceTrackingConfig;
  onChangeTrackingConfig: (patch: Partial<FaceTrackingConfig>) => void;
  telemetry: TrackingTelemetry;
  webcamActive?: boolean;
  cameraStarting: boolean;
  onToggleCamera: () => void;
  onCalibrate: () => void;
  onToggleAudioLipSync: () => void;
  audioActive: boolean;
  audioStarting: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  overlayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  trackingSource: TrackingSource;
  onChangeTrackingSource: (src: TrackingSource) => void;
  iphoneBridgeAvailable: boolean | null;
  iphoneStatus: IPhoneBridgeStatus;
  iphoneIpInput: string;
  onChangeIphoneIpInput: (ip: string) => void;
  iphonePortInput: string;
  onChangeIphonePortInput: (port: string) => void;
  iphoneConnecting: boolean;
  onToggleIphoneConnect: () => void;
  onCopyObsUrl: () => void;
  obsBridgeStatus?: ObsBridgeStatus;
  obsLockView?: boolean;
  onToggleObsLockView?: () => void;
}

export const TrackingDock: React.FC<TrackingDockProps> = React.memo(({
  activeExpressionId,
  onSelectExpression,
  extraExpressions,
  transformSpec,
  onTransform,
  activeVowelId,
  onSelectVowel,
  characterProps,
  hairstyles,
  onSelectHairstyle,
  outfits,
  onSelectOutfit,
  partStates,
  onToggleProp,
  onToggleAllProps,
  onChangePropTransform,
  onResetPropTransform,
  outfitAccessoryIds,
  onToggleOutfitAccessories,
  trackingConfig,
  onChangeTrackingConfig,
  telemetry,
  webcamActive,
  cameraStarting,
  onToggleCamera,
  onCalibrate,
  onToggleAudioLipSync,
  audioActive,
  audioStarting,
  videoRef,
  overlayCanvasRef,
  trackingSource,
  onChangeTrackingSource,
  iphoneBridgeAvailable,
  iphoneStatus,
  iphoneIpInput,
  onChangeIphoneIpInput,
  iphonePortInput,
  onChangeIphonePortInput,
  iphoneConnecting,
  onToggleIphoneConnect,
  onCopyObsUrl,
  obsBridgeStatus,
  obsLockView = false,
  onToggleObsLockView,
}) => {
  const { locale, t } = useI18n();
  const extras = useStudioExtras(locale);
  const [expressionsOpen, setExpressionsOpen] = useState(true);
  const [wardrobeOpen, setWardrobeOpen] = useState(true);
  const [trackingOpen, setTrackingOpen] = useState(true);
  const [adjustPropsOpen, setAdjustPropsOpen] = useState(false);
  const [selectedPropId, setSelectedPropId] = useState<string | null>(null);
  const expressionPresets = listExpressionPresets(
    extraExpressions ? { expressions: extraExpressions } : null
  );
  const activePreset = expressionPresets.find((e) => e.id === activeExpressionId);
  const expressionName = activePreset
    ? formatExpressionLabel(activePreset, locale, t.exprNames)
    : (t.exprNames[activeExpressionId] ?? activeExpressionId);
  const cameraActive = webcamActive ?? telemetry.active;
  const trackingOn = isDockSourceTelemetryActive({
    trackingSource,
    cameraActive,
    iphoneConnected: iphoneStatus.connected,
    iphoneReceiving: iphoneStatus.receiving,
    telemetryActive: telemetry.active,
  });
  const activeTelemetry = trackingOn ? telemetry : null;
  const showCameraViewport = trackingOpen && trackingSource !== 'iphone';
  const hasWardrobe =
    hairstyles.length > 0 ||
    outfits.length > 0 ||
    outfitAccessoryIds.length > 0 ||
    characterProps.length > 0;
  const activeOutfitObj = outfits.find((o) => o.showParts.length > 0 && o.showParts.every((id) => partStates[id]?.visible));
  const activeHairObj = hairstyles.find((h) => h.showParts.length > 0 && h.showParts.every((id) => partStates[id]?.visible));
  const wardrobeSummary = [
    activeOutfitObj ? resolveHairstyleLabel(activeOutfitObj, locale) : null,
    activeHairObj ? resolveHairstyleLabel(activeHairObj, locale) : null,
  ].filter(Boolean).join(' · ');

  return (
    <aside
      data-tour="dock"
      className="fixed top-[76px] bottom-3 left-3 z-20 w-[264px] max-w-[calc(100vw-1.5rem)] flex flex-col gap-2.5 pointer-events-none overflow-y-auto studio-scroll pr-0.5"
    >
      {expressionsOpen ? (
      <section className="pointer-events-auto rounded-[20px] hig-material p-3 flex flex-col gap-2.5">
        <div className="flex items-center gap-1.5">
          <Smile className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)]" />
          <h2 className="text-[12.5px] font-semibold tracking-[-0.01em] flex-1">{t.expressions}</h2>
          <button
            type="button"
            onClick={() => setExpressionsOpen(false)}
            aria-label={t.expressions}
            data-tooltip={t.expressions}
            className="md3-interactive w-6 h-6 rounded-full flex items-center justify-center cursor-pointer shrink-0"
            style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
        </div>

        {transformSpec && onTransform && (
          <button
            type="button"
            data-testid="character-transform-btn"
            onClick={onTransform}
            className="md3-interactive h-8 px-3 rounded-[12px] text-[12px] font-semibold cursor-pointer flex items-center justify-center gap-1.5 truncate"
            style={{
              background: 'var(--md-sys-color-primary-container)',
              color: 'var(--md-sys-color-on-primary-container)',
              border: '1px solid var(--md-sys-color-primary)',
            }}
          >
            <span>{transformSpec.icon}</span>
            <span className="truncate">{resolveTransformLabel(transformSpec, locale)}</span>
          </button>
        )}

        <div className="grid grid-cols-2 gap-1.5">
          {expressionPresets.map((preset) => {
            const active = activeExpressionId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                data-expr-id={preset.id}
                onClick={() => onSelectExpression(preset.id)}
                className="md3-interactive h-8 px-2.5 rounded-[11px] text-[12px] font-medium cursor-pointer flex items-center justify-center truncate"
                style={{
                  background: active
                    ? 'var(--md-sys-color-primary-container)'
                    : 'var(--md-sys-color-surface-container)',
                  color: active
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'var(--md-sys-color-on-surface)',
                  border: active
                    ? '1px solid var(--md-sys-color-primary)'
                    : '1px solid var(--md-sys-color-outline-variant)',
                }}
              >
                {formatExpressionLabel(preset, locale, t.exprNames)}
              </button>
            );
          })}
        </div>

        {/* AIUEO Vowel Quick Row */}
        <div
          className="pt-2 border-t flex flex-col gap-1.5"
          style={{ borderColor: 'var(--hig-separator)' }}
        >
          <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
            {t.vowels}
          </span>
          <div className="grid grid-cols-6 gap-1">
            {VOWEL_PRESETS.map((v) => {
              const active = activeVowelId === v.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectVowel(v)}
                  className="md3-interactive h-8 rounded-[10px] text-[11px] font-semibold flex items-center justify-center cursor-pointer truncate px-0.5"
                  style={{
                    background: active
                      ? 'var(--md-sys-color-secondary-container)'
                      : 'var(--md-sys-color-surface-container)',
                    color: active
                      ? 'var(--md-sys-color-on-secondary-container)'
                      : 'var(--md-sys-color-on-surface)',
                    border: active
                      ? '1px solid var(--md-sys-color-secondary)'
                      : '1px solid var(--md-sys-color-outline-variant)',
                  }}
                >
                  {v.id === 'REST' ? t.vowelRest : v.label}
                </button>
              );
            })}
          </div>
        </div>
      </section>
      ) : (
        <button
          type="button"
          onClick={() => setExpressionsOpen(true)}
          aria-label={t.expressions}
          className="pointer-events-auto w-full h-11 px-3 rounded-[16px] hig-material flex items-center gap-2 cursor-pointer text-left shrink-0"
          style={{ color: 'var(--md-sys-color-on-surface)' }}
        >
          <Smile className="w-3.5 h-3.5 shrink-0 text-[var(--md-sys-color-primary)]" />
          <span className="text-[12px] font-semibold shrink-0">{t.expressions}</span>
          <span className="text-[11px] truncate" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
            {expressionName}
          </span>
          <ChevronDown className="w-3.5 h-3.5 ml-auto shrink-0" />
        </button>
      )}

      {/* Dedicated Wardrobe Card: Hairstyles, Outfits & Accessories/Props */}
      {hasWardrobe && (wardrobeOpen ? (
      <section className="pointer-events-auto rounded-[20px] hig-material p-3 flex flex-col gap-2.5 shrink-0">
        <div className="flex items-center gap-1.5">
          <Shirt className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)]" />
          <h2 className="text-[12.5px] font-semibold tracking-[-0.01em] flex-1">{extras.wardrobeTitle}</h2>
          <button
            type="button"
            onClick={() => setWardrobeOpen(false)}
            aria-label={extras.wardrobeTitle}
            data-tooltip={extras.wardrobeTitle}
            className="md3-interactive w-6 h-6 rounded-full flex items-center justify-center cursor-pointer shrink-0"
            style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Declarative Hairstyles */}
        {hairstyles.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
              {locale === 'zh-CN' ? '发型' : locale === 'zh-TW' ? '髮型' : locale === 'ja' ? 'ヘアスタイル' : locale === 'ko' ? '헤어스타일' : 'Hairstyle'}
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              {hairstyles.map((style) => {
                const active = style.showParts.length > 0 && style.showParts.every((id) => partStates[id]?.visible);
                return (
                  <button
                    key={style.id}
                    type="button"
                    onClick={() => onSelectHairstyle(style.id)}
                    className="md3-interactive h-8 px-2.5 rounded-[11px] text-[12px] font-medium cursor-pointer flex items-center justify-center truncate"
                    style={{
                      background: active
                        ? 'var(--md-sys-color-primary-container)'
                        : 'var(--md-sys-color-surface-container)',
                      color: active
                        ? 'var(--md-sys-color-on-primary-container)'
                        : 'var(--md-sys-color-on-surface)',
                      border: active
                        ? '1px solid var(--md-sys-color-primary)'
                        : '1px solid var(--md-sys-color-outline-variant)',
                    }}
                  >
                    {resolveHairstyleLabel(style, locale)}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Declarative Outfits */}
        {outfits.length > 0 && (
          <div
            className={hairstyles.length > 0 ? 'pt-2 border-t flex flex-col gap-1.5' : 'flex flex-col gap-1.5'}
            style={hairstyles.length > 0 ? { borderColor: 'var(--hig-separator)' } : undefined}
          >
            <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
              {locale === 'zh-CN' ? '服装' : locale === 'zh-TW' ? '服裝' : locale === 'ja' ? '衣装' : locale === 'ko' ? '의상' : 'Outfit'}
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              {outfits.map((outfit) => {
                const active = outfit.showParts.length > 0 && outfit.showParts.every((id) => partStates[id]?.visible);
                return (
                  <button
                    key={outfit.id}
                    type="button"
                    onClick={() => onSelectOutfit(outfit.id)}
                    className="md3-interactive h-8 px-2.5 rounded-[11px] text-[12px] font-medium cursor-pointer flex items-center justify-center truncate"
                    style={{
                      background: active
                        ? 'var(--md-sys-color-primary-container)'
                        : 'var(--md-sys-color-surface-container)',
                      color: active
                        ? 'var(--md-sys-color-on-primary-container)'
                        : 'var(--md-sys-color-on-surface)',
                      border: active
                        ? '1px solid var(--md-sys-color-primary)'
                        : '1px solid var(--md-sys-color-outline-variant)',
                    }}
                  >
                    {resolveHairstyleLabel(outfit, locale)}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Outfit accessories: one tap takes them all off (hidden when the rig has none) */}
        {outfitAccessoryIds.length > 0 && (() => {
          const wornCount = countWornOutfitAccessories(outfitAccessoryIds, partStates);
          const anyWorn = wornCount > 0;
          const hasAbove = hairstyles.length > 0 || outfits.length > 0;
          return (
            <div
              className={hasAbove ? 'pt-2 border-t flex items-center justify-between gap-1.5' : 'flex items-center justify-between gap-1.5'}
              style={hasAbove ? { borderColor: 'var(--hig-separator)' } : undefined}
            >
              <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)] truncate">
                {extras.outfitAccessoriesTitle} ({wornCount}/{outfitAccessoryIds.length})
              </span>
              <button
                type="button"
                data-testid="outfit-accessories-toggle"
                aria-pressed={!anyWorn}
                onClick={onToggleOutfitAccessories}
                data-tooltip={`${anyWorn ? extras.outfitAccessoriesOff : extras.outfitAccessoriesOn} (A)`}
                className="md3-interactive h-7 px-2.5 rounded-full text-[11px] font-semibold cursor-pointer flex items-center gap-1 shrink-0"
                style={{
                  background: anyWorn
                    ? 'var(--md-sys-color-primary-container)'
                    : 'var(--md-sys-color-secondary-container)',
                  color: anyWorn
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'var(--md-sys-color-on-secondary-container)',
                }}
              >
                <Shirt className="w-3 h-3" />
                <span>{anyWorn ? extras.outfitAccessoriesOff : extras.outfitAccessoriesOn}</span>
              </button>
            </div>
          );
        })()}

        {/* Declarative Character Props (progressive disclosure — hidden when pack declares none) */}
        {characterProps.length > 0 && (() => {
          const activeProps = characterProps.filter((p) => partStates[p.id]?.visible);
          const activeCount = activeProps.length;
          const allOn = activeCount === characterProps.length;
          const hasAbove = hairstyles.length > 0 || outfits.length > 0 || outfitAccessoryIds.length > 0;
          const targetProp =
            activeProps.find((p) => p.id === selectedPropId) ?? activeProps[0] ?? null;
          const targetState = targetProp ? partStates[targetProp.id] : undefined;
          const curOffX = targetState?.offsetX ?? 0;
          const curOffY = targetState?.offsetY ?? 0;
          const curScale = targetState?.scale ?? 1;
          const hasCustomTransform = curOffX !== 0 || curOffY !== 0 || Math.abs(curScale - 1) > 0.001;
          return (
            <div
              className={hasAbove ? 'pt-2 border-t flex flex-col gap-1.5' : 'flex flex-col gap-1.5'}
              style={hasAbove ? { borderColor: 'var(--hig-separator)' } : undefined}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
                  {extras.propsTitle}
                  {activeCount > 0 ? ` (${activeCount}/${characterProps.length})` : ''}
                </span>
                <div className="flex items-center gap-1">
                  {onChangePropTransform && activeCount > 0 && (
                    <button
                      type="button"
                      aria-pressed={adjustPropsOpen}
                      onClick={() => setAdjustPropsOpen((v) => !v)}
                      title={extras.adjustAccessory}
                      className="md3-interactive w-6 h-5 rounded-full flex items-center justify-center cursor-pointer"
                      style={{
                        background: adjustPropsOpen
                          ? 'var(--md-sys-color-primary-container)'
                          : 'var(--md-sys-color-surface-container)',
                        color: adjustPropsOpen
                          ? 'var(--md-sys-color-on-primary-container)'
                          : 'var(--md-sys-color-on-surface-variant)',
                        border: adjustPropsOpen
                          ? '1px solid var(--md-sys-color-primary)'
                          : '1px solid var(--md-sys-color-outline-variant)',
                      }}
                    >
                      <SlidersHorizontal className="w-3 h-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onToggleAllProps(!allOn)}
                    className="md3-interactive px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer"
                    style={{
                      background: allOn
                        ? 'var(--md-sys-color-secondary-container)'
                        : 'var(--md-sys-color-primary-container)',
                      color: allOn
                        ? 'var(--md-sys-color-on-secondary-container)'
                        : 'var(--md-sys-color-on-primary-container)',
                    }}
                  >
                    {allOn ? extras.propsAllOff : extras.propsAllOn}
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {characterProps.map((prop) => {
                  const active = !!partStates[prop.id]?.visible;
                  const label = resolvePropLabel(prop, locale);
                  return (
                    <button
                      key={prop.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        if (!active) setSelectedPropId(prop.id);
                        onToggleProp(prop.id);
                      }}
                      data-tooltip={label}
                      className="md3-interactive h-7.5 px-2 rounded-[10px] text-[11px] font-medium cursor-pointer flex items-center gap-1.5 truncate"
                      style={{
                        background: active
                          ? 'var(--md-sys-color-tertiary-container)'
                          : 'var(--md-sys-color-surface-container)',
                        color: active
                          ? 'var(--md-sys-color-on-tertiary-container)'
                          : 'var(--md-sys-color-on-surface)',
                        border: active
                          ? '1px solid var(--md-sys-color-tertiary)'
                          : '1px solid var(--md-sys-color-outline-variant)',
                      }}
                    >
                      <span className="text-[12.5px] leading-none shrink-0" aria-hidden="true">
                        {prop.icon}
                      </span>
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
              </div>

              {adjustPropsOpen && targetProp && onChangePropTransform && (
                <div
                  className="mt-0.5 p-2 rounded-[12px] flex flex-col gap-2"
                  style={{
                    background: 'var(--md-sys-color-surface-container-low)',
                    border: '1px solid var(--md-sys-color-outline-variant)',
                  }}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10.5px] font-semibold text-[var(--md-sys-color-on-surface-variant)] truncate">
                      {extras.adjustAccessory}
                    </span>
                    {onResetPropTransform && hasCustomTransform && (
                      <button
                        type="button"
                        onClick={() => onResetPropTransform(targetProp.id)}
                        className="md3-interactive px-1.5 py-0.5 rounded-full text-[10px] font-medium flex items-center gap-1 cursor-pointer"
                        style={{
                          color: 'var(--md-sys-color-primary)',
                          background: 'var(--md-sys-color-primary-container)',
                        }}
                      >
                        <RotateCcw className="w-2.5 h-2.5" />
                        {extras.resetPosition}
                      </button>
                    )}
                  </div>

                  {activeProps.length > 1 && (
                    <div className="flex flex-wrap gap-1">
                      {activeProps.map((ap) => {
                        const isSel = ap.id === targetProp.id;
                        return (
                          <button
                            key={ap.id}
                            type="button"
                            onClick={() => setSelectedPropId(ap.id)}
                            className="md3-interactive px-2 py-0.5 rounded-full text-[10px] font-medium cursor-pointer flex items-center gap-1"
                            style={{
                              background: isSel
                                ? 'var(--md-sys-color-primary-container)'
                                : 'var(--md-sys-color-surface-container)',
                              color: isSel
                                ? 'var(--md-sys-color-on-primary-container)'
                                : 'var(--md-sys-color-on-surface-variant)',
                              border: isSel
                                ? '1px solid var(--md-sys-color-primary)'
                                : '1px solid var(--md-sys-color-outline-variant)',
                            }}
                          >
                            <span>{ap.icon}</span>
                            <span>{resolvePropLabel(ap, locale)}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <StudioSlider
                    label={extras.offsetX}
                    value={curOffX}
                    min={-60}
                    max={60}
                    step={1}
                    defaultValue={0}
                    unit="px"
                    onChange={(v) => onChangePropTransform(targetProp.id, { offsetX: v })}
                  />
                  <StudioSlider
                    label={extras.offsetY}
                    value={curOffY}
                    min={-60}
                    max={60}
                    step={1}
                    defaultValue={0}
                    unit="px"
                    onChange={(v) => onChangePropTransform(targetProp.id, { offsetY: v })}
                  />
                  <StudioSlider
                    label={extras.scaleLabel}
                    value={curScale}
                    min={0.6}
                    max={1.5}
                    step={0.02}
                    defaultValue={1}
                    unit="x"
                    onChange={(v) => onChangePropTransform(targetProp.id, { scale: v })}
                  />
                </div>
              )}
            </div>
          );
        })()}
      </section>
      ) : (
        <button
          type="button"
          onClick={() => setWardrobeOpen(true)}
          aria-label={extras.wardrobeTitle}
          className="pointer-events-auto w-full h-11 px-3 rounded-[16px] hig-material flex items-center gap-2 cursor-pointer text-left shrink-0"
          style={{ color: 'var(--md-sys-color-on-surface)' }}
        >
          <Shirt className="w-3.5 h-3.5 shrink-0 text-[var(--md-sys-color-primary)]" />
          <span className="text-[12px] font-semibold shrink-0">{extras.wardrobeTitle}</span>
          {wardrobeSummary && (
            <span className="text-[11px] truncate" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
              {wardrobeSummary}
            </span>
          )}
          <ChevronDown className="w-3.5 h-3.5 ml-auto shrink-0" />
        </button>
      ))}

      {/* Keep <section> and <video ref={videoRef}> mounted so collapsing never pauses/detaches webcam tracking */}
      <section
        className={
          trackingOpen
            ? 'relative pointer-events-auto flex-1 min-h-0 rounded-[20px] hig-material p-3 flex flex-col gap-2 overflow-y-auto studio-scroll'
            : 'relative pointer-events-auto w-full h-11 rounded-[16px] hig-material overflow-hidden shrink-0'
        }
      >
        {trackingOpen ? (
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <Video className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)] shrink-0" />
              <h2 className="text-[12.5px] font-semibold tracking-[-0.01em] truncate">{t.tracking}</h2>
            </div>

            <div className="flex items-center gap-1.5">
              {activeTelemetry && (
                <span
                  className="font-mono-num text-[10px] font-semibold px-2 py-0.5 rounded-full flex items-center gap-1"
                  style={{
                    background: activeTelemetry.faceDetected
                      ? 'var(--md-sys-color-tertiary-container)'
                      : 'var(--md-sys-color-error-container)',
                    color: activeTelemetry.faceDetected
                      ? 'var(--md-sys-color-on-tertiary-container)'
                      : 'var(--md-sys-color-on-error-container)',
                  }}
                >
                  {activeTelemetry.faceDetected ? (
                    <>
                      <CheckCircle2 className="w-3 h-3" />
                      {activeTelemetry.fps > 0 ? `${activeTelemetry.fps} FPS` : t.captured}
                    </>
                  ) : (
                    t.waitingFace
                  )}
                </span>
              )}
              <button
                type="button"
                onClick={() => setTrackingOpen(false)}
                aria-label={t.tracking}
                aria-expanded={true}
                data-tooltip={t.tracking}
                className="md3-interactive w-6 h-6 rounded-full flex items-center justify-center cursor-pointer shrink-0"
                style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setTrackingOpen(true)}
            aria-label={t.tracking}
            aria-expanded={false}
            className="md3-interactive w-full h-full px-3 flex items-center gap-2 cursor-pointer text-left"
            style={{ color: 'var(--md-sys-color-on-surface)' }}
          >
            <Video className="w-3.5 h-3.5 shrink-0 text-[var(--md-sys-color-primary)]" />
            <span className="text-[12px] font-semibold shrink-0">{t.tracking}</span>
            <span className="text-[11px] truncate" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
              {activeTelemetry ? (activeTelemetry.faceDetected ? t.captured : t.waitingFace) : t.cameraOff}
            </span>
            <ChevronDown className="w-3.5 h-3.5 ml-auto shrink-0" />
          </button>
        )}

        {/* Tracking Source Switcher: Local Webcam vs iPhone VTube Studio ARKit 52 */}
        {trackingOpen && (
          <div
            className="grid grid-cols-2 p-0.5 rounded-full gap-0.5 shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container-high)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <button
              type="button"
              onClick={() => onChangeTrackingSource('webcam')}
              className="md3-interactive h-7 rounded-full text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
              style={{
                background:
                  trackingSource === 'webcam' ? 'var(--md-sys-color-primary-container)' : 'transparent',
                color:
                  trackingSource === 'webcam'
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              <Video className="w-3 h-3" />
              <span>{t.sourceWebcam}</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeTrackingSource('iphone')}
              className="md3-interactive h-7 rounded-full text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
              style={{
                background:
                  trackingSource === 'iphone' ? 'var(--md-sys-color-primary-container)' : 'transparent',
                color:
                  trackingSource === 'iphone'
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              <Smartphone className="w-3 h-3" />
              <span>{t.sourceIphoneVts}</span>
            </button>
          </div>
        )}

        {/* Camera / Privacy Landmarks Viewport (always mounted with non-zero box so webcam stream survives collapse & tab toggle) */}
        <div
          aria-hidden={!showCameraViewport}
          className={
            showCameraViewport
              ? 'relative w-full aspect-[16/10] rounded-[13px] overflow-hidden shrink-0'
              : 'pointer-events-none absolute top-2 left-4 w-px h-px overflow-hidden opacity-[0.001]'
          }
          style={
            showCameraViewport
              ? {
                  background:
                    cameraActive && trackingConfig.privacyMode
                      ? 'radial-gradient(circle at 50% 45%, #162238 0%, #0a101c 100%)'
                      : 'var(--md-sys-color-surface-container-highest)',
                  border: '1px solid var(--md-sys-color-outline-variant)',
                }
              : undefined
          }
        >
          <video
            ref={videoRef}
            playsInline
            autoPlay
            muted
            className="w-full h-full object-cover transition-opacity duration-200"
            style={{
              transform: trackingConfig.mirror ? 'scaleX(-1)' : 'none',
              opacity: cameraActive && !trackingConfig.privacyMode ? 1 : 0,
            }}
          />
          <canvas
            ref={overlayCanvasRef}
            width={320}
            height={200}
            className="absolute inset-0 w-full h-full pointer-events-none"
            style={{
              transform: trackingConfig.mirror ? 'scaleX(-1)' : 'none',
              opacity:
                showCameraViewport && cameraActive && (trackingConfig.showLandmarks || trackingConfig.privacyMode)
                  ? 1
                  : 0,
            }}
          />

          {/* Privacy Mode Indicator Pill inside preview */}
          {showCameraViewport && cameraActive && trackingConfig.privacyMode && (
            <div
              className="absolute top-2 left-2 px-2 py-0.5 rounded-full text-[10px] font-medium flex items-center gap-1 pointer-events-none"
              style={{
                background: 'rgba(15, 23, 42, 0.72)',
                color: '#76CCF8',
                border: '1px solid rgba(118, 204, 248, 0.28)',
              }}
            >
              <Shield className="w-2.5 h-2.5" />
              <span>{t.privacyLandmarksOnly}</span>
            </div>
          )}

          {showCameraViewport && !cameraActive && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5">
              <VideoOff className="w-4 h-4 text-[var(--md-sys-color-on-surface-variant)] opacity-70" />
              <span className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                {t.cameraOff}
              </span>
            </div>
          )}
        </div>

        {trackingOpen && (
          <>

        {/* iPhone VTube Studio Direct UDP ARKit 52 Panel */}
        {trackingSource === 'iphone' && (
          <div
            className="rounded-[13px] p-2.5 flex flex-col gap-2 shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container-low)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <div className="flex items-center justify-between gap-1 text-[10.5px]">
              <span className="font-medium text-[var(--md-sys-color-on-surface-variant)]">
                {t.iphoneIpLabel}
              </span>
              <span className="font-mono-num text-[10px] text-[var(--md-sys-color-on-surface-variant)]">
                {iphoneStatus.pcIps[0]
                  ? `PC ${iphoneStatus.pcIps[0]}`
                  : `UDP ${iphoneStatus.listenPort || 11125}`}
              </span>
            </div>

            {iphoneBridgeAvailable === false && (
              <div
                className="flex items-start gap-1.5 p-2 rounded-[10px] text-[10.5px] leading-snug"
                style={{
                  background: 'var(--md-sys-color-surface-container-high)',
                  color: 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--md-sys-color-primary)]" />
                <span>{t.iphoneBridgeLocalOnly}</span>
              </div>
            )}

            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={iphoneIpInput}
                onChange={(e) => onChangeIphoneIpInput(e.target.value)}
                placeholder={t.iphoneIpPlaceholder}
                className="flex-1 min-w-0 h-8 px-2.5 rounded-[10px] text-[12px] font-mono-num outline-none"
                style={{
                  background: 'var(--md-sys-color-surface-container-lowest)',
                  color: 'var(--md-sys-color-on-surface)',
                  border: '1px solid var(--md-sys-color-outline-variant)',
                }}
              />
              <input
                type="text"
                value={iphonePortInput}
                onChange={(e) => onChangeIphonePortInput(e.target.value)}
                placeholder="21412"
                aria-label="iPhone UDP Port"
                className="w-[58px] h-8 px-2 rounded-[10px] text-[11.5px] font-mono-num text-center outline-none shrink-0"
                style={{
                  background: 'var(--md-sys-color-surface-container-lowest)',
                  color: 'var(--md-sys-color-on-surface)',
                  border: '1px solid var(--md-sys-color-outline-variant)',
                }}
              />
            </div>

            <button
              type="button"
              onClick={onToggleIphoneConnect}
              disabled={iphoneConnecting || iphoneBridgeAvailable === false}
              className="md3-interactive w-full h-8.5 rounded-full text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              style={{
                background: iphoneStatus.connected
                  ? 'var(--md-sys-color-error-container)'
                  : 'var(--md-sys-color-primary)',
                color: iphoneStatus.connected
                  ? 'var(--md-sys-color-on-error-container)'
                  : 'var(--md-sys-color-on-primary)',
                opacity: iphoneConnecting ? 0.7 : undefined,
              }}
            >
              {iphoneStatus.connected ? (
                <WifiOff className="w-3.5 h-3.5" />
              ) : (
                <Wifi className="w-3.5 h-3.5" />
              )}
              <span>
                {iphoneConnecting
                  ? t.iphoneConnecting
                  : iphoneStatus.connected
                    ? iphoneStatus.receiving
                      ? `${t.iphoneDisconnect} (${iphoneStatus.pps || 60} FPS)`
                      : t.iphoneWaitingData
                    : t.iphoneConnect}
              </span>
            </button>
          </div>
        )}

        {telemetry.error && (
          <div
            className="flex items-start gap-1.5 p-2 rounded-[11px] text-[11px] leading-snug"
            style={{
              background: 'var(--md-sys-color-error-container)',
              color: 'var(--md-sys-color-on-error-container)',
            }}
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span role="alert">{telemetry.error}</span>
          </div>
        )}

        {trackingSource === 'webcam' && (
          <button
            type="button"
            data-camera-panel=""
            onClick={onToggleCamera}
            aria-busy={cameraStarting}
            className="md3-interactive w-full h-8.5 rounded-full text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
            style={{
              background: cameraActive
                ? 'var(--md-sys-color-error-container)'
                : 'var(--md-sys-color-primary)',
              color: cameraActive
                ? 'var(--md-sys-color-on-error-container)'
                : 'var(--md-sys-color-on-primary)',
              opacity: cameraStarting ? 0.7 : 1,
            }}
          >
            {cameraActive ? <VideoOff className="w-3.5 h-3.5" /> : <Video className="w-3.5 h-3.5" />}
            <span>
              {cameraStarting ? t.cancelTracking : cameraActive ? t.stopTracking : t.startTracking}
            </span>
          </button>
        )}

        {/* 4-Button Utility Row: Privacy / Calibrate / Mirror / Audio */}
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            aria-pressed={trackingConfig.privacyMode}
            onClick={() =>
              onChangeTrackingConfig({ privacyMode: !trackingConfig.privacyMode })
            }
            className="md3-interactive flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-[11px] text-[10px] font-medium cursor-pointer"
            style={{
              background: trackingConfig.privacyMode
                ? 'var(--md-sys-color-primary-container)'
                : 'var(--md-sys-color-surface-container)',
              color: trackingConfig.privacyMode
                ? 'var(--md-sys-color-on-primary-container)'
                : 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
            data-tooltip={t.privacyLandmarksOnly}
          >
            <Shield className="w-3.5 h-3.5" />
            <span className="truncate max-w-full px-0.5">{t.privacy}</span>
          </button>

          <button
            type="button"
            onClick={onCalibrate}
            disabled={!trackingOn}
            className="md3-interactive flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-[11px] text-[10px] font-medium cursor-pointer disabled:opacity-40"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <Crosshair className="w-3.5 h-3.5" />
            <span className="truncate max-w-full px-0.5">{t.calibrate}</span>
          </button>

          <button
            type="button"
            aria-pressed={trackingConfig.mirror}
            onClick={() => onChangeTrackingConfig({ mirror: !trackingConfig.mirror })}
            className="md3-interactive flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-[11px] text-[10px] font-medium cursor-pointer"
            style={{
              background: trackingConfig.mirror
                ? 'var(--md-sys-color-secondary-container)'
                : 'var(--md-sys-color-surface-container)',
              color: trackingConfig.mirror
                ? 'var(--md-sys-color-on-secondary-container)'
                : 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <FlipHorizontal2 className="w-3.5 h-3.5" />
            <span className="truncate max-w-full px-0.5">{t.mirror}</span>
          </button>

          <button
            type="button"
            aria-pressed={audioActive}
            aria-busy={audioStarting}
            onClick={onToggleAudioLipSync}
            className="md3-interactive flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-[11px] text-[10px] font-medium cursor-pointer"
            style={{
              background: audioActive
                ? 'var(--md-sys-color-tertiary-container)'
                : 'var(--md-sys-color-surface-container)',
              color: audioActive
                ? 'var(--md-sys-color-on-tertiary-container)'
                : 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            {audioActive ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
            <span className="truncate max-w-full px-0.5">{audioStarting ? t.cancelMic : t.audioLipSync}</span>
          </button>
        </div>

        {/* Shared OBS Live Transparent Mirror Controls (PC Webcam + iPhone VTS) */}
        <div
          className="rounded-[12px] p-2 flex flex-col gap-1.5 shrink-0"
          style={{
            background: 'var(--md-sys-color-surface-container-low)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="flex items-center gap-1.5 text-[10.5px] font-medium min-w-0">
              {obsBridgeStatus?.available &&
              obsBridgeStatus.obsCount > 0 &&
              obsBridgeStatus.isPrimary !== false ? (
                <>
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0 animate-pulse"
                    style={{ background: '#6EF24C' }}
                  />
                  <span className="truncate text-[var(--md-sys-color-on-surface)]">
                    {t.obsSyncing} ({obsBridgeStatus.obsCount})
                  </span>
                </>
              ) : (
                <span className="truncate text-[var(--md-sys-color-on-surface-variant)]">
                  {t.obsMirrorLabel}
                </span>
              )}
            </span>

            {obsBridgeStatus?.available && onToggleObsLockView && (
              <button
                type="button"
                aria-pressed={obsLockView}
                onClick={onToggleObsLockView}
                className="md3-interactive flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium cursor-pointer shrink-0"
                style={{
                  background: obsLockView
                    ? 'var(--md-sys-color-primary-container)'
                    : 'var(--md-sys-color-surface-container)',
                  color: obsLockView
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'var(--md-sys-color-on-surface-variant)',
                  border: '1px solid var(--md-sys-color-outline-variant)',
                }}
              >
                {obsLockView ? <Lock className="w-2.5 h-2.5" /> : <Unlock className="w-2.5 h-2.5" />}
                <span>{obsLockView ? t.obsLockView : t.obsFollowView}</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onCopyObsUrl}
            className="md3-interactive w-full h-7.5 rounded-full text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
            style={{
              background: 'var(--md-sys-color-secondary-container)',
              color: 'var(--md-sys-color-on-secondary-container)',
            }}
          >
            <Copy className="w-3 h-3" />
            <span>{t.copyObsUrl}</span>
          </button>
        </div>

        {activeTelemetry && (
          <div
            className="grid grid-cols-3 gap-1 p-1.5 rounded-[11px] text-center"
            style={{ background: 'var(--md-sys-color-surface-container)' }}
          >
            <div>
              <div className="text-[9px] text-[var(--md-sys-color-on-surface-variant)]">YAW</div>
              <div className="font-mono-num text-[11px] font-semibold">
                {activeTelemetry.headYaw.toFixed(1)}°
              </div>
            </div>
            <div>
              <div className="text-[9px] text-[var(--md-sys-color-on-surface-variant)]">PITCH</div>
              <div className="font-mono-num text-[11px] font-semibold">
                {activeTelemetry.headPitch.toFixed(1)}°
              </div>
            </div>
            <div>
              <div className="text-[9px] text-[var(--md-sys-color-on-surface-variant)]">ROLL</div>
              <div className="font-mono-num text-[11px] font-semibold">
                {activeTelemetry.headRoll.toFixed(1)}°
              </div>
            </div>
          </div>
        )}

        <div
          className="pt-1.5 border-t flex flex-col gap-0.5"
          style={{ borderColor: 'var(--hig-separator)' }}
        >
          <div className="flex items-center justify-between mb-0.5">
            <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
              {t.sensitivity}
            </span>
            {!trackingConfig.privacyMode && (
              <button
                type="button"
                onClick={() =>
                  onChangeTrackingConfig({ showLandmarks: !trackingConfig.showLandmarks })
                }
                className="flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-md cursor-pointer"
                style={{
                  background: trackingConfig.showLandmarks
                    ? 'var(--md-sys-color-primary-container)'
                    : 'var(--md-sys-color-surface-container)',
                  color: trackingConfig.showLandmarks
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                <Eye className="w-3 h-3" />
                <span>{t.landmarks}</span>
              </button>
            )}
          </div>

          <StudioSlider
            label={t.smoothing}
            value={trackingConfig.smoothing}
            min={0.05}
            max={0.85}
            step={0.02}
            defaultValue={0.35}
            onChange={(v) => onChangeTrackingConfig({ smoothing: v })}
          />
          <StudioSlider
            label={t.headGain}
            value={trackingConfig.headSensitivity}
            min={0.5}
            max={2.0}
            step={0.05}
            defaultValue={1.15}
            onChange={(v) => onChangeTrackingConfig({ headSensitivity: v })}
          />
          <StudioSlider
            label={t.exprGain}
            value={trackingConfig.mouthSensitivity}
            min={0.5}
            max={2.0}
            step={0.05}
            defaultValue={1.15}
            onChange={(v) => onChangeTrackingConfig({ mouthSensitivity: v, eyeSensitivity: v })}
          />
        </div>
          </>
        )}
      </section>
    </aside>
  );
});
