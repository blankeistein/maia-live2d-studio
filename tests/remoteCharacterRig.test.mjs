import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { buildRigLoadSources, loadCharacterRigWithFallback } from '../src/characters/remoteRigLoader.ts';
import { parseRemoteCharacterPack } from '../src/packages/githubPackageRepo.ts';
import { parseGitHubRepoSpec } from '../src/accessories/githubAccessoryRepo.ts';

function sampleRig(partSrc = 'parts/face_base.png') {
  return {
    schema: 2,
    modelName: 'Remote Demo',
    version: '1.0.0',
    canvasWidth: 1024,
    canvasHeight: 1536,
    headPivot: [512, 480],
    neckPivot: [512, 560],
    eyeLCenter: [430, 440],
    eyeRCenter: [594, 440],
    mouthCenter: [512, 510],
    parts: [
      {
        id: 'face_base',
        name: 'Face',
        group: 'face',
        zIndex: 10,
        pivot: [512, 480],
        meshCols: 4,
        meshRows: 4,
        src: partSrc,
        bounds: { x: 350, y: 300, w: 320, h: 320 },
      },
    ],
  };
}

test('parseRigManifest resolves remote relative part paths to GitHub CDN base URL', () => {
  const base = 'https://cdn.jsdelivr.net/gh/Misakago/demo@main/characters/oc';
  const manifest = parseRigManifest(sampleRig('./model/parts/face_base.png'), 'gh:Misakago/demo:oc', {
    assetBaseUrl: base,
    maxParts: 128,
    maxCanvasDim: 4096,
  });
  assert.equal(manifest.parts[0].src, `${base}/parts/face_base.png`);
});

test('parseRigManifest blocks traversal, non-image extensions, disallowed hosts, and excessive sizes', () => {
  const base = 'https://cdn.jsdelivr.net/gh/Misakago/demo@main/characters/oc';
  assert.throws(() =>
    parseRigManifest(sampleRig('../secret.png'), 'gh:Misakago/demo:oc', { assetBaseUrl: base })
  );
  assert.throws(() =>
    parseRigManifest(sampleRig('https://evil.com/face.png'), 'gh:Misakago/demo:oc', { assetBaseUrl: base })
  );
  assert.throws(() =>
    parseRigManifest(sampleRig('parts/face.svg'), 'gh:Misakago/demo:oc', { assetBaseUrl: base })
  );
  assert.throws(() =>
    parseRigManifest({ ...sampleRig(), canvasWidth: 8192 }, 'gh:Misakago/demo:oc', {
      assetBaseUrl: base,
      maxCanvasDim: 4096,
    })
  );
});

