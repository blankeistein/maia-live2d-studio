import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildStarHistoryCacheUrl,
  buildStarHistoryHeaders,
  buildStarHistoryUpstreamUrl,
  MAX_PRESENCE_SESSIONS,
  PRESENCE_TTL_MS,
  STAR_HISTORY_CSP,
  touchPresence,
} from '../server/presenceCore.ts';
import {
  buildGitHubInfoRefsUrl,
  buildGitHubRefCacheUrl,
  GITHUB_REF_CACHE_SEC,
  parseGitHubRefQuery,
  parseGitUploadPackRefSha,
} from '../server/githubRefCore.ts';
import { handleGitHubRef, handleStarHistory } from '../server/presence.ts';
import { presenceDevPlugin } from '../server/presenceDevPlugin.ts';
import {
  PRESENCE_ID_KEY,
  PRESENCE_ID_PATTERN,
  createPresenceId,
  getOrCreatePresenceId,
} from '../src/bridge/presenceId.ts';

test('presence counts a live session and drops an expired one', () => {
  const sessions = new Map([
    ['stale-session', 1_000],
    ['kept-session1', 180_000],
  ]);
  const count = touchPresence(sessions, 'fresh-session', 200_000);
  assert.equal(count, 2);
  assert.equal(sessions.has('stale-session'), false);
  assert.equal(PRESENCE_TTL_MS, 180_000);
});

test('presence ignores ids that are not a session token', () => {
  const sessions = new Map();
  assert.equal(touchPresence(sessions, 'no', 1), 0);
  assert.equal(touchPresence(sessions, '', 1), 0);
});

test('presence caps active sessions to prevent unbounded DO storage growth', () => {
  const sessions = new Map();
  for (let i = 0; i < MAX_PRESENCE_SESSIONS + 25; i++) {
    touchPresence(sessions, `session-${String(i).padStart(6, '0')}`, 100_000 + i);
  }
  assert.equal(sessions.size, MAX_PRESENCE_SESSIONS);
  assert.equal(sessions.has('session-000000'), false);
  assert.equal(sessions.has(`session-${String(MAX_PRESENCE_SESSIONS + 24).padStart(6, '0')}`), true);
});

test('createPresenceId falls back cleanly when crypto.randomUUID is unavailable (non-HTTPS LAN)', () => {
  const uuidV4Re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  const fromRandomUuid = createPresenceId({
    randomUUID: () => '11111111-2222-4333-8444-555555555555',
  });
  assert.equal(fromRandomUuid, '11111111-2222-4333-8444-555555555555');

  const fromGetRandomValues = createPresenceId({
    randomUUID: undefined,
    getRandomValues(arr) {
      const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      for (let i = 0; i < view.length; i++) view[i] = i + 1;
      return arr;
    },
  });
  assert.equal(fromGetRandomValues, '01020304-0506-4708-890a-0b0c0d0e0f10');
  assert.match(fromGetRandomValues, uuidV4Re);
  assert.match(fromGetRandomValues, PRESENCE_ID_PATTERN);

  const fromThrowingRandomUuid = createPresenceId({
    randomUUID() {
      throw new Error('NotAllowedError');
    },
    getRandomValues(arr) {
      const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      view.fill(0x22);
      return arr;
    },
  });
  assert.equal(fromThrowingRandomUuid, '22222222-2222-4222-a222-222222222222');

  const fromInvalidRandomUuid = createPresenceId({
    randomUUID: () => 'bad!',
    getRandomValues(arr) {
      const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      view.fill(0x33);
      return arr;
    },
  });
  assert.equal(fromInvalidRandomUuid, '33333333-3333-4333-b333-333333333333');

  const fromMathRandom = createPresenceId(null);
  assert.match(fromMathRandom, uuidV4Re);
  assert.match(fromMathRandom, PRESENCE_ID_PATTERN);

  const fromAllCryptoThrowing = createPresenceId({
    randomUUID() {
      throw new Error('randomUUID unavailable');
    },
    getRandomValues() {
      throw new Error('getRandomValues unavailable');
    },
  });
  assert.match(fromAllCryptoThrowing, uuidV4Re);
  assert.match(fromAllCryptoThrowing, PRESENCE_ID_PATTERN);

  const sessions = new Map();
  assert.equal(touchPresence(sessions, fromGetRandomValues, 10_000), 1);
  assert.equal(touchPresence(sessions, fromMathRandom, 10_000), 2);
  assert.equal(touchPresence(sessions, fromAllCryptoThrowing, 10_000), 3);
});

