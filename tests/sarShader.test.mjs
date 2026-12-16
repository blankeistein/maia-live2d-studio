import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAR_GLSL_PATH = path.resolve(__dirname, '../src/sarCard/sar.glsl');

function stripGlslComments(source) {
  // Single-pass lexical scan so `/*` inside a `//` line comment cannot swallow subsequent code.
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
    match.startsWith('/*') ? match.replace(/[^\n]/g, ' ') : ''
  );
}

/**
 * Splits a top-level comma-separated argument list while respecting nested parentheses.
 */
function splitTopLevelArgs(argList) {
  const args = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < argList.length; i++) {
    const ch = argList[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth < 0) return null;
    } else if (ch === ',' && depth === 0) {
      args.push(argList.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (depth !== 0) return null;
  const tail = argList.slice(start).trim();
  if (tail.length > 0 || args.length > 0) args.push(tail);
  return args;
}

/**
 * Parses `expr` iff the entire trimmed expression is a single function call `fn(a, b, ...)`.
 * Rejects expressions with trailing binary operators such as `length(rp) - rad` or
 * `clamp(a, 0.0, 1.0) - clamp(b, 0.0, 1.0)`.
 */
function parseSingleCall(expr) {
  const trimmed = expr.trim();
  const header = /^([A-Za-z_]\w*)\s*\(/.exec(trimmed);
  if (!header) return null;
  const openIdx = header[0].length - 1;
  let depth = 0;
  for (let i = openIdx; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) {
        if (i !== trimmed.length - 1) return null;
        const args = splitTopLevelArgs(trimmed.slice(openIdx + 1, i));
        return args ? { name: header[1], args } : null;
      }
    }
  }
  return null;
}

function isNonNegativeLiteral(expr) {
  const trimmed = expr.trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return false;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0;
}

/**
 * Extracts every `pow(base, exponent)` call with balanced parentheses and 1-based line number.
 */
