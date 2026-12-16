import { PARAM_DEFINITIONS, type ParamValues } from '../types/live2d.ts';
import type {
  CharacterExpressionSpec,
  CharacterPropSpec,
  CharacterTransformSpec,
  PackLocale,
  PropAttachAnchor,
} from './types.ts';

export const VALID_PARAM_IDS = new Set<string>(PARAM_DEFINITIONS.map((d) => d.id));

export const VALID_PROP_ANCHORS = new Set<PropAttachAnchor>([
  'head',
  'head_float',
  'hand_R',
  'hand_L',
  'shoulder_R',
  'shoulder_L',
]);

const OPTIONAL_LOCALES = ['zh-TW', 'ja', 'ko'] as const;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asNonEmptyString(v: unknown, field: string): string {
  if (typeof v !== 'string' || v.trim().length === 0) {
    throw new Error(`Invalid character pack field "${field}"`);
  }
  return v;
}

export function cleanControlChars(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

/** Slices by Unicode code points so surrogate-pair emoji never tear mid-surrogate. */
export function cleanCodePoints(raw: unknown, maxCodePoints: number): string {
  const cleaned = cleanControlChars(raw);
  if (!cleaned) return '';
  return [...cleaned].slice(0, maxCodePoints).join('');
}

export function parseKeywordsText(raw: unknown, fallback: string, maxCodePoints?: number): string {
  let joined = '';
  if (typeof raw === 'string') {
    joined = maxCodePoints !== undefined ? cleanCodePoints(raw, maxCodePoints) : raw;
  } else if (Array.isArray(raw)) {
    const tokens = raw
      .filter((item): item is string => typeof item === 'string')
      .map((item) => (maxCodePoints !== undefined ? cleanControlChars(item) : item.trim()))
      .filter((item) => item.length > 0);
    if (tokens.length > 0) {
      const combined = tokens.join(' ');
      joined = maxCodePoints !== undefined ? [...combined].slice(0, maxCodePoints).join('') : combined;
    }
  }
  return joined || fallback;
}

function parseLocalizedLabelStrict(
  raw: unknown,
  field: string
): Partial<Record<PackLocale, string>> & { 'zh-CN': string; en: string } {
  if (!isRecord(raw)) throw new Error(`Missing label in ${field}`);
  const label: Partial<Record<PackLocale, string>> & { 'zh-CN': string; en: string } = {
    'zh-CN': asNonEmptyString(raw['zh-CN'], `${field}.zh-CN`),
    en: asNonEmptyString(raw.en, `${field}.en`),
  };
  for (const loc of OPTIONAL_LOCALES) {
    if (typeof raw[loc] === 'string' && raw[loc].trim().length > 0) {
      label[loc] = raw[loc];
    }
  }
  return label;
}

function sanitizeLocalizedLabel(
  raw: unknown,
  fallbackId: string,
  maxCodePoints = 32
): (Partial<Record<PackLocale, string>> & { 'zh-CN': string; en: string }) | null {
  if (!isRecord(raw)) return null;
  const rawZh = cleanCodePoints(raw['zh-CN'], maxCodePoints);
  const rawEn = cleanCodePoints(raw.en, maxCodePoints);
  const zh = rawZh || rawEn || fallbackId;
  const en = rawEn || rawZh || fallbackId;
  const label: Partial<Record<PackLocale, string>> & { 'zh-CN': string; en: string } = {
    'zh-CN': zh,
    en,
  };
  for (const loc of OPTIONAL_LOCALES) {
    const val = cleanCodePoints(raw[loc], maxCodePoints);
    if (val) {
      label[loc] = val;
    }
  }
  return label;
}

export function parsePropSpec(raw: unknown, field: string): CharacterPropSpec {
  if (!isRecord(raw)) throw new Error(`Invalid prop spec "${field}"`);
  const id = asNonEmptyString(raw.id, `${field}.id`);
  const icon = asNonEmptyString(raw.icon, `${field}.icon`);
  const attachRaw = asNonEmptyString(raw.attach, `${field}.attach`) as PropAttachAnchor;
  if (!VALID_PROP_ANCHORS.has(attachRaw)) {
    throw new Error(`Invalid prop attach "${attachRaw}" in ${field}`);
  }
  const label = parseLocalizedLabelStrict(raw.label, `${field}.label`);
  const keywords = parseKeywordsText(raw.keywords, id);
  let hidesParts: string[] | undefined;
  if (raw.hidesParts !== undefined) {
    if (!Array.isArray(raw.hidesParts)) {
      throw new Error(`Invalid prop hidesParts in ${field}: expected string array`);
    }
    hidesParts = raw.hidesParts.map((s, idx) => asNonEmptyString(s, `${field}.hidesParts[${idx}]`));
  }
  return {
    id,
    icon,
    attach: attachRaw,
    label,
    keywords,
    ...(hidesParts && hidesParts.length > 0 ? { hidesParts } : {}),
  };
}

export function sanitizePropSpec(raw: unknown): CharacterPropSpec | null {
  if (!isRecord(raw)) return null;
  const id = cleanCodePoints(raw.id, 64);
  const attach = raw.attach as PropAttachAnchor;
  if (!id || !VALID_PROP_ANCHORS.has(attach)) return null;
  const label = sanitizeLocalizedLabel(raw.label, id, 32);
  if (!label) return null;
  const icon = cleanCodePoints(raw.icon, 4) || '✨';
  const keywords = parseKeywordsText(raw.keywords, id, 160);
  let hidesParts: string[] | undefined;
  if (Array.isArray(raw.hidesParts)) {
    const cleaned: string[] = [];
    for (const item of raw.hidesParts) {
      if (cleaned.length >= 32) break;
      const partId = cleanCodePoints(item, 64);
      if (partId && !cleaned.includes(partId)) {
        cleaned.push(partId);
      }
    }
    if (cleaned.length > 0) hidesParts = cleaned;
  }
  return {
    id,
    icon,
    attach,
    label,
    keywords,
    ...(hidesParts ? { hidesParts } : {}),
  };
}

export function parseTransformSpec(raw: unknown, field: string): CharacterTransformSpec {
  if (!isRecord(raw)) throw new Error(`Invalid transform spec "${field}"`);
  const rawTarget = raw.target !== undefined ? raw.target : raw.targetId;
  const target = asNonEmptyString(rawTarget, `${field}.target`);
  const icon = typeof raw.icon === 'string' && raw.icon.trim() ? raw.icon : '✨';
  const label = parseLocalizedLabelStrict(raw.label, `${field}.label`);
  const keywords = parseKeywordsText(raw.keywords, target);
  const accent = typeof raw.accent === 'string' && raw.accent.trim() ? raw.accent.trim() : undefined;
  const flashColor =
    typeof raw.flashColor === 'string' && raw.flashColor.trim() ? raw.flashColor.trim() : undefined;
  return {
    target,
    icon,
    label,
    keywords,
    ...(accent ? { accent } : {}),
    ...(flashColor ? { flashColor } : {}),
  };
}

export function sanitizeTransformSpec(
  raw: unknown,
  resolveTarget?: (rawTarget: string) => string
): CharacterTransformSpec | null {
  if (!isRecord(raw)) return null;
  const rawTarget = raw.target !== undefined ? raw.target : raw.targetId;
  const cleanedTarget = cleanCodePoints(rawTarget, 128);
  if (!cleanedTarget) return null;
  const label = sanitizeLocalizedLabel(raw.label, cleanedTarget, 36);
  if (!label) return null;
  const target = resolveTarget ? resolveTarget(cleanedTarget) : cleanedTarget;
  const icon = cleanCodePoints(raw.icon, 4) || '✨';
  const keywords = parseKeywordsText(raw.keywords, cleanedTarget, 160);
  const accentRaw = cleanControlChars(raw.accent);
  const accent = HEX_COLOR_RE.test(accentRaw) ? accentRaw : undefined;
  const flashRaw = cleanControlChars(raw.flashColor);
  const flashColor = HEX_COLOR_RE.test(flashRaw) ? flashRaw : undefined;
  return {
    target,
    icon,
    label,
    keywords,
    ...(accent ? { accent } : {}),
    ...(flashColor ? { flashColor } : {}),
  };
}

export function parseExpressionSpec(raw: unknown, field: string): CharacterExpressionSpec {
  if (!isRecord(raw)) throw new Error(`Invalid expression spec "${field}"`);
  const id = asNonEmptyString(raw.id, `${field}.id`);
  const name = asNonEmptyString(raw.name, `${field}.name`);
  const nameZh = typeof raw.nameZh === 'string' && raw.nameZh.trim() ? raw.nameZh : name;
  const accent = typeof raw.accent === 'string' && raw.accent.trim() ? raw.accent.trim() : '#EC4899';
  const description = typeof raw.description === 'string' ? raw.description : nameZh;
  const params: Partial<ParamValues> = {};
  if (raw.params !== undefined) {
    if (!isRecord(raw.params)) {
      throw new Error(`Invalid expression params in ${field}`);
    }
    for (const [k, v] of Object.entries(raw.params)) {
      if (!VALID_PARAM_IDS.has(k)) {
        throw new Error(`Unknown ParamId "${k}" in ${field}.params`);
      }
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new Error(`Invalid numeric param "${k}" in ${field}.params`);
      }
      (params as Record<string, number>)[k] = v;
    }
  }
  let partVisibility: Record<string, boolean> | undefined;
  if (raw.partVisibility !== undefined) {
    if (!isRecord(raw.partVisibility)) {
      throw new Error(`Invalid expression partVisibility in ${field}`);
    }
    partVisibility = {};
    for (const [k, v] of Object.entries(raw.partVisibility)) {
      if (typeof v !== 'boolean') {
        throw new Error(`Invalid boolean partVisibility "${k}" in ${field}`);
      }
      partVisibility[k] = v;
    }
  }
  const keywords = raw.keywords !== undefined ? parseKeywordsText(raw.keywords, '') : undefined;
  return {
    id,
    name,
    nameZh,
    accent,
    description,
    params,
    ...(partVisibility && Object.keys(partVisibility).length > 0 ? { partVisibility } : {}),
    ...(keywords && keywords.length > 0 ? { keywords } : {}),
  };
}

