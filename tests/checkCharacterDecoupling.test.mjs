import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  checkPackReferentialIntegrity,
  checkSourceText,
  runDecouplingCheck,
} from '../scripts/check-character-decoupling.mjs';

const REPO_ROOT = '/virtual-repo';
const CHARS_DIR = path.join(REPO_ROOT, 'src', 'characters');
const ENGINE_DIR = path.join(REPO_ROOT, 'src', 'engine');
const PACK_IDS = ['langcore', 'dafeiyu', 'sori'];

function checkEngine(src, relPath = 'src/engine/sample.ts') {
  return checkSourceText({
    src,
    filePath: path.join(REPO_ROOT, relPath),
    repoRoot: REPO_ROOT,
    charsDir: CHARS_DIR,
    engineDir: ENGINE_DIR,
    packIds: PACK_IDS,
  });
}

function checkSrc(src, relPath = 'src/components/sample.ts') {
  return checkSourceText({
    src,
    filePath: path.join(REPO_ROOT, relPath),
    repoRoot: REPO_ROOT,
    charsDir: CHARS_DIR,
    engineDir: ENGINE_DIR,
    packIds: PACK_IDS,
  });
}

test('comments mentioning character packs or ../characters/ never false-positive', () => {
  const src = [
    "// Example: import { findCharacterPack } from '../characters/registry';",
    '/* Multi-line comment referencing ../characters/dafeiyu/pack.json',
    "   and 'langcore' and import('../characters/registry') */",
    "import type { RigCapabilities } from '../characters/types';",
    'export const ok = 42;',
  ].join('\n');

  assert.deepEqual(checkEngine(src), []);
  assert.deepEqual(checkSrc(src), []);
});

test('regex literals and nested template backticks neither bypass nor false-positive', () => {
  // Regex ending in \// must not swallow the rest of the line as a // comment
  const slashSlashBypass = "const u = /^https?:\\/\\//.test(x) ? 'langcore' : '';";
  assert.ok(checkSrc(slashSlashBypass).length > 0);
  assert.ok(checkEngine(slashSlashBypass).length > 0);

  // Regex containing /* must not swallow the rest of the file as a /* comment
  const slashStarBypass = [
    'const re = /^\\/*/;',
    "const leaked = 'dafeiyu';",
  ].join('\n');
  assert.ok(checkSrc(slashStarBypass).length > 0);
  assert.ok(checkEngine(slashStarBypass).length > 0);

  // Regex containing quotes/backticks must not invert string-vs-comment state
  const quoteInRegexClean = [
    'const q = /[`\']/;',
    "// comment mentioning 'langcore' and '../characters/registry'",
    'export const ok = q.test("hello");',
  ].join('\n');
  assert.deepEqual(checkSrc(quoteInRegexClean), []);
  assert.deepEqual(checkEngine(quoteInRegexClean), []);

  // Nested template backticks with // inside interpolation must not invert state or bypass
  const nestedTemplateClean = [
    "const s = `a ${cond ? `//` : 'x'}`;",
    "// comment mentioning 'sori' and '../characters/registry'",
  ].join('\n');
  assert.deepEqual(checkSrc(nestedTemplateClean), []);
  assert.deepEqual(checkEngine(nestedTemplateClean), []);

  const nestedTemplateViolation = "const s = `a ${cond ? `//` : 'langcore'}`;";
  assert.ok(checkSrc(nestedTemplateViolation).length > 0);
  assert.ok(checkEngine(nestedTemplateViolation).length > 0);

  // Mismatched quotes inside strings/prose must not false-positive
  const mismatchedQuotes = 'const s = "\'sori\\"";';
  assert.deepEqual(checkSrc(mismatchedQuotes), []);
});

test('engine allows strictly type-only imports and import() type references from characters/types', () => {
  const validCases = [
    "import type { RigCapabilities } from '../characters/types';",
    "import type { RigCapabilities, EyeGazeConfig } from '../characters/types.ts';",
    "import type {\n  RigCapabilities,\n  EyeGazeConfig,\n} from '../characters/types';",
    "import { type RigCapabilities, type EyeGazeConfig } from '../characters/types';",
    "import {\n  type RigCapabilities,\n  type EyeGazeConfig as Gaze,\n} from '../characters/types.ts';",
    "import type * as CharacterTypes from '../characters/types';",
    "import { foo } from './foo';\nimport type { RigCapabilities } from '../characters/types';",
    "export const version = 1\nimport type { RigCapabilities } from '../characters/types'",
    "type Caps = import('../characters/types').RigCapabilities;",
    "type Caps2 = import('../characters/types.ts').RigCapabilities;",
  ];

  for (const src of validCases) {
    assert.deepEqual(checkEngine(src), [], `Expected valid type-only import to pass:\n${src}`);
  }

  assert.deepEqual(
    checkEngine(
      "import type { RigCapabilities } from '../../characters/types';",
      'src/engine/sub/deep.ts'
    ),
    []
  );
  assert.deepEqual(
    checkEngine(
      "type Caps = import('../../characters/types').RigCapabilities;",
      'src/engine/sub/deep.ts'
    ),
    []
  );
});