test('getOrCreatePresenceId persists valid IDs and survives storage + insecure-context errors', () => {
  const map = new Map();
  const storage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
  const insecureCrypto = {
    randomUUID: undefined,
    getRandomValues(arr) {
      const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      view.fill(0xab);
      return arr;
    },
  };

  const first = getOrCreatePresenceId(storage, insecureCrypto);
  const second = getOrCreatePresenceId(storage, insecureCrypto);
  assert.equal(first, second);
  assert.equal(map.get(PRESENCE_ID_KEY), first);

  map.set(PRESENCE_ID_KEY, 'bad!');
  const replaced = getOrCreatePresenceId(storage, insecureCrypto);
  assert.match(replaced, PRESENCE_ID_PATTERN);
  assert.equal(map.get(PRESENCE_ID_KEY), replaced);

  const throwingStorage = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
  const fallbackId = getOrCreatePresenceId(throwingStorage, { randomUUID: undefined });
  assert.match(fallbackId, PRESENCE_ID_PATTERN);
});

test('buildStarHistoryUpstreamUrl normalizes theme and rolls cache bucket every 30 minutes', () => {
  const t0 = 1_800_000 * 1000; // exact bucket 1000
  const lightUrl = new URL(buildStarHistoryUpstreamUrl('light', t0));
  assert.equal(lightUrl.origin + lightUrl.pathname, 'https://api.star-history.com/chart');
  assert.equal(lightUrl.searchParams.get('repos'), 'misakago/langcore-live2d-studio');
  assert.equal(lightUrl.searchParams.get('type'), 'date');
  assert.equal(lightUrl.searchParams.get('theme'), null);
  assert.equal(lightUrl.searchParams.get('v'), '1000');

  const darkUrl = new URL(buildStarHistoryUpstreamUrl('dark', t0 + 1_800_000));
  assert.equal(darkUrl.searchParams.get('theme'), 'dark');
  assert.equal(darkUrl.searchParams.get('v'), '1001');

  const sanitized = new URL(buildStarHistoryUpstreamUrl('evil<script>', t0));
  assert.equal(sanitized.searchParams.get('theme'), null);
});

test('buildStarHistoryCacheUrl normalizes query params to prevent cache-busting', () => {
  const base = 'https://langcore-live2d-studio.togetherconsider.workers.dev/api/star-history';
  assert.equal(
    buildStarHistoryCacheUrl(new URL(`${base}?theme=light&bust=123&foo=bar`)),
    `${base}?theme=light`
  );
  assert.equal(buildStarHistoryCacheUrl(new URL(base)), `${base}?theme=light`);
  assert.equal(
    buildStarHistoryCacheUrl(new URL(`${base}?theme=dark&r=999`)),
    `${base}?theme=dark`
  );
  assert.equal(
    buildStarHistoryCacheUrl(new URL(`${base}?theme=unknown&x=1`)),
    `${base}?theme=light`
  );
});

