import assert from 'node:assert/strict';
import path from 'node:path';

export const REPRESENTATIVE_PATHS = [
  '/',
  '/index.html',
  '/assets/app.abc123.js',
  '/assets/opt/model/parts/face.12345678.webp',
  '/assets/opt/characters/seria/parts/face_base.deadbeef.webp',
  '/downloads/langcore-source.zip',
  '/downloads/README.txt',
  '/model/rig.json',
  '/model/parts/face.png',
  '/characters/seria/rig.json',
  '/characters/seria/parts/face_base.png',
];

const IMMUTABLE_DIRECTIVE_RE = /(?:^|[,\s])immutable(?:$|[,\s;])/i;

/**
 * Parse a Cloudflare Pages / Workers Static Assets `_headers` file into rule blocks.
 * Supports path rules, `Name: Value` header additions, and `! Name` detach directives.
 */
export function parseCloudflareHeaders(content) {
  const lines = String(content).split(/\r?\n/);
  const rules = [];
  let current = null;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const isIndented = /^[ \t]+/.test(raw);
    if (!isIndented) {
      if (/^[A-Za-z0-9-]+:(?!\/\/)/.test(trimmed)) {
        throw new Error(`Unindented header directive on line ${i + 1}: "${trimmed}"`);
      }
      current = { line: i + 1, pattern: trimmed, headers: [] };
      rules.push(current);
      continue;
    }

    if (!current) {
      throw new Error(`Orphaned header directive on line ${i + 1}: "${trimmed}"`);
    }

    if (trimmed.startsWith('!')) {
      const name = trimmed.slice(1).trim();
      if (!name) {
        throw new Error(`Empty detach header directive on line ${i + 1}`);
      }
      current.headers.push({ line: i + 1, name, value: null, detach: true });
      continue;
    }

    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) {
      throw new Error(`Malformed header line ${i + 1}: "${trimmed}"`);
    }
    const name = trimmed.slice(0, colonIdx).trim();
    const value = trimmed.slice(colonIdx + 1).trim();
    current.headers.push({ line: i + 1, name, value, detach: false });
  }

  return rules;
}