test('engine rejects runtime imports, normalized traversal paths, globs, import=, dynamic import(), require(), exports, and value imports of types', () => {
  const invalidCases = [
    [
      'multi-line runtime import from registry',
      "import {\n  findCharacterPack,\n} from '../characters/registry';",
      'src/engine/sample.ts',
    ],
    [
      'nested subdir ../../characters/registry',
      "import { findCharacterPack } from '../../characters/registry';",
      'src/engine/sub/deep.ts',
    ],
    [
      'normalized traversal ../engine/../characters/registry',
      "import { findCharacterPack } from '../engine/../characters/registry';",
      'src/engine/sample.ts',
    ],
    [
      'import.meta.glob targeting characters/**',
      "const mods = import.meta.glob('../characters/**');",
      'src/engine/sample.ts',
    ],
    [
      'import.meta.glob array targeting characters',
      "const mods = import.meta.glob(['./ok/*.ts', '../characters/*/pack.json']);",
      'src/engine/sample.ts',
    ],
    [
      'bare side-effect import of registry',
      "import '../characters/registry';",
      'src/engine/sample.ts',
    ],
    [
      'bare side-effect import of types',
      "import '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'dynamic import() of registry',
      "const mod = await import('../characters/registry');",
      'src/engine/sample.ts',
    ],
    [
      'dynamic import() of types',
      "const mod = await import('../characters/types');",
      'src/engine/sample.ts',
    ],
    [
      'require() of registry',
      "const mod = require('../characters/registry');",
      'src/engine/sample.ts',
    ],
    [
      'require() of types',
      "const mod = require('../characters/types');",
      'src/engine/sample.ts',
    ],
    [
      'import = require() of registry',
      "import reg = require('../characters/registry');",
      'src/engine/sample.ts',
    ],
    [
      'import() type pointing at registry instead of types',
      "type Reg = import('../characters/registry').CharacterPack;",
      'src/engine/sample.ts',
    ],
    [
      'value import from types',
      "import { RigCapabilities } from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'mixed type + value import from types',
      "import { type RigCapabilities, CharacterPack } from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'default value import from types',
      "import Types from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'default value import named type from types',
      "import type from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'named value import literally named type',
      "import { type } from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'named value import type as Foo',
      "import { type as Foo } from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'namespace value import from types',
      "import * as Types from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'empty specifier runtime import from types',
      "import {} from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'query-suffixed type import from types?raw',
      "import type Raw from '../characters/types?raw';",
      'src/engine/sample.ts',
    ],
    [
      're-export from types',
      "export type { RigCapabilities } from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'star re-export from types',
      "export * from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'engine string literal referencing characters/<packId>',
      "const url = './characters/dafeiyu/rig.json';",
      'src/engine/sample.ts',
    ],
    [
      'engine template literal referencing characters/<packId>',
      'const url = `./characters/sori/${part}.png`;',
      'src/engine/sample.ts',
    ],
  ];

  for (const [label, src, relPath] of invalidCases) {
    const violations = checkEngine(src, relPath);
    assert.ok(violations.length > 0, `Expected violation for ${label}:\n${src}`);
  }
});

test('catches hardcoded character pack paths at arbitrary relative depths and normalized traversals', () => {
  assert.ok(checkSrc("const p = '../characters/dafeiyu/pack.json';").length > 0);
  assert.ok(checkSrc("const p = '../../characters/dafeiyu/pack.json';", 'src/a/b/c.ts').length > 0);
  assert.ok(checkSrc("const p = '../../../characters/langcore';", 'src/a/b/c/d.ts').length > 0);
  assert.ok(checkSrc("const p = '../engine/../characters/sori/pack.json';").length > 0);
  assert.ok(checkSrc('const p = `../characters/dafeiyu/${file}`;').length > 0);
});

