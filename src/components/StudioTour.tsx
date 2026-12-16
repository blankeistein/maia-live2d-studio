import React, { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useI18n } from '../i18n/translations';

export const TOUR_DONE_KEY = 'live2d-studio-tour-done';

interface StudioTourProps {
  open: boolean;
  isMobile: boolean;
  onClose: (markDone: boolean) => void;
}

export const StudioTour: React.FC<StudioTourProps> = ({ open, isMobile, onClose }) => {
  const { t } = useI18n();
  const steps = useMemo(
    () =>
      (isMobile
        ? (['header', 'stage', 'hud', 'tabs'] as const)
        : (['header', 'dock', 'stage', 'inspector', 'hud'] as const)
      ).map((id) => ({
        id,
        title:
          id === 'header'
            ? t.tourHeaderTitle
            : id === 'dock'
              ? t.tourDockTitle
              : id === 'stage'
                ? t.tourStageTitle
                : id === 'inspector'
                  ? t.tourInspectorTitle
                  : id === 'hud'
                    ? t.tourHudTitle
                    : t.tourTabsTitle,
        body:
          id === 'header'
            ? t.tourHeaderBody
            : id === 'dock'
              ? t.tourDockBody
              : id === 'stage'
                ? t.tourStageBody
                : id === 'inspector'
                  ? t.tourInspectorBody
                  : id === 'hud'
                    ? t.tourHudBody
                    : t.tourTabsBody,
      })),
    [isMobile, t],
  );
  const [index, setIndex] = useState(0);
  const [hole, setHole] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  useEffect(() => {
    if (open) setIndex(0);
  }, [open]);

  const step = steps[Math.min(index, steps.length - 1)];

  useLayoutEffect(() => {
    if (!open || !step) return;
    const measure = () => {
      if (step.id === 'stage') {
        const padL = isMobile ? 16 : 288;
        const padR = isMobile ? 16 : 328;
        const padT = 88;
        const padB = isMobile ? 148 : 88;
        setHole({
          x: padL,
          y: padT,
          w: Math.max(120, window.innerWidth - padL - padR),
          h: Math.max(120, window.innerHeight - padT - padB),
        });
        return;
      }
      const el = document.querySelector(`[data-tour="${step.id}"]`);
      if (!el) {
        setHole(null);
        return;
      }
      const r = el.getBoundingClientRect();
      setHole({
        x: Math.max(8, r.left - 8),
        y: Math.max(8, r.top - 8),
        w: Math.min(window.innerWidth - 16, r.width + 16),
        h: Math.min(window.innerHeight - 16, r.height + 16),
      });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open, step, isMobile]);

  if (!open || !step) return null;

  const last = index >= steps.length - 1;
  const cardTop =
    step.id === 'stage' && hole
      ? Math.max(12, hole.y + hole.h / 2 - 72)
      : hole && hole.y + hole.h + 168 < window.innerHeight
        ? hole.y + hole.h + 12
        : hole && hole.y > 180
          ? Math.max(12, hole.y - 156)
          : Math.max(12, window.innerHeight / 2 - 70);
  const cardLeft = Math.min(
    Math.max(12, (hole ? hole.x : 12)),
    window.innerWidth - 332,
  );

  return (
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-labelledby="studio-tour-title">
      <div
        className="absolute inset-0"
        style={{
          background: hole
            ? undefined
            : 'rgba(10, 15, 28, 0.48)',
        }}
        onClick={() => onClose(true)}
      />
      {hole && (
        <div
          className="absolute rounded-[18px] pointer-events-none"
          style={{
            left: hole.x,
            top: hole.y,
            width: hole.w,
            height: hole.h,
            boxShadow: '0 0 0 9999px rgba(10, 15, 28, 0.48)',
            border: '1.5px solid var(--md-sys-color-primary)',
          }}
        />
      )}
      <div
        className="absolute w-[min(320px,calc(100vw-24px))] rounded-[18px] hig-material-elevated p-3.5 flex flex-col gap-3 palette-enter"
        style={{ left: cardLeft, top: cardTop }}
        onClick={(e) => e.stopPropagation()}
      >
        <div>
          <p className="text-[10.5px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
            {index + 1} / {steps.length}
          </p>
          <h2 id="studio-tour-title" className="text-[14px] font-semibold mt-0.5">
            {step.title}
          </h2>
          <p className="mt-1 text-[12px] leading-snug text-[var(--md-sys-color-on-surface-variant)]">
            {step.body}
          </p>
        </div>
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onClose(true)}
            className="md3-interactive h-8 px-3 rounded-full text-[12px] font-medium cursor-pointer"
            style={{
              background: 'var(--md-sys-color-surface-container-high)',
              color: 'var(--md-sys-color-on-surface)',
            }}
          >
            {t.tourSkip}
          </button>
          <button
            type="button"
            onClick={() => {
              if (last) onClose(true);
              else setIndex((i) => i + 1);
            }}
            className="md3-interactive h-8 px-3 rounded-full text-[12px] font-medium cursor-pointer"
            style={{
              background: 'var(--md-sys-color-primary)',
              color: 'var(--md-sys-color-on-primary)',
            }}
          >
            {last ? t.tourDone : t.tourNext}
          </button>
        </div>
      </div>
    </div>
  );
};
