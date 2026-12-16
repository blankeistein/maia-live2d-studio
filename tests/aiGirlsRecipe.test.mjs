import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const recipe = path.join(repo, 'scripts/recipes/ai-girls.recipe.mjs');

test('AI Girls can rebuild a complete rig from the distributed parts in an empty workspace', (t) => {
  const work = fs.mkdtempSync(path.join(repo, 'node_modules', '.ai-girls-test-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const id = 'ai-mimo';
  const run = (...args) => execFileSync(process.execPath, [recipe, ...args], {
    cwd: work,
    env: { ...process.env, AI_GIRLS_SRC_DIR: path.join(work, 'sheets') },
    stdio: 'pipe',
  });
  run('--unpack', 'sheets', id);
  assert.throws(() => run('--unpack', 'sheets', id), /directory must be empty/);
  run('--out', 'rebuilt');
  assert.throws(() => run('--out', 'rebuilt'), /directory must be empty/);

  const assets = path.join('public', 'characters', id);
  const rig = JSON.parse(fs.readFileSync(path.join(repo, assets, 'rig.json'), 'utf8'));
  const sheet = PNG.sync.read(fs.readFileSync(path.join(work, 'sheets', id, 'back_hair.png')));
  assert.equal(sheet.width, rig.canvasWidth);
  assert.equal(sheet.height, rig.canvasHeight);
  const files = [
    path.join('src', 'characters', id, 'pack.json'),
    ...['avatar.png', 'rig.json', 'LICENSE.md'].map(file => path.join(assets, file)),
    ...rig.parts.map(p => path.join(assets, 'parts', p.id + '.png')),
  ];
  for (const file of files) {
    const source = fs.readFileSync(path.join(repo, file));
    const rebuilt = fs.readFileSync(path.join(work, 'rebuilt', file));
    if (file.endsWith('.png')) {
      // zlib encoding may differ across platforms, so compare RGBA pixel by pixel.
      const a = PNG.sync.read(source);
      const b = PNG.sync.read(rebuilt);
      assert.equal(a.width, b.width, file);
      assert.equal(a.height, b.height, file);
      assert.ok(a.data.equals(b.data), file);
    } else {
      assert.equal(rebuilt.toString(), source.toString(), file);
    }
  }
});