test('parseRemoteCharacterPack builds namespaced remote CharacterPack with validated URLs', () => {
  const repo = parseGitHubRepoSpec('Misakago/demo@v1.0.0');
  assert.ok(repo);
  const pack = parseRemoteCharacterPack(
    {
      schema: 1,
      id: 'octo-oc',
      accent: '#2E7EF7',
      assetBase: '.',
      rig: 'rig.json',
      avatar: { candidates: ['parts/face_base.png'], badgeStyle: 'icon' },
      render: { bangsShadow: { alpha: 0.2, offsetY: 10 } },
      license: 'CC-BY-NC-ND-4.0',
      i18n: {
        'zh-CN': { name: '远程角色', studioTitle: '远程', tagline: '测试', featureHint: '', keywords: 'test' },
        en: { name: 'Remote OC', studioTitle: 'Remote', tagline: 'Test', featureHint: '', keywords: 'test' },
      },
    },
    {
      repo,
      packPath: 'characters/octo-oc/pack.json',
      manifestBaseUrl: 'https://cdn.jsdelivr.net/gh/Misakago/demo@v1.0.0',
      assetBaseUrl: 'https://cdn.jsdelivr.net/gh/Misakago/demo@v1.0.0',
      fallbackAssetBaseUrl: 'https://raw.githubusercontent.com/Misakago/demo/v1.0.0',
    }
  );

  assert.equal(pack.id, 'gh:Misakago/demo@v1.0.0:octo-oc');
  assert.equal(
    pack.rigUrl,
    'https://cdn.jsdelivr.net/gh/Misakago/demo@v1.0.0/characters/octo-oc/rig.json'
  );
  assert.equal(pack.avatar.candidates[0], 'https://cdn.jsdelivr.net/gh/Misakago/demo@v1.0.0/characters/octo-oc/parts/face_base.png');
  assert.equal(pack.avatar.candidates[1], 'https://raw.githubusercontent.com/Misakago/demo/v1.0.0/characters/octo-oc/parts/face_base.png');
  assert.equal(pack.remoteSource?.repoSpec, 'Misakago/demo@v1.0.0');
  assert.equal(
    pack.remoteSource?.fallbackRigUrl,
    'https://raw.githubusercontent.com/Misakago/demo/v1.0.0/characters/octo-oc/rig.json'
  );
  assert.equal(pack.remoteSource?.isFloatingRef, false);

  // Security validation: disallowed assetBaseUrl throws; disallowed fallbackAssetBaseUrl is stripped
  assert.throws(() =>
    parseRemoteCharacterPack(
      { schema: 1, id: 'bad', rig: 'rig.json', i18n: { en: { name: 'Bad' } } },
      {
        repo,
        packPath: 'pack.json',
        manifestBaseUrl: 'https://cdn.jsdelivr.net/gh/Misakago/demo@v1.0.0',
        assetBaseUrl: 'https://evil.example/demo',
      }
    )
  );
  const strippedFallback = parseRemoteCharacterPack(
    {
      schema: 1,
      id: 'ok',
      rig: 'rig.json',
      avatar: { candidates: ['avatar.png', 'avatar.png'] },
      i18n: { en: { name: 'OK' } },
    },
    {
      repo,
      packPath: 'pack.json',
      manifestBaseUrl: 'https://cdn.jsdelivr.net/gh/Misakago/demo@v1.0.0',
      assetBaseUrl: 'https://cdn.jsdelivr.net/gh/Misakago/demo@v1.0.0',
      fallbackAssetBaseUrl: 'https://evil.example/demo',
    }
  );
  assert.equal(strippedFallback.remoteSource?.fallbackAssetBaseUrl, undefined);
  assert.equal(strippedFallback.remoteSource?.fallbackRigUrl, undefined);
  assert.deepEqual(strippedFallback.avatar.candidates, [
    'https://cdn.jsdelivr.net/gh/Misakago/demo@v1.0.0/avatar.png',
  ]);
});

test('parseRigManifest tags floating remote part URLs with contentHash when cacheTagByRigHash is enabled', () => {
  const base = 'https://raw.githubusercontent.com/cyxc1124/demo/main/characters/oc';
  const v1 = parseRigManifest(sampleRig('parts/face_base.png'), 'gh:cyxc1124/demo:oc', {
    assetBaseUrl: base,
    cacheTagByRigHash: true,
  });
  const v1Repeat = parseRigManifest(sampleRig('parts/face_base.png'), 'gh:cyxc1124/demo:oc', {
    assetBaseUrl: base,
    cacheTagByRigHash: true,
  });
  assert.equal(v1.parts[0].src, `${base}/parts/face_base.png?v=${v1.contentHash}`);
  assert.equal(v1Repeat.parts[0].src, v1.parts[0].src);

  // Updating part bounds changes contentHash and busts browser-cached PNGs for the updated rig
  const updatedRaw = sampleRig('parts/face_base.png');
  updatedRaw.parts[0].bounds = { x: 340, y: 290, w: 340, h: 340 };
  const v2 = parseRigManifest(updatedRaw, 'gh:cyxc1124/demo:oc', {
    assetBaseUrl: base,
    cacheTagByRigHash: true,
  });
  assert.notEqual(v2.contentHash, v1.contentHash);
  assert.equal(v2.parts[0].src, `${base}/parts/face_base.png?v=${v2.contentHash}`);
});

