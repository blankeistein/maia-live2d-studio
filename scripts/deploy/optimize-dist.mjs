#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PNG } from 'pngjs';

const execFileAsync = promisify(execFile);

export const DEFAULT_EFFORT = 8;
export const FORBIDDEN_PNG_CHUNKS = new Set(['iCCP', 'gAMA', 'cHRM', 'cICP']);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_DWEBP_BUFFER_BYTES = 256 * 1024 * 1024;
const REMOTE_OR_DATA_SRC_RE = /^(?:https?:|data:|blob:|\/\/)/i;

function isExecutableFile(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function execBinary(binPath, args, options) {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath)) {
    const comspec = options.env?.ComSpec || process.env.ComSpec || 'cmd.exe';
    const quoteCmd = (value) => `"${String(value).replace(/"/g, '""')}"`;
    const commandLine = [binPath, ...args].map(quoteCmd).join(' ');
    return execFileAsync(comspec, ['/d', '/s', '/c', `"${commandLine}"`], {
      ...options,
      windowsVerbatimArguments: true,
    });
  }
  return execFileAsync(binPath, args, options);
}

export function resolveBinary(envVarName, binaryName, env = process.env) {
  const isWin = process.platform === 'win32';
  const hasExeExt = (name) => /\.(exe|cmd|bat)$/i.test(name);
  const override = env[envVarName];
  if (override !== undefined && override.trim() !== '') {
    const candidate = override.trim();
    const candidates = isWin && !hasExeExt(candidate) ? [candidate, `${candidate}.exe`] : [candidate];
    const matched = candidates.find((p) => isExecutableFile(p));
    if (!matched) {
      throw new Error(
        `Configured ${envVarName}="${candidate}" does not point to an executable binary. ` +
          `Install libwebp (e.g. apt-get install webp / brew install webp) or fix ${envVarName}.`,
      );
    }
    return matched;
  }

  const pathEnv = env.PATH ?? (isWin ? env.Path : undefined) ?? '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const names = isWin && !hasExeExt(binaryName)
    ? [`${binaryName}.exe`, `${binaryName}.cmd`, binaryName]
    : [binaryName];

  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }

  throw new Error(
    `Required libwebp binary "${binaryName}" was not found in PATH (and ${envVarName} is not set). ` +
      `Install libwebp (e.g. apt-get install -y --no-install-recommends webp) or set ${envVarName}. No fallback encoder is permitted.`,
  );
}

export function scanPngChunks(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }

  const chunks = [];
  const forbiddenChunks = [];
  let offset = 8;
  let sawIend = false;

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const nextOffset = offset + 12 + length;
    if (nextOffset > buffer.length) {
      throw new Error(`Truncated PNG chunk "${type}" at byte ${offset}`);
    }
    chunks.push(type);
    if (FORBIDDEN_PNG_CHUNKS.has(type)) {
      forbiddenChunks.push(type);
    }
    offset = nextOffset;
    if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }

  if (!sawIend) {
    throw new Error('Malformed PNG: missing IEND chunk');
  }

  return { chunks, forbiddenChunks };
}