test('checkPackReferentialIntegrity validates prop.id, prop.hidesParts, expression.params, and expression.partVisibility', () => {
  const rig = {
    parts: [{ id: 'face_base' }, { id: 'prop_hat' }, { id: 'hair_bangs' }, { id: 'blush' }],
  };

  const validPack = {
    extraFutureField: { enabled: true },
    props: [{ id: 'prop_hat', hidesParts: ['hair_bangs'], extraPropMeta: 1 }],
    expressions: [
      {
        id: 'shy',
        params: { ParamMouthForm: 0.75, ParamCheek: 1 },
        partVisibility: { blush: true },
        unknownFutureField: 'ignored',
      },
    ],
  };
  assert.deepEqual(
    checkPackReferentialIntegrity({
      pack: validPack,
      rig,
      packRelPath: 'src/characters/demo/pack.json',
      rigRelPath: 'public/characters/demo/rig.json',
    }),
    []
  );

  const brokenPack = {
    props: [{ id: 'prop_missing', hidesParts: ['hair_bangs', 'ghost_part'] }],
    expressions: [
      {
        id: 'shy',
        params: { ParamMouthForm: '0.8', ParamCheek: Number.NaN },
        partVisibility: { blush: 'yes', missing_expr_part: false },
      },
      {
        id: 'bad_shapes',
        params: [1, 2],
        partVisibility: ['blush'],
      },
    ],
  };
  const violations = checkPackReferentialIntegrity({
    pack: brokenPack,
    rig,
    packRelPath: 'src/characters/demo/pack.json',
    rigRelPath: 'public/characters/demo/rig.json',
  });
  assert.equal(violations.length, 8);
  assert.match(violations[0], /prop_missing/);
  assert.match(violations[1], /ghost_part/);
  assert.match(violations[2], /params\["ParamMouthForm"\]/);
  assert.match(violations[3], /params\["ParamCheek"\]/);
  assert.match(violations[4], /partVisibility\["blush"\]/);
  assert.match(violations[5], /missing_expr_part/);
  assert.match(violations[6], /bad_shapes.*params must be a plain object/);
  assert.match(violations[7], /bad_shapes.*partVisibility must be a plain object/);
});

test('checkPackReferentialIntegrity rejects unknown ParamIds in expression.params', () => {
  const rig = { parts: [{ id: 'face_base' }, { id: 'blush' }] };
  const validPack = {
    expressions: [
      {
        id: 'sparkle',
        params: { ParamEyeLOpen: 1.1, ParamEyeStarry: 1, ParamCheek: 0.7 },
        partVisibility: { blush: true },
      },
    ],
  };
  assert.deepEqual(
    checkPackReferentialIntegrity({
      pack: validPack,
      rig,
      packRelPath: 'src/characters/demo/pack.json',
      rigRelPath: 'public/characters/demo/rig.json',
    }),
    []
  );

  const invalidPack = {
    expressions: [
      {
        id: 'typo_expr',
        params: { ParamEyeLOpen: 1.0, ParamNotARealParam: 0.5 },
      },
    ],
  };
  const violations = checkPackReferentialIntegrity({
    pack: invalidPack,
    rig,
    packRelPath: 'src/characters/demo/pack.json',
    rigRelPath: 'public/characters/demo/rig.json',
  });
  assert.equal(violations.length, 1);
  assert.match(violations[0], /ParamNotARealParam/);

  const malformedTypes = checkPackReferentialIntegrity({
    pack: {
      expressions: [
        { id: 'arr_params', params: [1, 2], partVisibility: ['blush'] },
        { id: 'bad_values', params: { ParamEyeLOpen: Number.NaN, ParamMouthOpenY: '1' }, partVisibility: { blush: 1 } },
      ],
    },
    rig,
    packRelPath: 'src/characters/demo/pack.json',
    rigRelPath: 'public/characters/demo/rig.json',
  });
  assert.equal(malformedTypes.length, 5);
  assert.ok(malformedTypes.some((v) => /arr_params.*params must be a plain object/.test(v)));
  assert.ok(malformedTypes.some((v) => /arr_params.*partVisibility must be a plain object/.test(v)));
  assert.ok(malformedTypes.some((v) => /ParamEyeLOpen.*finite number/.test(v)));
  assert.ok(malformedTypes.some((v) => /ParamMouthOpenY.*finite number/.test(v)));
  assert.ok(malformedTypes.some((v) => /partVisibility\["blush"\].*boolean/.test(v)));
});

