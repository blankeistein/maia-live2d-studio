import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import {
  assertExactRgbaMatch,
  optimizeDist,
  parsePam,
  resolveBinary,
  scanPngChunks,
} from '../scripts/deploy/optimize-dist.mjs';
import { assertValidCloudflareHeaders } from '../scripts/deploy/cfHeaders.mjs';
import { resolvePartDownloadHref } from '../src/utils/optimizedPartSrc.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OPTIMIZE_SCRIPT = path.join(REPO_ROOT, 'scripts', 'deploy', 'optimize-dist.mjs');
const PUBLIC_HEADERS_PATH = path.join(REPO_ROOT, 'public', '_headers');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function injectChunkBeforeIdat(pngBuffer, type, data) {
  let offset = 8;
  while (offset + 8 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const chunkType = pngBuffer.toString('ascii', offset + 4, offset + 8);
    if (chunkType === 'IDAT') {
      return Buffer.concat([
        pngBuffer.subarray(0, offset),
        makePngChunk(type, data),
        pngBuffer.subarray(offset),
      ]);
    }
    offset += 12 + length;
  }
  throw new Error('IDAT chunk not found');
}

function createSyntheticRgbaPng(width, height, pixelFn) {
  const png = new PNG({ width, height, colorType: 6 });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelFn(x, y);
      const idx = (y * width + x) * 4;
      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = a;
    }
  }
  return PNG.sync.write(png, { colorType: 6 });
}

function createSyntheticRgbPng(width, height, pixelFn) {
  const png = new PNG({ width, height, colorType: 2, inputHasAlpha: false });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelFn(x, y);
      const idx = (y * width + x) * 4;
      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = 255;
    }
  }
  return PNG.sync.write(png, { colorType: 2 });
}

function makePamBuffer(width, height, depth, pixels) {
  const tupltype = depth === 4 ? 'RGB_ALPHA' : 'RGB';
  const header = Buffer.from(
    `P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH ${depth}\nMAXVAL 255\nTUPLTYPE ${tupltype}\nENDHDR\n`,
    'ascii',
  );
  return Buffer.concat([header, Buffer.from(pixels)]);
}

function writeExecutableMock(dir, baseName, jsBody) {
  const jsPath = path.join(dir, `${baseName}.mjs`);
  fs.writeFileSync(jsPath, `#!/usr/bin/env node\n${jsBody}\n`, 'utf8');
  if (process.platform === 'win32') {
    const cmdPath = path.join(dir, `${baseName}.cmd`);
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, 'utf8');
    return cmdPath;
  }
  fs.chmodSync(jsPath, 0o755);
  return jsPath;
}

function snapshotDist(dir, base = dir, out = new Map()) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      snapshotDist(full, base, out);
    } else if (entry.isFile()) {
      const rel = path.relative(base, full).split(path.sep).join('/');
      const hash = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      out.set(rel, hash);
    }
  }
  return out;
}

