import {
  EXPRESSION_PRESETS,
  PARAM_DEFINITIONS,
  type ExpressionPreset,
  type ParamId,
  type ParamValues,
} from '../types/live2d.ts';
import type { CharacterExpressionSpec, CharacterPack, PackLocale } from './types.ts';

const NEUTRAL_EXPRESSION_PARAMS: Partial<ParamValues> = EXPRESSION_PRESETS[0].params;
const PARAM_DEFAULT_BY_ID: Readonly<Record<string, number>> = Object.fromEntries(
  PARAM_DEFINITIONS.map((def) => [def.id, def.defaultValue])
);

const normalizedPresetsCache = new WeakMap<
  readonly CharacterExpressionSpec[],
  readonly ExpressionPreset[]
>();

function buildNormalizedPresets(
  extra: readonly CharacterExpressionSpec[]
): readonly ExpressionPreset[] {
  const cached = normalizedPresetsCache.get(extra);
  if (cached) return cached;

  // Collect any non-facial channels (e.g. ParamAngleZ / ParamBodyAngleZ) touched by this pack's
  // expressions so switching back to 'default' or another expression cleanly resets them to 0.
  const extraChannelDefaults: Partial<ParamValues> = {};
  let hasExtraChannels = false;
  for (const expr of extra) {
    for (const key of Object.keys(expr.params)) {
      if (!(key in NEUTRAL_EXPRESSION_PARAMS) && key in PARAM_DEFAULT_BY_ID) {
        extraChannelDefaults[key as ParamId] = PARAM_DEFAULT_BY_ID[key];
        hasExtraChannels = true;
      }
    }
  }

  const fullNeutralBase: Partial<ParamValues> = hasExtraChannels
    ? { ...NEUTRAL_EXPRESSION_PARAMS, ...extraChannelDefaults }
    : NEUTRAL_EXPRESSION_PARAMS;

  const merged: ExpressionPreset[] = hasExtraChannels
    ? EXPRESSION_PRESETS.map((preset) => ({
        ...preset,
        params: { ...extraChannelDefaults, ...preset.params },
      }))
    : [...EXPRESSION_PRESETS];

  const indexById = new Map<string, number>();
  for (let i = 0; i < merged.length; i++) {
    indexById.set(merged[i].id, i);
  }
  for (const expr of extra) {
    const normalizedExpr: ExpressionPreset = {
      ...expr,
      params: { ...fullNeutralBase, ...expr.params },
    };
    const existingIndex = indexById.get(expr.id);
    if (existingIndex !== undefined) {
      merged[existingIndex] = normalizedExpr;
    } else {
      indexById.set(expr.id, merged.length);
      merged.push(normalizedExpr);
    }
  }

  normalizedPresetsCache.set(extra, merged);
  return merged;
}

/**
 * Single Source of Truth gateway for resolving built-in + pack-declared expression presets.
 *
 * All Studio UI panels, hotkeys, OBS sync, Agent Driver, Plugin Sandbox, and Cubism export
 * must route through this module instead of importing `EXPRESSION_PRESETS` directly.
 *
 * Sparse pack expressions are normalized onto `{ ...EXPRESSION_PRESETS[0].params, ...expr.params }`,
 * and any extra channels touched by pack expressions (such as head roll `ParamAngleZ`) are reset to
 * their `PARAM_DEFINITIONS` default when switching to `'default'` or any other expression.
 */
export function listExpressionPresets(
  pack?: Pick<CharacterPack, 'expressions'> | null
): readonly ExpressionPreset[] {
  const extra = pack?.expressions;
  if (!extra || extra.length === 0) {
    return EXPRESSION_PRESETS;
  }
  return buildNormalizedPresets(extra);
}

export function resolveExpressionPreset(
  id: string,
  pack?: Pick<CharacterPack, 'expressions'> | null
): ExpressionPreset | undefined {
  const presets = listExpressionPresets(pack);
  return presets.find((e) => e.id === id);
}

export function formatExpressionLabel(
  preset: Pick<ExpressionPreset, 'id' | 'name' | 'nameZh'>,
  locale: PackLocale,
  exprNames?: Readonly<Record<string, string>>
): string {
  const localized = exprNames?.[preset.id];
  if (localized) return localized;
  return locale === 'en' ? preset.name : preset.nameZh;
}
