import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchGitHubPackage } from '../src/packages/githubPackageRepo.ts';
import { publicationFiles, publishedCardUrl } from '../src/sarCard/sarPublication.ts';
import { itemFromFile, itemSlug } from '../src/sarCard/sarPresets.ts';

const RAW = 'https://raw.githubusercontent.com/Fan/sar-cards/main';
const CDN = 'https://cdn.jsdelivr.net/gh/Fan/sar-cards@main';
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

const card = (face, extra = {}) => ({
  format: 'langcore-sar-card',
  version: 1,
  kind: 'card',
  name: 'Gold',
  face: { title: '金', rarity: 'SSR', fit: { scale: 1.2, x: 0, y: 40 }, ...face },
  effect: { pattern: 4, material: 3, lighting: 2, motif: 1, holo: 120, glass: 90, sand: 80, depth: 100, colors: { metalTint: '#ffb347' } },
  settings: { back: 1, angle: 14, motion: 80, speed: 100 },
  ...extra,
});

function mockFetch(files) {
  const seen = [];
  const impl = async (url) => {
    seen.push(url);
    const body = files[url];
    if (!body) return { ok: false, status: 404 };
    return { ok: true, status: 200, json: async () => body };
  };
  return { impl, seen };
}

test('langcore.json sarCards: relative pictures stay on the winning origin (raw for floating, jsDelivr for pinned/fallback)', async () => {
  const { impl } = mockFetch({
    [`${RAW}/langcore.json`]: {
      schema: 1,
      name: 'Fan cards',
      author: 'Fan',
      sarCards: [
        'sar-cards/gold.sarcard.json',
        { file: 'sar-cards/inline.sarcard.json' },
        'sar-cards/escape.sarcard.json',
        'sar-cards/offsite.sarcard.json',
        '../outside.sarcard.json',
        'sar-cards/gold.sarcard.json',
      ],
    },
    [`${RAW}/sar-cards/gold.sarcard.json`]: card({ character: 'gold/char.png', frame: 'gold/frame.png' }),
    [`${RAW}/sar-cards/inline.sarcard.json`]: card({ character: PNG }, { name: 'Inline', author: 'Someone' }),
    [`${RAW}/sar-cards/escape.sarcard.json`]: card({ character: '../../secret.png' }),
    [`${RAW}/sar-cards/offsite.sarcard.json`]: card({ character: 'https://evil.example/x.png' }),
  });
  const pkg = await fetchGitHubPackage('Fan/sar-cards', impl);
  assert.equal(pkg.sarCards.length, 2);

  const [gold, inline] = pkg.sarCards;
  assert.equal(gold.face.character, `${RAW}/sar-cards/gold/char.png`);
  assert.equal(gold.face.frame, `${RAW}/sar-cards/gold/frame.png`);
  assert.deepEqual(gold.face.fit, { scale: 1.2, x: 0, y: 40 });
  assert.equal(gold.effect.colors.metalTint, '#ffb347');
  assert.equal(gold.author, 'Fan');
  assert.equal(gold.id, 'Fan/sar-cards:sar:sar-cards/gold.sarcard.json');
  assert.deepEqual(gold.source, { repoSpec: 'Fan/sar-cards', repoUrl: 'https://github.com/Fan/sar-cards', file: 'sar-cards/gold.sarcard.json' });

  assert.equal(inline.face.character, PNG);
  assert.equal(inline.author, 'Someone');
  assert.deepEqual(pkg.characters, []);

  // Fallback on floating branch when raw fails: card JSON and images stay coherent on jsDelivr
  const { impl: cdnFallback } = mockFetch({
    [`${CDN}/langcore.json`]: { schema: 1, name: 'Fan cards', sarCards: ['sar-cards/gold.sarcard.json'] },
    [`${CDN}/sar-cards/gold.sarcard.json`]: card({ character: 'gold/char.png' }),
  });
  const fallbackPkg = await fetchGitHubPackage('Fan/sar-cards', cdnFallback);
  assert.equal(fallbackPkg.sarCards[0].face.character, `${CDN}/sar-cards/gold/char.png`);

  // Pinned tag: both manifests and images resolve via jsDelivr
  const pinnedCdn = 'https://cdn.jsdelivr.net/gh/Fan/sar-cards@v1.0.0';
  const { impl: pinnedFetch } = mockFetch({
    [`${pinnedCdn}/langcore.json`]: { schema: 1, name: 'Fan cards', sarCards: ['sar-cards/gold.sarcard.json'] },
    [`${pinnedCdn}/sar-cards/gold.sarcard.json`]: card({ character: 'gold/char.png' }),
  });
  const pinnedPkg = await fetchGitHubPackage('Fan/sar-cards@v1.0.0', pinnedFetch);
  assert.equal(pinnedPkg.sarCards[0].face.character, `${pinnedCdn}/sar-cards/gold/char.png`);
});

test('repos without sarCards still load and report an empty list', async () => {
  const { impl } = mockFetch({ [`${RAW}/langcore.json`]: { schema: 1, name: 'Plain' } });
  const pkg = await fetchGitHubPackage('Fan/sar-cards', impl);
  assert.deepEqual(pkg.sarCards, []);
});

test('card files accept data URLs and GitHub CDN URLs only, and slugs drop folder and suffix', () => {
  assert.equal(itemFromFile(card({ character: `${CDN}/a.webp` })).face.character, `${CDN}/a.webp`);
  assert.throws(() => itemFromFile(card({ character: 'https://evil.example/a.png' })));
  assert.throws(() => itemFromFile(card({ character: 'data:image/svg+xml;base64,PHN2Zz4=' })));
  // Without a repo there is nothing to resolve a relative path against.
  assert.throws(() => itemFromFile(card({ character: 'char.png' })));
  assert.equal(itemSlug('sar-cards/gold.sarcard.json'), 'gold');
  assert.equal(itemSlug('x.json'), 'x');
});

test('publishing resolves colliding filenames consistently in the ZIP, manifest and share URL', () => {
  const files = publicationFiles(['one-1234abcd', 'two-1234ABCD', 'three-1234abcd'].map((id) => ({
    id, kind: 'card', name: 'Same name',
  })));
  assert.deepEqual(files.map((entry) => entry.path), [
    'sar-cards/card-1234abcd.sarcard.json',
    'sar-cards/2-card-1234abcd.sarcard.json',
    'sar-cards/3-card-1234abcd.sarcard.json',
  ]);
  const base = 'https://example.org/app/?pkg=old/repo&sar=old&obs=1#old';
  const repo = 'https://github.com/Team/Cards/tree/release';
  const link = new URL(publishedCardUrl(base, repo, files[1].path));
  assert.equal(link.pathname, '/app/');
  assert.deepEqual(Object.fromEntries(link.searchParams), { pkg: 'Team/Cards@release', sar: '2-card-1234abcd' });
  assert.equal(link.hash, '');
  assert.equal(publishedCardUrl(base, 'invalid', files[0].path), null);
  assert.equal(publishedCardUrl(base, repo, ''), null);
});