function extractPatternPathname(pattern) {
  const trimmed = pattern.trim();
  if (!/^https?:\/\//i.test(trimmed)) return trimmed.split(/[?#]/, 1)[0];
  const m = /^https?:\/\/[^/\s]+(\/.*)?$/i.exec(trimmed);
  return m ? (m[1] ?? '/').split(/[?#]/, 1)[0] : null;
}

/**
 * Match a Cloudflare `_headers` URL pattern (supporting `*` splats and `:param` path segments)
 * against a request pathname.
 */
export function matchCloudflarePath(pattern, pathname) {
  const cleanPath = pathname.split(/[?#]/, 1)[0];
  const cleanPattern = extractPatternPathname(pattern);
  if (!cleanPattern) return false;

  let regexSrc = '^';
  for (let i = 0; i < cleanPattern.length; ) {
    const ch = cleanPattern[i];
    if (ch === '*') {
      regexSrc += '.*';
      i++;
      continue;
    }
    if (ch === ':' && (i === 0 || cleanPattern[i - 1] === '/')) {
      let j = i + 1;
      while (j < cleanPattern.length && /[A-Za-z0-9_-]/.test(cleanPattern[j])) {
        j++;
      }
      if (j > i + 1) {
        regexSrc += '[^/]+';
        i = j;
        continue;
      }
    }
    regexSrc += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    i++;
  }
  regexSrc += '$';

  return new RegExp(regexSrc).test(cleanPath);
}

/**
 * Resolve effective headers for a pathname using Cloudflare's additive merge semantics:
 * matching blocks are applied in order; `Name: Value` appends a header entry, and
 * `! Name` removes prior entries for that header name.
 */
export function resolveCloudflareHeaders(rules, pathname) {
  const resolved = new Map();

  for (const rule of rules) {
    if (!matchCloudflarePath(rule.pattern, pathname)) continue;
    for (const op of rule.headers) {
      const key = op.name.toLowerCase();
      if (op.detach) {
        resolved.delete(key);
      } else {
        const list = resolved.get(key) ?? [];
        list.push(op.value);
        resolved.set(key, list);
      }
    }
  }

  return resolved;
}

function isVersionedAssetsPath(pathname) {
  return path.posix.normalize(pathname).startsWith('/assets/');
}

function isVersionedAssetsPattern(pattern) {
  const pathname = extractPatternPathname(pattern);
  return pathname !== null && isVersionedAssetsPath(pathname);
}

function synthesizeSamplePathFromPattern(pattern) {
  const clean = extractPatternPathname(pattern);
  if (!clean || !clean.startsWith('/')) return null;
  return clean
    .replace(/:([A-Za-z0-9_-]+)/g, 'sample')
    .replace(/\*/g, 'sample');
}

function addCrossPatternWitnesses(rules, pathsToCheck) {
  const ccPaths = rules
    .filter((r) => r.headers.some((h) => h.name.toLowerCase() === 'cache-control'))
    .map((r) => extractPatternPathname(r.pattern))
    .filter(Boolean);
  for (const pA of ccPaths) {
    if (!pA.includes('*')) continue;
    for (const pB of ccPaths) {
      if (pA === pB) continue;
      const tokens = new Set(pB.split('/').filter((s) => s && !s.includes('*') && !s.startsWith(':')));
      const bSample = synthesizeSamplePathFromPattern(pB);
      if (bSample) tokens.add(bSample.slice(1));
      for (const tok of tokens) {
        const w = pA.replace(/:([A-Za-z0-9_-]+)/g, 'sample').replace(/\*/g, tok);
        if (matchCloudflarePath(pA, w) && matchCloudflarePath(pB, w)) pathsToCheck.add(w);
      }
    }
  }
}

/**
 * Validate Cloudflare `_headers` merge semantics:
 * 1. Catch-all `/*` MUST NOT set `Cache-Control`.
 * 2. Every matched path receives AT MOST ONE `Cache-Control` header across all matching blocks.
 * 3. `immutable` ONLY appears on versioned/hashed `/assets/*` paths, NEVER on unversioned paths.
 * 4. Content-hashed `/assets/opt/...webp` paths inherit `immutable` via `/assets/*`.
 */
export function validateCloudflareHeaders(content, options = {}) {
  const errors = [];
  let rules;
  try {
    rules = parseCloudflareHeaders(content);
  } catch (err) {
    return { valid: false, rules: [], errors: [err instanceof Error ? err.message : String(err)] };
  }

  // Rule-level checks
  for (const rule of rules) {
    const cacheControls = rule.headers.filter((h) => !h.detach && h.name.toLowerCase() === 'cache-control');
    const rulePathname = extractPatternPathname(rule.pattern);
    if ((rulePathname === '/*' || rulePathname === '/**') && cacheControls.length > 0) {
      errors.push(
        `Catch-all rule "${rule.pattern}" (line ${rule.line}) must not set Cache-Control; Cloudflare merges headers across matching blocks.`,
      );
    }
    for (const cc of cacheControls) {
      if (IMMUTABLE_DIRECTIVE_RE.test(cc.value) && !isVersionedAssetsPattern(rule.pattern)) {
        errors.push(
          `Rule "${rule.pattern}" (line ${cc.line}) sets "immutable" on an unversioned path pattern (only /assets/* may be immutable).`,
        );
      }
    }
  }

  const pathsToCheck = new Set(options.paths ?? REPRESENTATIVE_PATHS);
  for (const rule of rules) {
    const sample = synthesizeSamplePathFromPattern(rule.pattern);
    if (sample) pathsToCheck.add(sample);
  }
  addCrossPatternWitnesses(rules, pathsToCheck);

  for (const pathname of pathsToCheck) {
    const headers = resolveCloudflareHeaders(rules, pathname);
    const cacheControls = headers.get('cache-control') ?? [];
    if (cacheControls.length > 1) {
      errors.push(
        `Path "${pathname}" receives ${cacheControls.length} merged Cache-Control headers (${JSON.stringify(cacheControls)}); at most 1 is allowed.`,
      );
    }
    const hasImmutable = cacheControls.some((v) => IMMUTABLE_DIRECTIVE_RE.test(v));
    if (hasImmutable && !isVersionedAssetsPath(pathname)) {
      errors.push(`Unversioned path "${pathname}" must not receive immutable Cache-Control (${JSON.stringify(cacheControls)}).`);
    }
  }

  // Verify optimized WebP assets under /assets/opt/ inherit immutable from /assets/*
  const optWebpSamples = [
    '/assets/opt/model/parts/face.12345678.webp',
    '/assets/opt/characters/seria/parts/face_base.deadbeef.webp',
  ];
  for (const samplePath of optWebpSamples) {
    const headers = resolveCloudflareHeaders(rules, samplePath);
    const cacheControls = headers.get('cache-control') ?? [];
    if (cacheControls.length !== 1 || !IMMUTABLE_DIRECTIVE_RE.test(cacheControls[0])) {
      errors.push(
        `Optimized hashed asset "${samplePath}" must inherit a single immutable Cache-Control header, got ${JSON.stringify(cacheControls)}.`,
      );
    }
  }

  return { valid: errors.length === 0, rules, errors };
}

export function assertValidCloudflareHeaders(content, options = {}) {
  const result = validateCloudflareHeaders(content, options);
  assert.equal(
    result.valid,
    true,
    `Cloudflare _headers validation failed:\n${result.errors.map((e) => `  - ${e}`).join('\n')}`,
  );
  return result;
}
