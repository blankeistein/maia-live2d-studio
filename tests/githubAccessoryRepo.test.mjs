import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TEMPLATE_REPO_SPEC,
  buildRepoBaseUrls,
  filterLoadableAccessories,
  getAlternateGitHubAccessoryUrl,
  inspectLoadableAccessories,
  isAllowedRemoteAccessoryUrl,
  isSafeAccessoryAssetPath,
  parseAccessoriesManifest,
  parseGitHubRepoSpec,
  probeAccessoryImageWithFallback,
  resolveRepoAccessoryName,
} from '../src/accessories/githubAccessoryRepo.ts';
import { parseWorn, serializeWorn } from '../src/accessories/userAccessories.ts';

test('parseGitHubRepoSpec accepts owner/repo, owner/repo@ref, and GitHub URLs', () => {
  const short = parseGitHubRepoSpec(TEMPLATE_REPO_SPEC);
  assert.deepEqual(short, {
    owner: 'Misakago',
    repo: 'langcore-live2d-accessories-template',
    ref: 'main',
    spec: 'Misakago/langcore-live2d-accessories-template',
    repoUrl: 'https://github.com/Misakago/langcore-live2d-accessories-template',
  });

  const withRef = parseGitHubRepoSpec('Misakago/my-pack@v1.2.0');
  assert.equal(withRef?.ref, 'v1.2.0');
  assert.equal(withRef?.spec, 'Misakago/my-pack@v1.2.0');

  const fromUrl = parseGitHubRepoSpec('https://github.com/Misakago/my-pack.git');
  assert.equal(fromUrl?.spec, 'Misakago/my-pack');

  const fromTreeUrl = parseGitHubRepoSpec('https://github.com/Misakago/my-pack/tree/feature/hats');
  assert.equal(fromTreeUrl?.ref, 'feature/hats');
  assert.equal(fromTreeUrl?.spec, 'Misakago/my-pack@feature/hats');
});

test('parseGitHubRepoSpec rejects non-GitHub URLs, traversal, and invalid specs', () => {
  assert.equal(parseGitHubRepoSpec(''), null);
  assert.equal(parseGitHubRepoSpec('http://github.com/a/b'), null);
  assert.equal(parseGitHubRepoSpec('https://evil.example/a/b'), null);
  assert.equal(parseGitHubRepoSpec('../etc/passwd'), null);
  assert.equal(parseGitHubRepoSpec('owner/..'), null);
  assert.equal(parseGitHubRepoSpec('owner/repo@../main'), null);
  assert.equal(parseGitHubRepoSpec('onlyone'), null);
});

test('isSafeAccessoryAssetPath and isAllowedRemoteAccessoryUrl enforce PNG-only GitHub paths', () => {
  assert.equal(isSafeAccessoryAssetPath('assets/octocat-headband.png'), true);
  assert.equal(isSafeAccessoryAssetPath('assets/sub/hat.PNG'), true);
  assert.equal(isSafeAccessoryAssetPath('assets/../secret.png'), false);
  assert.equal(isSafeAccessoryAssetPath('assets/evil.svg'), false);
  assert.equal(isSafeAccessoryAssetPath('https://evil.com/hat.png'), false);
  assert.equal(isSafeAccessoryAssetPath('other/hat.png'), false);

  assert.equal(
    isAllowedRemoteAccessoryUrl('https://raw.githubusercontent.com/Misakago/repo/main/assets/octocat.png'),
    true
  );
  assert.equal(
    isAllowedRemoteAccessoryUrl('https://cdn.jsdelivr.net/gh/Misakago/repo@main/assets/octocat.png'),
    true
  );
  assert.equal(isAllowedRemoteAccessoryUrl('https://evil.com/assets/octocat.png'), false);
  assert.equal(isAllowedRemoteAccessoryUrl('https://raw.githubusercontent.com/a/b/main/assets/x.svg'), false);
  assert.equal(isAllowedRemoteAccessoryUrl('https://raw.githubusercontent.com/a/b/main/../x.png'), false);
});

test('parseAccessoriesManifest validates schema v1, filters unsafe items, and resolves localized names', () => {
  const repo = parseGitHubRepoSpec(TEMPLATE_REPO_SPEC);
  assert.ok(repo);
  const [rawBase] = buildRepoBaseUrls(repo);

  const loaded = parseAccessoriesManifest(
    {
      schema: 1,
      name: 'LangCore Template Pack',
      author: 'Misakago',
      license: 'CC-BY-NC-ND-4.0',
      items: [
        {
          id: 'octocat-headband',
          name: { 'zh-CN': '章鱼猫头饰', en: 'GitHub Octocat Headband' },
          file: 'assets/octocat-headband.png',
          anchor: 'head',
          x: 0,
          y: 0.1,
          scale: 1.1,
        },
        {
          id: 'bad-traversal',
          name: 'Evil',
          file: 'assets/../oops.png',
          anchor: 'head',
        },
        {
          id: 'bad-svg',
          name: 'SVG',
          file: 'assets/xss.svg',
          anchor: 'head',
        },
      ],
    },
    repo,
    rawBase
  );

  assert.equal(loaded.items.length, 1);
  assert.equal(loaded.items[0].id, 'octocat-headband');
  assert.equal(
    loaded.items[0].src,
    'https://raw.githubusercontent.com/Misakago/langcore-live2d-accessories-template/main/assets/octocat-headband.png'
  );
  assert.equal(resolveRepoAccessoryName(loaded.items[0], 'zh-CN'), '章鱼猫头饰');
  assert.equal(resolveRepoAccessoryName(loaded.items[0], 'en'), 'GitHub Octocat Headband');
  assert.match(loaded.items[0].key, /^[0-9a-f]{16}$/);
});

