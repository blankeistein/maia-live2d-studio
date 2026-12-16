import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialPackageAutoLoadController,
  resolveInitialPackageSpecs,
} from '../src/packages/initialPackageAutoLoad.ts';
import { fetchGitHubPackage } from '../src/packages/githubPackageRepo.ts';

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test('resolveInitialPackageSpecs merges ?pkg= and legacy ?accessories= in order without duplicates', () => {
  assert.deepEqual(
    resolveInitialPackageSpecs({
      packageRepos: ['Misakago/pkg-a', '  Misakago/pkg-b@v1.0.0  ', 'Misakago/pkg-a', ''],
      accessoriesRepo: 'Misakago/acc-c',
    }),
    ['Misakago/pkg-a', 'Misakago/pkg-b@v1.0.0', 'Misakago/acc-c']
  );

  // Legacy ?accessories= matching an already-listed ?pkg= repo must not be duplicated
  assert.deepEqual(
    resolveInitialPackageSpecs({
      packageRepos: ['Misakago/pkg-a'],
      accessoriesRepo: 'Misakago/pkg-a',
    }),
    ['Misakago/pkg-a']
  );

  assert.deepEqual(
    resolveInitialPackageSpecs({
      packageRepos: [],
      accessoriesRepo: null,
    }),
    []
  );
});

test('controller runs initial URL auto-load once and ignores subsequent start() calls (e.g. after locale switches)', async () => {
  const controller = createInitialPackageAutoLoadController(['Misakago/pkg-a', 'Misakago/pkg-b']);
  const calls = [];

  const cleanup1 = controller.start(async (spec, opts) => {
    calls.push({
      spec,
      autoWear: opts.autoWear,
      autoSelectCharacter: opts.autoSelectCharacter,
      aborted: opts.signal.aborted,
    });
  });

  await flushMicrotasks();

  assert.equal(controller.hasCompleted(), true);
  assert.deepEqual(calls, [
    { spec: 'Misakago/pkg-a', autoWear: true, autoSelectCharacter: true, aborted: false },
    { spec: 'Misakago/pkg-b', autoWear: true, autoSelectCharacter: false, aborted: false },
  ]);

  // Simulate re-triggering the effect after switching UI language (even if cleanup runs first)
  cleanup1();
  const cleanup2 = controller.start(async (spec) => {
    calls.push({ spec, unexpected: true });
  });
  await flushMicrotasks();
  cleanup2();

  assert.equal(calls.length, 2);
  assert.equal(controller.hasCompleted(), true);
});

test('controller supports React StrictMode double-mount by aborting first run and completing second run once', async () => {
  const controller = createInitialPackageAutoLoadController(['Misakago/pkg-a', 'Misakago/pkg-b']);
  const started = [];
  const applied = [];

  let resolveFirstFetch;
  const firstFetchBlocked = new Promise((resolve) => {
    resolveFirstFetch = resolve;
  });

  let callCount = 0;
  const loader = async (spec, opts) => {
    const idx = ++callCount;
    started.push({ idx, spec, autoSelectCharacter: opts.autoSelectCharacter });
    if (idx === 1) {
      await firstFetchBlocked;
    }
    if (opts.signal.aborted) return;
    applied.push({ idx, spec, autoSelectCharacter: opts.autoSelectCharacter });
  };

  // StrictMode Mount #1
  const cleanupMount1 = controller.start(loader);
  assert.equal(controller.hasCompleted(), false);

  // StrictMode synchronous Cleanup #1 aborts Mount #1 before it finishes
  cleanupMount1();

  // StrictMode Mount #2 starts cleanly and finishes all specs
  const cleanupMount2 = controller.start(loader);
  await flushMicrotasks();

  // Mount #1's late promise settles after Mount #2 completed; must stay ignored
  resolveFirstFetch();
  await flushMicrotasks();

  assert.equal(controller.hasCompleted(), true);
  assert.deepEqual(
    started.map((s) => ({ spec: s.spec, autoSelectCharacter: s.autoSelectCharacter })),
    [
      { spec: 'Misakago/pkg-a', autoSelectCharacter: true },
      { spec: 'Misakago/pkg-a', autoSelectCharacter: true },
      { spec: 'Misakago/pkg-b', autoSelectCharacter: false },
    ]
  );
  assert.deepEqual(
    applied.map((a) => ({ spec: a.spec, autoSelectCharacter: a.autoSelectCharacter })),
    [
      { spec: 'Misakago/pkg-a', autoSelectCharacter: true },
      { spec: 'Misakago/pkg-b', autoSelectCharacter: false },
    ]
  );

  // Subsequent re-trigger after StrictMode completion must be a no-op
  cleanupMount2();
  controller.start(loader);
  await flushMicrotasks();
  assert.equal(applied.length, 2);
});