export function parsePam(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) {
    throw new Error('Invalid PAM output: buffer too small');
  }

  let cursor = 0;
  function readLine() {
    if (cursor >= buffer.length) return null;
    const nl = buffer.indexOf(0x0a, cursor);
    if (nl === -1) return null;
    const line = buffer.toString('ascii', cursor, nl).replace(/\r$/, '');
    cursor = nl + 1;
    return line;
  }

  const magic = readLine();
  if (magic !== 'P7') {
    throw new Error(`Invalid PAM magic "${magic ?? ''}" (expected "P7")`);
  }

  let width = 0;
  let height = 0;
  let depth = 0;
  let maxval = 0;
  let tupltype = '';
  let sawEndhdr = false;

  while (true) {
    const line = readLine();
    if (line === null) {
      throw new Error('Invalid PAM header: unexpected EOF before ENDHDR');
    }
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed === 'ENDHDR') {
      sawEndhdr = true;
      break;
    }
    const spaceIdx = trimmed.indexOf(' ');
    if (spaceIdx === -1) continue;
    const key = trimmed.slice(0, spaceIdx);
    const val = trimmed.slice(spaceIdx + 1).trim();
    if (key === 'WIDTH') width = Number.parseInt(val, 10);
    else if (key === 'HEIGHT') height = Number.parseInt(val, 10);
    else if (key === 'DEPTH') depth = Number.parseInt(val, 10);
    else if (key === 'MAXVAL') maxval = Number.parseInt(val, 10);
    else if (key === 'TUPLTYPE') tupltype = val;
  }

  if (!sawEndhdr) {
    throw new Error('Invalid PAM header: missing ENDHDR');
  }
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`Invalid PAM dimensions: ${width}x${height}`);
  }
  if (maxval !== 255) {
    throw new Error(`Unsupported PAM MAXVAL: ${maxval} (expected 255)`);
  }
  if (depth !== 3 && depth !== 4) {
    throw new Error(`Unsupported PAM DEPTH: ${depth} (expected 3 or 4)`);
  }
  if (depth === 3 && tupltype && tupltype !== 'RGB') {
    throw new Error(`Unsupported PAM TUPLTYPE "${tupltype}" for DEPTH 3`);
  }
  if (depth === 4 && tupltype && tupltype !== 'RGB_ALPHA') {
    throw new Error(`Unsupported PAM TUPLTYPE "${tupltype}" for DEPTH 4`);
  }

  const pixelCount = width * height;
  const expectedPayloadBytes = pixelCount * depth;
  const payload = buffer.subarray(cursor);
  if (payload.length !== expectedPayloadBytes) {
    throw new Error(
      `PAM payload length mismatch: expected ${expectedPayloadBytes} bytes (${width}x${height}x${depth}), got ${payload.length}`,
    );
  }

  if (depth === 4) {
    return { width, height, depth, rgba: payload };
  }

  const rgba = Buffer.allocUnsafe(pixelCount * 4);
  for (let i = 0, s = 0, d = 0; i < pixelCount; i++, s += 3, d += 4) {
    rgba[d] = payload[s];
    rgba[d + 1] = payload[s + 1];
    rgba[d + 2] = payload[s + 2];
    rgba[d + 3] = 255;
  }
  return { width, height, depth, rgba };
}

export function assertExactRgbaMatch(expected, actual, label) {
  if (expected.width !== actual.width || expected.height !== actual.height) {
    throw new Error(
      `RGBA dimension mismatch for "${label}": PNG is ${expected.width}x${expected.height}, WebP decoded to ${actual.width}x${actual.height}`,
    );
  }
  if (expected.data.length !== actual.rgba.length) {
    throw new Error(
      `RGBA buffer length mismatch for "${label}": PNG has ${expected.data.length} bytes, WebP decoded to ${actual.rgba.length} bytes`,
    );
  }
  if (Buffer.compare(expected.data, actual.rgba) === 0) {
    return;
  }

  const totalPixels = expected.width * expected.height;
  for (let p = 0; p < totalPixels; p++) {
    const i = p * 4;
    if (
      expected.data[i] !== actual.rgba[i] ||
      expected.data[i + 1] !== actual.rgba[i + 1] ||
      expected.data[i + 2] !== actual.rgba[i + 2] ||
      expected.data[i + 3] !== actual.rgba[i + 3]
    ) {
      const x = p % expected.width;
      const y = Math.floor(p / expected.width);
      const expPx = [expected.data[i], expected.data[i + 1], expected.data[i + 2], expected.data[i + 3]];
      const actPx = [actual.rgba[i], actual.rgba[i + 1], actual.rgba[i + 2], actual.rgba[i + 3]];
      throw new Error(
        `Byte-exact RGBA verification failed for "${label}" at pixel (${x}, ${y}): ` +
          `expected [${expPx.join(',')}] != decoded [${actPx.join(',')}]`,
      );
    }
  }
}