test('buildStarHistoryHeaders includes sandbox CSP, framing protection, and nosniff', () => {
  const headers = buildStarHistoryHeaders();
  assert.equal(headers['content-type'], 'image/svg+xml; charset=utf-8');
  assert.equal(headers['content-security-policy'], STAR_HISTORY_CSP);
  assert.match(headers['content-security-policy'], /\bsandbox\b/);
  assert.match(headers['content-security-policy'], /default-src 'none'/);
  assert.match(headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(headers['x-frame-options'], 'DENY');
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.equal(headers['referrer-policy'], 'no-referrer');
});

function createMemoryCache() {
  const store = new Map();
  return {
    store,
    async match(req) {
      const entry = store.get(req.url);
      if (!entry) return undefined;
      return new Response(entry.body.slice(0), {
        status: entry.status,
        headers: new Headers(entry.headers),
      });
    },
    async put(req, res) {
      const body = await res.arrayBuffer();
      store.set(req.url, {
        status: res.status,
        headers: Array.from(res.headers.entries()),
        body,
      });
    },
  };
}

test('handleStarHistory sets sandbox CSP & framing headers and reuses normalized cache key', async () => {
  const cache = createMemoryCache();
  let fetchCalls = 0;
  const svgBody = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>';
  const fetchImpl = async () => {
    fetchCalls += 1;
    return new Response(svgBody, {
      status: 200,
      headers: { 'content-type': 'image/svg+xml; charset=utf-8' },
    });
  };

  const url1 = new URL(
    'https://langcore-live2d-studio.togetherconsider.workers.dev/api/star-history?theme=light&bust=1'
  );
  const res1 = await handleStarHistory(new Request(url1, { method: 'GET' }), url1, {
    fetchImpl,
    cacheStorage: cache,
    now: () => 1_800_000_000,
  });

  assert.equal(res1.status, 200);
  assert.equal(await res1.text(), svgBody);
  assert.equal(res1.headers.get('content-security-policy'), STAR_HISTORY_CSP);
  assert.equal(res1.headers.get('x-frame-options'), 'DENY');
  assert.equal(res1.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res1.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(fetchCalls, 1);

  // Different arbitrary query param must hit the exact same normalized cache key
  const url2 = new URL(
    'https://langcore-live2d-studio.togetherconsider.workers.dev/api/star-history?theme=light&bust=2&extra=abc'
  );
  const res2 = await handleStarHistory(new Request(url2, { method: 'GET' }), url2, {
    fetchImpl,
    cacheStorage: cache,
    now: () => 1_800_000_000,
  });
  assert.equal(res2.status, 200);
  assert.equal(await res2.text(), svgBody);
  assert.equal(fetchCalls, 1);

  // HEAD request reuses cache and returns empty body with the same security headers
  const headRes = await handleStarHistory(new Request(url2, { method: 'HEAD' }), url2, {
    fetchImpl,
    cacheStorage: cache,
    now: () => 1_800_000_000,
  });
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), '');
  assert.equal(headRes.headers.get('content-security-policy'), STAR_HISTORY_CSP);
  assert.equal(headRes.headers.get('x-frame-options'), 'DENY');
  assert.equal(fetchCalls, 1);

  // Non-GET/HEAD returns 405 with RFC-compliant Allow header
  const postRes = await handleStarHistory(new Request(url1, { method: 'POST' }), url1, {
    fetchImpl,
    cacheStorage: cache,
  });
  assert.equal(postRes.status, 405);
  assert.equal(postRes.headers.get('allow'), 'GET, HEAD');

  // HEAD on cold cache fetches upstream, populates cache, and returns empty body with headers
  const darkUrl = new URL(
    'https://langcore-live2d-studio.togetherconsider.workers.dev/api/star-history?theme=dark'
  );
  const coldHeadRes = await handleStarHistory(new Request(darkUrl, { method: 'HEAD' }), darkUrl, {
    fetchImpl,
    cacheStorage: cache,
    now: () => 1_800_000_000,
  });
  assert.equal(coldHeadRes.status, 200);
  assert.equal(await coldHeadRes.text(), '');
  assert.equal(coldHeadRes.headers.get('content-security-policy'), STAR_HISTORY_CSP);
  assert.equal(fetchCalls, 2);
  const warmDarkGet = await handleStarHistory(new Request(darkUrl, { method: 'GET' }), darkUrl, {
    fetchImpl,
    cacheStorage: cache,
    now: () => 1_800_000_000,
  });
  assert.equal(warmDarkGet.status, 200);
  assert.equal(await warmDarkGet.text(), svgBody);
  assert.equal(fetchCalls, 2);
});

test('handleStarHistory bypasses legacy or partially hardened cached entries', async () => {
  const cache = createMemoryCache();
  const normalizedUrl =
    'https://langcore-live2d-studio.togetherconsider.workers.dev/api/star-history?theme=dark';
  cache.store.set(normalizedUrl, {
    status: 200,
    headers: [
      ['content-type', 'image/svg+xml'],
      ['content-security-policy', "default-src 'self'"],
    ],
    body: new TextEncoder().encode('<svg></svg>').buffer,
  });

  let fetchCalls = 0;
  const freshSvg = '<svg data-fresh="1"></svg>';
  const res = await handleStarHistory(new Request(normalizedUrl), new URL(normalizedUrl), {
    cacheStorage: cache,
    fetchImpl: async () => {
      fetchCalls += 1;
      return new Response(freshSvg, {
        status: 200,
        headers: { 'content-type': 'image/svg+xml' },
      });
    },
  });

  assert.equal(fetchCalls, 1);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), freshSvg);
  assert.equal(res.headers.get('content-security-policy'), STAR_HISTORY_CSP);
});

