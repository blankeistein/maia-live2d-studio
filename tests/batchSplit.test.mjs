import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST_FILE = path.join(ROOT_DIR, 'scripts', 'nb3-batch-split', 'test_batch_split.py');

function findPython3() {
  const candidates = [
    { cmd: 'python3', prefixArgs: [] },
    { cmd: 'python', prefixArgs: [] },
    { cmd: 'py', prefixArgs: ['-3'] },
  ];
  for (const candidate of candidates) {
    const probe = spawnSync(candidate.cmd, [...candidate.prefixArgs, '--version'], {
      encoding: 'utf8',
    });
    if (probe.status === 0 && /Python 3\./.test(`${probe.stdout}\n${probe.stderr}`)) {
      return candidate;
    }
  }
  return null;
}

test('nb3-batch-split Python unit tests pass', (t) => {
  const python = findPython3();
  if (!python) {
    t.skip('Python 3 not available in PATH');
    return;
  }
  const run = spawnSync(python.cmd, [...python.prefixArgs, '-B', TEST_FILE, '-v'], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  assert.equal(
    run.status,
    0,
    `Python unit tests failed (exit ${run.status}):\n${run.stdout}\n${run.stderr}`
  );
});
