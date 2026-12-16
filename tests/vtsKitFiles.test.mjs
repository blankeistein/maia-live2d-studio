import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createServer } from 'vite';
import { CUBISM_EXPORT_COPY } from '../src/export/cubismPrompt.ts';
import { buildKitPrompt } from '../src/export/cubismRiggingPrompt.ts';

// Exercise the same raw imports and glob mapping used by the lazy export chunk.
test('VTube Studio exports retain helper sources, notices and the full code license', async (t) => {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const { loadVtsKitFiles } = await vite.ssrLoadModule('/src/export/vtsKitFiles.ts');
  const files = await loadVtsKitFiles();
  const byPath = new Map(files.map(({ path, text }) => [path, text]));
  assert.equal(byPath.size, files.length);
  const source = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
  assert.equal(byPath.get('licenses/AGPL-3.0.txt'), source('LICENSE'));
  for (const name of ['get-vts-kit.py', 'AGENTS.export.md', 'CLAUDE.export.md', 'STUDIO-NOTICE.md']) {
    assert.equal(byPath.get(name.replace('.export.md', '.md')), source('src/export/vtsKit/' + name));
  }
  assert.match(byPath.get('STUDIO-NOTICE.md'), /licenses\/AGPL-3\.0\.txt/);
  const guide = byPath.get('AGENTS.md');
  assert.match(guide, /^# 给 AI 的说明$/m);
  assert.match(guide, /^# Instructions for the AI$/m);
  assert.match(guide, /SHA-256/);
  assert.match(guide, /vts-kit\/AGENTS\.md/);
});

test('all VTS handoff prompts point to the bundled guide without assuming a missing section', () => {
  for (const locale of ['zh-CN', 'zh-TW', 'en', 'ja', 'ko']) {
    const message = buildKitPrompt(locale);
    const dialog = CUBISM_EXPORT_COPY[locale].dialogBody(84, 8);
    assert.match(message, /AGENTS\.md/, locale);
    assert.match(message, /VTube Studio/, locale);
    assert.doesNotMatch(message, /最后怎么汇报/, locale);
    assert.match(dialog, /AGENTS\.md/, locale);
    assert.match(dialog, /Windows/, locale);
    assert.match(dialog, /PROMPT\.md/, locale);
  }
  assert.match(CUBISM_EXPORT_COPY.en.dialogBody(84, 8), /English and Chinese/);
  assert.match(buildKitPrompt('en'), /Ask me before downloading.*before copying/);
  assert.doesNotMatch(buildKitPrompt('en'), /\p{Script=Han}/u);
});