test('handleStarHistory cancels error bodies, enforces size cap and timeout, and rejects non-SVG payloads', async () => {
  const url = new URL(
    'https://langcore-live2d-studio.togetherconsider.workers.dev/api/star-history?theme=light'
  );

  // 1. Non-OK / non-SVG response cancels upstream body and returns 502
  let canceledErrorStream = false;
  const errorStream = new ReadableStream({
    pull(controller) {
      controller.enqueue(new TextEncoder().encode('<html>oops</html>'));
    },
    cancel() {
      canceledErrorStream = true;
    },
  });
  const badCtRes = await handleStarHistory(new Request(url), url, {
    cacheStorage: null,
    fetchImpl: async () =>
      new Response(errorStream, {
        status: 200,
        headers: { 'content-type': 'text/html; note=svg' },
      }),
  });
  assert.equal(badCtRes.status, 502);
  assert.equal(canceledErrorStream, true);

  // 2a. Oversized Content-Length rejects immediately and cancels stream without reading
  let canceledHeaderOversize = false;
  let pulledHeaderOversize = false;
  const headerOversizeStream = new ReadableStream(
    {
      pull(controller) {
        pulledHeaderOversize = true;
        controller.enqueue(new Uint8Array(16).fill(65));
      },
      cancel() {
        canceledHeaderOversize = true;
      },
    },
    { highWaterMark: 0 }
  );
  const headerOversizeRes = await handleStarHistory(new Request(url), url, {
    cacheStorage: null,
    maxBytes: 128,
    fetchImpl: async () =>
      new Response(headerOversizeStream, {
        status: 200,
        headers: { 'content-type': 'image/svg+xml', 'content-length': '999999' },
      }),
  });
  assert.equal(headerOversizeRes.status, 502);
  assert.equal(canceledHeaderOversize, true);
  assert.equal(pulledHeaderOversize, false);

  // 2b. Streaming oversized SVG is aborted and returns 502 without buffering unbounded data
  let canceledOversizeStream = false;
  const oversizeStream = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(64).fill(65));
    },
    cancel() {
      canceledOversizeStream = true;
    },
  });
  const oversizeRes = await handleStarHistory(new Request(url), url, {
    cacheStorage: null,
    maxBytes: 128,
    fetchImpl: async () =>
      new Response(oversizeStream, {
        status: 200,
        headers: { 'content-type': 'image/svg+xml' },
      }),
  });
  assert.equal(oversizeRes.status, 502);
  assert.equal(canceledOversizeStream, true);

  // 3. Content-Type claims svg but body is not an SVG document
  const fakeSvgRes = await handleStarHistory(new Request(url), url, {
    cacheStorage: null,
    fetchImpl: async () =>
      new Response('not an svg payload', {
        status: 200,
        headers: { 'content-type': 'image/svg+xml' },
      }),
  });
  assert.equal(fakeSvgRes.status, 502);

  // 4. Slow upstream aborts via timeout signal and returns 502
  let aborted = false;
  const timeoutRes = await handleStarHistory(new Request(url), url, {
    cacheStorage: null,
    timeoutMs: 25,
    fetchImpl: (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('Aborted'));
        });
      }),
  });
  assert.equal(timeoutRes.status, 502);
  assert.equal(aborted, true);
});

function pktLine(payload) {
  const bytes = new TextEncoder().encode(payload);
  const totalLen = bytes.byteLength + 4;
  const header = totalLen.toString(16).padStart(4, '0');
  const out = new Uint8Array(totalLen);
  out.set(new TextEncoder().encode(header), 0);
  out.set(bytes, 4);
  return out;
}

function concatPkts(parts) {
  const enc = new TextEncoder();
  const bufs = parts.map((p) => (typeof p === 'string' ? enc.encode(p) : p));
  const len = bufs.reduce((n, b) => n + b.byteLength, 0);
  const out = new Uint8Array(len);
  let off = 0;
  for (const b of bufs) {
    out.set(b, off);
    off += b.byteLength;
  }
  return out;
}