test('loadCharacterRigWithFallback keeps rig.json and part PNGs same-origin across primary and fallback attempts', async () => {
  const repo = parseGitHubRepoSpec('cyxc1124/demo');
  assert.ok(repo);
  const rawBase = 'https://raw.githubusercontent.com/cyxc1124/demo/main';
  const jsdBase = 'https://cdn.jsdelivr.net/gh/cyxc1124/demo@main';
  const pack = parseRemoteCharacterPack(
    {
      schema: 1,
      id: 'oc',
      assetBase: '.',
      rig: 'rig.json',
      i18n: { en: { name: 'OC' } },
    },
    {
      repo,
      packPath: 'characters/oc/pack.json',
      manifestBaseUrl: rawBase,
      assetBaseUrl: rawBase,
      fallbackAssetBaseUrl: jsdBase,
    }
  );

  const sources = buildRigLoadSources(pack);
  assert.equal(sources.length, 2);
  assert.equal(sources[0].rigUrl, `${rawBase}/characters/oc/rig.json`);
  assert.equal(sources[0].fetchCache, 'no-cache');
  assert.equal(sources[0].parseOptions?.cacheTagByRigHash, true);
  assert.equal(sources[1].rigUrl, `${jsdBase}/characters/oc/rig.json`);
  assert.equal(sources[1].parseOptions?.assetBaseUrl, `${jsdBase}/characters/oc`);

  // Primary loads raw rig.json, renderer texture load fails on raw -> fallback fetches jsDelivr rig.json + jsDelivr PNGs
  const rawRig = sampleRig('parts/face_base.png');
  rawRig.version = '2.0.0';
  const jsdRig = sampleRig('parts/face_base.png');
  jsdRig.version = '1.0.0';

  const fetched = [];
  const loadedOrigins = [];
  const result = await loadCharacterRigWithFallback({
    pack,
    fetchImpl: async (url, init) => {
      fetched.push({ url: String(url), cache: init?.cache });
      if (String(url) === `${rawBase}/characters/oc/rig.json`) {
        return { ok: true, status: 200, json: async () => rawRig };
      }
      if (String(url) === `${jsdBase}/characters/oc/rig.json`) {
        return { ok: true, status: 200, json: async () => jsdRig };
      }
      return { ok: false, status: 404 };
    },
    loadIntoRenderer: async (manifest) => {
      loadedOrigins.push({ version: manifest.version, src: manifest.parts[0].src });
      if (manifest.parts[0].src.startsWith(rawBase)) {
        throw new Error('Transient raw image load failure');
      }
    },
  });

  assert.ok(result);
  assert.deepEqual(fetched, [
    { url: `${rawBase}/characters/oc/rig.json`, cache: 'no-cache' },
    { url: `${jsdBase}/characters/oc/rig.json`, cache: 'no-cache' },
  ]);
  assert.equal(loadedOrigins.length, 2);
  assert.equal(loadedOrigins[0].version, '2.0.0');
  assert.ok(loadedOrigins[0].src.startsWith(`${rawBase}/characters/oc/parts/face_base.png?v=`));
  assert.equal(loadedOrigins[1].version, '1.0.0');
  assert.ok(loadedOrigins[1].src.startsWith(`${jsdBase}/characters/oc/parts/face_base.png?v=`));
  assert.equal(result.manifest.version, '1.0.0');

  // Primary rig.json HTTP 503 also falls back cleanly to jsDelivr rig.json + jsDelivr PNGs
  const recovered = await loadCharacterRigWithFallback({
    pack,
    fetchImpl: async (url) => {
      if (String(url) === `${jsdBase}/characters/oc/rig.json`) {
        return { ok: true, status: 200, json: async () => jsdRig };
      }
      return { ok: false, status: 503 };
    },
    loadIntoRenderer: async () => {},
  });
  assert.ok(recovered);
  assert.equal(recovered.manifest.version, '1.0.0');
  assert.ok(recovered.manifest.parts[0].src.startsWith(`${jsdBase}/characters/oc/parts/face_base.png?v=`));

  // Aborted load stops without trying fallback
  const ac = new AbortController();
  let calls = 0;
  const aborted = await loadCharacterRigWithFallback({
    pack,
    signal: ac.signal,
    fetchImpl: async () => {
      calls++;
      ac.abort();
      throw new Error('Aborted');
    },
    loadIntoRenderer: async () => {},
  });
  assert.equal(aborted, null);
  assert.equal(calls, 1);

  // Mid-flight shouldAbort (e.g. renderer teardown or superseded GuestActorRuntime load) returns null
  let shouldCancel = false;
  const cancelledMidFlight = await loadCharacterRigWithFallback({
    pack,
    shouldAbort: () => shouldCancel,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => rawRig }),
    loadIntoRenderer: async () => {
      shouldCancel = true;
    },
  });
  assert.equal(cancelledMidFlight, null);

  // Pinned ref keeps clean jsDelivr URLs without no-cache or ?v= query tags, and skips duplicate fallback
  const pinnedRepo = parseGitHubRepoSpec('cyxc1124/demo@v2.0.0');
  assert.ok(pinnedRepo);
  const pinnedPack = parseRemoteCharacterPack(
    { schema: 1, id: 'oc', assetBase: '.', rig: 'rig.json', i18n: { en: { name: 'OC' } } },
    {
      repo: pinnedRepo,
      packPath: 'characters/oc/pack.json',
      manifestBaseUrl: 'https://cdn.jsdelivr.net/gh/cyxc1124/demo@v2.0.0',
      assetBaseUrl: 'https://cdn.jsdelivr.net/gh/cyxc1124/demo@v2.0.0',
      fallbackAssetBaseUrl: 'https://cdn.jsdelivr.net/gh/cyxc1124/demo@v2.0.0',
    }
  );
  const pinnedSources = buildRigLoadSources(pinnedPack);
  assert.equal(pinnedSources.length, 1);
  assert.equal(pinnedSources[0].fetchCache, undefined);
  assert.equal(pinnedSources[0].parseOptions?.cacheTagByRigHash, false);

  // Deterministic parseRigManifest validation errors must NOT fall back to a stale backup CDN
  const invalidRig = { ...sampleRig('parts/face_base.png'), canvasWidth: 8192 };
  const validationFetches = [];
  await assert.rejects(
    () =>
      loadCharacterRigWithFallback({
        pack,
        fetchImpl: async (url) => {
          validationFetches.push(String(url));
          if (String(url) === `${rawBase}/characters/oc/rig.json`) {
            return { ok: true, status: 200, json: async () => invalidRig };
          }
          return { ok: true, status: 200, json: async () => jsdRig };
        },
        loadIntoRenderer: async () => {},
      }),
    /canvas dimensions exceed limit/i
  );
  assert.deepEqual(validationFetches, [`${rawBase}/characters/oc/rig.json`]);

  // Deterministic WebGL mesh limit error also rethrows immediately without trying fallback CDN
  const meshFetches = [];
  await assert.rejects(
    () =>
      loadCharacterRigWithFallback({
        pack,
        fetchImpl: async (url) => {
          meshFetches.push(String(url));
          return { ok: true, status: 200, json: async () => rawRig };
        },
        loadIntoRenderer: async () => {
          throw new Error('Mesh exceeds the WebGL index limit for "face_base"');
        },
      }),
    /Mesh exceeds the WebGL index limit/
  );
  assert.deepEqual(meshFetches, [`${rawBase}/characters/oc/rig.json`]);

  // Abort inside prepareManifest resolves to null cleanly without throwing or trying fallback
  const prepAc = new AbortController();
  const prepAborted = await loadCharacterRigWithFallback({
    pack,
    signal: prepAc.signal,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => rawRig }),
    prepareManifest: async () => {
      prepAc.abort();
      throw new Error('Aborted in prepareManifest');
    },
    loadIntoRenderer: async () => {},
  });
  assert.equal(prepAborted, null);

  // When both primary and fallback fail on recoverable network/texture errors, preserve primary error + fallback detail
  await assert.rejects(
    () =>
      loadCharacterRigWithFallback({
        pack,
        fetchImpl: async (url) => {
          if (String(url) === `${rawBase}/characters/oc/rig.json`) {
            return { ok: true, status: 200, json: async () => rawRig };
          }
          return { ok: false, status: 404 };
        },
        loadIntoRenderer: async () => {
          throw new Error('Failed to load arm_R.png: HTTP 429');
        },
      }),
    /Failed to load arm_R\.png: HTTP 429 \(fallback failed: HTTP 404\)/
  );

  // When primary fails transiently (503) and fallback hits a deterministic validation/prepare/mesh error, preserve primary 503
  await assert.rejects(
    () =>
      loadCharacterRigWithFallback({
        pack,
        fetchImpl: async (url) => {
          if (String(url) === `${rawBase}/characters/oc/rig.json`) {
            return { ok: false, status: 503 };
          }
          return { ok: true, status: 200, json: async () => invalidRig };
        },
        loadIntoRenderer: async () => {},
      }),
    /HTTP 503 \(fallback failed: .*canvas dimensions exceed limit/i
  );

  await assert.rejects(
    () =>
      loadCharacterRigWithFallback({
        pack,
        fetchImpl: async (url) => {
          if (String(url) === `${rawBase}/characters/oc/rig.json`) {
            return { ok: false, status: 503 };
          }
          return { ok: true, status: 200, json: async () => jsdRig };
        },
        prepareManifest: async () => {
          throw new Error('deterministic prepare failure');
        },
        loadIntoRenderer: async () => {},
      }),
    /HTTP 503 \(fallback failed: deterministic prepare failure\)/
  );

  await assert.rejects(
    () =>
      loadCharacterRigWithFallback({
        pack,
        fetchImpl: async (url) => {
          if (String(url) === `${rawBase}/characters/oc/rig.json`) {
            return { ok: false, status: 503 };
          }
          return { ok: true, status: 200, json: async () => jsdRig };
        },
        loadIntoRenderer: async () => {
          throw new Error('Mesh exceeds the WebGL index limit for "face_base"');
        },
      }),
    /HTTP 503 \(fallback failed: Mesh exceeds the WebGL index limit for "face_base"\)/
  );
});

