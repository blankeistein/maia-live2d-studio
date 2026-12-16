export const MOUTH_LAYER_IDS = Object.freeze([
  'mouth_cavity',
  'mouth_tongue',
  'mouth_teeth',
  'mouth_lip_open',
  'mouth_pout',
  'mouth_closed',
]);

export const MOUTH_LAYER_SET = new Set(MOUTH_LAYER_IDS);

export const MAX_TEXTURE_DIM = 4096;
export const MAX_PNG_BYTES = 25 * 1024 * 1024;
export const ASPECT_WARN_TOLERANCE = 0.02;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function isMouthLayerId(partId) {
  return typeof partId === 'string' && MOUTH_LAYER_SET.has(partId);
}

/**
 * Check exact 8-byte PNG file signature.
 * @param {Uint8Array | ArrayLike<number>} bytes
 */
export function hasPngSignature(bytes) {
  if (!bytes || bytes.length < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

/**
 * Filter a rig's parts strictly to the 6 mouth layers, ordered by zIndex ascending.
 */
export function filterMouthParts(rig) {
  if (!rig || !Array.isArray(rig.parts)) return [];
  return rig.parts
    .filter((p) => p && isMouthLayerId(p.id))
    .map((p, idx) => ({ p, idx }))
    .sort((a, b) => (Number(a.p.zIndex) || 0) - (Number(b.p.zIndex) || 0) || a.idx - b.idx)
    .map(({ p }) => p);
}

/**
 * Build the deterministic mouth draw plan preserving logical bounds, zIndex draw order,
 * and cavity stencil clipping (`clipBy`) independent of backing PNG pixel resolution.
 */
export function planMouthDraw(rig) {
  return filterMouthParts(rig).map((p) => ({
    id: p.id,
    name: p.name || p.id,
    zIndex: Number(p.zIndex) || 0,
    clipBy: p.clipBy || null,
    bounds: p.bounds
      ? {
          x: Number(p.bounds.x),
          y: Number(p.bounds.y),
          w: Number(p.bounds.w),
          h: Number(p.bounds.h),
        }
      : null,
    pivot: Array.isArray(p.pivot) ? [...p.pivot] : null,
    visible: p.visible !== false,
    opacity: typeof p.opacity === 'number' ? p.opacity : 1,
    src: p.src || '',
  }));
}

/**
 * Compute effective texture-to-bounds scale and warn if aspect ratio differs > 2%.
 */
export function checkAspectAndScale(imgWidth, imgHeight, bounds) {
  if (!bounds || !(bounds.w > 0) || !(bounds.h > 0) || !(imgWidth > 0) || !(imgHeight > 0)) {
    return { scaleX: 1, scaleY: 1, aspectDelta: 0, aspectWarning: false };
  }
  const scaleX = imgWidth / bounds.w;
  const scaleY = imgHeight / bounds.h;
  const imgAspect = imgWidth / imgHeight;
  const boundsAspect = bounds.w / bounds.h;
  const aspectDelta = Math.abs(imgAspect - boundsAspect) / boundsAspect;
  return {
    scaleX: Number(scaleX.toFixed(2)),
    scaleY: Number(scaleY.toFixed(2)),
    aspectDelta: Number(aspectDelta.toFixed(4)),
    aspectWarning: aspectDelta > ASPECT_WARN_TOLERANCE,
  };
}

/**
 * Pure in-memory staging store for mouth-layer PNG replacements.
 * Nothing touches disk until an explicit Save request is issued by the caller.
 */
export function createStagingStore({ onRevoke = null } = {}) {
  const staged = new Map();

  function revoke(entry) {
    if (entry && entry.url && typeof onRevoke === 'function') {
      onRevoke(entry.url);
    }
  }

  return {
    stage(partId, entry) {
      if (!isMouthLayerId(partId)) {
        throw new Error(`Part "${partId}" is not one of the 6 mouth layers.`);
      }
      if (!entry || !(entry.width > 0) || !(entry.height > 0)) {
        throw new Error('Staged image must have positive dimensions.');
      }
      if (entry.width > MAX_TEXTURE_DIM || entry.height > MAX_TEXTURE_DIM) {
        throw new Error(`Image exceeds ${MAX_TEXTURE_DIM}x${MAX_TEXTURE_DIM} WebGL texture limit.`);
      }
      if (entry.bytes && entry.bytes.byteLength > MAX_PNG_BYTES) {
        throw new Error(`Image exceeds ${Math.round(MAX_PNG_BYTES / (1024 * 1024))} MB limit.`);
      }
      const prev = staged.get(partId);
      if (prev && prev.url !== entry.url) {
        revoke(prev);
      }
      staged.set(partId, {
        ...entry,
        partId,
        stagedAt: Date.now(),
      });
      return staged.get(partId);
    },

    get(partId) {
      return staged.get(partId) || null;
    },

    has(partId) {
      return staged.has(partId);
    },

    count() {
      return staged.size;
    },

    stagedIds() {
      return Array.from(staged.keys());
    },

    discard(partId) {
      const prev = staged.get(partId);
      if (!prev) return false;
      revoke(prev);
      staged.delete(partId);
      return true;
    },

    discardAll() {
      const n = staged.size;
      for (const entry of staged.values()) {
        revoke(entry);
      }
      staged.clear();
      return n;
    },

    markSaved(partId) {
      return this.discard(partId);
    },
  };
}
