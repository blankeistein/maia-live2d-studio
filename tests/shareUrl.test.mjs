import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildStudioShareUrl,
  readCardSettings,
  clearStoredAccessoryRepoOnUnload,
  resolveAccessoryRepoAfterUnload,
} from '../src/bridge/shareUrl.ts';
import {
  ACCESSORY_REPO_STORAGE_KEY,
  parseGitHubRepoSpec,
} from '../src/accessories/githubAccessoryRepo.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('buildStudioShareUrl emits base stage params and strips stale query/hash fragments', () => {
  const out = buildStudioShareUrl({
    baseHref: 'https://studio.example.com/app/?obs=1&pkg=stale/repo#section',
    characterId: 'demo-char',
    trackingMode: 'cursor',
    zoom: 0.88,
    panX: 0,
    panY: -0.06,
    backgroundStyle: 'studio',
    loadedPackageSpecs: [],
    activeAccessoryRepo: '',
  });
  const parsed = new URL(out);
  assert.equal(parsed.origin + parsed.pathname, 'https://studio.example.com/app/');
  assert.equal(parsed.hash, '');
  assert.equal(parsed.searchParams.get('obs'), null);
  assert.equal(parsed.searchParams.get('char'), 'demo-char');
  assert.equal(parsed.searchParams.get('mode'), 'cursor');
  assert.equal(parsed.searchParams.get('zoom'), '0.88');
  assert.equal(parsed.searchParams.get('panX'), '0.00');
  assert.equal(parsed.searchParams.get('panY'), '-0.06');
  assert.equal(parsed.searchParams.get('bg'), null);
  assert.equal(parsed.searchParams.get('cast'), null);
  assert.equal(parsed.searchParams.get('pkg'), null);
  assert.equal(parsed.searchParams.get('accessories'), null);
  assert.equal(parsed.searchParams.get('card'), null);
});

test('buildStudioShareUrl includes loaded GitHub packages in pkg= and prefers pkg= over accessories=', () => {
  const single = buildStudioShareUrl({
    baseHref: 'http://localhost:5173/',
    characterId: 'demo-char',
    trackingMode: 'cursor',
    zoom: 0.88,
    panX: 0,
    panY: -0.06,
    backgroundStyle: 'dark',
    encodedCast: '_~-0.30~0.00~1.00~l,guest~0.30~0.00~1.00~l',
    loadedPackageSpecs: ['Misakago/langcore-live2d-package-template'],
    activeAccessoryRepo: 'Misakago/langcore-live2d-package-template',
    holoCardOpen: true,
  });
  const singleUrl = new URL(single);
  assert.equal(singleUrl.searchParams.get('pkg'), 'Misakago/langcore-live2d-package-template');
  assert.equal(singleUrl.searchParams.get('accessories'), null);
  assert.equal(singleUrl.searchParams.get('bg'), 'dark');
  assert.equal(singleUrl.searchParams.get('cast'), '_~-0.30~0.00~1.00~l,guest~0.30~0.00~1.00~l');
  assert.equal(singleUrl.searchParams.get('card'), '1');

  const multi = buildStudioShareUrl({
    baseHref: 'http://localhost:5173/',
    characterId: 'gh:Misakago/repo-a@v1:hero',
    trackingMode: 'demo',
    zoom: 1,
    panX: 0.1,
    panY: 0,
    backgroundStyle: 'image',
    loadedPackageSpecs: ['Misakago/repo-a@v1', '  Misakago/repo-b  ', 'Misakago/repo-a@v1', ''],
    activeAccessoryRepo: 'Misakago/repo-b',
  });
  const multiUrl = new URL(multi);
  assert.equal(multiUrl.searchParams.get('pkg'), 'Misakago/repo-a@v1,Misakago/repo-b');
  assert.equal(multiUrl.searchParams.get('accessories'), null);
  assert.equal(multiUrl.searchParams.get('bg'), null);
});

test('buildStudioShareUrl falls back to accessories= when no packages are loaded and clears unloaded repos', () => {
  const legacyOnly = buildStudioShareUrl({
    baseHref: 'http://localhost:5173/',
    characterId: 'demo-char',
    trackingMode: 'cursor',
    zoom: 0.88,
    panX: 0,
    panY: -0.06,
    backgroundStyle: 'transparent',
    loadedPackageSpecs: [],
    activeAccessoryRepo: 'alice/legacy-accessories@v1',
  });
  const legacyUrl = new URL(legacyOnly);
  assert.equal(legacyUrl.searchParams.get('pkg'), null);
  assert.equal(legacyUrl.searchParams.get('accessories'), 'alice/legacy-accessories@v1');
  assert.equal(legacyUrl.searchParams.get('bg'), 'transparent');

  // Unloading the matching repo clears activeAccessoryRepo so the share link omits both params
  const nextAccessoryRepo = resolveAccessoryRepoAfterUnload(
    'Misakago/langcore-live2d-package-template',
    'Misakago/langcore-live2d-package-template'
  );
  assert.equal(nextAccessoryRepo, '');
  assert.equal(
    resolveAccessoryRepoAfterUnload('alice/other-repo', 'Misakago/langcore-live2d-package-template'),
    'alice/other-repo'
  );

  const afterUnload = buildStudioShareUrl({
    baseHref: 'http://localhost:5173/',
    characterId: 'demo-char',
    trackingMode: 'cursor',
    zoom: 0.88,
    panX: 0,
    panY: -0.06,
    backgroundStyle: 'studio',
    loadedPackageSpecs: [],
    activeAccessoryRepo: nextAccessoryRepo,
  });
  const afterUnloadUrl = new URL(afterUnload);
  assert.equal(afterUnloadUrl.searchParams.get('pkg'), null);
  assert.equal(afterUnloadUrl.searchParams.get('accessories'), null);
});