export function isLocalPngSrc(src) {
  if (typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (!trimmed || REMOTE_OR_DATA_SRC_RE.test(trimmed)) return false;
  if (trimmed.startsWith('/') || trimmed.includes('..') || trimmed.includes('\\')) return false;
  return /\.png$/i.test(trimmed);
}

export function isLocalAssetSrc(src) {
  if (typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (!trimmed || REMOTE_OR_DATA_SRC_RE.test(trimmed)) return false;
  return true;
}

function resolveInsideDist(distDirAbs, relSrc) {
  const cleaned = relSrc.trim().replace(/^\.\//, '');
  if (!cleaned || cleaned.startsWith('/') || cleaned.includes('..') || cleaned.includes('\\')) {
    throw new Error(`Unsafe local asset path: "${relSrc}"`);
  }
  const absPath = path.resolve(distDirAbs, cleaned);
  if (absPath !== distDirAbs && !absPath.startsWith(distDirAbs + path.sep)) {
    throw new Error(`Asset path escapes dist root: "${relSrc}"`);
  }
  if (fs.existsSync(absPath)) {
    const distReal = fs.realpathSync(distDirAbs);
    const targetReal = fs.realpathSync(absPath);
    if (targetReal !== distReal && !targetReal.startsWith(distReal + path.sep)) {
      throw new Error(`Asset path escapes dist root via symlink: "${relSrc}"`);
    }
  }
  return { relPath: cleaned.split(path.sep).join('/'), absPath };
}

export function discoverRigFiles(distDir) {
  const distDirAbs = path.resolve(distDir);
  const rigs = [];

  const defaultRig = path.join(distDirAbs, 'model', 'rig.json');
  if (fs.existsSync(defaultRig) && fs.statSync(defaultRig).isFile()) {
    rigs.push({ packId: 'langcore', relPath: 'model/rig.json', absPath: defaultRig });
  }

  const charsDir = path.join(distDirAbs, 'characters');
  if (fs.existsSync(charsDir) && fs.statSync(charsDir).isDirectory()) {
    const entries = fs.readdirSync(charsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const rigPath = path.join(charsDir, entry.name, 'rig.json');
      if (fs.existsSync(rigPath) && fs.statSync(rigPath).isFile()) {
        rigs.push({
          packId: entry.name,
          relPath: `characters/${entry.name}/rig.json`,
          absPath: rigPath,
        });
      }
    }
  }

  return rigs;
}

function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function snapshotTreeHashes(dirAbs, baseAbs = dirAbs, out = new Map()) {
  if (!fs.existsSync(dirAbs)) return out;
  const entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      snapshotTreeHashes(full, baseAbs, out);
    } else if (entry.isFile()) {
      const rel = path.relative(baseAbs, full).split(path.sep).join('/');
      out.set(rel, sha256File(full));
    }
  }
  return out;
}

function assertMapEqual(before, after, label) {
  if (before.size !== after.size) {
    throw new Error(`${label} file count changed: before=${before.size}, after=${after.size}`);
  }
  for (const [key, hash] of before) {
    if (after.get(key) !== hash) {
      throw new Error(`${label} content mutated for "${key}" (before=${hash}, after=${after.get(key) ?? 'missing'})`);
    }
  }
}

async function runPool(items, concurrency, worker) {
  let cursor = 0;
  const results = new Array(items.length);
  const workerCount = Math.max(1, Math.min(concurrency, items.length || 1));

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = cursor++;
        if (index >= items.length) break;
        results[index] = await worker(items[index], index);
      }
    }),
  );

  return results;
}

