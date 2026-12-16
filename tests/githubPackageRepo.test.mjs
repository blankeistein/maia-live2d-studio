import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAllowedGitHubCdnUrl,
  isPinnedGitRef,
  isSafeCssGradient,
  isSafeRepoRelativePath,
  joinSafeRepoPath,
} from '../src/packages/packageProtocol.ts';
import {
  buildSmartRepoBaseUrls,
  fetchGitHubPackage,
  fetchSandboxPluginSource,
  parsePackageSpecList,
  resolveFloatingRefCommitSha,
} from '../src/packages/githubPackageRepo.ts';
import { parseGitHubRepoSpec } from '../src/accessories/githubAccessoryRepo.ts';

test('isPinnedGitRef distinguishes semver tags and commit SHAs from floating branches', () => {
  assert.equal(isPinnedGitRef('v1.2.3'), true);
  assert.equal(isPinnedGitRef('1.0.0-beta.1'), true);
  assert.equal(isPinnedGitRef('a1b2c3d'), true);
  assert.equal(isPinnedGitRef('0123456789abcdef0123456789abcdef01234567'), true);
  assert.equal(isPinnedGitRef('main'), false);
  assert.equal(isPinnedGitRef('feat/accessories'), false);
});

test('buildSmartRepoBaseUrls keeps floating refs on raw first and pinned refs on jsDelivr first', () => {
  const mainRepo = parseGitHubRepoSpec('Misakago/demo');
  assert.ok(mainRepo);
  assert.ok(buildSmartRepoBaseUrls(mainRepo, 'manifest')[0].startsWith('https://raw.githubusercontent.com/'));
  assert.ok(buildSmartRepoBaseUrls(mainRepo, 'manifest')[1].startsWith('https://cdn.jsdelivr.net/gh/'));
  assert.ok(buildSmartRepoBaseUrls(mainRepo, 'asset')[0].startsWith('https://raw.githubusercontent.com/'));
  assert.ok(buildSmartRepoBaseUrls(mainRepo, 'asset')[1].startsWith('https://cdn.jsdelivr.net/gh/'));

  const branchRepo = parseGitHubRepoSpec('Misakago/demo@dev');
  assert.ok(branchRepo);
  assert.ok(buildSmartRepoBaseUrls(branchRepo, 'asset')[0].startsWith('https://raw.githubusercontent.com/'));

  const tagRepo = parseGitHubRepoSpec('Misakago/demo@v1.0.0');
  assert.ok(tagRepo);
  assert.ok(buildSmartRepoBaseUrls(tagRepo, 'manifest')[0].startsWith('https://cdn.jsdelivr.net/gh/'));
  assert.ok(buildSmartRepoBaseUrls(tagRepo, 'manifest')[1].startsWith('https://raw.githubusercontent.com/'));
  assert.ok(buildSmartRepoBaseUrls(tagRepo, 'asset')[0].startsWith('https://cdn.jsdelivr.net/gh/'));
  assert.ok(buildSmartRepoBaseUrls(tagRepo, 'asset')[1].startsWith('https://raw.githubusercontent.com/'));

  const shaRepo = parseGitHubRepoSpec('Misakago/demo@a1b2c3d');
  assert.ok(shaRepo);
  assert.ok(buildSmartRepoBaseUrls(shaRepo, 'manifest')[0].startsWith('https://cdn.jsdelivr.net/gh/'));
  assert.ok(buildSmartRepoBaseUrls(shaRepo, 'asset')[0].startsWith('https://cdn.jsdelivr.net/gh/'));
});

test('parsePackageSpecList deduplicates specs and rejects invalid entries', () => {
  const list = parsePackageSpecList('Misakago/a, https://github.com/Misakago/b, evil.com/x, Misakago/a');
  assert.deepEqual(
    list.map((r) => r.spec),
    ['Misakago/a', 'Misakago/b']
  );
});

