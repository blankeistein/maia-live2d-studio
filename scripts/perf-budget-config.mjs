/**
 * Advisory performance budget thresholds and per-pack baseline measurements.
 *
 * Kept as ESM under `scripts/` (rather than `config/*.json`) so the
 * single-character downloadable source archive (`config/sourceArchive.ts`)
 * automatically includes it alongside `scripts/check-perf-budget.mjs`.
 *
 * Baseline values captured from origin/main@ab483ce across all 30 character
 * packs using mipmapped RGBA VRAM = round(sum(width * height * 4 * 4 / 3)).
 */

const MiB = 1024 * 1024;

/** Hard limit on any single part texture dimension (width or height, px). */
export const MAX_PART_DIM_HARD = 2048;

/** Advisory warning threshold for a single pack's mipmapped GPU VRAM. */
export const PACK_VRAM_WARN_BYTES = 48 * MiB;

/** Hard limit for a single pack's mipmapped GPU VRAM. */
export const PACK_VRAM_HARD_BYTES = 128 * MiB;

/**
 * Advisory warning threshold for the sum of the top-2 packs' mipmapped VRAM,
 * matching `MAX_RIG_CACHE = 2` in `src/engine/webglRenderer.ts`.
 */
export const TOP2_VRAM_WARN_BYTES = 160 * MiB;

/** Advisory warning ratio (+10%) vs recorded pack baseline pngBytes / vramMipBytes. */
export const PACK_GROWTH_WARN_RATIO = 1.10;

/**
 * Baseline metrics per character pack (origin/main@ab483ce, 30 packs).
 * @type {Record<string, { partCount: number, maxDim: number, pngBytes: number, vramMipBytes: number }>}
 */
export const PACK_BASELINES = {
  'seria': { partCount: 84, maxDim: 1286, pngBytes: 5792110, vramMipBytes: 81184992 },
  'langcore': { partCount: 47, maxDim: 824, pngBytes: 2537912, vramMipBytes: 24573845 },
  'ai-gpt': { partCount: 41, maxDim: 1202, pngBytes: 2453209, vramMipBytes: 17993941 },
  'ai-grok': { partCount: 41, maxDim: 1358, pngBytes: 2315644, vramMipBytes: 15566795 },
  'ai-hunyuan': { partCount: 41, maxDim: 1211, pngBytes: 2117794, vramMipBytes: 15486923 },
  'ai-kimi': { partCount: 41, maxDim: 1211, pngBytes: 2457335, vramMipBytes: 14817680 },
  'ai-claude-work': { partCount: 44, maxDim: 1224, pngBytes: 1795800, vramMipBytes: 13077019 },
  'ai-mistral': { partCount: 40, maxDim: 1242, pngBytes: 2123801, vramMipBytes: 12765680 },
  'ai-claude': { partCount: 41, maxDim: 1288, pngBytes: 2443941, vramMipBytes: 12623061 },
  'ai-gemini': { partCount: 39, maxDim: 1177, pngBytes: 1716029, vramMipBytes: 11436475 },
  'ai-deepseek-mini': { partCount: 39, maxDim: 1248, pngBytes: 1923324, vramMipBytes: 11431115 },
  'ai-mimo': { partCount: 39, maxDim: 1117, pngBytes: 1398669, vramMipBytes: 11077067 },
  'ai-deepseek-memo': { partCount: 40, maxDim: 1103, pngBytes: 1829727, vramMipBytes: 10787531 },
  'ai-deepseek': { partCount: 39, maxDim: 1207, pngBytes: 1604745, vramMipBytes: 10635125 },
  'ai-glm': { partCount: 40, maxDim: 1218, pngBytes: 1849996, vramMipBytes: 10532283 },
  'dafeiyu': { partCount: 55, maxDim: 883, pngBytes: 1718617, vramMipBytes: 9512517 },
  'ai-llama': { partCount: 39, maxDim: 1223, pngBytes: 1514635, vramMipBytes: 9457605 },
  'ai-minimax': { partCount: 41, maxDim: 1168, pngBytes: 1486685, vramMipBytes: 9223131 },
  'lunahsin': { partCount: 49, maxDim: 826, pngBytes: 1647912, vramMipBytes: 9045680 },
  'idunn': { partCount: 48, maxDim: 933, pngBytes: 1389972, vramMipBytes: 8459637 },
  'sori': { partCount: 46, maxDim: 798, pngBytes: 1439020, vramMipBytes: 8183968 },
  'ai-llama-cozy': { partCount: 39, maxDim: 1154, pngBytes: 1377480, vramMipBytes: 8072427 },
  'ai-seed': { partCount: 41, maxDim: 1186, pngBytes: 1209203, vramMipBytes: 7890053 },
  'xiongmaoren': { partCount: 27, maxDim: 537, pngBytes: 1102023, vramMipBytes: 5340117 },
  'yukishi': { partCount: 41, maxDim: 814, pngBytes: 1238099, vramMipBytes: 5286544 },
  'murasame': { partCount: 51, maxDim: 864, pngBytes: 309349, vramMipBytes: 4913621 },
  'lana': { partCount: 44, maxDim: 977, pngBytes: 782766, vramMipBytes: 3798043 },
  'nukoruku': { partCount: 44, maxDim: 856, pngBytes: 487749, vramMipBytes: 3104837 },
  'moling': { partCount: 47, maxDim: 846, pngBytes: 418309, vramMipBytes: 3030811 },
  'kuroha': { partCount: 38, maxDim: 800, pngBytes: 367600, vramMipBytes: 2369963 },
};

export const DEFAULT_PERF_BUDGET_CONFIG = {
  MAX_PART_DIM_HARD,
  PACK_VRAM_WARN_BYTES,
  PACK_VRAM_HARD_BYTES,
  TOP2_VRAM_WARN_BYTES,
  PACK_GROWTH_WARN_RATIO,
  PACK_BASELINES,
};