test('rebindSameRepoFloatingUrls rebinds same-repo current-floating-ref absolute part URLs across SHA and mirror fallback while preserving pinned and external URLs', async () => {
  const repo = parseGitHubRepoSpec('cyxc1124/demo');
  assert.ok(repo);
  const sha = 'd5506dd15d5e73f082bee0e72df55003c9ad25ee';
  const jsdShaRoot = `https://cdn.jsdelivr.net/gh/cyxc1124/demo@${sha}`;
  const rawShaRoot = `https://raw.githubusercontent.com/cyxc1124/demo/${sha}`;

  const resolvedPack = parseRemoteCharacterPack(
    {
      schema: 1,
      id: 'oc',
      assetBase: '.',
      rig: 'rig.json',
      i18n: { en: { name: 'OC' } },
    },
    {
      repo,
      fetchRef: sha,
      packPath: 'characters/oc/pack.json',
      manifestBaseUrl: jsdShaRoot,
      assetBaseUrl: jsdShaRoot,
      fallbackAssetBaseUrl: rawShaRoot,
    }
  );

  const pinnedUrl = 'https://cdn.jsdelivr.net/gh/cyxc1124/demo@v1.0.0/characters/oc/parts/pinned.png';
  const otherBranchUrl = 'https://cdn.jsdelivr.net/gh/cyxc1124/demo@main-v2/characters/oc/parts/other_branch.png';
  const externalUrl = 'https://cdn.jsdelivr.net/gh/other-owner/shared@main/parts/external.png';

  const mixedRig = {
    ...sampleRig('parts/rel.png'),
    parts: [
      { ...sampleRig().parts[0], id: 'rel', src: 'parts/rel.png' },
      {
        ...sampleRig().parts[0],
        id: 'abs_jsd_main',
        src: 'https://cdn.jsdelivr.net/gh/cyxc1124/demo@main/characters/oc/parts/abs_jsd.png',
      },
      {
        ...sampleRig().parts[0],
        id: 'abs_raw_main_case',
        src: 'https://raw.githubusercontent.com/CYXC1124/DEMO/main/shared/abs_raw.png',
      },
      {
        ...sampleRig().parts[0],
        id: 'abs_raw_refs_heads',
        src: 'https://raw.githubusercontent.com/cyxc1124/demo/refs/heads/main/shared/abs_refs_heads.png',
      },
      { ...sampleRig().parts[0], id: 'pinned_tag', src: pinnedUrl },
      { ...sampleRig().parts[0], id: 'other_branch', src: otherBranchUrl },
      { ...sampleRig().parts[0], id: 'external_repo', src: externalUrl },
    ],
  };

  // Primary attempt (jsDelivr @<sha>) fails texture load -> fallback attempt (raw /<sha>) succeeds
  const seenPartsByAttempt = [];
  const loaded = await loadCharacterRigWithFallback({
    pack: resolvedPack,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => mixedRig }),
    loadIntoRenderer: async (manifest) => {
      seenPartsByAttempt.push(Object.fromEntries(manifest.parts.map((p) => [p.id, p.src])));
      if (seenPartsByAttempt.length === 1) {
        throw new Error('Primary jsDelivr failure');
      }
    },
  });
  assert.ok(loaded);
  assert.equal(seenPartsByAttempt.length, 2);

  assert.deepEqual(seenPartsByAttempt[0], {
    rel: `${jsdShaRoot}/characters/oc/parts/rel.png`,
    abs_jsd_main: `${jsdShaRoot}/characters/oc/parts/abs_jsd.png`,
    abs_raw_main_case: `${jsdShaRoot}/shared/abs_raw.png`,
    abs_raw_refs_heads: `${jsdShaRoot}/shared/abs_refs_heads.png`,
    pinned_tag: pinnedUrl,
    other_branch: otherBranchUrl,
    external_repo: externalUrl,
  });

  assert.deepEqual(seenPartsByAttempt[1], {
    rel: `${rawShaRoot}/characters/oc/parts/rel.png`,
    abs_jsd_main: `${rawShaRoot}/characters/oc/parts/abs_jsd.png`,
    abs_raw_main_case: `${rawShaRoot}/shared/abs_raw.png`,
    abs_raw_refs_heads: `${rawShaRoot}/shared/abs_refs_heads.png`,
    pinned_tag: pinnedUrl,
    other_branch: otherBranchUrl,
    external_repo: externalUrl,
  });

  // Unresolved floating static build: rebound same-repo absolute URLs also get ?v=<contentHash>, pinned/external do not
  const rawMainRoot = 'https://raw.githubusercontent.com/cyxc1124/demo/main';
  const jsdMainRoot = 'https://cdn.jsdelivr.net/gh/cyxc1124/demo@main';
  const unresolvedPack = parseRemoteCharacterPack(
    {
      schema: 1,
      id: 'oc',
      assetBase: '.',
      rig: 'rig.json',
      i18n: { en: { name: 'OC' } },
    },
    {
      repo,
      packPath: 'characters/oc/pack.json',
      manifestBaseUrl: rawMainRoot,
      assetBaseUrl: rawMainRoot,
      fallbackAssetBaseUrl: jsdMainRoot,
    }
  );
  const [primarySource] = buildRigLoadSources(unresolvedPack);
  const parsedStatic = parseRigManifest(mixedRig, unresolvedPack.id, primarySource.parseOptions);
  const byId = Object.fromEntries(parsedStatic.parts.map((p) => [p.id, p.src]));
  const tag = `?v=${parsedStatic.contentHash}`;
  assert.equal(byId.rel, `${rawMainRoot}/characters/oc/parts/rel.png${tag}`);
  assert.equal(byId.abs_jsd_main, `${rawMainRoot}/characters/oc/parts/abs_jsd.png${tag}`);
  assert.equal(byId.abs_raw_main_case, `${rawMainRoot}/shared/abs_raw.png${tag}`);
  assert.equal(byId.abs_raw_refs_heads, `${rawMainRoot}/shared/abs_refs_heads.png${tag}`);
  assert.equal(byId.pinned_tag, pinnedUrl);
  assert.equal(byId.other_branch, otherBranchUrl);
  assert.equal(byId.external_repo, externalUrl);

  // Floating non-semver tag (e.g. @latest) also rebinds raw /refs/tags/latest/ URLs onto resolved SHA
  const tagRepo = parseGitHubRepoSpec('cyxc1124/demo@latest');
  assert.ok(tagRepo);
  const tagPack = parseRemoteCharacterPack(
    { schema: 1, id: 'oc', assetBase: '.', rig: 'rig.json', i18n: { en: { name: 'OC' } } },
    {
      repo: tagRepo,
      fetchRef: sha,
      packPath: 'characters/oc/pack.json',
      manifestBaseUrl: jsdShaRoot,
      assetBaseUrl: jsdShaRoot,
      fallbackAssetBaseUrl: rawShaRoot,
    }
  );
  const [tagSource] = buildRigLoadSources(tagPack);
  const tagParsed = parseRigManifest(
    sampleRig('https://raw.githubusercontent.com/cyxc1124/demo/refs/tags/latest/parts/face.png'),
    tagPack.id,
    tagSource.parseOptions
  );
  assert.equal(tagParsed.parts[0].src, `${jsdShaRoot}/parts/face.png`);
});