test('path, CDN URL, and CSS gradient validators block traversal and injection', () => {
  assert.equal(isSafeRepoRelativePath('characters/oc/pack.json', ['.json']), true);
  assert.equal(isSafeRepoRelativePath('../secret.json', ['.json']), false);
  assert.equal(isSafeRepoRelativePath('plugins/a.js', ['.json']), false);
  assert.equal(joinSafeRepoPath('characters/oc', 'parts/face.png'), 'characters/oc/parts/face.png');
  assert.equal(joinSafeRepoPath('characters/oc', '../evil.png'), null);

  assert.equal(
    isAllowedGitHubCdnUrl('https://cdn.jsdelivr.net/gh/Misakago/demo@v1.0.0/parts/a.png', ['.png']),
    true
  );
  assert.equal(
    isAllowedGitHubCdnUrl('https://evil.com/parts/a.png', ['.png']),
    false
  );
  assert.equal(
    isAllowedGitHubCdnUrl('https://raw.githubusercontent.com/a/b/main/../x.png', ['.png']),
    false
  );

  assert.equal(isSafeCssGradient('linear-gradient(135deg, #0f172a 0%, #1e3a8a 100%)'), true);
  assert.equal(isSafeCssGradient('radial-gradient(circle at 50% 40%, #17223a 0%, #090d16 100%)'), true);
  assert.equal(isSafeCssGradient('url(https://evil.com/bg.png)'), false);
  assert.equal(isSafeCssGradient('linear-gradient(#000,#fff); background: url(x)'), false);
});

test('fetchGitHubPackage loads unified langcore.json and falls back to accessories.json', async () => {
  const responses = new Map([
    [
      'https://raw.githubusercontent.com/Misakago/unified-demo/main/langcore.json',
      {
        schema: 1,
        name: { en: 'Unified Demo', 'zh-CN': '统一示例' },
        author: 'Misakago',
        license: 'MIT',
        accessories: [
          { id: 'hat', name: 'Hat', file: 'assets/hat.png', anchor: 'head', x: 0, y: 0.1, scale: 1.1 },
        ],
        plugins: [
          {
            id: 'pomo',
            kind: 'sandbox',
            name: 'Pomodoro',
            entry: 'plugins/pomo/index.html',
            ui: { mode: 'widget', width: 260, height: 160 },
            permissions: ['expressions:trigger', 'unknown:perm'],
          },
          {
            id: 'widget-ok',
            kind: 'sandbox',
            name: 'Widget OK',
            entry: 'plugins/widget/index.html',
            ui: { mode: 'widget', width: 260, height: 160 },
            permissions: ['ui:widget'],
          },
        ],
      },
    ],
    [
      'https://raw.githubusercontent.com/Misakago/legacy-acc/main/accessories.json',
      {
        schema: 1,
        name: 'Legacy Accessories',
        items: [
          { id: 'bow', name: 'Bow', file: 'assets/bow.png', anchor: 'head', x: 0, y: 0, scale: 1 },
        ],
      },
    ],
  ]);

  const mockFetch = async (url) => {
    const body = responses.get(String(url));
    if (!body) return { ok: false, status: 404 };
    return { ok: true, status: 200, json: async () => body };
  };

  const unified = await fetchGitHubPackage('Misakago/unified-demo', mockFetch);
  assert.equal(unified.manifestKind, 'unified');
  assert.equal(unified.accessories.length, 1);
  assert.equal(unified.plugins.length, 2);
  assert.equal(unified.plugins[0].kind, 'sandbox');
  if (unified.plugins[0].kind === 'sandbox') {
    assert.deepEqual(unified.plugins[0].permissions, ['expressions:trigger']);
    // Without explicit ui:widget permission, widget mode must downgrade to headless
    assert.equal(unified.plugins[0].uiMode, 'headless');
  }
  assert.equal(unified.plugins[1].kind, 'sandbox');
  if (unified.plugins[1].kind === 'sandbox') {
    assert.deepEqual(unified.plugins[1].permissions, ['ui:widget']);
    assert.equal(unified.plugins[1].uiMode, 'widget');
  }

  const legacy = await fetchGitHubPackage('Misakago/legacy-acc', mockFetch);
  assert.equal(legacy.manifestKind, 'accessories');
  assert.equal(legacy.accessories.length, 1);
  assert.equal(legacy.accessories[0].id, 'bow');
  assert.equal(
    legacy.accessories[0].src,
    'https://raw.githubusercontent.com/Misakago/legacy-acc/main/assets/bow.png'
  );
});