test('serializeWorn and parseWorn round-trip remote GitHub PNG accessories and drop blob drafts', () => {
  const remoteSrc =
    'https://raw.githubusercontent.com/Misakago/langcore-live2d-accessories-template/main/assets/octocat-headband.png';
  const serialized = serializeWorn([
    {
      key: '0123456789abcdef',
      libraryId: null,
      name: 'Octocat Headband',
      anchor: 'head',
      placement: { x: 0, y: 0.1, size: 1.1 },
      src: remoteSrc,
      width: 256,
      height: 256,
    },
    {
      key: 'abcdef012345',
      libraryId: null,
      name: 'Local Draft',
      anchor: 'float',
      placement: { x: 0, y: 0, size: 1.2 },
      src: 'blob:http://localhost:5173/1234',
      width: 128,
      height: 128,
    },
  ]);

  const parsed = parseWorn(serialized);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].key, '0123456789abcdef');
  assert.equal(parsed[0].src, remoteSrc);
  assert.equal(parsed[0].name, 'Octocat Headband');
});

test('getAlternateGitHubAccessoryUrl mirrors raw <-> jsDelivr and filterLoadableAccessories recovers from 429 without expiring worn items', async () => {
  const rawUrl = 'https://raw.githubusercontent.com/Misakago/demo/feat/hats/assets/bow.png';
  const jsdUrl = 'https://cdn.jsdelivr.net/gh/Misakago/demo@feat/hats/assets/bow.png';
  assert.equal(getAlternateGitHubAccessoryUrl(rawUrl), jsdUrl);
  assert.equal(getAlternateGitHubAccessoryUrl(jsdUrl), rawUrl);
  // Owner or repo literally named "assets" must not confuse the /assets/ path split
  assert.equal(
    getAlternateGitHubAccessoryUrl('https://raw.githubusercontent.com/assets/assets/main/assets/hat.png'),
    'https://cdn.jsdelivr.net/gh/assets/assets@main/assets/hat.png'
  );
  assert.equal(
    getAlternateGitHubAccessoryUrl('https://cdn.jsdelivr.net/gh/assets/assets@feat/hats/assets/hat.png'),
    'https://raw.githubusercontent.com/assets/assets/feat/hats/assets/hat.png'
  );
  assert.equal(getAlternateGitHubAccessoryUrl('https://evil.example/assets/bow.png'), null);

  const worn = [
    {
      key: '1111111111111111',
      libraryId: null,
      name: 'Rate-limited Bow',
      anchor: 'head',
      placement: { x: 0, y: 0, size: 1 },
      src: rawUrl,
      width: 128,
      height: 128,
    },
    {
      key: '2222222222222222',
      libraryId: null,
      name: 'Deleted Hat',
      anchor: 'head',
      placement: { x: 0, y: 0, size: 1 },
      src: 'https://raw.githubusercontent.com/Misakago/demo/main/assets/deleted.png',
      width: 128,
      height: 128,
    },
  ];

  const probeCalls = [];
  const kept = await filterLoadableAccessories(worn, {
    fetchImpl: async (url) => {
      const u = String(url);
      if (u === rawUrl) return { ok: false, status: 429 };
      if (u === jsdUrl) return { ok: true, status: 200 };
      return { ok: false, status: 404 };
    },
    probeImpl: async (url) => {
      probeCalls.push(url);
      throw new Error('image failed');
    },
  });

  // Rate-limited item switches to jsDelivr mirror cleanly without calling probeImpl on the 429 host
  assert.equal(kept.length, 1);
  assert.equal(kept[0].key, '1111111111111111');
  assert.equal(kept[0].src, jsdUrl);
  assert.equal(probeCalls.includes(rawUrl), false);
});

test('probeAccessoryImageWithFallback switches GitHub CDN mirrors on first-wear failure and returns working URL', async () => {
  const rawUrl = 'https://raw.githubusercontent.com/Misakago/demo/main/assets/bow.png';
  const jsdUrl = 'https://cdn.jsdelivr.net/gh/Misakago/demo@main/assets/bow.png';

  const attempts = [];
  const recovered = await probeAccessoryImageWithFallback(rawUrl, {
    probeImpl: async (url) => {
      attempts.push(url);
      if (url === rawUrl) throw new Error('HTTP 429');
      return { width: 320, height: 240 };
    },
  });
  assert.deepEqual(attempts, [rawUrl, jsdUrl]);
  assert.deepEqual(recovered, { src: jsdUrl, width: 320, height: 240 });

  // Reverse direction (jsDelivr -> raw) also recovers
  const reverseRecovered = await probeAccessoryImageWithFallback(jsdUrl, {
    probeImpl: async (url) => {
      if (url === jsdUrl) throw new Error('jsDelivr failed');
      return { width: 256, height: 256 };
    },
  });
  assert.deepEqual(reverseRecovered, { src: rawUrl, width: 256, height: 256 });

  // Non-GitHub URLs (no mirror) rethrow primary error without extra probes
  const localAttempts = [];
  await assert.rejects(
    () =>
      probeAccessoryImageWithFallback('blob:http://localhost/abc', {
        probeImpl: async (url) => {
          localAttempts.push(url);
          throw new Error('broken blob');
        },
      }),
    /broken blob/
  );
  assert.deepEqual(localAttempts, ['blob:http://localhost/abc']);
});

