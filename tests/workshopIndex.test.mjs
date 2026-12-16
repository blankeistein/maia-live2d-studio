import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import test from 'node:test';

const file = path => new URL('../' + path, import.meta.url);
const pieces = JSON.parse(readFileSync(file('src/workshop/pieces.json'), 'utf8'));

test('workshop entries have unique sources, creator credits, local covers and five titles', () => {
  for (const key of ['id', 'href']) assert.equal(new Set(pieces.map(p => p[key])).size, pieces.length);
  for (const p of pieces) {
    assert.equal(new URL(p.href).protocol, 'https:');
    assert.ok(p.author.trim() && !/^BV[0-9a-z]{10}$/i.test(p.author), p.id);
    assert.match(p.cover, /^[\w.-]+\.(jpg|jpeg|webp|png|svg)$/);
    assert.ok(statSync(file('docs/workshop/' + p.cover)).size > 0);
    for (const lang of ['zh-CN', 'zh-TW', 'en', 'ja', 'ko']) assert.ok(p.title[lang]?.trim(), p.id);
  }
});

test('all four README indexes follow the same workshop order and attribution as Studio', () => {
  const escape = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  for (const [lang, path] of Object.entries({
    'zh-CN': 'README.md', en: 'README.en.md', ja: 'docs/README.ja.md', ko: 'docs/README.ko.md',
  })) {
    const text = readFileSync(file(path), 'utf8');
    const grid = text.split('<!-- WORKSHOP_GRID_START -->')[1].split('<!-- WORKSHOP_GRID_END -->')[0];
    const prefix = path.startsWith('docs/') ? './workshop/' : './docs/workshop/';
    const covers = [...grid.matchAll(/<a href="([^"]+)"><img src="([^"]+)"/g)].map(m => m.slice(1));
    assert.deepEqual(covers, pieces.map(p => [escape(p.href), prefix + p.cover]), path);
    const links = [...grid.matchAll(/<li><a href="([^"]+)">([^<]+)<\/a> · ([^<]+)<\/li>/g)].map(m => m.slice(1));
    assert.deepEqual(links, pieces.map(p => [p.href, p.title[lang], p.author].map(escape)), 'Run npm run workshop:sync');
  }
});
