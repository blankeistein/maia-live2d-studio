import { speechEndpoint } from './speechEndpoint.ts';

export interface CloudVoicePreset {
  name: string;
  labelZh?: string;
}

export interface CloudProvider {
  id: string;
  label: string;
  baseUrl: string;
  models: readonly string[];
  defaultModel: string;
  /** Whether preset voice IDs must be prefixed with `<model>:` (SiliconFlow requires `model:voice`). */
  prefixWithModel?: boolean;
  englishOnly?: boolean;
  voices: readonly CloudVoicePreset[];
}

/** Common OpenAI-compatible TTS providers and their built-in voice presets (verified 2026-12). */
export const CLOUD_PROVIDERS: readonly CloudProvider[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd'],
    defaultModel: 'gpt-4o-mini-tts',
    voices: [
      { name: 'alloy' },
      { name: 'ash' },
      { name: 'ballad' },
      { name: 'coral' },
      { name: 'echo' },
      { name: 'fable' },
      { name: 'onyx' },
      { name: 'nova' },
      { name: 'sage' },
      { name: 'shimmer' },
      { name: 'verse' },
      { name: 'marin' },
      { name: 'cedar' },
    ],
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['FunAudioLLM/CosyVoice2-0.5B', 'fnlp/MOSS-TTSD-v0.5'],
    defaultModel: 'FunAudioLLM/CosyVoice2-0.5B',
    prefixWithModel: true,
    voices: [
      { name: 'anna', labelZh: '沉稳女声' },
      { name: 'bella', labelZh: '激情女声' },
      { name: 'claire', labelZh: '温柔女声' },
      { name: 'diana', labelZh: '欢快女声' },
      { name: 'alex', labelZh: '沉稳男声' },
      { name: 'benjamin', labelZh: '低沉男声' },
      { name: 'charles', labelZh: '磁性男声' },
      { name: 'david', labelZh: '欢快男声' },
    ],
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    models: ['playai-tts', 'playai-tts-arabic'],
    defaultModel: 'playai-tts',
    englishOnly: true,
    voices: [
      'Aaliyah', 'Adelaide', 'Angelo', 'Arista', 'Atlas', 'Basil', 'Briggs', 'Calum',
      'Celeste', 'Cheyenne', 'Chip', 'Cillian', 'Deedee', 'Eleanor', 'Fritz', 'Gail',
      'George', 'Graham', 'Hera', 'Jade', 'James', 'Jason', 'Judy', 'Mamaw',
      'Mason', 'Mikail', 'Mitch', 'Nia', 'Nyx', 'Olivia', 'Orion', 'Phoebe',
      'Quinn', 'Remy', 'Thunder', 'Zoe',
    ].map((name) => ({ name: `${name}-PlayAI` })),
  },
];

function canonicalProviderEndpoint(rawUrl: string): string | null {
  if (typeof rawUrl !== 'string') return null;
  const resolved = speechEndpoint(rawUrl);
  if (!resolved) return null;
  const parsed = new URL(resolved);
  if (parsed.search) return null;
  return `${parsed.origin}${parsed.pathname.toLowerCase()}`;
}

const PROVIDER_BY_ENDPOINT = new Map<string, CloudProvider>();
for (const provider of CLOUD_PROVIDERS) {
  const canonical = canonicalProviderEndpoint(provider.baseUrl);
  if (canonical) PROVIDER_BY_ENDPOINT.set(canonical, provider);
}

/** Matches either a provider's service root (`.../v1`) or a full `/audio/speech` URL. */
export function matchCloudProvider(baseUrl: string): CloudProvider | null {
  const canonical = canonicalProviderEndpoint(baseUrl);
  return canonical ? (PROVIDER_BY_ENDPOINT.get(canonical) ?? null) : null;
}

export function cloudVoiceId(provider: CloudProvider, model: string, name: string): string {
  const effectiveModel = typeof model === 'string' ? model.trim() : '';
  return provider.prefixWithModel ? `${effectiveModel || provider.defaultModel}:${name}` : name;
}

/**
 * Extracts the short preset voice name (e.g. `"anna"`) if `cloudVoice` is a `<model>:<preset>`
 * voice for a `prefixWithModel` provider under either `previousModel` or one of the provider's
 * built-in models. Returns `null` for custom voice URIs (e.g. `"speech:..."`) or unknown voices.
 */
export function extractPrefixedPresetVoiceName(
  provider: CloudProvider,
  cloudVoice: string,
  previousModel?: string
): string | null {
  if (!provider.prefixWithModel || typeof cloudVoice !== 'string') return null;
  const voice = cloudVoice.trim();
  if (!voice) return null;

  const candidateModels = new Set<string>([provider.defaultModel, ...provider.models]);
  if (typeof previousModel === 'string') {
    const trimmedPrev = previousModel.trim();
    if (trimmedPrev) candidateModels.add(trimmedPrev);
  }

  for (const model of candidateModels) {
    const prefix = `${model}:`;
    if (!voice.startsWith(prefix)) continue;
    const suffix = voice.slice(prefix.length);
    if (provider.voices.some((v) => v.name === suffix)) {
      return suffix;
    }
  }
  return null;
}

/**
 * Rewrites a `prefixWithModel` provider's preset `cloudVoice` when `cloudModel` changes so the
 * `<model>:` prefix stays aligned across datalist selections and incremental typing/clearing.
 * Leaves genuinely custom voices and non-prefixed providers untouched.
 */
export function syncCloudVoiceForModelChange(params: {
  baseUrl: string;
  previousModel: string;
  nextModel: string;
  cloudVoice: string;
}): string {
  const provider = matchCloudProvider(params.baseUrl);
  if (!provider?.prefixWithModel) return params.cloudVoice;
  const presetName = extractPrefixedPresetVoiceName(provider, params.cloudVoice, params.previousModel);
  if (!presetName) return params.cloudVoice;
  return cloudVoiceId(provider, params.nextModel, presetName);
}

/**
 * Heals a stale built-in `<otherBuiltInModel>:<presetVoice>` pair (e.g. loaded from storage)
 * for a `prefixWithModel` provider while leaving custom voices unmodified.
 */
export function normalizePrefixedCloudVoice(
  baseUrl: string,
  cloudModel: string,
  cloudVoice: string
): string {
  const provider = matchCloudProvider(baseUrl);
  if (!provider?.prefixWithModel) return cloudVoice;
  const presetName = extractPrefixedPresetVoiceName(provider, cloudVoice);
  if (!presetName) return cloudVoice;
  return cloudVoiceId(provider, cloudModel, presetName);
}

/**
 * Resolves the effective `(model, voice)` fields for `/audio/speech` requests so blank inputs
 * fall back to the matched provider's defaults and stale built-in model prefixes are aligned.
 */
export function resolveCloudSpeechPayload(settings: {
  cloudBaseUrl: string;
  cloudModel: string;
  cloudVoice: string;
}): { model: string; voice: string } {
  const provider = matchCloudProvider(settings.cloudBaseUrl);
  const rawModel = typeof settings.cloudModel === 'string' ? settings.cloudModel.trim() : '';
  const model = rawModel || provider?.defaultModel || 'tts-1';
  const rawVoice = typeof settings.cloudVoice === 'string' ? settings.cloudVoice.trim() : '';
  if (!rawVoice) {
    return {
      model,
      voice: provider ? cloudVoiceId(provider, model, provider.voices[0].name) : 'alloy',
    };
  }
  return {
    model,
    voice: normalizePrefixedCloudVoice(settings.cloudBaseUrl, model, rawVoice),
  };
}