export async function optimizeDist(options = {}) {
  const startedAt = performance.now();
  const env = options.env ?? process.env;
  const distDirAbs = path.resolve(options.distDir ?? 'dist');

  if (!fs.existsSync(distDirAbs) || !fs.statSync(distDirAbs).isDirectory()) {
    throw new Error(`dist directory does not exist: ${distDirAbs}`);
  }

  const effort = options.effort ?? DEFAULT_EFFORT;
  if (!Number.isInteger(effort) || effort < 0 || effort > 9) {
    throw new Error(`Invalid effort "${effort}": expected integer 0..9`);
  }

  const defaultConcurrency = Math.max(1, Math.min(4, os.cpus().length));
  const concurrency = options.concurrency ?? defaultConcurrency;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(`Invalid concurrency "${concurrency}": expected integer >= 1`);
  }

  const cwebpBin = options.cwebp ?? resolveBinary('CWEBP', 'cwebp', env);
  const dwebpBin = options.dwebp ?? resolveBinary('DWEBP', 'dwebp', env);

  // Snapshot immutable files before any mutations.
  const headersPath = path.join(distDirAbs, '_headers');
  const headersHashBefore = fs.existsSync(headersPath) && fs.statSync(headersPath).isFile() ? sha256File(headersPath) : null;
  const downloadsDir = path.join(distDirAbs, 'downloads');
  const downloadsHashesBefore = snapshotTreeHashes(downloadsDir);

  const rigFiles = discoverRigFiles(distDirAbs);
  if (rigFiles.length === 0) {
    throw new Error(`No rig.json files discovered under ${distDirAbs} (expected model/rig.json or characters/*/rig.json)`);
  }

  // Parse all discovered rigs and collect unique local PNG targets.
  const parsedRigs = [];
  const uniquePngs = new Map(); // relPath -> { relPath, absPath }
  let totalPartRefs = 0;
  let skippedNonPngOrRemote = 0;

  for (const rigInfo of rigFiles) {
    const raw = fs.readFileSync(rigInfo.absPath, 'utf8');
    const data = JSON.parse(raw);
    const parts = Array.isArray(data.parts) ? data.parts : [];
    parsedRigs.push({ ...rigInfo, data, parts });

    for (const part of parts) {
      totalPartRefs++;
      const src = part?.src;
      if (!isLocalPngSrc(src)) {
        skippedNonPngOrRemote++;
        continue;
      }
      const resolved = resolveInsideDist(distDirAbs, src);
      if (resolved.relPath.startsWith('downloads/')) {
        throw new Error(`Refusing to optimize file under downloads/: "${src}" in ${rigInfo.relPath}`);
      }
      if (!fs.existsSync(resolved.absPath) || !fs.statSync(resolved.absPath).isFile()) {
        throw new Error(`Referenced PNG does not exist in dist: "${src}" (from ${rigInfo.relPath})`);
      }
      if (!uniquePngs.has(resolved.relPath)) {
        uniquePngs.set(resolved.relPath, resolved);
      }
    }
  }

  // Color profile hard gate: inspect every source PNG before encoding.
  const colorProfileViolations = [];
  const pngWorkList = [...uniquePngs.values()].sort((a, b) => a.relPath.localeCompare(b.relPath));

  for (const item of pngWorkList) {
    const pngBuf = fs.readFileSync(item.absPath);
    const { forbiddenChunks } = scanPngChunks(pngBuf);
    if (forbiddenChunks.length > 0) {
      colorProfileViolations.push({
        file: item.relPath,
        chunks: [...new Set(forbiddenChunks)],
      });
    }
  }

  if (colorProfileViolations.length > 0) {
    const details = colorProfileViolations
      .map((v) => `  - ${v.file}: ${v.chunks.join(', ')}`)
      .join('\n');
    throw new Error(
      `Color profile hard gate failed: forbidden PNG chunks (${[...FORBIDDEN_PNG_CHUNKS].join(', ')}) found in:\n${details}`,
    );
  }

  // Encode + byte-exact RGBA verify in an isolated temp directory.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'optimize-dist-'));
  const resultsByRelPng = new Map();

  try {
    await runPool(pngWorkList, concurrency, async (item, index) => {
      const tmpWebp = path.join(tmpDir, `part-${index}.webp`);
      const pngBuffer = fs.readFileSync(item.absPath);

      await execBinary(
        cwebpBin,
        [
          '-lossless',
          '-exact',
          '-z',
          String(effort),
          '-metadata',
          'none',
          '-quiet',
          item.absPath,
          '-o',
          tmpWebp,
        ],
        { env },
      );

      const webpBuffer = fs.readFileSync(tmpWebp);
      const { stdout: pamBuffer } = await execBinary(dwebpBin, [tmpWebp, '-pam', '-o', '-'], {
        encoding: 'buffer',
        maxBuffer: MAX_DWEBP_BUFFER_BYTES,
        env,
      });

      // Remove temp file promptly to keep tmp usage small.
      fs.unlinkSync(tmpWebp);

      const pngDecoded = PNG.sync.read(pngBuffer);
      const pamDecoded = parsePam(pamBuffer);
      assertExactRgbaMatch(pngDecoded, pamDecoded, item.relPath);

      const sha8 = sha256Buffer(webpBuffer).slice(0, 8);
      const relWithoutExt = item.relPath.replace(/\.png$/i, '');
      const optRelPath = `assets/opt/${relWithoutExt}.${sha8}.webp`;
      const useWebp = webpBuffer.length < pngBuffer.length;

      resultsByRelPng.set(item.relPath, {
        relPng: item.relPath,
        pngBytes: pngBuffer.length,
        webpBytes: webpBuffer.length,
        effectiveBytes: useWebp ? webpBuffer.length : pngBuffer.length,
        sha8,
        optRelPath,
        optSrc: `./${optRelPath}`,
        useWebp,
        webpBuffer: useWebp ? webpBuffer : null,
      });
    });

    // Write verified smaller WebP assets under dist/assets/opt/<rel>.<sha8>.webp.
    for (const entry of resultsByRelPng.values()) {
      if (!entry.useWebp || !entry.webpBuffer) continue;
      const outAbs = path.join(distDirAbs, entry.optRelPath);
      fs.mkdirSync(path.dirname(outAbs), { recursive: true });
      if (!fs.existsSync(outAbs) || !fs.readFileSync(outAbs).equals(entry.webpBuffer)) {
        fs.writeFileSync(outAbs, entry.webpBuffer);
      }
      entry.webpBuffer = null;
    }

    // Rewrite rig.json files ONLY when at least one part src changes.
    let rigsRewritten = 0;
    const perPack = {};

    for (const rig of parsedRigs) {
      let changed = false;
      let packPngBytes = 0;
      let packEffectiveBytes = 0;
      let packOptimizedCount = 0;
      let packKeptPngCount = 0;
      let packSkippedCount = 0;

      for (const part of rig.parts) {
        if (!isLocalPngSrc(part?.src)) {
          packSkippedCount++;
          continue;
        }
        const { relPath } = resolveInsideDist(distDirAbs, part.src);
        const res = resultsByRelPng.get(relPath);
        if (!res) continue;

        packPngBytes += res.pngBytes;
        packEffectiveBytes += res.effectiveBytes;
        if (res.useWebp) {
          if (part.src !== res.optSrc) {
            part.src = res.optSrc;
            changed = true;
          }
          packOptimizedCount++;
        } else {
          packKeptPngCount++;
        }
      }

      if (changed) {
        fs.writeFileSync(rig.absPath, `${JSON.stringify(rig.data, null, 2)}\n`, 'utf8');
        rigsRewritten++;
      }

      const savedBytes = packPngBytes - packEffectiveBytes;
      perPack[rig.packId] = {
        rigPath: rig.relPath,
        partsTotal: rig.parts.length,
        optimizedCount: packOptimizedCount,
        keptPngCount: packKeptPngCount,
        skippedCount: packSkippedCount,
        pngBytes: packPngBytes,
        effectiveBytes: packEffectiveBytes,
        savedBytes,
        savedPct: packPngBytes > 0 ? Number(((savedBytes / packPngBytes) * 100).toFixed(2)) : 0,
      };
    }

    // Hard post-condition (a): verify EVERY local part src in EVERY dist rig.json resolves to an existing non-empty file inside dist/.
    let verifiedLocalRefs = 0;
    for (const rig of rigFiles) {
      const diskRig = JSON.parse(fs.readFileSync(rig.absPath, 'utf8'));
      const parts = Array.isArray(diskRig.parts) ? diskRig.parts : [];
      for (const part of parts) {
        if (!isLocalAssetSrc(part?.src)) continue;
        const cleanSrc = part.src.trim().split(/[?#]/, 1)[0];
        const { absPath } = resolveInsideDist(distDirAbs, cleanSrc);
        let st;
        try {
          st = fs.statSync(absPath);
        } catch {
          throw new Error(
            `Post-condition failed: part "${part.id}" src "${part.src}" in ${rig.relPath} does not exist in dist/`,
          );
        }
        if (!st.isFile() || st.size <= 0) {
          throw new Error(
            `Post-condition failed: part "${part.id}" src "${part.src}" in ${rig.relPath} is not a non-empty file`,
          );
        }
        verifiedLocalRefs++;
      }
    }

    // Hard post-condition (b): verify dist/_headers and dist/downloads/** are byte-identical before vs after.
    const headersHashAfter = fs.existsSync(headersPath) && fs.statSync(headersPath).isFile() ? sha256File(headersPath) : null;
    if (headersHashBefore !== headersHashAfter) {
      throw new Error(`Post-condition failed: dist/_headers mutated (before=${headersHashBefore}, after=${headersHashAfter})`);
    }
    const downloadsHashesAfter = snapshotTreeHashes(downloadsDir);
    assertMapEqual(downloadsHashesBefore, downloadsHashesAfter, 'dist/downloads');

    const totalPngBytes = [...resultsByRelPng.values()].reduce((acc, r) => acc + r.pngBytes, 0);
    const totalEffectiveBytes = [...resultsByRelPng.values()].reduce((acc, r) => acc + r.effectiveBytes, 0);
    const totalSavedBytes = totalPngBytes - totalEffectiveBytes;
    const optimizedCount = [...resultsByRelPng.values()].filter((r) => r.useWebp).length;
    const keptPngCount = resultsByRelPng.size - optimizedCount;

    return {
      effort,
      concurrency,
      rigsDiscovered: rigFiles.length,
      rigsRewritten,
      totalPartRefs,
      uniquePngsProcessed: resultsByRelPng.size,
      rgbaVerifiedCount: resultsByRelPng.size,
      rgbaMismatchCount: 0,
      optimizedCount,
      keptPngCount,
      skippedNonPngOrRemote,
      verifiedLocalRefs,
      totalPngBytes,
      totalEffectiveBytes,
      totalSavedBytes,
      totalSavedPct: totalPngBytes > 0 ? Number(((totalSavedBytes / totalPngBytes) * 100).toFixed(2)) : 0,
      headersHash: headersHashAfter,
      downloadsFileCount: downloadsHashesAfter.size,
      elapsedMs: Math.round(performance.now() - startedAt),
      perPack,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function parseCliArgs(argv, env = process.env) {
  let distDir = 'dist';
  let distDirSet = false;
  let effort = env.OPTIMIZE_DIST_EFFORT !== undefined ? Number.parseInt(env.OPTIMIZE_DIST_EFFORT, 10) : DEFAULT_EFFORT;
  let concurrency =
    env.OPTIMIZE_DIST_CONCURRENCY !== undefined
      ? Number.parseInt(env.OPTIMIZE_DIST_CONCURRENCY, 10)
      : Math.max(1, Math.min(4, os.cpus().length));
  let jsonOutput = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--effort') {
      const val = argv[++i];
      effort = Number.parseInt(val, 10);
    } else if (arg.startsWith('--effort=')) {
      effort = Number.parseInt(arg.slice('--effort='.length), 10);
    } else if (arg === '--concurrency') {
      const val = argv[++i];
      concurrency = Number.parseInt(val, 10);
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = Number.parseInt(arg.slice('--concurrency='.length), 10);
    } else if (arg === '--json') {
      jsonOutput = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown CLI option: ${arg}`);
    } else if (!distDirSet) {
      distDir = arg;
      distDirSet = true;
    } else {
      throw new Error(`Unexpected extra argument: ${arg}`);
    }
  }

  return { distDir, effort, concurrency, jsonOutput };
}

async function main() {
  const { distDir, effort, concurrency, jsonOutput } = parseCliArgs(process.argv.slice(2), process.env);
  const summary = await optimizeDist({ distDir, effort, concurrency });

  if (jsonOutput) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    const mb = (bytes) => `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
    console.log(
      `[optimize-dist] effort=-z ${summary.effort} concurrency=${summary.concurrency} | ` +
        `rigs=${summary.rigsDiscovered} (rewritten=${summary.rigsRewritten}) | ` +
        `pngs=${summary.uniquePngsProcessed} (webp=${summary.optimizedCount}, keptPng=${summary.keptPngCount}, skipped=${summary.skippedNonPngOrRemote}) | ` +
        `rgbaVerified=${summary.rgbaVerifiedCount} (0 mismatches) | ` +
        `${mb(summary.totalPngBytes)} -> ${mb(summary.totalEffectiveBytes)} (-${summary.totalSavedPct}%, -${mb(summary.totalSavedBytes)}) | ` +
        `${(summary.elapsedMs / 1000).toFixed(2)}s`,
    );
  }
}

const isDirectEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  main().catch((err) => {
    console.error(`[optimize-dist] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
