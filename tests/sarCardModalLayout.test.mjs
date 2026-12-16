import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stageTsx = fs.readFileSync(path.join(ROOT, 'src/sarCard/SarCardStage.tsx'), 'utf8');
const sarCss = fs.readFileSync(path.join(ROOT, 'src/sarCard/sarCard.css'), 'utf8');

function extractRuleBody(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `Expected CSS rule for "${selector}"`);
  return match[2];
}

test('SarCardStage mounts .sar-modal outside .sar-stage (after </main>) with dialog semantics', () => {
  const stageOpenIdx = stageTsx.indexOf('className="sar-stage"');
  assert.ok(stageOpenIdx > 0, 'Expected className="sar-stage" in SarCardStage.tsx');

  const stageCloseIdx = stageTsx.indexOf('</section>', stageOpenIdx);
  assert.ok(stageCloseIdx > stageOpenIdx, 'Expected </section> closing .sar-stage');

  const mainCloseIdx = stageTsx.indexOf('</main>', stageCloseIdx);
  assert.ok(mainCloseIdx > stageCloseIdx, 'Expected </main> after .sar-stage in SarCardStage.tsx');

  const modalIdx = stageTsx.indexOf('className="sar-modal"');
  assert.ok(
    modalIdx > mainCloseIdx,
    '.sar-modal must be mounted after </main> so .sar-stage overflow:hidden and scroll offsets cannot clip it'
  );

  const modalSnippet = stageTsx.slice(modalIdx, modalIdx + 400);
  assert.match(modalSnippet, /role="dialog"/);
  assert.match(modalSnippet, /aria-modal="true"/);
  assert.match(modalSnippet, /aria-label=\{copy.preview\}/);
  assert.match(modalSnippet, /<button autoFocus/);
  for (const tag of ['header', 'main']) {
    assert.match(stageTsx.match(new RegExp(`<${tag} [^>]+>`))[0], /inert=\{!!video\}/);
  }
});

test('sarCard.css renders .sar-modal as a viewport-fixed, safe-area-clamped flex dialog above .sar-lib', () => {
  const modalRule = extractRuleBody(sarCss, '.sar-modal');
  assert.match(modalRule, /position:\s*fixed\s*;/);
  assert.match(modalRule, /inset:\s*0\s*;/);
  assert.match(modalRule, /overflow-y:\s*auto\s*;/);
  assert.match(modalRule, /safe-area-inset-top/);
  assert.match(modalRule, /safe-area-inset-bottom/);

  const modalZ = Number(modalRule.match(/z-index:\s*(\d+)\s*;/)?.[1] ?? 0);
  // The responsive library now shares the main grid. The keyboard overlay can still float above it.
  const panelZ = [...sarCss.matchAll(/[^{}]*[.]sar-lib[^{}]*\{[^}]*z-index:\s*(\d+)/g)].map((m) => Number(m[1]));
  assert.ok(modalZ > Math.max(0, ...panelZ), 'The preview must cover floating library controls');

  const cardRule = extractRuleBody(sarCss, '.sar-modal > div');
  assert.match(cardRule, /display:\s*flex\s*;/);
  assert.match(cardRule, /flex-direction:\s*column\s*;/);
  assert.match(cardRule, /max-height:\s*100%\s*;/);
  assert.match(cardRule, /width:\s*min\(100%,\s*480px\)\s*;/);
  assert.match(cardRule, /overflow-y:\s*auto\s*;/);
  assert.match(cardRule, /margin:\s*auto\s*;/);

  const closeBtnRule = extractRuleBody(sarCss, '.sar-modal > div > .sar-row button');
  assert.match(closeBtnRule, /width:\s*48px\s*;/);
  assert.match(closeBtnRule, /height:\s*48px\s*;/);

  const videoRule = extractRuleBody(sarCss, '.sar-modal video');
  assert.doesNotMatch(videoRule, /(^|;)\s*height:\s*min\(/, '.sar-modal video must not force a fixed height that exceeds short viewports');
  assert.match(videoRule, /flex:\s*1 1 auto/);
  assert.match(videoRule, /object-fit:\s*contain/);
  assert.match(videoRule, /max-height:\s*min\([^;]*dvh/);
  assert.equal(sarCss.match(/\.sar-modal video\s*\{/g)?.length, 1, 'Later fixed video heights break landscape previews');
});