test('githubRefCore validates queries, normalizes cache URLs, and parses UTF-8 Git pkt-lines accurately', () => {
  const valid = parseGitHubRefQuery(
    new URL('https://example.workers.dev/api/github-ref?owner=cyxc1124&repo=xiaocaomiao-live2d.git')
  );
  assert.deepEqual(valid, { owner: 'cyxc1124', repo: 'xiaocaomiao-live2d', ref: 'main' });
  assert.equal(
    buildGitHubRefCacheUrl(
      new URL('https://example.workers.dev/api/github-ref?owner=CYXC1124&repo=XIAO&bust=999'),
      { owner: 'CYXC1124', repo: 'XIAO', ref: 'main' }
    ),
    'https://example.workers.dev/api/github-ref?owner=cyxc1124&repo=xiao&ref=main'
  );
  assert.equal(
    buildGitHubInfoRefsUrl({ owner: 'cyxc1124', repo: 'xiaocaomiao-live2d' }),
    'https://github.com/cyxc1124/xiaocaomiao-live2d.git/info/refs?service=git-upload-pack'
  );

  // Reject unsafe owner / repo / ref values
  assert.equal(parseGitHubRefQuery(new URL('https://example.workers.dev/api/github-ref?owner=../x&repo=a')), null);
  assert.equal(parseGitHubRefQuery(new URL('https://example.workers.dev/api/github-ref?owner=a&repo=..')), null);
  assert.equal(
    parseGitHubRefQuery(new URL('https://example.workers.dev/api/github-ref?owner=a&repo=b&ref=main/../x')),
    null
  );
  assert.equal(
    parseGitHubRefQuery(new URL('https://example.workers.dev/api/github-ref?owner=a&repo=b&ref=/main')),
    null
  );

  const mainSha = 'd5506dd15d5e73f082bee0e72df55003c9ad25ee';
  const tagObjSha = '327a830b496f5179f92207c743d3f9699bca809d';
  const peeledSha = '1111111111111111111111111111111111111111';
  const lightTagSha = '2222222222222222222222222222222222222222';
  const adv = concatPkts([
    pktLine('# service=git-upload-pack\n'),
    '0000',
    pktLine(`${mainSha} HEAD\0symref=HEAD:refs/heads/main agent=git/github\n`),
    // Non-ASCII UTF-8 branch name before main verifies byte-accurate pkt-line framing
    pktLine(`${lightTagSha} refs/heads/中文分支\n`),
    pktLine(`${mainSha} refs/heads/main\n`),
    pktLine(`${tagObjSha} refs/tags/latest\n`),
    pktLine(`${peeledSha} refs/tags/latest^{}\n`),
    pktLine(`${lightTagSha} refs/tags/light\n`),
    '0000',
  ]);

  assert.equal(parseGitUploadPackRefSha(adv, 'main'), mainSha);
  assert.equal(parseGitUploadPackRefSha(adv, 'latest'), peeledSha);
  assert.equal(parseGitUploadPackRefSha(adv, 'light'), lightTagSha);
  assert.equal(parseGitUploadPackRefSha(adv, 'missing'), null);
  assert.equal(parseGitUploadPackRefSha('0000not-a-git-pack', 'main'), null);
  assert.equal(
    parseGitUploadPackRefSha(
      concatPkts([pktLine('# service=git-upload-pack-evil\n'), '0000', pktLine(`${mainSha} refs/heads/main\n`), '0000']),
      'main'
    ),
    null
  );

  // Git null OID (40 zeroes) must never be treated as a valid commit SHA
  const nullAdv = concatPkts([
    pktLine('# service=git-upload-pack\n'),
    '0000',
    pktLine(`${'0'.repeat(40)} refs/heads/main\n`),
    '0000',
  ]);
  assert.equal(parseGitUploadPackRefSha(nullAdv, 'main'), null);
});