test('clearStoredAccessoryRepoOnUnload removes matching legacy repo and ignores others or storage errors', () => {
  const store = new Map([[ACCESSORY_REPO_STORAGE_KEY, 'https://github.com/Misakago/langcore-live2d-package-template']]);
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    removeItem: (k) => {
      store.delete(k);
    },
  };
  const normalize = (raw) => parseGitHubRepoSpec(raw)?.spec ?? null;

  assert.equal(
    clearStoredAccessoryRepoOnUnload(storage, ACCESSORY_REPO_STORAGE_KEY, 'alice/other-repo', normalize),
    false
  );
  assert.equal(store.has(ACCESSORY_REPO_STORAGE_KEY), true);

  assert.equal(
    clearStoredAccessoryRepoOnUnload(
      storage,
      ACCESSORY_REPO_STORAGE_KEY,
      'Misakago/langcore-live2d-package-template',
      normalize
    ),
    true
  );
  assert.equal(store.has(ACCESSORY_REPO_STORAGE_KEY), false);

  const throwingStorage = {
    getItem() {
      throw new Error('SecurityError');
    },
    removeItem() {
      throw new Error('SecurityError');
    },
  };
  assert.equal(
    clearStoredAccessoryRepoOnUnload(
      throwingStorage,
      ACCESSORY_REPO_STORAGE_KEY,
      'Misakago/langcore-live2d-package-template',
      normalize
    ),
    false
  );

  // Also survives environments where reading window.localStorage getter itself throws SecurityError
  assert.equal(
    clearStoredAccessoryRepoOnUnload(
      () => {
        throw new Error('SecurityError');
      },
      ACCESSORY_REPO_STORAGE_KEY,
      'Misakago/langcore-live2d-package-template',
      normalize
    ),
    false
  );
});

test('App handleCopyShareUrl useCallback includes loadedPackages and activeAccessoryRepo dependencies', () => {
  const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'App.tsx'), 'utf8');
  const match = appSrc.match(/const handleCopyShareUrl = useCallback\([\s\S]*?\},\s*\[([\s\S]*?)\]\);/);
  assert.ok(match, 'handleCopyShareUrl useCallback block should exist in src/App.tsx');
  const deps = match[1]
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  assert.ok(deps.includes('loadedPackages'), 'handleCopyShareUrl deps must include loadedPackages');
  assert.ok(deps.includes('activeAccessoryRepo'), 'handleCopyShareUrl deps must include activeAccessoryRepo');
});

test('MD3 backdrop and package survive sharing together', () => {
  const params = new URL(buildStudioShareUrl({
    baseHref: 'https://studio.example.com/',
    characterId: 'demo', trackingMode: 'cursor', zoom: 1, panX: 0, panY: 0,
    backgroundStyle: 'md3', backgroundColorId: 'surface-light',
    loadedPackageSpecs: ['artist/demo'],
  })).searchParams;
  assert.equal(params.get('bg'), 'md3-surface-light');
  assert.equal(params.get('pkg'), 'artist/demo');
});

test('a share link preserves all eight built-in card settings and excludes local media and immersive mode', () => {
  const card = {
    displayMode: 'slab', depth: -1.5, thickness: 19, contourGlow: 2, foilPower: 0.88,
    bgPreset: 'sakura_shrine', frameStyle: 'ssr', freezeSubject: false,
  };
  const build = (settings) => new URL(buildStudioShareUrl({
    baseHref: 'https://studio.example/?cardBg=custom&file=private.png#private',
    characterId: 'default', trackingMode: 'cursor', zoom: 1, panX: 0, panY: 0,
    backgroundStyle: 'image', holoCardOpen: true, holoCardSettings: settings,
  }));
  const link = build({ ...card, immersive: true, subjectMode: 'custom', customSubjectUrl: 'blob:personal' });
  assert.equal(link.searchParams.get('card'), '1');
  assert.deepEqual(readCardSettings(link.searchParams), { ...card, immersive: false, subjectMode: 'live2d' });
  const custom = build({ ...card, bgPreset: 'custom', customBackgroundUrl: 'blob:personal' });
  assert.doesNotMatch(custom.href, /custom|cardBg|personal|private|blob|image/);
  assert.equal(readCardSettings(custom.searchParams).bgPreset, 'prism_cosmos');
});

test('invalid and out-of-range shared card values fall back to safe editor values', () => {
  const params = new URLSearchParams('depth=-20&thickness=99&glow=&foil=Infinity&frame=fake&cardBg=custom&display=other');
  assert.deepEqual(readCardSettings(params), { ...readCardSettings(), depth: -3, thickness: 48 });
  assert.equal(readCardSettings(new URLSearchParams('thickness=-1')).thickness, 8);
});

test('sharing a repository theme preserves the exact key, while an MD3 override takes priority', () => {
  const settings = {
    baseHref: 'https://studio.example/?stageTheme=old', characterId: 'yuhe', trackingMode: 'manual',
    zoom: 0.88, panX: 0, panY: 0, backgroundStyle: 'dark',
    loadedPackageSpecs: ['Sample/Studio'], stageThemeKey: 'Sample/Studio:colors:theme:sunset',
  };
  const query = new URL(buildStudioShareUrl(settings)).searchParams;
  assert.equal(query.get('stageTheme'), settings.stageThemeKey);
  assert.equal(query.get('pkg'), settings.loadedPackageSpecs[0]);
  assert.equal(query.has('bg'), false);
  const md3 = new URL(buildStudioShareUrl({ ...settings, backgroundStyle: 'md3' }));
  assert.equal(md3.searchParams.has('stageTheme'), false);
});