test('fetchGitHubPackage keeps manifests, rigUrl, and assets on the same origin for floating, pinned, and fallback loads', async () => {
  const samplePackJson = {
    schema: 1,
    id: 'miao',
    accent: '#2E7EF7',
    assetBase: '.',
    rig: 'rig.json',
    avatar: { candidates: ['avatar.png'], badgeStyle: 'portrait' },
    render: { bangsShadow: { alpha: 0.2, offsetY: 10 } },
    license: 'MIT',
    i18n: {
      'zh-CN': { name: '小草喵', studioTitle: '小草喵', tagline: '测试', featureHint: '', keywords: 'miao' },
      en: { name: 'Miao', studioTitle: 'Miao', tagline: 'Test', featureHint: '', keywords: 'miao' },
    },
  };
  const sampleLangcore = {
    schema: 1,
    name: 'Miao Pack',
    author: 'cyxc1124',
    characters: [{ pack: 'characters/miao/pack.json' }],
    accessories: [{ id: 'ribbon', name: 'Ribbon', file: 'assets/ribbon.png', anchor: 'head' }],
  };

  // 1. Floating ref (`main`): raw.githubusercontent.com primary for both manifests and assets
  const floatingRaw = 'https://raw.githubusercontent.com/cyxc1124/miao-live2d/main';
  const floatingJsd = 'https://cdn.jsdelivr.net/gh/cyxc1124/miao-live2d@main';
  const floatingPkg = await fetchGitHubPackage('cyxc1124/miao-live2d', async (url) => {
    const u = String(url);
    if (u === `${floatingRaw}/langcore.json`) return { ok: true, status: 200, json: async () => sampleLangcore };
    if (u === `${floatingRaw}/characters/miao/pack.json`) return { ok: true, status: 200, json: async () => samplePackJson };
    return { ok: false, status: 404 };
  });
  assert.equal(floatingPkg.characters.length, 1);
  const fChar = floatingPkg.characters[0];
  assert.equal(fChar.rigUrl, `${floatingRaw}/characters/miao/rig.json`);
  assert.equal(fChar.assetBase, `${floatingRaw}/characters/miao`);
  assert.equal(fChar.remoteSource?.assetBaseUrl, `${floatingRaw}/characters/miao`);
  assert.equal(fChar.remoteSource?.fallbackAssetBaseUrl, `${floatingJsd}/characters/miao`);
  assert.equal(fChar.remoteSource?.fallbackRigUrl, `${floatingJsd}/characters/miao/rig.json`);
  assert.equal(fChar.remoteSource?.isFloatingRef, true);
  assert.deepEqual(fChar.avatar.candidates, [
    `${floatingRaw}/characters/miao/avatar.png`,
    `${floatingJsd}/characters/miao/avatar.png`,
  ]);
  assert.equal(floatingPkg.accessories[0].src, `${floatingRaw}/assets/ribbon.png`);

  // 2. Floating ref when raw.githubusercontent.com is blocked/unavailable -> jsDelivr wins coherently
  const blockedRawPkg = await fetchGitHubPackage('cyxc1124/miao-live2d', async (url) => {
    const u = String(url);
    if (u === `${floatingJsd}/langcore.json`) return { ok: true, status: 200, json: async () => sampleLangcore };
    if (u === `${floatingJsd}/characters/miao/pack.json`) return { ok: true, status: 200, json: async () => samplePackJson };
    return { ok: false, status: 503 };
  });
  const bChar = blockedRawPkg.characters[0];
  assert.equal(bChar.rigUrl, `${floatingJsd}/characters/miao/rig.json`);
  assert.equal(bChar.remoteSource?.assetBaseUrl, `${floatingJsd}/characters/miao`);
  assert.equal(bChar.remoteSource?.fallbackAssetBaseUrl, `${floatingRaw}/characters/miao`);
  assert.equal(bChar.remoteSource?.fallbackRigUrl, `${floatingRaw}/characters/miao/rig.json`);
  assert.equal(blockedRawPkg.accessories[0].src, `${floatingJsd}/assets/ribbon.png`);

  // 3. Pinned tag (`@v2.0.0`): jsDelivr primary for both manifests and assets, raw fallback
  const pinnedJsd = 'https://cdn.jsdelivr.net/gh/cyxc1124/miao-live2d@v2.0.0';
  const pinnedRaw = 'https://raw.githubusercontent.com/cyxc1124/miao-live2d/v2.0.0';
  const pinnedPkg = await fetchGitHubPackage('cyxc1124/miao-live2d@v2.0.0', async (url) => {
    const u = String(url);
    if (u === `${pinnedJsd}/langcore.json`) return { ok: true, status: 200, json: async () => sampleLangcore };
    if (u === `${pinnedJsd}/characters/miao/pack.json`) return { ok: true, status: 200, json: async () => samplePackJson };
    return { ok: false, status: 404 };
  });
  const pChar = pinnedPkg.characters[0];
  assert.equal(pChar.rigUrl, `${pinnedJsd}/characters/miao/rig.json`);
  assert.equal(pChar.remoteSource?.assetBaseUrl, `${pinnedJsd}/characters/miao`);
  assert.equal(pChar.remoteSource?.fallbackAssetBaseUrl, `${pinnedRaw}/characters/miao`);
  assert.equal(pChar.remoteSource?.fallbackRigUrl, `${pinnedRaw}/characters/miao/rig.json`);
  assert.equal(pChar.remoteSource?.isFloatingRef, false);
  assert.equal(pinnedPkg.accessories[0].src, `${pinnedJsd}/assets/ribbon.png`);

  // 4. Standalone pack.json and accessories.json fallback when raw fails -> jsDelivr wins coherently
  const standaloneRaw = 'https://raw.githubusercontent.com/cyxc1124/solo-char/main';
  const standaloneJsd = 'https://cdn.jsdelivr.net/gh/cyxc1124/solo-char@main';
  const soloPack = await fetchGitHubPackage('cyxc1124/solo-char', async (url) => {
    if (String(url) === `${standaloneJsd}/pack.json`) return { ok: true, status: 200, json: async () => samplePackJson };
    return { ok: false, status: 404 };
  });
  assert.equal(soloPack.manifestKind, 'character');
  assert.equal(soloPack.characters[0].rigUrl, `${standaloneJsd}/rig.json`);
  assert.equal(soloPack.characters[0].remoteSource?.assetBaseUrl, standaloneJsd);
  assert.equal(soloPack.characters[0].remoteSource?.fallbackAssetBaseUrl, standaloneRaw);
  assert.equal(soloPack.characters[0].remoteSource?.fallbackRigUrl, `${standaloneRaw}/rig.json`);

  const accJsd = 'https://cdn.jsdelivr.net/gh/cyxc1124/solo-acc@main';
  const soloAcc = await fetchGitHubPackage('cyxc1124/solo-acc', async (url) => {
    if (String(url) === `${accJsd}/accessories.json`) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          schema: 1,
          name: 'Solo Acc',
          items: [{ id: 'pin', name: 'Pin', file: 'assets/pin.png', anchor: 'head' }],
        }),
      };
    }
    return { ok: false, status: 404 };
  });
  assert.equal(soloAcc.manifestKind, 'accessories');
  assert.equal(soloAcc.accessories[0].src, `${accJsd}/assets/pin.png`);
});