function writeFileEnsureDir(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function hasRealLibwebp() {
  try {
    resolveBinary('CWEBP', 'cwebp', process.env);
    resolveBinary('DWEBP', 'dwebp', process.env);
    return true;
  } catch {
    return false;
  }
}

test('resolveBinary fails loudly when libwebp binary is absent (no silent fallback)', () => {
  assert.throws(
    () => resolveBinary('CWEBP', 'cwebp', { PATH: '' }),
    /Required libwebp binary "cwebp" was not found/,
  );
  assert.throws(
    () => resolveBinary('DWEBP', 'dwebp', { DWEBP: '/nonexistent/path/to/dwebp', PATH: process.env.PATH }),
    /Configured DWEBP=/,
  );
});

test('CLI exits non-zero with clear error when cwebp/dwebp are missing from PATH', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-dist-cli-miss-'));
  try {
    writeFileEnsureDir(path.join(tmpDir, 'model', 'rig.json'), JSON.stringify({ parts: [] }));
    assert.throws(
      () =>
        execFileSync(process.execPath, [OPTIMIZE_SCRIPT, tmpDir], {
          env: { PATH: '' },
          stdio: 'pipe',
        }),
      (err) => {
        assert.notEqual(err.status, 0);
        assert.match(String(err.stderr), /cwebp|dwebp/i);
        return true;
      },
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('scanPngChunks blocks iCCP, gAMA, cHRM, cICP and allows sRGB and sBIT', () => {
  const basePng = createSyntheticRgbaPng(4, 4, () => [10, 20, 30, 255]);
  assert.deepEqual(scanPngChunks(basePng).forbiddenChunks, []);

  // sRGB and sBIT are permitted.
  const withAllowed = injectChunkBeforeIdat(
    injectChunkBeforeIdat(basePng, 'sRGB', Buffer.from([0])),
    'sBIT',
    Buffer.from([8, 8, 8, 8]),
  );
  const allowedScan = scanPngChunks(withAllowed);
  assert.ok(allowedScan.chunks.includes('sRGB'));
  assert.ok(allowedScan.chunks.includes('sBIT'));
  assert.deepEqual(allowedScan.forbiddenChunks, []);

  // Each forbidden color-profile chunk must be caught.
  for (const [chunkType, payload] of [
    ['iCCP', Buffer.from('ICC\0\0x')],
    ['gAMA', Buffer.from([0, 0, 0xb1, 0x8f])],
    ['cHRM', Buffer.alloc(32)],
    ['cICP', Buffer.from([1, 13, 0, 1])],
  ]) {
    const mutated = injectChunkBeforeIdat(basePng, chunkType, payload);
    assert.deepEqual(scanPngChunks(mutated).forbiddenChunks, [chunkType]);
  }
});

test('parsePam parses both 4-channel RGB_ALPHA and 3-channel RGB PAM outputs', () => {
  const pam4 = makePamBuffer(2, 1, 4, [11, 22, 33, 44, 55, 66, 77, 0]);
  const parsed4 = parsePam(pam4);
  assert.equal(parsed4.width, 2);
  assert.equal(parsed4.height, 1);
  assert.deepEqual([...parsed4.rgba], [11, 22, 33, 44, 55, 66, 77, 0]);

  const pam3 = makePamBuffer(2, 1, 3, [10, 20, 30, 40, 50, 60]);
  const parsed3 = parsePam(pam3);
  assert.equal(parsed3.width, 2);
  assert.equal(parsed3.height, 1);
  assert.deepEqual([...parsed3.rgba], [10, 20, 30, 255, 40, 50, 60, 255]);

  assert.throws(() => parsePam(Buffer.from('P6\n10 10\n255\n0123456789')), /Invalid PAM magic/);
});

test('assertExactRgbaMatch catches 1-byte mismatches including RGB where alpha === 0', () => {
  const expected = { width: 2, height: 1, data: Buffer.from([10, 20, 30, 255, 123, 45, 67, 0]) };
  const exact = { width: 2, height: 1, rgba: Buffer.from([10, 20, 30, 255, 123, 45, 67, 0]) };
  assert.doesNotThrow(() => assertExactRgbaMatch(expected, exact, 'part.png'));

  // Zeroed RGB on a transparent pixel (what happens if -exact is omitted!) MUST fail.
  const transparentRgbCorrupted = { width: 2, height: 1, rgba: Buffer.from([10, 20, 30, 255, 0, 0, 0, 0]) };
  assert.throws(
    () => assertExactRgbaMatch(expected, transparentRgbCorrupted, 'part.png'),
    /pixel \(1, 0\).*\[123,45,67,0\] != decoded \[0,0,0,0\]/,
  );

  // Dimension mismatch MUST fail.
  const wrongDim = { width: 1, height: 2, rgba: Buffer.from(exact.rgba) };
  assert.throws(() => assertExactRgbaMatch(expected, wrongDim, 'part.png'), /dimension mismatch/i);
});

test('resolvePartDownloadHref restores original .png href ONLY for anchored ./assets/opt/<rel>.<sha8>.webp paths', () => {
  assert.equal(
    resolvePartDownloadHref('./assets/opt/model/parts/face.1234abcd.webp'),
    './model/parts/face.png',
  );
  assert.equal(
    resolvePartDownloadHref('./assets/opt/characters/seria/parts/face_base.00ff11aa.webp'),
    './characters/seria/parts/face_base.png',
  );
  assert.equal(
    resolvePartDownloadHref('./assets/opt/characters/ai-claude-work/parts/face-base.12345678.webp'),
    './characters/ai-claude-work/parts/face-base.png',
  );
  assert.equal(
    resolvePartDownloadHref('./assets/opt/a.1234abcd.webp'),
    './a.png',
  );

  // Non-matching, unanchored, traversal, and malformed local/remote URLs MUST remain untouched.
  const untouched = [
    './model/parts/face.png',
    './foo.webp',
    './assets/opt/model/parts/face.webp',
    './assets/opt/model/parts/face.1234abc.webp',
    './assets/opt/model/parts/face.1234ABCD.webp',
    './assets/opt/model/parts/face.1234abcd.webp?v=1',
    'https://raw.githubusercontent.com/org/repo/main/parts/face.webp',
    'https://cdn.jsdelivr.net/gh/org/repo@abc/assets/opt/model/parts/face.1234abcd.webp',
    'https://cdn.example/./assets/opt/a.1234abcd.webp',
    'prefix./assets/opt/a.1234abcd.webp',
    './assets/opt/../etc/passwd.12345678.webp',
    './assets/opt/model/../etc/passwd.12345678.webp',
    './assets/opt/./model/face.12345678.webp',
    './assets/opt/..12345678.webp',
    './assets/opt/...12345678.webp',
    './assets/opt//evil.com/x.12345678.webp',
    './assets/opt/model//face.12345678.webp',
    './assets/opt/..\\..\\secret.12345678.webp',
  ];
  for (const url of untouched) {
    assert.equal(resolvePartDownloadHref(url), url, `Must not rewrite "${url}"`);
  }
});

test('optimizeDist end-to-end pipeline with deterministic mock libwebp enforces layout, gates, immutability, and idempotency', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-dist-e2e-'));
  try {
    const distDir = path.join(tmpRoot, 'dist');
    const binDir = path.join(tmpRoot, 'bin');
    fs.mkdirSync(binDir, { recursive: true });

    // Create synthetic PNGs: two larger multi-color PNGs that compress smaller (face.png, eye.png), plus tiny.png kept as PNG.
    const facePng = createSyntheticRgbaPng(32, 32, (x, y) => [
      (x * 37 + y * 13) % 256,
      (y * 53 + x * 7) % 256,
      ((x ^ y) * 19) % 256,
      x === 0 && y === 0 ? 0 : 255,
    ]);
    const tinyPng = createSyntheticRgbaPng(2, 2, () => [255, 0, 0, 255]);
    const charPng = createSyntheticRgbaPng(32, 32, (x, y) => [
      (x * 29 + y * 41) % 256,
      (y * 17 + x * 61) % 256,
      ((x + y * 3) * 23) % 256,
      180,
    ]);

    writeFileEnsureDir(path.join(distDir, 'model', 'parts', 'face.png'), facePng);
    writeFileEnsureDir(path.join(distDir, 'model', 'parts', 'tiny.png'), tinyPng);
    writeFileEnsureDir(path.join(distDir, 'model', 'parts', 'already.webp'), Buffer.from('FAKEWEBP'));
    writeFileEnsureDir(path.join(distDir, 'characters', 'alpha', 'parts', 'eye.png'), charPng);
    writeFileEnsureDir(path.join(distDir, '_headers'), fs.readFileSync(PUBLIC_HEADERS_PATH, 'utf8'));
    writeFileEnsureDir(path.join(distDir, 'downloads', 'langcore-source.zip'), Buffer.from('ZIP_BYTES_IMMUTABLE'));
    writeFileEnsureDir(path.join(distDir, 'downloads', 'README.txt'), 'README immutable\n');
    // Put a decoy rig.json inside downloads/ to prove downloads/** is never scanned or touched.
    writeFileEnsureDir(
      path.join(distDir, 'downloads', 'rig.json'),
      JSON.stringify({ parts: [{ id: 'decoy', src: './downloads/missing.png' }] }),
    );

    writeFileEnsureDir(
      path.join(distDir, 'model', 'rig.json'),
      JSON.stringify(
        {
          parts: [
            { id: 'face', src: './model/parts/face.png' },
            { id: 'tiny', src: './model/parts/tiny.png' },
            { id: 'already_webp', src: './model/parts/already.webp' },
            { id: 'remote', src: 'https://raw.githubusercontent.com/example/repo/main/parts/remote.webp' },
          ],
        },
        null,
        2,
      ),
    );
    writeFileEnsureDir(
      path.join(distDir, 'characters', 'alpha', 'rig.json'),
      JSON.stringify({ parts: [{ id: 'eye', src: './characters/alpha/parts/eye.png' }] }, null, 2),
    );

    // Mock cwebp: verifies flags (-lossless -exact -z <N> -metadata none -quiet, NO -mt!),
    // stores original PNG path in a compact or oversized mock payload so we test both useWebp=true and useWebp=false.
    const mockCwebp = writeExecutableMock(
      binDir,
      'cwebp',
      `
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
if (args.includes('-mt')) { console.error('Forbidden -mt flag'); process.exit(2); }
if (!args.includes('-lossless') || !args.includes('-exact') || !args.includes('-metadata')) {
  console.error('Missing required flags:', args);
  process.exit(2);
}
const outIdx = args.indexOf('-o');
const inPath = args[outIdx - 1];
const outPath = args[outIdx + 1];
const tag = Buffer.from(JSON.stringify({ inPath }));
if (path.basename(inPath) === 'tiny.png') {
  // Make output larger than PNG so optimizer must keep original .png!
  const pad = Buffer.alloc(fs.statSync(inPath).size + 64, 0x41);
  fs.writeFileSync(outPath, Buffer.concat([tag, Buffer.from('\\n'), pad]));
} else {
  // Compact mock payload smaller than synthetic PNG.
  fs.writeFileSync(outPath, tag);
}
`,
    );

    // Mock dwebp: reads mock payload, decodes source PNG via pngjs from repo node_modules, emits PAM P7 RGBA.
    const mockDwebp = writeExecutableMock(
      binDir,
      'dwebp',
      `
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(${JSON.stringify(path.join(REPO_ROOT, 'package.json'))});
const { PNG } = require('pngjs');
const args = process.argv.slice(2);
const inPath = args[0];
const raw = fs.readFileSync(inPath, 'utf8').split('\\n')[0];
const { inPath: srcPng } = JSON.parse(raw);
const decoded = PNG.sync.read(fs.readFileSync(srcPng));
if (process.env.MOCK_CORRUPT_TRANSPARENT_RGB === '1') {
  decoded.data[0] = (decoded.data[0] + 1) & 0xff;
}
const header = Buffer.from(
  \`P7\\nWIDTH \${decoded.width}\\nHEIGHT \${decoded.height}\\nDEPTH 4\\nMAXVAL 255\\nTUPLTYPE RGB_ALPHA\\nENDHDR\\n\`,
  'ascii',
);
process.stdout.write(Buffer.concat([header, decoded.data]));
`,
    );

    // First verify RGBA mismatch aborts cleanly without rewriting rig.json!
    await assert.rejects(
      () =>
        optimizeDist({
          distDir,
          cwebp: mockCwebp,
          dwebp: mockDwebp,
          effort: 7,
          concurrency: 2,
          env: { ...process.env, MOCK_CORRUPT_TRANSPARENT_RGB: '1' },
        }),
      /Byte-exact RGBA verification failed/,
    );
    // Rig must remain untouched after failed verification.
    const rigAfterAbort = JSON.parse(fs.readFileSync(path.join(distDir, 'model', 'rig.json'), 'utf8'));
    assert.equal(rigAfterAbort.parts[0].src, './model/parts/face.png');

    // Now run valid optimization pass.
    const summary1 = await optimizeDist({
      distDir,
      cwebp: mockCwebp,
      dwebp: mockDwebp,
      effort: 8,
      concurrency: 2,
    });

    assert.equal(summary1.rigsDiscovered, 2);
    assert.equal(summary1.rigsRewritten, 2);
    assert.equal(summary1.uniquePngsProcessed, 3);
    assert.equal(summary1.optimizedCount, 2);
    assert.equal(summary1.keptPngCount, 1);
    assert.equal(summary1.skippedNonPngOrRemote, 2);
    assert.equal(summary1.rgbaVerifiedCount, 3);
    assert.equal(summary1.rgbaMismatchCount, 0);

    const modelRig = JSON.parse(fs.readFileSync(path.join(distDir, 'model', 'rig.json'), 'utf8'));
    assert.match(modelRig.parts[0].src, /^\.\/assets\/opt\/model\/parts\/face\.[0-9a-f]{8}\.webp$/);
    assert.equal(modelRig.parts[1].src, './model/parts/tiny.png', 'Larger WebP must keep original .png src');
    assert.equal(modelRig.parts[2].src, './model/parts/already.webp', 'Existing .webp must stay untouched');
    assert.equal(
      modelRig.parts[3].src,
      'https://raw.githubusercontent.com/example/repo/main/parts/remote.webp',
      'Remote URL must stay untouched',
    );

    const charRig = JSON.parse(fs.readFileSync(path.join(distDir, 'characters', 'alpha', 'rig.json'), 'utf8'));
    assert.match(charRig.parts[0].src, /^\.\/assets\/opt\/characters\/alpha\/parts\/eye\.[0-9a-f]{8}\.webp$/);

    // Original PNGs must still exist untouched for PartPreviewModal download restoration.
    assert.ok(fs.readFileSync(path.join(distDir, 'model', 'parts', 'face.png')).equals(facePng));
    assert.ok(fs.readFileSync(path.join(distDir, 'characters', 'alpha', 'parts', 'eye.png')).equals(charPng));

    // dist/_headers must remain valid under Cloudflare merge-semantics validator.
    assertValidCloudflareHeaders(fs.readFileSync(path.join(distDir, '_headers'), 'utf8'));

    // Re-running optimizeDist on already-optimized dist/ MUST be byte-for-byte idempotent.
    const snapBeforeSecondRun = snapshotDist(distDir);
    const summary2 = await optimizeDist({
      distDir,
      cwebp: mockCwebp,
      dwebp: mockDwebp,
      effort: 8,
      concurrency: 2,
    });
    const snapAfterSecondRun = snapshotDist(distDir);
    assert.equal(summary2.rigsRewritten, 0);
    assert.deepEqual([...snapAfterSecondRun.entries()], [...snapBeforeSecondRun.entries()]);

    // Verify color profile hard gate aborts when a PNG contains iCCP.
    const iccpPng = injectChunkBeforeIdat(facePng, 'iCCP', Buffer.from('sRGB\0\0x'));
    writeFileEnsureDir(path.join(distDir, 'model', 'parts', 'bad_icc.png'), iccpPng);
    modelRig.parts.push({ id: 'bad_icc', src: './model/parts/bad_icc.png' });
    fs.writeFileSync(path.join(distDir, 'model', 'rig.json'), JSON.stringify(modelRig, null, 2));

    await assert.rejects(
      () => optimizeDist({ distDir, cwebp: mockCwebp, dwebp: mockDwebp, effort: 8, concurrency: 2 }),
      /Color profile hard gate failed[\s\S]*bad_icc\.png: iCCP/,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('optimizeDist post-condition rejects missing/0-byte local assets, rejects symlink escapes, and strips query/hash', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-dist-hardening-'));
  try {
    const distDir = path.join(tmpRoot, 'dist');
    const binDir = path.join(tmpRoot, 'bin');
    fs.mkdirSync(binDir, { recursive: true });

    const noopCwebp = writeExecutableMock(binDir, 'cwebp', 'process.exit(0);');
    const noopDwebp = writeExecutableMock(binDir, 'dwebp', 'process.exit(0);');
    const samplePng = createSyntheticRgbaPng(4, 4, () => [10, 20, 30, 255]);

    writeFileEnsureDir(path.join(distDir, '_headers'), fs.readFileSync(PUBLIC_HEADERS_PATH, 'utf8'));

    // 1. Missing non-PNG local asset MUST abort in post-condition (kills M4).
    writeFileEnsureDir(
      path.join(distDir, 'model', 'rig.json'),
      JSON.stringify({ parts: [{ id: 'missing_webp', src: './model/parts/missing.webp' }] }),
    );
    await assert.rejects(
      () => optimizeDist({ distDir, cwebp: noopCwebp, dwebp: noopDwebp }),
      /Post-condition failed[\s\S]*missing\.webp[\s\S]*does not exist/,
    );

    // 2. 0-byte non-PNG local asset MUST abort in post-condition.
    writeFileEnsureDir(path.join(distDir, 'model', 'parts', 'empty.webp'), Buffer.alloc(0));
    writeFileEnsureDir(
      path.join(distDir, 'model', 'rig.json'),
      JSON.stringify({ parts: [{ id: 'empty_webp', src: './model/parts/empty.webp' }] }),
    );
    await assert.rejects(
      () => optimizeDist({ distDir, cwebp: noopCwebp, dwebp: noopDwebp }),
      /Post-condition failed[\s\S]*empty\.webp[\s\S]*not a non-empty file/,
    );

    // 3. Symlink inside dist/ pointing outside dist/ MUST be rejected (both PNG and non-PNG).
    const outsidePng = path.join(tmpRoot, 'outside.png');
    const outsideWebp = path.join(tmpRoot, 'outside.webp');
    fs.writeFileSync(outsidePng, samplePng);
    fs.writeFileSync(outsideWebp, Buffer.from('OUTSIDE_WEBP'));
    let symlinksCreated = false;
    try {
      fs.symlinkSync(outsidePng, path.join(distDir, 'model', 'parts', 'escape.png'));
      fs.symlinkSync(outsideWebp, path.join(distDir, 'model', 'parts', 'escape.webp'));
      symlinksCreated = true;
    } catch (err) {
      if (!(err?.code === 'EPERM' && process.platform === 'win32')) throw err;
    }

    if (symlinksCreated) {
      writeFileEnsureDir(
        path.join(distDir, 'model', 'rig.json'),
        JSON.stringify({ parts: [{ id: 'escape_png', src: './model/parts/escape.png' }] }),
      );
      await assert.rejects(
        () => optimizeDist({ distDir, cwebp: noopCwebp, dwebp: noopDwebp }),
        /escapes dist root/i,
      );

      writeFileEnsureDir(
        path.join(distDir, 'model', 'rig.json'),
        JSON.stringify({ parts: [{ id: 'escape_webp', src: './model/parts/escape.webp' }] }),
      );
      await assert.rejects(
        () => optimizeDist({ distDir, cwebp: noopCwebp, dwebp: noopDwebp }),
        /escapes dist root/i,
      );
    }

    // 4. Existing local asset with ?query or #hash MUST pass post-condition statSync.
    writeFileEnsureDir(path.join(distDir, 'model', 'parts', 'q.png'), samplePng);
    writeFileEnsureDir(
      path.join(distDir, 'model', 'rig.json'),
      JSON.stringify({
        parts: [
          { id: 'query_png', src: './model/parts/q.png?v=1' },
          { id: 'hash_png', src: './model/parts/q.png#frag' },
        ],
      }),
    );
    const summary = await optimizeDist({ distDir, cwebp: noopCwebp, dwebp: noopDwebp });
    assert.equal(summary.skippedNonPngOrRemote, 2);
    assert.equal(summary.verifiedLocalRefs, 2);
    assert.equal(summary.rigsRewritten, 0);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test(
  'optimizeDist real libwebp integration preserves exact RGBA (incl. alpha=0 RGB) and 3-channel RGB PNGs',
  { skip: !hasRealLibwebp() && 'cwebp/dwebp not available in PATH or CWEBP/DWEBP env' },
  async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-dist-real-webp-'));
    try {
      const distDir = path.join(tmpRoot, 'dist');

      // 64x64 RGBA PNG with sRGB + sBIT chunks, gradients, semi-transparent edges, AND non-zero RGB under alpha === 0.
      const rgbaBase = createSyntheticRgbaPng(64, 64, (x, y) => {
        if (x < 16 && y < 16) return [201, 77, 33, 0];
        if (x < 32 && y < 32) return [120, 180, 240, 128];
        return [(x * 4) % 256, (y * 4) % 256, 200, 255];
      });
      const rgbaWithAllowed = injectChunkBeforeIdat(
        injectChunkBeforeIdat(rgbaBase, 'sRGB', Buffer.from([0])),
        'sBIT',
        Buffer.from([8, 8, 8, 8]),
      );

      // 64x64 3-channel RGB-only PNG (dwebp -pam emits DEPTH 3 TUPLTYPE RGB).
      const rgbPng = createSyntheticRgbPng(64, 64, (x, y) => [
        (x * 3) % 256,
        (y * 5) % 256,
        ((x + y) * 2) % 256,
      ]);

      writeFileEnsureDir(path.join(distDir, 'model', 'parts', 'rgba_exact.png'), rgbaWithAllowed);
      writeFileEnsureDir(path.join(distDir, 'model', 'parts', 'rgb_opaque.png'), rgbPng);
      writeFileEnsureDir(path.join(distDir, '_headers'), fs.readFileSync(PUBLIC_HEADERS_PATH, 'utf8'));
      writeFileEnsureDir(path.join(distDir, 'downloads', 'langcore-source.zip'), Buffer.from('REAL_ZIP'));
      writeFileEnsureDir(
        path.join(distDir, 'model', 'rig.json'),
        JSON.stringify(
          {
            parts: [
              { id: 'rgba_exact', src: './model/parts/rgba_exact.png' },
              { id: 'rgb_opaque', src: './model/parts/rgb_opaque.png' },
            ],
          },
          null,
          2,
        ),
      );

      const summary = await optimizeDist({ distDir, effort: 8, concurrency: 2 });
      assert.equal(summary.rgbaVerifiedCount, 2);
      assert.equal(summary.rgbaMismatchCount, 0);
      assert.equal(summary.verifiedLocalRefs, 2);

      const rigAfter = JSON.parse(fs.readFileSync(path.join(distDir, 'model', 'rig.json'), 'utf8'));
      for (const part of rigAfter.parts) {
        if (part.src.startsWith('./assets/opt/')) {
          assert.match(part.src, /^\.\/assets\/opt\/model\/parts\/.+\.[0-9a-f]{8}\.webp$/);
          const abs = path.join(distDir, part.src.slice(2));
          assert.ok(fs.existsSync(abs) && fs.statSync(abs).size > 0);
        }
      }

      // Idempotent 2nd run with real libwebp.
      const snap1 = snapshotDist(distDir);
      const summary2 = await optimizeDist({ distDir, effort: 8, concurrency: 2 });
      const snap2 = snapshotDist(distDir);
      assert.equal(summary2.rigsRewritten, 0);
      assert.deepEqual([...snap2.entries()], [...snap1.entries()]);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  },
);
