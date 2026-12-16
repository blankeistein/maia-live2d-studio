import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PIECES_PATH = path.join(REPO_ROOT, 'src', 'workshop', 'pieces.json');

const TARGETS = [
  { file: 'README.md', locale: 'zh-CN', imgPrefix: './docs/workshop/' },
  { file: 'README.en.md', locale: 'en', imgPrefix: './docs/workshop/' },
  { file: 'docs/README.ja.md', locale: 'ja', imgPrefix: './workshop/' },
  { file: 'docs/README.ko.md', locale: 'ko', imgPrefix: './workshop/' },
];

const START_MARKER = '<!-- WORKSHOP_GRID_START -->';
const END_MARKER = '<!-- WORKSHOP_GRID_END -->';

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const INDEX_TITLE = {
  en: 'Works and creators',
  'zh-CN': '作品与创作者',
  ja: '作品と作者',
  ko: '작품과 제작자',
};

function renderGrid(pieces, locale, imgPrefix) {
  const items = pieces.map((piece) => ({
    title: escapeHtml(piece.title[locale] || piece.title.en || piece.id),
    href: escapeHtml(piece.href),
    author: escapeHtml(piece.author),
    src: escapeHtml(imgPrefix + piece.cover),
    ratio: piece.coverRatio ?? 16 / 9,
  }));
  const lines = [START_MARKER];

  // Balance rows without cropping portrait covers. Reserve room for inline spacing.
  const rowCount = Math.ceil(items.length / 4);
  for (let row = 0; row < rowCount; row++) {
    const start = Math.round(row * items.length / rowCount);
    const group = items.slice(start, Math.round((row + 1) * items.length / rowCount));
    const total = group.reduce((sum, item) => sum + item.ratio, 0);
    lines.push('<p align="center">');
    for (const { title, href, author, src, ratio } of group) {
      const width = (94 * ratio / total).toFixed(2);
      lines.push(`  <a href="${href}"><img src="${src}" alt="${title} · ${author}" width="${width}%" /></a>`);
    }
    lines.push('</p>');
  }
  lines.push('', '<details>', `<summary>${INDEX_TITLE[locale]} (${items.length})</summary>`, '', '<ol>');
  for (const { title, href, author } of items) {
    lines.push(`  <li><a href="${href}">${title}</a> · ${author}</li>`);
  }
  lines.push('</ol>', '</details>', END_MARKER);
  return lines.join('\n');
}

const pieces = JSON.parse(fs.readFileSync(PIECES_PATH, 'utf8'));

for (const target of TARGETS) {
  const absPath = path.join(REPO_ROOT, target.file);
  if (!fs.existsSync(absPath)) continue;
  const content = fs.readFileSync(absPath, 'utf8');
  const rendered = renderGrid(pieces, target.locale, target.imgPrefix);

  const start = content.indexOf(START_MARKER);
  const end = content.indexOf(END_MARKER, start);
  if (start < 0 || end < 0) throw new Error(`Missing workshop markers in ${target.file}`);
  const updated = content.slice(0, start) + rendered + content.slice(end + END_MARKER.length);

  fs.writeFileSync(absPath, updated, 'utf8');
  console.log(`SYNCED: ${target.file} (${pieces.length} pieces)`);
}