test('handleGitHubRef caches resolved SHAs, short-circuits large streams on branch match, and maps errors safely', async () => {
  const cache = createMemoryCache();
  const mainSha = 'd5506dd15d5e73f082bee0e72df55003c9ad25ee';
  const adv = concatPkts([
    pktLine('# service=git-upload-pack\n'),
    '0000',
    pktLine(`${mainSha} HEAD\0symref=HEAD:refs/heads/main\n`),
    pktLine(`${mainSha} refs/heads/main\n`),
    '0000',
  ]);

  let upstreamCalls = 0;
  let canceledTailStream = false;
  const fetchImpl = async (_input, init) => {
    upstreamCalls += 1;
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    // Stream split across small chunks + huge trailing refs that would exceed maxBytes if not canceled early
    let phase = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (phase === 0) {
          controller.enqueue(adv.subarray(0, 17));
        } else if (phase === 1) {
          controller.enqueue(adv.subarray(17, adv.byteLength - 4));
        } else {
          controller.enqueue(pktLine(`${'a'.repeat(40)} refs/pull/${phase}/head\n`));
        }
        phase += 1;
      },
      cancel() {
        canceledTailStream = true;
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'application/x-git-upload-pack-advertisement' },
    });
  };

  const url1 = new URL('https://studio.workers.dev/api/github-ref?owner=cyxc1124&repo=miao&ref=main&bust=1');
  const res1 = await handleGitHubRef(new Request(url1), url1, {
    fetchImpl,
    cacheStorage: cache,
    maxBytes: 1024,
  });
  assert.equal(res1.status, 200);
  assert.equal(canceledTailStream, true);
  assert.equal(res1.headers.get('cache-control'), `public, max-age=${GITHUB_REF_CACHE_SEC}, s-maxage=${GITHUB_REF_CACHE_SEC}`);
  assert.equal(res1.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(await res1.json(), {
    owner: 'cyxc1124',
    repo: 'miao',
    ref: 'main',
    sha: mainSha,
  });
  assert.equal(upstreamCalls, 1);

  // Normalized cache hit with different casing and extra query params
  const url2 = new URL('https://studio.workers.dev/api/github-ref?owner=CYXC1124&repo=MIAO&ref=main&bust=2');
  const res2 = await handleGitHubRef(new Request(url2), url2, { fetchImpl, cacheStorage: cache });
  assert.equal(res2.status, 200);
  assert.equal((await res2.json()).sha, mainSha);
  assert.equal(upstreamCalls, 1);

  // HEAD request returns empty body with headers; POST returns 405
  const headRes = await handleGitHubRef(new Request(url2, { method: 'HEAD' }), url2, { fetchImpl, cacheStorage: cache });
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), '');
  const postRes = await handleGitHubRef(new Request(url2, { method: 'POST' }), url2, { fetchImpl, cacheStorage: cache });
  assert.equal(postRes.status, 405);

  // Invalid query -> 400
  const badUrl = new URL('https://studio.workers.dev/api/github-ref?owner=bad/owner&repo=miao');
  const badRes = await handleGitHubRef(new Request(badUrl), badUrl, { fetchImpl, cacheStorage: null });
  assert.equal(badRes.status, 400);

  // Missing/private repo (GitHub returns 401 on info/refs) -> 404 with no-store
  const missingUrl = new URL('https://studio.workers.dev/api/github-ref?owner=cyxc1124&repo=private-repo');
  const missingRes = await handleGitHubRef(new Request(missingUrl), missingUrl, {
    cacheStorage: null,
    fetchImpl: async () => new Response('Repository not found', { status: 401 }),
  });
  assert.equal(missingRes.status, 404);
  assert.equal(missingRes.headers.get('cache-control'), 'no-store');

  // Upstream 403 (rate-limit / abuse block) maps to 502 instead of misreporting as 404
  const blockedRes = await handleGitHubRef(new Request(url1), url1, {
    cacheStorage: null,
    fetchImpl: async () => new Response('Forbidden', { status: 403 }),
  });
  assert.equal(blockedRes.status, 502);

  // Malformed stream triggers cancel() cleanly via finally and returns 502; throwing stream also returns 502
  let canceledOnMalformed = false;
  const malformedStream = new ReadableStream({
    pull(controller) {
      controller.enqueue(new TextEncoder().encode('zzzznot-a-pkt-line'));
    },
    cancel() {
      canceledOnMalformed = true;
    },
  });
  const malformedRes = await handleGitHubRef(new Request(url1), url1, {
    cacheStorage: null,
    fetchImpl: async () =>
      new Response(malformedStream, {
        status: 200,
        headers: { 'content-type': 'application/x-git-upload-pack-advertisement' },
      }),
  });
  assert.equal(malformedRes.status, 502);
  assert.equal(canceledOnMalformed, true);

  const failingStream = new ReadableStream({
    pull() {
      throw new Error('socket reset');
    },
  });
  const streamErrRes = await handleGitHubRef(new Request(url1), url1, {
    cacheStorage: null,
    fetchImpl: async () =>
      new Response(failingStream, {
        status: 200,
        headers: { 'content-type': 'application/x-git-upload-pack-advertisement' },
      }),
  });
  assert.equal(streamErrRes.status, 502);

  // Non-git content-type -> 502; slow upstream timeout -> 502
  const htmlRes = await handleGitHubRef(new Request(url1), url1, {
    cacheStorage: null,
    fetchImpl: async () => new Response('<html>err</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  });
  assert.equal(htmlRes.status, 502);

  let timedOut = false;
  const slowRes = await handleGitHubRef(new Request(url1), url1, {
    cacheStorage: null,
    timeoutMs: 20,
    fetchImpl: (_u, init) =>
      new Promise((_res, rej) => {
        init?.signal?.addEventListener('abort', () => {
          timedOut = true;
          rej(new Error('Aborted'));
        });
      }),
  });
  assert.equal(slowRes.status, 502);
  assert.equal(timedOut, true);
});

test('handleGitHubRef scans in-budget prefix of oversized single chunks before failing with 502', async () => {
  const mainSha = 'd5506dd15d5e73f082bee0e72df55003c9ad25ee';
  const fillerPkts = Array.from({ length: 40 }, (_, i) =>
    pktLine(`${'b'.repeat(40)} refs/pull/${i}/head\n`)
  );
  const url = new URL('https://studio.workers.dev/api/github-ref?owner=cyxc1124&repo=miao&ref=main');

  // 1. Single oversized chunk where refs/heads/main completes inside maxBytes -> 200 OK + cancel stream
  const branchFirstPayload = concatPkts([
    pktLine('# service=git-upload-pack\n'),
    '0000',
    pktLine(`${mainSha} HEAD\0symref=HEAD:refs/heads/main\n`),
    pktLine(`${mainSha} refs/heads/main\n`),
    ...fillerPkts,
    '0000',
  ]);
  const maxBytes = 256;
  assert.ok(branchFirstPayload.byteLength > maxBytes);

  let canceledCoalesced = false;
  let sentCoalesced = false;
  const coalescedStream = new ReadableStream({
    pull(controller) {
      if (!sentCoalesced) {
        sentCoalesced = true;
        controller.enqueue(branchFirstPayload);
      } else {
        controller.enqueue(pktLine(`${'c'.repeat(40)} refs/pull/999/head\n`));
      }
    },
    cancel() {
      canceledCoalesced = true;
    },
  });
  const coalescedRes = await handleGitHubRef(new Request(url), url, {
    cacheStorage: null,
    maxBytes,
    fetchImpl: async () =>
      new Response(coalescedStream, {
        status: 200,
        headers: { 'content-type': 'application/x-git-upload-pack-advertisement' },
      }),
  });
  assert.equal(coalescedRes.status, 200);
  assert.equal((await coalescedRes.json()).sha, mainSha);
  assert.equal(canceledCoalesced, true);

  // 2. Branch spanning chunk 1 + in-budget prefix of oversized chunk 2 -> 200 OK + cancel stream
  let canceledSplit = false;
  let splitPhase = 0;
  const splitStream = new ReadableStream({
    pull(controller) {
      if (splitPhase === 0) {
        controller.enqueue(branchFirstPayload.subarray(0, 120));
      } else if (splitPhase === 1) {
        controller.enqueue(branchFirstPayload.subarray(120));
      } else {
        controller.enqueue(pktLine(`${'d'.repeat(40)} refs/pull/1000/head\n`));
      }
      splitPhase += 1;
    },
    cancel() {
      canceledSplit = true;
    },
  });
  const splitRes = await handleGitHubRef(new Request(url), url, {
    cacheStorage: null,
    maxBytes,
    fetchImpl: async () =>
      new Response(splitStream, {
        status: 200,
        headers: { 'content-type': 'application/x-git-upload-pack-advertisement' },
      }),
  });
  assert.equal(splitRes.status, 200);
  assert.equal((await splitRes.json()).sha, mainSha);
  assert.equal(canceledSplit, true);

  // 3. Single oversized chunk where refs/heads/main lies AFTER maxBytes -> 502 + cancel stream
  const branchLatePayload = concatPkts([
    pktLine('# service=git-upload-pack\n'),
    '0000',
    ...fillerPkts,
    pktLine(`${mainSha} refs/heads/main\n`),
    '0000',
  ]);
  let canceledLate = false;
  let sentLate = false;
  const lateStream = new ReadableStream({
    pull(controller) {
      if (!sentLate) {
        sentLate = true;
        controller.enqueue(branchLatePayload);
      } else {
        controller.enqueue(pktLine(`${'e'.repeat(40)} refs/pull/1001/head\n`));
      }
    },
    cancel() {
      canceledLate = true;
    },
  });
  const lateRes = await handleGitHubRef(new Request(url), url, {
    cacheStorage: null,
    maxBytes,
    fetchImpl: async () =>
      new Response(lateStream, {
        status: 200,
        headers: { 'content-type': 'application/x-git-upload-pack-advertisement' },
      }),
  });
  assert.equal(lateRes.status, 502);
  assert.equal(canceledLate, true);

  // 4. Non-streaming arrayBuffer() fallback also accepts branch within maxBytes prefix and rejects late branch
  const nonStreamOk = await handleGitHubRef(new Request(url), url, {
    cacheStorage: null,
    maxBytes,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/x-git-upload-pack-advertisement' }),
      body: null,
      arrayBuffer: async () => branchFirstPayload.buffer.slice(0),
    }),
  });
  assert.equal(nonStreamOk.status, 200);
  assert.equal((await nonStreamOk.json()).sha, mainSha);

  const nonStreamLate = await handleGitHubRef(new Request(url), url, {
    cacheStorage: null,
    maxBytes,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/x-git-upload-pack-advertisement' }),
      body: null,
      arrayBuffer: async () => branchLatePayload.buffer.slice(0),
    }),
  });
  assert.equal(nonStreamLate.status, 502);
});

