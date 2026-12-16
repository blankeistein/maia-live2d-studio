import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  computePartVramMipBytes,
  evaluatePerfBudget,
} from '../scripts/check-perf-budget.mjs';
import { DEFAULT_PERF_BUDGET_CONFIG } from '../scripts/perf-budget-config.mjs';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makePngHeader(width, height, extraBytes = 0) {
  const buf = Buffer.alloc(24 + extraBytes);
  PNG_SIG.copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 4, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeWebpHeader() {
  const buf = Buffer.alloc(16);
  buf.write('RIFF', 0, 4, 'ascii');
  buf.writeUInt32LE(8, 4);
  buf.write('WEBP', 8, 4, 'ascii');
  buf.write('VP8 ', 12, 4, 'ascii');
  return buf;
}

function withTempFixture(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live2d-perf-budget-'));
  try {
    return fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function writeFile(rootDir, relPath, content) {
  const fullPath = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content);
}

function addPack(rootDir, id, { assetBase = `./characters/${id}`, parts = [], skipRig = false } = {}) {
  writeFile(
    rootDir,
    `src/characters/${id}/pack.json`,
    JSON.stringify({ id, assetBase, license: 'MIT' }, null, 2)
  );
  if (skipRig) return;

  const baseRel = assetBase.replace(/^\.\//, '').replace(/\/+$/, '');
  const rigParts = [];
  for (const part of parts) {
    const src = part.src ?? `./${baseRel}/parts/${part.name}`;
    rigParts.push({ id: part.id ?? part.name, src });
    if (!part.missing) {
      const publicRel = `public/${src.replace(/^\.\//, '')}`;
      if (part.rawBuffer) {
        writeFile(rootDir, publicRel, part.rawBuffer);
      } else if (src.endsWith('.webp')) {
        writeFile(rootDir, publicRel, makeWebpHeader());
      } else {
        writeFile(rootDir, publicRel, makePngHeader(part.width, part.height, part.extraBytes ?? 0));
      }
    }
  }

  writeFile(
    rootDir,
    `public/${baseRel}/rig.json`,
    JSON.stringify({ schema: 2, parts: rigParts }, null, 2)
  );
}

test('healthy pack passes with zero errors and zero warnings', () => {
  withTempFixture((rootDir) => {
    addPack(rootDir, 'demo', {
      assetBase: './model',
      parts: [
        { name: 'body.png', width: 512, height: 512 },
        { name: 'head.png', width: 256, height: 256 },
      ],
    });

    const result = evaluatePerfBudget(rootDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {},
    });
    assert.equal(result.ok, true);
    assert.equal(result.errors.length, 0);
    assert.equal(result.warnings.length, 0);
    assert.equal(result.packCount, 1);
    assert.equal(result.packs[0].maxDim, 512);
    assert.equal(
      result.packs[0].vramMipBytes,
      Math.round((512 * 512 * 4 * 4) / 3 + (256 * 256 * 4 * 4) / 3)
    );
  });
});

test('single-character source ZIP layout without public/characters/ passes gracefully', () => {
  withTempFixture((rootDir) => {
    addPack(rootDir, 'langcore', {
      assetBase: './model',
      parts: [{ name: 'torso.png', width: 400, height: 400 }],
    });
    // Pack pointing to ./characters/other while public/characters/ does not exist
    addPack(rootDir, 'other', {
      assetBase: './characters/other',
      skipRig: true,
    });

    const result = evaluatePerfBudget(rootDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {},
    });
    assert.equal(result.ok, true);
    assert.equal(result.singlePackMode, true);
    assert.equal(result.packCount, 1);
    assert.deepEqual(result.skippedPacks, ['other']);
    assert.equal(result.errors.length, 0);
    assert.ok(result.notes.length >= 1);
  });
});

test('part exceeding 2048px (2049x100) causes hard fail', () => {
  withTempFixture((rootDir) => {
    addPack(rootDir, 'oversized', {
      assetBase: './model',
      parts: [{ name: 'wide.png', width: 2049, height: 100 }],
    });

    const result = evaluatePerfBudget(rootDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {},
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === 'PART_DIM_EXCEEDED'));
  });
});