function extractPowCalls(source) {
  const clean = stripGlslComments(source);
  const calls = [];
  const re = /\bpow\s*\(/g;
  let match;
  while ((match = re.exec(clean)) !== null) {
    const start = match.index + match[0].length;
    let depth = 1;
    let i = start;
    for (; i < clean.length && depth > 0; i++) {
      const ch = clean[i];
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
    }
    assert.equal(depth, 0, `Unbalanced parentheses in pow() call near offset ${match.index}`);
    const args = splitTopLevelArgs(clean.slice(start, i - 1));
    assert.ok(args && args.length === 2, `Expected 2 arguments in pow() call near offset ${match.index}`);
    const line = clean.slice(0, match.index).split('\n').length;
    calls.push({
      line,
      offset: match.index,
      base: args[0],
      exponent: args[1],
      raw: clean.slice(match.index, i),
    });
  }
  return calls;
}

function findBlockEnd(source, openBraceIdx) {
  let depth = 0;
  for (let i = openBraceIdx; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function isProvablyNonNegativeBase(base, unitVars = new Set(), openUnitVars = new Set()) {
  const trimmed = base.trim();
  if (unitVars.has(trimmed) || openUnitVars.has(trimmed)) return true;

  const complement = /^1\.0\s*-\s*([A-Za-z_]\w*)$/.exec(trimmed);
  if (complement && (unitVars.has(complement[1]) || openUnitVars.has(complement[1]))) return true;

  const call = parseSingleCall(trimmed);
  if (!call) return false;
  if ((call.name === 'length' || call.name === 'abs') && call.args.length === 1) return true;
  if (call.name === 'max' && call.args.length === 2) {
    return isNonNegativeLiteral(call.args[0]) || isNonNegativeLiteral(call.args[1]);
  }
  if (call.name === 'clamp' && call.args.length === 3) {
    return (
      isNonNegativeLiteral(call.args[1]) &&
      isNonNegativeLiteral(call.args[2]) &&
      Number(call.args[1]) <= Number(call.args[2])
    );
  }
  return false;
}

test('GLSL pow() static analyzer rejects negative-prone expressions and handles comment edge cases', () => {
  const sample = [
    '// comment with /* does not eat next line',
    'float a = pow(length(rp) - rad, 2.0);',
    '/* trailing */ float b = pow(max(0.0, x) - 1.0, 2.0);',
    'float c = pow(clamp(u, 0.0, 1.0) - clamp(v, 0.0, 1.0), 2.0);',
  ].join('\n');

  const calls = extractPowCalls(sample);
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(
      isProvablyNonNegativeBase(call.base),
      false,
      `Expected analyzer to reject unsafe base: ${call.base}`
    );
  }
  assert.equal(isProvablyNonNegativeBase('(pxBase.y - u_res.y * 0.34) / max(u_res.y * 0.20, 1.0)'), false);
  assert.equal(isProvablyNonNegativeBase('max(0.0, 0.5 + 0.5 * cos(a))'), true);
  assert.equal(isProvablyNonNegativeBase('length(radNorm)'), true);
  assert.equal(isProvablyNonNegativeBase('clamp(abs(dot(n, h)), 0.0, 1.0)'), true);
});

test('sar.glsl defines sq() and never uses pow(..., 2.0)', () => {
  const source = fs.readFileSync(SAR_GLSL_PATH, 'utf8');
  const clean = stripGlslComments(source);

  assert.match(clean, /\bfloat\s+sq\s*\(\s*float\s+(\w+)\s*\)\s*\{\s*return\s+\1\s*\*\s*\1\s*;\s*\}/);

  const powCalls = extractPowCalls(source);
  assert.ok(powCalls.length > 0, 'Expected specular/fresnel pow() calls in sar.glsl');

  const squaredViaPow = powCalls.filter((c) => /^2(\.0*)?$/.test(c.exponent));
  assert.deepEqual(
    squaredViaPow,
    [],
    `Found pow(..., 2.0) calls that should use sq(): ${JSON.stringify(squaredViaPow)}`
  );

  // Verify the four previously negative-base sites now use sq().
  assert.match(clean, /float\s+floorSheen\s*=\s*exp\(-sq\(/);
  assert.match(clean, /float\s+ring\s*=\s*exp\(-sq\(\(r\s*-\s*rad\)/);
  assert.match(clean, /exp\(-sq\(\(x\s*-\s*0\.92\)\s*\/\s*0\.22\)\)/);
  assert.match(clean, /float\s+ring\s*=\s*exp\(-sq\(\(distF\s*-\s*curR\)/);
});

test('every remaining pow(base, exp) in sar.glsl has a provably non-negative base and positive exponent', () => {
  const source = fs.readFileSync(SAR_GLSL_PATH, 'utf8');
  const clean = stripGlslComments(source);
  const powCalls = extractPowCalls(source);

  // Unit variables declared once via clamp(..., 0.0, 1.0) and never reassigned.
  const clampedUnitVars = new Set(['ndh', 'ndothE', 'fNdotH', 'ndoth', 'ndotv', 'oNdh', 'oNdv']);
  for (const name of clampedUnitVars) {
    const declMatch = new RegExp(`\\bfloat\\s+${name}\\s*=\\s*([^;]+);`).exec(clean);
    assert.ok(declMatch, `Expected declaration for ${name} in sar.glsl`);
    const rhsCall = parseSingleCall(declMatch[1]);
    assert.ok(
      rhsCall &&
        rhsCall.name === 'clamp' &&
        rhsCall.args.length === 3 &&
        isNonNegativeLiteral(rhsCall.args[1]) &&
        isNonNegativeLiteral(rhsCall.args[2]) &&
        Number(rhsCall.args[1]) === 0 &&
        Number(rhsCall.args[2]) === 1,
      `Expected ${name} to be initialized by clamp(..., 0.0, 1.0), got: ${declMatch[1].trim()}`
    );
    const assignMatches = clean.match(new RegExp(`\\b${name}\\s*(?:[+\\-*/]?=(?!=))`, 'g')) ?? [];
    assert.equal(assignMatches.length, 1, `Expected ${name} to be assigned exactly once in sar.glsl`);
  }

  // fLife is only valid in (0, 1) inside `if (fLife > 0.0 && fLife < 1.0) { ... }`.
  const fLifeAssigns = clean.match(/\bfLife\s*(?:[+\-*/]?=(?!=))/g) ?? [];
  assert.equal(fLifeAssigns.length, 1, 'Expected fLife to be assigned exactly once in sar.glsl');
  const fLifeGuard = /if\s*\(\s*fLife\s*>\s*0\.0\s*&&\s*fLife\s*<\s*1\.0\s*\)\s*\{/.exec(clean);
  assert.ok(fLifeGuard, 'Expected if (fLife > 0.0 && fLife < 1.0) guard in sar.glsl');
  const fLifeBlockStart = fLifeGuard.index + fLifeGuard[0].length - 1;
  const fLifeBlockEnd = findBlockEnd(clean, fLifeBlockStart);
  assert.ok(fLifeBlockEnd > fLifeBlockStart, 'Expected balanced block for fLife guard');

  for (const call of powCalls) {
    assert.ok(
      isNonNegativeLiteral(call.exponent) && Number(call.exponent) > 0,
      `sar.glsl:${call.line}: pow() exponent must be a positive numeric literal, got ${call.raw}`
    );
    const inFLifeGuard = call.offset > fLifeBlockStart && call.offset < fLifeBlockEnd;
    const openUnitVars = inFLifeGuard ? new Set(['fLife']) : new Set();
    assert.ok(
      isProvablyNonNegativeBase(call.base, clampedUnitVars, openUnitVars),
      `sar.glsl:${call.line}: pow() base is not provably non-negative: ${call.raw}`
    );
  }
});