test('presenceDevPlugin /api/github-ref middleware rejects subpaths and protocol-relative URLs', async () => {
  const plugin = presenceDevPlugin();
  const routes = new Map();
  const fakeServer = {
    middlewares: {
      use(route, handler) {
        routes.set(route, handler);
      },
    },
  };
  plugin.configureServer(fakeServer);
  const handler = routes.get('/api/github-ref');
  assert.equal(typeof handler, 'function');

  // Protocol-relative URL (`GET /api/github-ref//evil.example?...`) must pass through to next()
  let nextCalledForProtoRel = false;
  handler(
    { url: '//evil.example?owner=cyxc1124&repo=miao', method: 'GET' },
    { statusCode: 200, headersSent: false, setHeader() {}, end() { assert.fail('must not handle //evil.example'); } },
    () => {
      nextCalledForProtoRel = true;
    }
  );
  assert.equal(nextCalledForProtoRel, true);

  // Subpath (`GET /api/github-ref/extra`) must pass through to next()
  let nextCalledForSubpath = false;
  handler(
    { url: '/extra?owner=cyxc1124&repo=miao', method: 'GET' },
    { statusCode: 200, headersSent: false, setHeader() {}, end() { assert.fail('must not handle subpath'); } },
    () => {
      nextCalledForSubpath = true;
    }
  );
  assert.equal(nextCalledForSubpath, true);

  // Exact root with invalid query is handled and returns 400 without calling next()
  const handled = await new Promise((resolve) => {
    const headers = new Map();
    const res = {
      statusCode: 200,
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      setHeader(k, v) {
        headers.set(k.toLowerCase(), v);
      },
      end(body) {
        res.writableEnded = true;
        resolve({ status: res.statusCode, headers, body: body ? body.toString('utf8') : '' });
      },
    };
    handler({ url: '/?owner=bad/owner&repo=miao', method: 'GET' }, res, () => {
      assert.fail('must not call next() for exact /api/github-ref root');
    });
  });
  assert.equal(handled.status, 400);
  assert.equal(handled.headers.get('cache-control'), 'no-store');
});