test('fetchSandboxPluginSource prefers the winning langcore origin without widening host allowlist', async () => {
  const seen = [];
  const rawUrl = 'https://raw.githubusercontent.com/cyxc1124/p-demo/main/plugins/a/index.html';
  const jsdUrl = 'https://cdn.jsdelivr.net/gh/cyxc1124/p-demo@main/plugins/a/index.html';
  const basePlugin = {
    kind: 'sandbox',
    id: 'a',
    key: 'cyxc1124/p-demo:plugin:a',
    name: 'A',
    names: {},
    description: '',
    repoSpec: 'cyxc1124/p-demo',
    repoUrl: 'https://github.com/cyxc1124/p-demo',
    entryPath: 'plugins/a/index.html',
    entryUrl: jsdUrl,
    sourceUrl: 'https://github.com/cyxc1124/p-demo/blob/main/plugins/a/index.html',
    uiMode: 'headless',
    widgetWidth: 280,
    widgetHeight: 180,
    permissions: [],
  };

  const src = await fetchSandboxPluginSource(basePlugin, async (url) => {
    seen.push(String(url));
    if (String(url) === jsdUrl) return { ok: true, status: 200, text: async () => '<div>ok</div>' };
    return { ok: false, status: 503 };
  });
  assert.equal(src, '<div>ok</div>');
  assert.deepEqual(seen, [jsdUrl]);

  // A tampered off-repo entryUrl is ignored; only the repo's allowed CDN URLs are fetched
  const tamperedSeen = [];
  const src2 = await fetchSandboxPluginSource(
    { ...basePlugin, entryUrl: 'https://evil.example/plugins/a/index.html' },
    async (url) => {
      tamperedSeen.push(String(url));
      if (String(url) === rawUrl) return { ok: true, status: 200, text: async () => '<div>safe</div>' };
      return { ok: false, status: 404 };
    }
  );
  assert.equal(src2, '<div>safe</div>');
  assert.deepEqual(tamperedSeen, [rawUrl]);

  // Resolved commit SHA in entryUrl is preserved (same owner/repo/entryPath) with same-SHA fallback and immutable caching
  const sha = 'd5506dd15d5e73f082bee0e72df55003c9ad25ee';
  const jsdShaUrl = `https://cdn.jsdelivr.net/gh/cyxc1124/p-demo@${sha}/plugins/a/index.html`;
  const rawShaUrl = `https://raw.githubusercontent.com/cyxc1124/p-demo/${sha}/plugins/a/index.html`;
  const shaSeen = [];
  const src3 = await fetchSandboxPluginSource(
    { ...basePlugin, entryUrl: jsdShaUrl },
    async (url, init) => {
      shaSeen.push({ url: String(url), cache: init?.cache });
      if (String(url) === rawShaUrl) return { ok: true, status: 200, text: async () => '<div>sha-fallback</div>' };
      return { ok: false, status: 503 };
    }
  );
  assert.equal(src3, '<div>sha-fallback</div>');
  assert.deepEqual(shaSeen, [
    { url: jsdShaUrl, cache: undefined },
    { url: rawShaUrl, cache: undefined },
  ]);

  // Git null OID (40 zeroes) in entryUrl is rejected and falls back to floating repoSpec with no-cache
  const nullOidSeen = [];
  const srcNull = await fetchSandboxPluginSource(
    { ...basePlugin, entryUrl: `https://cdn.jsdelivr.net/gh/cyxc1124/p-demo@${'0'.repeat(40)}/plugins/a/index.html` },
    async (url, init) => {
      nullOidSeen.push({ url: String(url), cache: init?.cache });
      if (String(url) === rawUrl) return { ok: true, status: 200, text: async () => '<div>null-safe</div>' };
      return { ok: false, status: 404 };
    }
  );
  assert.equal(srcNull, '<div>null-safe</div>');
  assert.deepEqual(nullOidSeen, [{ url: rawUrl, cache: 'no-cache' }]);

  // A SHA entryUrl pointing to a DIFFERENT repo is rejected and falls back to plugin.repoSpec
  const otherRepoSeen = [];
  const src4 = await fetchSandboxPluginSource(
    { ...basePlugin, entryUrl: `https://cdn.jsdelivr.net/gh/attacker/evil@${sha}/plugins/a/index.html` },
    async (url) => {
      otherRepoSeen.push(String(url));
      if (String(url) === rawUrl) return { ok: true, status: 200, text: async () => '<div>repo-safe</div>' };
      return { ok: false, status: 404 };
    }
  );
  assert.equal(src4, '<div>repo-safe</div>');
  assert.deepEqual(otherRepoSeen, [rawUrl]);
});