test('single-gateway enforcement forbids importing EXPRESSION_PRESETS outside types/live2d.ts and characters/expressions.ts via AST', () => {
  const directImport = "import { EXPRESSION_PRESETS } from '../types/live2d';";
  const defaultAndNamed = "import Foo, { EXPRESSION_PRESETS } from '../types/live2d';";
  const aliasedImport = "import { EXPRESSION_PRESETS as PRESETS } from '../types/live2d';";
  const multiLineImport = "import {\n  VOWEL_PRESETS,\n  EXPRESSION_PRESETS,\n} from '../types/live2d';";
  const reExport = "export { EXPRESSION_PRESETS } from '../types/live2d';";
  const starReExport = "export * from '../types/live2d';";
  const nsImportUsed = "import * as T from '../types/live2d';\nexport const x = T.EXPRESSION_PRESETS;";
  const nsImportBracketUsed = "import * as T from '../types/live2d';\nexport const x = T['EXPRESSION_PRESETS'];";
  const nsImportDestructured = "import * as T from '../types/live2d';\nconst { EXPRESSION_PRESETS } = T;\nexport const x = EXPRESSION_PRESETS;";
  const nsImportUnused = "import * as T from '../types/live2d';\nexport const x = T.VOWEL_PRESETS;";
  const dynamicImport = "const mod = await import('../types/live2d');\nexport const x = mod;";
  const inlineTypeOnly = "import { type EXPRESSION_PRESETS } from '../types/live2d';";
  const fullTypeOnly = "import type { EXPRESSION_PRESETS } from '../types/live2d';";
  const stringLiteral = "const doc = \"import { EXPRESSION_PRESETS } from '../types/live2d';\";";
  const commented = "// import { EXPRESSION_PRESETS } from '../types/live2d';\nexport const ok = true;";

  assert.ok(checkSrc(directImport, 'src/App.tsx').length > 0);
  assert.ok(checkSrc(defaultAndNamed, 'src/App.tsx').length > 0);
  assert.ok(checkSrc(aliasedImport, 'src/App.tsx').length > 0);
  assert.ok(checkSrc(multiLineImport, 'src/components/TrackingDock.tsx').length > 0);
  assert.ok(checkSrc(reExport, 'src/export/cubismExport.ts').length > 0);
  assert.ok(checkSrc(starReExport, 'src/export/cubismExport.ts').length > 0);
  assert.ok(checkSrc(nsImportUsed, 'src/components/sample.ts').length > 0);
  assert.ok(checkSrc(nsImportBracketUsed, 'src/components/sample.ts').length > 0);
  assert.ok(checkSrc(nsImportDestructured, 'src/components/sample.ts').length > 0);
  assert.ok(checkSrc(dynamicImport, 'src/components/sample.ts').length > 0);
  assert.ok(checkSrc(directImport, 'src/characters/registry.ts').length > 0);
  assert.ok(checkSrc("import { EXPRESSION_PRESETS } from '../../types/live2d';", 'src/characters/helpers/sub.ts').length > 0);

  assert.deepEqual(checkSrc(inlineTypeOnly, 'src/App.tsx'), []);
  assert.deepEqual(checkSrc(fullTypeOnly, 'src/App.tsx'), []);
  assert.deepEqual(checkSrc(nsImportUnused, 'src/components/sample.ts'), []);
  assert.deepEqual(checkSrc(stringLiteral, 'src/App.tsx'), []);
  assert.deepEqual(checkSrc(directImport, 'src/characters/expressions.ts'), []);
  assert.deepEqual(checkSrc('export const EXPRESSION_PRESETS = [];', 'src/types/live2d.ts'), []);
  assert.deepEqual(checkSrc(commented, 'src/App.tsx'), []);
});

test('runDecouplingCheck scans nested non-pack directories under src/characters/ for EXPRESSION_PRESETS violations', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'live2d-decoupling-'));
  try {
    const packDir = path.join(tmpRoot, 'src', 'characters', 'demo');
    const helperDir = path.join(tmpRoot, 'src', 'characters', 'helpers');
    const publicPackDir = path.join(tmpRoot, 'public', 'characters', 'demo');
    fs.mkdirSync(packDir, { recursive: true });
    fs.mkdirSync(helperDir, { recursive: true });
    fs.mkdirSync(publicPackDir, { recursive: true });

    fs.writeFileSync(
      path.join(packDir, 'pack.json'),
      JSON.stringify({ schema: 1, id: 'demo', license: 'MIT', assetBase: './characters/demo' })
    );
    fs.writeFileSync(
      path.join(publicPackDir, 'rig.json'),
      JSON.stringify({ schema: 2, parts: [] })
    );
    fs.writeFileSync(
      path.join(helperDir, 'leak.ts'),
      "import { EXPRESSION_PRESETS } from '../../types/live2d';\nexport const n = EXPRESSION_PRESETS.length;\n"
    );

    const { packDirs, violations } = runDecouplingCheck(tmpRoot);
    assert.deepEqual(packDirs, ['demo']);
    assert.equal(violations.length, 1);
    assert.match(violations[0], /helpers[\\/]leak\.ts/);
    assert.match(violations[0], /EXPRESSION_PRESETS/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
