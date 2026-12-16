const WORD_CHAR_SRC =
  '(?![\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Bopomofo}])[\\p{L}\\p{N}_]';
const WORD_CHAR_RE = new RegExp(`^${WORD_CHAR_SRC}`, 'u');
const MAX_PATTERN_CACHE_SIZE = 512;
const patternCache = new Map<string, RegExp>();

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getBoundaryPattern(tok: string, needStartBoundary: boolean, needEndBoundary: boolean): RegExp {
  const cached = patternCache.get(tok);
  if (cached) return cached;
  const src = `${needStartBoundary ? `(?<!${WORD_CHAR_SRC})` : ''}${escapeRegExp(tok)}${needEndBoundary ? `(?!${WORD_CHAR_SRC})` : ''}`;
  const re = new RegExp(src, 'u');
  if (patternCache.size >= MAX_PATTERN_CACHE_SIZE) {
    patternCache.clear();
  }
  patternCache.set(tok, re);
  return re;
}

/**
 * Splits a whitespace-delimited keyword string or keyword array into normalized tokens.
 */
export function parseKeywordTokens(raw?: string | readonly string[] | null): string[] {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : [raw];
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    for (const tok of item.trim().split(/\s+/)) {
      if (tok.length > 0) out.push(tok);
    }
  }
  return out;
}

/**
 * Generic Unicode-aware keyword matcher for voice/text triggers.
 *
 * - Normalizes both query and tokens with NFKC + lowercase.
 * - Requires at least 2 code points per token so single-character noise never false-triggers.
 * - Evaluates per-edge non-CJK/Kana word boundaries (`WORD_CHAR_SRC`) on the first and last
 *   code points of each token:
 *   - Prevents substring collisions inside Latin/Cyrillic/digit words (`"streamer"`/`"game"`/
 *     `"camera"` vs `"ame"`, `"alive"` vs `"live"`, `"category"` vs `"cat"`, `"котик"` vs `"кот"`).
 *   - Allows unspaced CJK+Latin/digit transcripts (`"切换到Ame"`, `"Ameちゃん"`, `"来个wink吧"`,
 *     `"我喜欢AI娘直播"`, `"这是2.5D模型"`, `"看看v2版本"`, `"学习C++代码"`).
 * - Falls back to substring `.includes(tok)` when neither edge is a non-CJK word character.
 */
export function matchesKeywordQuery(query: string, keywords: readonly string[]): boolean {
  const normalizedQuery = query.normalize('NFKC').toLowerCase().trim();
  if (!normalizedQuery || keywords.length === 0) return false;

  for (const rawTok of keywords) {
    if (typeof rawTok !== 'string') continue;
    const tok = rawTok.normalize('NFKC').toLowerCase().trim();
    const chars = Array.from(tok);
    if (chars.length < 2) continue;

    const firstChar = chars[0];
    const lastChar = chars[chars.length - 1];
    const needStartBoundary = WORD_CHAR_RE.test(firstChar);
    const needEndBoundary = WORD_CHAR_RE.test(lastChar);

    if (needStartBoundary || needEndBoundary) {
      const pattern = getBoundaryPattern(tok, needStartBoundary, needEndBoundary);
      if (pattern.test(normalizedQuery)) return true;
    } else if (normalizedQuery.includes(tok)) {
      return true;
    }
  }

  return false;
}