test('fetchGitHubPackage resolves floating refs to commit SHA via /api/github-ref and uses immutable jsDelivr @<sha>', async () => {
  const sha = 'd5506dd15d5e73f082bee0e72df55003c9ad25ee';
  const jsdSha = `https://cdn.jsdelivr.net/gh/cyxc1124/miao-live2d@${sha}`;
  const rawSha = `https://raw.githubusercontent.com/cyxc1124/miao-live2d/${sha}`;
  const samplePack = {
    schema: 1,
    id: 'xiaocaomiao',
    assetBase: '.',
    rig: 'rig.json',
    avatar: { candidates: ['avatar.png'], badgeStyle: 'portrait' },
    i18n: { en: { name: 'Xiaocaomiao' } },
  };
  const sampleLangcore = {
    schema: 1,
    name: 'Miao Pack',
    characters: [{ pack: 'characters/xiaocaomiao/pack.json' }],
    accessories: [{ id: 'bell', name: 'Bell', file: 'assets/bell.png', anchor: 'head' }],
    plugins: [{ id: 'hud', kind: 'sandbox', name: 'HUD', entry: 'plugins/hud/index.html', permissions: [] }],
  };

  const fetchedCalls = [];
  const pkg = await fetchGitHubPackage(
    'cyxc1124/miao-live2d',
    async (url, init) => {
      const u = String(url);
      fetchedCalls.push({ url: u, cache: init?.cache });
      if (u === 'https://studio.workers.dev/api/github-ref?owner=cyxc1124&repo=miao-live2d&ref=main') {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json; charset=utf-8' }),
          json: async () => ({ owner: 'cyxc1124', repo: 'miao-live2d', ref: 'main', sha }),
        };
      }
      if (u === `${jsdSha}/langcore.json`) return { ok: true, status: 200, json: async () => sampleLangcore };
      if (u === `${jsdSha}/characters/xiaocaomiao/pack.json`) return { ok: true, status: 200, json: async () => samplePack };
      return { ok: false, status: 404 };
    },
    undefined,
    { refResolverBaseUrl: 'https://studio.workers.dev' }
  );
  // Immutable @<sha> manifest fetches omit `no-cache` so browser HTTP cache can serve them cleanly
  assert.equal(fetchedCalls.find((c) => c.url === `${jsdSha}/langcore.json`)?.cache, undefined);

  // Canonical identifiers stay on user spec (`main`), while all CDN fetches pin to immutable @<sha> on jsDelivr
  assert.equal(pkg.repo.spec, 'cyxc1124/miao-live2d');
  assert.equal(pkg.repo.ref, 'main');
  const ch = pkg.characters[0];
  assert.equal(ch.id, 'gh:cyxc1124/miao-live2d:xiaocaomiao');
  assert.equal(ch.rigUrl, `${jsdSha}/characters/xiaocaomiao/rig.json`);
  assert.equal(ch.remoteSource?.assetBaseUrl, `${jsdSha}/characters/xiaocaomiao`);
  assert.equal(ch.remoteSource?.fallbackAssetBaseUrl, `${rawSha}/characters/xiaocaomiao`);
  assert.equal(ch.remoteSource?.fallbackRigUrl, `${rawSha}/characters/xiaocaomiao/rig.json`);
  assert.equal(ch.remoteSource?.isFloatingRef, false);
  assert.equal(ch.avatar.candidates[0], `${jsdSha}/characters/xiaocaomiao/avatar.png`);
  assert.equal(pkg.accessories[0].src, `${jsdSha}/assets/bell.png`);
  assert.equal(pkg.plugins[0].kind, 'sandbox');
  if (pkg.plugins[0].kind === 'sandbox') {
    assert.equal(pkg.plugins[0].entryUrl, `${jsdSha}/plugins/hud/index.html`);
    assert.equal(pkg.plugins[0].sourceUrl, `https://github.com/cyxc1124/miao-live2d/blob/${sha}/plugins/hud/index.html`);
  }

  // Static deployment where /api/github-ref returns HTML SPA fallback -> gracefully falls back to raw floating ref with `no-cache`
  const rawMain = 'https://raw.githubusercontent.com/cyxc1124/miao-live2d/main';
  const staticCalls = [];
  const staticPkg = await fetchGitHubPackage(
    'cyxc1124/miao-live2d',
    async (url, init) => {
      const u = String(url);
      staticCalls.push({ url: u, cache: init?.cache });
      if (u.includes('/api/github-ref')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/html' }),
          json: async () => {
            throw new Error('not json');
          },
        };
      }
      if (u === `${rawMain}/langcore.json`) return { ok: true, status: 200, json: async () => sampleLangcore };
      if (u === `${rawMain}/characters/xiaocaomiao/pack.json`) return { ok: true, status: 200, json: async () => samplePack };
      return { ok: false, status: 404 };
    },
    undefined,
    { refResolverBaseUrl: 'https://static-host.example' }
  );
  assert.equal(staticCalls.find((c) => c.url === `${rawMain}/langcore.json`)?.cache, 'no-cache');
  assert.equal(staticPkg.characters[0].rigUrl, `${rawMain}/characters/xiaocaomiao/rig.json`);
  assert.equal(staticPkg.characters[0].remoteSource?.isFloatingRef, true);

  // Null OID (40 zeroes) from resolver is ignored
  const mainRepo = parseGitHubRepoSpec('cyxc1124/miao-live2d');
  assert.ok(mainRepo);
  const nullSha = await resolveFloatingRefCommitSha(
    mainRepo,
    async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ sha: '0'.repeat(40) }),
    }),
    undefined,
    { refResolverBaseUrl: 'https://studio.workers.dev' }
  );
  assert.equal(nullSha, null);

  // Pinned ref skips /api/github-ref completely
  let resolverCalled = false;
  const pinnedRepo = parseGitHubRepoSpec('cyxc1124/miao-live2d@v2.0.0');
  assert.ok(pinnedRepo);
  const pinnedSha = await resolveFloatingRefCommitSha(
    pinnedRepo,
    async () => {
      resolverCalled = true;
      return { ok: true, status: 200, json: async () => ({ sha }) };
    },
    undefined,
    { refResolverBaseUrl: 'https://studio.workers.dev' }
  );
  assert.equal(pinnedSha, null);
  assert.equal(resolverCalled, false);
});