test('controller invokes onComplete once after all specs settle (never on aborted StrictMode cleanup) and reports hadError', async () => {
  const controller = createInitialPackageAutoLoadController(['Misakago/pkg-ok', 'Misakago/pkg-false']);
  const summaries = [];

  let releaseFirst;
  const gate = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let calls = 0;
  const loader = async (spec, opts) => {
    calls += 1;
    if (calls === 1) await gate;
    if (opts.signal.aborted) return false;
    return spec === 'Misakago/pkg-ok';
  };

  // Mount #1 aborted before completion must NOT invoke onComplete
  const cleanup1 = controller.start(loader, (summary) => summaries.push({ run: 1, ...summary }));
  cleanup1();

  // Mount #2 completes and invokes onComplete once with hadError=true (pkg-false returned false)
  controller.start(loader, (summary) => summaries.push({ run: 2, ...summary }));
  releaseFirst();
  await flushMicrotasks();

  assert.deepEqual(summaries, [{ run: 2, hadError: true }]);

  // Empty controller is already completed and does not invoke onComplete
  let emptyCompleted = false;
  createInitialPackageAutoLoadController([]).start(async () => true, () => {
    emptyCompleted = true;
  });
  await flushMicrotasks();
  assert.equal(emptyCompleted, false);

  // Throwing loader marks hadError=true and clean loader marks hadError=false
  const throwSummaries = [];
  createInitialPackageAutoLoadController(['Misakago/throws']).start(
    async () => {
      throw new Error('boom');
    },
    (summary) => throwSummaries.push(summary)
  );
  const okSummaries = [];
  createInitialPackageAutoLoadController(['Misakago/ok']).start(
    async () => true,
    (summary) => okSummaries.push(summary)
  );
  await flushMicrotasks();
  assert.deepEqual(throwSummaries, [{ hadError: true }]);
  assert.deepEqual(okSummaries, [{ hadError: false }]);
});

test('mid-flight abort stops remaining repos in sequence and resets state for a clean retry if remounted', async () => {
  const controller = createInitialPackageAutoLoadController(['Misakago/pkg-a', 'Misakago/pkg-b']);
  const visited = [];

  let releaseFirst;
  const gate = new Promise((resolve) => {
    releaseFirst = resolve;
  });

  const cleanup = controller.start(async (spec, opts) => {
    visited.push(spec);
    if (spec === 'Misakago/pkg-a') {
      await gate;
    }
    if (opts.signal.aborted) return;
  });

  cleanup();
  releaseFirst();
  await flushMicrotasks();

  // pkg-b must never start once aborted
  assert.deepEqual(visited, ['Misakago/pkg-a']);
  assert.equal(controller.hasCompleted(), false);
});

test('controller continues loading remaining specs when an earlier loader rejects, without re-triggering later', async () => {
  const controller = createInitialPackageAutoLoadController(['Misakago/broken', 'Misakago/healthy']);
  const visited = [];

  controller.start(async (spec) => {
    visited.push(spec);
    if (spec === 'Misakago/broken') {
      throw new Error('Network failure');
    }
  });
  await flushMicrotasks();

  assert.deepEqual(visited, ['Misakago/broken', 'Misakago/healthy']);
  assert.equal(controller.hasCompleted(), true);

  // Must not retry on subsequent re-renders
  controller.start(async (spec) => {
    visited.push(spec);
  });
  await flushMicrotasks();
  assert.deepEqual(visited, ['Misakago/broken', 'Misakago/healthy']);
});

test('controller deduplicates direct specs and treats empty spec lists as immediately completed', async () => {
  const empty = createInitialPackageAutoLoadController(['', '   ']);
  let called = false;
  assert.equal(empty.hasCompleted(), true);
  empty.start(async () => {
    called = true;
  });
  await flushMicrotasks();
  assert.equal(called, false);

  const deduped = createInitialPackageAutoLoadController(['Misakago/pkg-a', '  Misakago/pkg-a  ', 'Misakago/pkg-b']);
  const loaded = [];
  deduped.start(async (spec) => {
    loaded.push(spec);
  });
  await flushMicrotasks();
  assert.deepEqual(loaded, ['Misakago/pkg-a', 'Misakago/pkg-b']);
});

test('fetchGitHubPackage rejects immediately with AbortError when passed a pre-aborted signal', async () => {
  const abortCtrl = new AbortController();
  abortCtrl.abort();
  let fetchCalls = 0;

  await assert.rejects(
    () =>
      fetchGitHubPackage(
        'Misakago/demo',
        async () => {
          fetchCalls += 1;
          return { ok: false, status: 404 };
        },
        abortCtrl.signal
      ),
    (err) => err instanceof Error && err.name === 'AbortError'
  );
  assert.equal(fetchCalls, 0);
});

test('fetchGitHubPackage aborts immediately when signal is aborted without falling back to secondary manifests', async () => {
  const requestedUrls = [];
  const abortCtrl = new AbortController();

  const mockFetch = async (url, init) => {
    requestedUrls.push(String(url));
    abortCtrl.abort();
    if (init?.signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }
    return { ok: false, status: 404 };
  };

  await assert.rejects(
    () => fetchGitHubPackage('Misakago/demo', mockFetch, abortCtrl.signal),
    (err) => err instanceof Error && err.name === 'AbortError'
  );

  // Must stop after the first aborted request and never fall back to jsDelivr, accessories.json, or pack.json
  assert.equal(requestedUrls.length, 1);
  assert.ok(requestedUrls[0].endsWith('/langcore.json'));
});
