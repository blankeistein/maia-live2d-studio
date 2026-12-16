import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { PNG } from 'pngjs';
import { parseRigManifest } from '../src/characters/parseRig.ts';

const packs = new URL('../src/characters/', import.meta.url);
const assets = new URL('../public/characters/', import.meta.url);
const read = (url) => JSON.parse(readFileSync(url, 'utf8'));
const credits = readFileSync(new URL('CREDITS.md', assets), 'utf8');
const art = new URL('../artwork/ai-girls/', import.meta.url);
const sources = read(new URL('sources.json', art));

test('all AI Girls originals match their pack, source hash and license', () => {
  const ids = readdirSync(packs).filter(id => id.startsWith('ai-')).sort();
  assert.deepEqual(sources.map(s => s.id).sort(), ids);
  for (const { id, file, sha256, license, source } of sources) {
    assert.ok(file === `${id}.jpg` || file === `${id}.png`);
    assert.equal(createHash('sha256').update(readFileSync(new URL(file, art))).digest('hex'), sha256, id);
    assert.equal(new URL(license, art).href, new URL(`${id}/LICENSE.md`, assets).href);
    assert.ok(readFileSync(new URL(license, art), 'utf8').includes(source));
    const pack = read(new URL(`${id}/pack.json`, packs));
    assert.equal(pack.collection, 'ai-girls');
    assert.equal(pack.creator.url, source);
    assert.ok(pack.creator.name.trim());
  }
});

for (const entry of readdirSync(packs, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const id = entry.name;
  const pack = read(new URL(`${id}/pack.json`, packs));
  if (pack.collection !== 'ai-girls') continue;
  test(`${id} has independently licensed RGBA layers and working facial anchors`, () => {
    assert.equal(pack.id, id);
    assert.equal(pack.assetBase, `./characters/${id}`);
    assert.ok(credits.includes(`(./${id}/LICENSE.md)`));
    const root = new URL(`${id}/`, assets);
    const license = readFileSync(new URL('LICENSE.md', root), 'utf8');
    assert.ok(license.includes(`public/characters/${id}/`));
    assert.ok(pack.license.trim());
    assert.ok(credits.includes(`[${pack.i18n['zh-CN'].name}](`), id);
    for (const locale of ['zh-CN', 'zh-TW', 'en', 'ja', 'ko']) assert.ok(pack.i18n[locale].name.trim());

    const rig = read(new URL(pack.rig, root));
    parseRigManifest(rig, id);
    const layers = new Map();
    for (const part of rig.parts) {
      assert.ok(!layers.has(part.id), part.id);
      assert.equal(part.src, `${pack.assetBase}/parts/${part.id}.png`);
      const png = PNG.sync.read(readFileSync(new URL(`parts/${part.id}.png`, root)));
      assert.equal(png.colorType, 6, part.id);
      assert.equal(png.width, part.bounds.w, part.id);
      assert.equal(png.height, part.bounds.h, part.id);
      let clear = false;
      let visible = false;
      for (let i = 3; i < png.data.length && !(clear && visible); i += 4) {
        clear ||= png.data[i] === 0;
        visible ||= png.data[i] > 0;
      }
      assert.ok(clear && visible, part.id);
      layers.set(part.id, { ...part, png });
    }
    const alpha = (name, [x, y]) => {
      const { bounds, png } = layers.get(name);
      const u = Math.round(x - bounds.x);
      const v = Math.round(y - bounds.y);
      assert.ok(u >= 0 && u < png.width && v >= 0 && v < png.height, name);
      return png.data[(v * png.width + u) * 4 + 3];
    };
    for (const p of rig.parts) {
      if (p.clipBy) assert.ok(layers.has(p.clipBy), p.id);
      if (p.grip) {
        for (const name of [p.id, p.grip.part]) assert.ok(alpha(name, p.grip.at) > 0, name);
      }
    }
    // Rear hair and face parallax differently when the head turns, so hair colour must be continuous behind the face with no face-shaped transparent hole.
    const face = layers.get('face_base');
    const back = layers.get('back_hair');
    assert.ok(back.zIndex < face.zIndex);
    for (let y = 0; y < face.png.height; y++) {
      for (let x = 0; x < face.png.width; x++) {
        if (face.png.data[(y * face.png.width + x) * 4 + 3] <= 128) continue;
        const point = [face.bounds.x + x, face.bounds.y + y];
        assert.ok(alpha('back_hair', point) >= 128, `Transparent gap behind face at ${point}`);
      }
    }
    for (const side of ['L', 'R']) {
      for (const suffix of ['sclera', 'iris', 'lashes_upper', 'closed', 'starry']) {
        const name = `eye_${side}_${suffix}`;
        assert.ok(layers.has(name), name);
      }
      assert.equal(layers.get(`eye_${side}_iris`).clipBy, `eye_${side}_sclera`);
    }
    for (const suffix of ['closed', 'lip_open', 'teeth', 'tongue', 'pout', 'cavity']) {
      assert.ok(layers.has(`mouth_${suffix}`), suffix);
    }
    for (const point of [rig.eyeLCenter, rig.eyeRCenter, rig.mouthCenter]) {
      assert.ok(alpha('face_base', point) > 0, JSON.stringify(point));
    }
    assert.ok(rig.eyeRCenter[0] < rig.mouthCenter[0] && rig.mouthCenter[0] < rig.eyeLCenter[0]);
    assert.ok(Math.max(rig.eyeLCenter[1], rig.eyeRCenter[1]) < rig.mouthCenter[1]);
  });
}