test('tall part exceeding 2048px (100x2049) causes hard fail', () => {
  withTempFixture((rootDir) => {
    addPack(rootDir, 'oversized-tall', {
      assetBase: './model',
      parts: [{ name: 'tall.png', width: 100, height: 2049 }],
    });

    const result = evaluatePerfBudget(rootDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {},
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === 'PART_DIM_EXCEEDED'));
  });
});

test('pack VRAM > 48 MiB and <= 128 MiB warns without failing', () => {
  withTempFixture((rootDir) => {
    // 3 parts of 2048x2048 => 3 * 21.33 MiB = 64.00 MiB (> 48 MiB, <= 128 MiB)
    addPack(rootDir, 'heavy-warn', {
      assetBase: './model',
      parts: [
        { name: 'p1.png', width: 2048, height: 2048 },
        { name: 'p2.png', width: 2048, height: 2048 },
        { name: 'p3.png', width: 2048, height: 2048 },
      ],
    });

    const result = evaluatePerfBudget(rootDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {},
    });
    assert.equal(result.ok, true);
    assert.equal(result.errors.length, 0);
    assert.ok(result.warnings.some((w) => w.code === 'PACK_VRAM_WARN'));
  });
});

test('pack VRAM > 128 MiB causes hard fail', () => {
  withTempFixture((rootDir) => {
    // 7 parts of 2048x2048 => 7 * 21.33 MiB = 149.33 MiB (> 128 MiB)
    const parts = Array.from({ length: 7 }, (_, i) => ({
      name: `p${i}.png`,
      width: 2048,
      height: 2048,
    }));
    addPack(rootDir, 'heavy-fail', {
      assetBase: './model',
      parts,
    });

    const result = evaluatePerfBudget(rootDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {},
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === 'PACK_VRAM_HARD'));
  });
});

test('top-2 combined pack VRAM > 160 MiB emits advisory warning without failing', () => {
  withTempFixture((rootDir) => {
    // 4 parts of 2048x2048 each => 85.33 MiB per pack (<= 128 MiB), top-2 sum = 170.67 MiB (> 160 MiB)
    const parts = Array.from({ length: 4 }, (_, i) => ({
      name: `p${i}.png`,
      width: 2048,
      height: 2048,
    }));
    addPack(rootDir, 'alpha', { assetBase: './characters/alpha', parts });
    addPack(rootDir, 'beta', { assetBase: './characters/beta', parts });

    const result = evaluatePerfBudget(rootDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {},
    });
    assert.equal(result.ok, true);
    assert.equal(result.errors.length, 0);
    assert.ok(result.warnings.some((w) => w.code === 'TOP2_VRAM_WARN'));
    assert.deepEqual(result.totals.top2PackIds.sort(), ['alpha', 'beta']);
  });
});

test('growth > +10% vs baseline emits advisory warning without failing', () => {
  withTempFixture((rootDir) => {
    addPack(rootDir, 'growing', {
      assetBase: './model',
      parts: [{ name: 'body.png', width: 512, height: 512, extraBytes: 1000 }],
    });

    const actualVram = computePartVramMipBytes(512, 512);
    const result = evaluatePerfBudget(rootDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {
        growing: {
          partCount: 1,
          maxDim: 400,
          pngBytes: 500,
          vramMipBytes: Math.round(actualVram * 0.8),
        },
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.errors.length, 0);
    assert.ok(result.warnings.some((w) => w.code === 'PACK_PNG_GROWTH_WARN'));
    assert.ok(result.warnings.some((w) => w.code === 'PACK_VRAM_GROWTH_WARN'));
  });
});

test('missing part PNG referenced by rig.json causes hard fail', () => {
  withTempFixture((rootDir) => {
    addPack(rootDir, 'broken', {
      assetBase: './model',
      parts: [{ name: 'missing.png', width: 256, height: 256, missing: true }],
    });

    const result = evaluatePerfBudget(rootDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {},
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === 'MISSING_PART_FILE'));
  });
});

