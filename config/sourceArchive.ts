import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { zipSync, type Zippable } from 'fflate';
import type { Plugin } from 'vite';

const archive = 'downloads/langcore-source.zip';
const readme = 'docs/SOURCE_ZIP.txt';
const rootFiles = new Set([
  'LICENSE', 'package.json', 'package-lock.json', 'index.html', 'tsconfig.json', '.gitignore',
  'config/vite.config.ts', 'config/sourceArchive.ts', 'config/wrangler.jsonc', 'config/env.example',
  'docs/ASSETS_LICENSE.md', 'public/_headers', 'public/manifest.webmanifest',
  'public/model/NOTICE.txt', 'public/model/rig.json', 'public/model/avatar.png',
  'public/mediapipe/face_landmarker.task',
  'scripts/texture-viewer/index.html',
  'src/workshop/pieces.json', 'src/sarCard/HOLO_CARD_3D_LICENSE.txt', 'src/export/vtsKit/get-vts-kit.py',
  'src/characters/langcore/pack.json',
]);

function include(path: string): boolean {
  if (rootFiles.has(path)) return true;
  if (path.startsWith('src/characters/')) return /^src\/characters\/[^/]+\.ts$/.test(path);
  if (path.startsWith('scripts/recipes/')) return false;
  // These suites require the omitted artwork, demo documentation or additional rigs.
  if (/^tests\/(sourceArchive|aiGirlsRecipe|characterCollection|workshopIndex|outfitAccessories)\.test\.mjs$/.test(path)) return false;
  return /^(src|electron|server|scripts|tests)\/[\w./-]+\.(tsx?|mts|[cm]js|glsl|css|py|md)$/.test(path)
    || /^scripts\/nb3-batch-split\/(prompts\/\w+|requirements)\.txt$/.test(path);
}

function files() {
  if (existsSync('.git')) {
    return execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(include);
  }
  // Some hosted builders provide a clean source snapshot without Git metadata.
  return [...rootFiles, ...['src', 'electron', 'server', 'scripts', 'tests']
    .flatMap(dir => readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .map(file => dir + '/' + file.replaceAll('\\', '/')))
    .filter(file => !rootFiles.has(file) && include(file))];
}

export function sourceArchive(): Plugin {
  let source: Uint8Array | undefined;
  let instructions: string;
  return {
    name: 'langcore-source-archive',
    apply: 'build',
    config() {
      // A downloaded single-character project must not publish its user's source.
      if (!existsSync(readme)) return;
      instructions = readFileSync(readme, 'utf8');
      const entries: Zippable = {};
      const prefix = 'langcore-live2d-studio/';
      // Only include textures referenced by this rig, never every image in the directory.
      const rig = JSON.parse(readFileSync('public/model/rig.json', 'utf8'));
      const paths = new Set(files());
      for (const part of rig.parts) {
        if (!/^\.\/model\/parts\/\w+\.png$/.test(part.src)) throw new Error('Invalid model texture: ' + part.src);
        paths.add('public/' + part.src.slice(2));
      }
      for (const path of rootFiles) {
        if (!paths.has(path)) throw new Error('Missing source file: ' + path);
      }
      for (const path of [...paths].sort()) {
        if (!lstatSync(path).isFile()) throw new Error('Invalid archive file: ' + path);
        entries[prefix + path] = readFileSync(path);
      }
      entries[prefix + 'README.txt'] = Buffer.from(instructions);
      source = zipSync(entries, { level: 6, mtime: new Date(2020, 0, 1) });
      if (source.length > 25 * 1024 * 1024) throw new Error('Source ZIP exceeds 25 MiB');
      const version = createHash('sha256').update(source).digest('hex').slice(0, 12);
      return { define: { 'import.meta.env.VITE_SOURCE_ZIP': JSON.stringify('./' + archive + '?v=' + version) } };
    },
    generateBundle() {
      if (!source) return;
      this.emitFile({ type: 'asset', fileName: archive, source });
      this.emitFile({ type: 'asset', fileName: 'downloads/README.txt', source: instructions });
    },
  };
}