test('inspectLoadableAccessories separates transient 429/5xx/network outages from confirmed 404 expiration', async () => {
  const makeWorn = (key, src) => ({
    key,
    libraryId: null,
    name: `Item ${key}`,
    anchor: 'head',
    placement: { x: 0, y: 0, size: 1 },
    src,
    width: 128,
    height: 128,
  });

  const double429Raw = 'https://raw.githubusercontent.com/Misakago/demo/main/assets/rate-limited.png';
  const double429Jsd = 'https://cdn.jsdelivr.net/gh/Misakago/demo@main/assets/rate-limited.png';
  const mixed404And429Raw = 'https://raw.githubusercontent.com/Misakago/demo/main/assets/mixed.png';
  const mixed404And429Jsd = 'https://cdn.jsdelivr.net/gh/Misakago/demo@main/assets/mixed.png';
  const blocked403Raw = 'https://raw.githubusercontent.com/Misakago/demo/main/assets/waf.png';
  const blocked403Jsd = 'https://cdn.jsdelivr.net/gh/Misakago/demo@main/assets/waf.png';
  const gone404Raw = 'https://raw.githubusercontent.com/Misakago/demo/main/assets/deleted.png';
  const gone404Jsd = 'https://cdn.jsdelivr.net/gh/Misakago/demo@main/assets/deleted.png';
  const mirrorOkRaw = 'https://raw.githubusercontent.com/Misakago/demo/main/assets/ok-mirror.png';
  const mirrorOkJsd = 'https://cdn.jsdelivr.net/gh/Misakago/demo@main/assets/ok-mirror.png';

  const result = await inspectLoadableAccessories(
    [
      makeWorn('k-double-429', double429Raw),
      makeWorn('k-mixed', mixed404And429Raw),
      makeWorn('k-403', blocked403Raw),
      makeWorn('k-404', gone404Raw),
      makeWorn('k-evil', 'https://evil.example/assets/bad.png'),
      makeWorn('k-mirror-ok', mirrorOkRaw),
      makeWorn('k-blob', 'blob:http://localhost/local-draft'),
    ],
    {
      fetchImpl: async (url) => {
        const u = String(url);
        if (u === double429Raw || u === double429Jsd) return { ok: false, status: 429 };
        if (u === mixed404And429Raw) return { ok: false, status: 404 };
        if (u === mixed404And429Jsd) return { ok: false, status: 429 };
        if (u === blocked403Raw || u === blocked403Jsd) return { ok: false, status: 403 };
        if (u === gone404Raw || u === gone404Jsd) return { ok: false, status: 404 };
        if (u === mirrorOkRaw) return { ok: false, status: 429 };
        if (u === mirrorOkJsd) return { ok: true, status: 200 };
        throw new Error('network error');
      },
      probeImpl: async () => {
        throw new Error('image failed');
      },
    }
  );

  assert.deepEqual(
    result.wearable.map((w) => ({ key: w.key, src: w.src })),
    [
      { key: 'k-mirror-ok', src: mirrorOkJsd },
      { key: 'k-blob', src: 'blob:http://localhost/local-draft' },
    ]
  );
  // Confirmed missing/disallowed items are expired; double-429, mixed 404+429, and 403 stay transient
  assert.deepEqual(result.expiredKeys, ['k-404', 'k-evil']);
  assert.deepEqual(result.transientKeys, ['k-double-429', 'k-mixed', 'k-403']);

  // Aborting signal cancels HEAD probes immediately without triggering image GET or mirror fallback
  const ac = new AbortController();
  const abortFetchCalls = [];
  let abortProbeCalls = 0;
  const abortedResult = await inspectLoadableAccessories([makeWorn('k-abort', gone404Raw)], {
    signal: ac.signal,
    fetchImpl: async (url, init) => {
      abortFetchCalls.push({ url: String(url), hasSignal: init?.signal === ac.signal });
      ac.abort();
      throw new Error('Aborted');
    },
    probeImpl: async () => {
      abortProbeCalls += 1;
      return { width: 64, height: 64 };
    },
  });
  assert.deepEqual(abortFetchCalls, [{ url: gone404Raw, hasSignal: true }]);
  assert.equal(abortProbeCalls, 0);
  assert.deepEqual(abortedResult.expiredKeys, []);
  assert.deepEqual(abortedResult.transientKeys, ['k-abort']);
});