test('corrupt PNG IHDR causes hard fail', () => {
  withTempFixture((rootDir) => {
    addPack(rootDir, 'corrupt', {
      assetBase: './model',
      parts: [{ name: 'bad.png', rawBuffer: Buffer.from('not-a-valid-png-file-header') }],
    });

    const result = evaluatePerfBudget(rootDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {},
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === 'CORRUPT_PNG_IHDR'));
  });
});

test('valid .webp part in rig.json is not banned and passes cleanly', () => {
  withTempFixture((rootDir) => {
    addPack(rootDir, 'webp-pack', {
      assetBase: './model',
      parts: [
        { name: 'body.png', width: 512, height: 512 },
        { name: 'hair.webp' },
      ],
    });

    const result = evaluatePerfBudget(rootDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {},
    });
    assert.equal(result.ok, true);
    assert.equal(result.errors.length, 0);
    assert.equal(result.warnings.length, 0);
    assert.equal(result.packs[0].skippedNonPngCount, 1);
  });
});

test('escaping part.src (../outside.png) causes hard fail', () => {
  withTempFixture((rootDir) => {
    writeFile(rootDir, 'outside.png', makePngHeader(128, 128));
    addPack(rootDir, 'escape-part', {
      assetBase: './model',
      parts: [{ id: 'escape', src: '../outside.png', missing: true }],
    });

    const result = evaluatePerfBudget(rootDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {},
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === 'PART_PATH_OUTSIDE_PUBLIC'));
  });
});

test('escaping assetBase (../outside) causes hard fail', () => {
  withTempFixture((rootDir) => {
    writeFile(
      rootDir,
      'outside/rig.json',
      JSON.stringify({ schema: 2, parts: [] }, null, 2)
    );
    writeFile(
      rootDir,
      'src/characters/escape-base/pack.json',
      JSON.stringify({ id: 'escape-base', assetBase: '../outside', license: 'MIT' }, null, 2)
    );

    const result = evaluatePerfBudget(rootDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {},
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === 'RIG_PATH_OUTSIDE_PUBLIC'));
  });
});

function trySymlinkFile(target, linkPath, t) {
  try {
    fs.symlinkSync(target, linkPath);
    return true;
  } catch (err) {
    if (err?.code === 'EPERM' && process.platform === 'win32') {
      t.skip('Creating file symlinks requires Developer Mode or administrator privileges on Windows');
      return false;
    }
    throw err;
  }
}

test('symlinked part or rig escaping public/ causes hard fail via realpath containment', (t) => {
  withTempFixture((rootDir) => {
    writeFile(rootDir, 'outside.png', makePngHeader(128, 128));
    writeFile(
      rootDir,
      'outside-rig/rig.json',
      JSON.stringify({ schema: 2, parts: [] }, null, 2)
    );

    addPack(rootDir, 'symlink-part', {
      assetBase: './model',
      parts: [{ name: 'link.png', missing: true }],
    });
    const partLinkPath = path.join(rootDir, 'public', 'model', 'parts', 'link.png');
    fs.mkdirSync(path.dirname(partLinkPath), { recursive: true });
    if (!trySymlinkFile(path.join(rootDir, 'outside.png'), partLinkPath, t)) return;

    writeFile(
      rootDir,
      'src/characters/symlink-rig/pack.json',
      JSON.stringify({ id: 'symlink-rig', assetBase: './characters/symlink-rig', license: 'MIT' }, null, 2)
    );
    const rigLinkPath = path.join(rootDir, 'public', 'characters', 'symlink-rig', 'rig.json');
    fs.mkdirSync(path.dirname(rigLinkPath), { recursive: true });
    if (!trySymlinkFile(path.join(rootDir, 'outside-rig', 'rig.json'), rigLinkPath, t)) return;

    const result = evaluatePerfBudget(rootDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {},
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === 'PART_PATH_OUTSIDE_PUBLIC' && e.packId === 'symlink-part'));
    assert.ok(result.errors.some((e) => e.code === 'RIG_PATH_OUTSIDE_PUBLIC' && e.packId === 'symlink-rig'));
  });
});