test('fetchGitHubPackage preserves remote expressions, hidesParts, sibling transforms, 5-locale prop labels, and multi-codepoint emoji', async () => {
  const rawBase = 'https://raw.githubusercontent.com/alice/duo-pack/main';
  const tooManyExpressions = Array.from({ length: 30 }, (_, i) => ({
    id: `expr_${i}`,
    name: `Expr ${i}`,
    nameZh: `表情${i}`,
    accent: i === 0 ? '#FF66CC' : 'not-a-color',
    params: {
      ParamEyeLOpen: 1,
      ParamEyeROpen: i === 0 ? 0 : 1,
      ParamUnknownInjected: 99,
      ParamMouthOpenY: Number.NaN,
    },
    partVisibility: i === 0 ? { hand_R: false, hand_R_peace: true } : undefined,
    keywords: i === 0 ? ['wink', '剪刀手'] : undefined,
  }));

  const packA = {
    schema: 1,
    id: 'angel',
    accent: '#F472B6',
    assetBase: '.',
    rig: 'rig.json',
    avatar: { candidates: ['avatar.png'], badgeStyle: 'portrait' },
    render: { bangsShadow: { alpha: 0.2, offsetY: 10 } },
    license: 'MIT',
    props: [
      {
        id: 'prop_hand_smartphone_R',
        icon: '📱✨🌈🔥🚀', // >4 surrogate-pair emoji: must slice cleanly to 4 code points, never torn surrogate!
        attach: 'hand_R',
        hidesParts: ['hand_R', 'hand_R_nails'],
        label: {
          'zh-CN': '手机',
          'zh-TW': '手機',
          en: 'Smartphone',
          ja: 'スマホ',
          ko: '스마트폰',
        },
        keywords: ['手机', 'phone'],
      },
    ],
    transform: {
      target: 'dark',
      icon: '🌙✨',
      label: {
        'zh-CN': '下播切换',
        'zh-TW': '下播切換',
        en: 'End Stream',
        ja: '配信終了',
        ko: '방송 종료',
      },
      keywords: ['end stream', '下播'],
      accent: '#A855F7',
      flashColor: '#C084FC',
    },
    expressions: tooManyExpressions,
    i18n: {
      'zh-CN': { name: '天使', studioTitle: '天使', tagline: '测试', featureHint: '', keywords: 'angel' },
      en: { name: 'Angel', studioTitle: 'Angel', tagline: 'Test', featureHint: '', keywords: 'angel' },
    },
  };

  const packB = {
    schema: 1,
    id: 'dark',
    accent: '#7C3AED',
    assetBase: '.',
    rig: 'rig.json',
    avatar: { candidates: ['avatar.png'], badgeStyle: 'portrait' },
    render: { bangsShadow: { alpha: 0.2, offsetY: 10 } },
    license: 'MIT',
    transform: {
      target: 'angel',
      icon: '👼✨',
      label: {
        'zh-CN': '开播变身',
        'zh-TW': '開播變身',
        en: 'Go Live',
        ja: '配信開始',
        ko: '방송 시작',
      },
      keywords: ['go live', '开播'],
    },
    i18n: {
      'zh-CN': { name: '暗面', studioTitle: '暗面', tagline: '测试', featureHint: '', keywords: 'dark' },
      en: { name: 'Dark', studioTitle: 'Dark', tagline: 'Test', featureHint: '', keywords: 'dark' },
    },
  };

  const langcore = {
    schema: 1,
    name: 'Duo Pack',
    author: 'alice',
    characters: [
      { pack: 'characters/angel/pack.json' },
      { pack: 'characters/dark/pack.json' },
    ],
  };

  const pkg = await fetchGitHubPackage('alice/duo-pack', async (url) => {
    const u = String(url);
    if (u === `${rawBase}/langcore.json`) return { ok: true, status: 200, json: async () => langcore };
    if (u === `${rawBase}/characters/angel/pack.json`) return { ok: true, status: 200, json: async () => packA };
    if (u === `${rawBase}/characters/dark/pack.json`) return { ok: true, status: 200, json: async () => packB };
    return { ok: false, status: 404 };
  });

  assert.equal(pkg.characters.length, 2);
  const [angel, dark] = pkg.characters;

  // Prop preserves hidesParts, all 5 locales, and intact 4-codepoint surrogate-pair emoji
  assert.equal(angel.props.length, 1);
  const phone = angel.props[0];
  assert.deepEqual(phone.hidesParts, ['hand_R', 'hand_R_nails']);
  assert.equal(phone.icon, '📱✨🌈🔥');
  assert.equal([...phone.icon].length, 4);
  assert.equal(phone.icon.isWellFormed(), true);
  assert.deepEqual(phone.label, {
    'zh-CN': '手机',
    'zh-TW': '手機',
    en: 'Smartphone',
    ja: 'スマホ',
    ko: '스마트폰',
  });
  assert.equal(phone.keywords, '手机 phone');

  // Sibling transform targets resolve to namespaced gh:<repo.spec>:<target> and keep 5 locales + emoji
  assert.equal(angel.transform?.target, 'gh:alice/duo-pack:dark');
  assert.equal(dark.transform?.target, 'gh:alice/duo-pack:angel');
  assert.equal(angel.transform?.icon, '🌙✨');
  assert.equal(angel.transform?.accent, '#A855F7');
  assert.equal(angel.transform?.flashColor, '#C084FC');
  assert.deepEqual(angel.transform?.label, {
    'zh-CN': '下播切换',
    'zh-TW': '下播切換',
    en: 'End Stream',
    ja: '配信終了',
    ko: '방송 종료',
  });

  // Expressions capped at PACKAGE_LIMITS.maxDeclarativeExpressions (24), invalid params stripped, partVisibility preserved
  assert.equal(angel.expressions?.length, 24);
  assert.deepEqual(angel.expressions?.[0], {
    id: 'expr_0',
    name: 'Expr 0',
    nameZh: '表情0',
    accent: '#FF66CC',
    description: '表情0',
    params: { ParamEyeLOpen: 1, ParamEyeROpen: 0 },
    partVisibility: { hand_R: false, hand_R_peace: true },
    keywords: 'wink 剪刀手',
  });
  assert.equal(angel.expressions?.[1].accent, '#EC4899');
});