export function sanitizeExpressionSpec(raw: unknown): CharacterExpressionSpec | null {
  if (!isRecord(raw)) return null;
  const id = cleanCodePoints(raw.id, 48);
  if (!id || !/^[A-Za-z0-9._-]+$/.test(id)) return null;
  const name = cleanCodePoints(raw.name, 40) || id;
  const nameZh = cleanCodePoints(raw.nameZh, 40) || name;
  const accentRaw = cleanControlChars(raw.accent);
  const accent = HEX_COLOR_RE.test(accentRaw) ? accentRaw : '#EC4899';
  const description = cleanCodePoints(raw.description, 120) || nameZh;

  const params: Partial<ParamValues> = {};
  if (isRecord(raw.params)) {
    for (const [k, v] of Object.entries(raw.params)) {
      if (!VALID_PARAM_IDS.has(k)) continue;
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      (params as Record<string, number>)[k] = v;
    }
  }

  let partVisibility: Record<string, boolean> | undefined;
  if (isRecord(raw.partVisibility)) {
    const pv: Record<string, boolean> = {};
    let count = 0;
    for (const [k, v] of Object.entries(raw.partVisibility)) {
      if (count >= 64) break;
      const partId = cleanCodePoints(k, 64);
      if (!partId || typeof v !== 'boolean') continue;
      pv[partId] = v;
      count++;
    }
    if (count > 0) partVisibility = pv;
  }

  const keywords = raw.keywords !== undefined ? parseKeywordsText(raw.keywords, '', 160) : '';
  return {
    id,
    name,
    nameZh,
    accent,
    description,
    params,
    ...(partVisibility ? { partVisibility } : {}),
    ...(keywords ? { keywords } : {}),
  };
}

export function sanitizeExpressionList(
  raw: unknown,
  maxExpressions: number
): CharacterExpressionSpec[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CharacterExpressionSpec[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= maxExpressions) break;
    const spec = sanitizeExpressionSpec(item);
    if (!spec || seen.has(spec.id)) continue;
    seen.add(spec.id);
    out.push(spec);
  }
  return out.length > 0 ? out : undefined;
}
