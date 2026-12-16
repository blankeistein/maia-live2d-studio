import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_GUESTS,
  MAX_PARSED_GUESTS,
  createInitialCastHydrationPlan,
  createSoloCast,
  decodeCastWithResolver,
  encodeCast,
  hydratePendingCastStep,
  isRemoteCharacterId,
  parseRawCast,
  resolveParsedCast,
  shouldFlushCastStorageOnAutoLoadComplete,
} from '../src/stage/castCore.ts';
import {
  createInitialPackageAutoLoadController,
  resolveInitialPackageSpecs,
} from '../src/packages/initialPackageAutoLoad.ts';
import { buildStudioShareUrl } from '../src/bridge/shareUrl.ts';

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeRegistry(initialIds = []) {
  const registered = new Set(initialIds);
  return {
    register(...ids) {
      for (const id of ids) registered.add(id);
    },
    resolve(rawId) {
      return registered.has(rawId) ? rawId : undefined;
    },
  };
}

test('isRemoteCharacterId validates canonical gh: remote namespaces and rejects malformed tokens', () => {
  assert.equal(isRemoteCharacterId('gh:Misakago/pkg-a:alice'), true);
  assert.equal(isRemoteCharacterId('gh:Misakago/pkg-a@v1.0.0:alice'), true);
  assert.equal(isRemoteCharacterId('gh:Misakago/pkg-a@feat/demo:alice'), true);
  assert.equal(isRemoteCharacterId('gh:'), false);
  assert.equal(isRemoteCharacterId('gh:invalid'), false);
  assert.equal(isRemoteCharacterId('gh:Misakago/pkg-a:'), false);
  assert.equal(isRemoteCharacterId('gh:Misakago/pkg-a:bad/id'), false);
  assert.equal(isRemoteCharacterId('langcore'), false);
  assert.equal(isRemoteCharacterId(''), false);
});

test('parseRawCast preserves remote gh: guests, order, layouts, flags, and rejects malformed strings', () => {
  assert.equal(parseRawCast(null), null);
  assert.equal(parseRawCast(''), null);
  assert.equal(parseRawCast('gh:Misakago/pkg-a:alice~0.34~0.00~1.00~l'), null); // missing "_" main
  assert.equal(parseRawCast('_~NaN~0.00~1.00~l'), null);
  assert.equal(parseRawCast('_~0.00~0.00~1.00~l,broken'), null);

  const raw =
    '_~-0.60~0.05~0.92~m,gh:Misakago/pkg-a:alice~0.60~-0.10~0.88~lmf,langcore~0.00~0.00~0.92~l';
  const parsed = parseRawCast(raw);
  assert.ok(parsed);
  assert.deepEqual(parsed.main, {
    offsetX: -0.6,
    offsetY: 0.05,
    scale: 0.92,
    linked: false,
    mirror: true,
  });
  assert.equal(parsed.guests.length, 2);
  assert.equal(parsed.guests[0].characterId, 'gh:Misakago/pkg-a:alice');
  assert.equal(parsed.guests[0].front, true);
  assert.equal(parsed.guests[0].mirror, true);
  assert.equal(parsed.guests[0].linked, true);
  assert.equal(parsed.guests[1].characterId, 'langcore');
  assert.equal(parsed.guests[1].front, false);

  // Pathological oversized cast strings are bounded by MAX_PARSED_GUESTS
  const manyChunks = ['_~0.00~0.00~1.00~l'];
  for (let i = 0; i < MAX_PARSED_GUESTS + 5; i++) {
    manyChunks.push(`gh:Misakago/pkg-a:char-${i}~0.00~0.00~1.00~l`);
  }
  const bounded = parseRawCast(manyChunks.join(','));
  assert.ok(bounded);
  assert.equal(bounded.guests.length, MAX_PARSED_GUESTS);
});

test('URL share link with ?pkg= and remote-only ?cast= hydrates exact main + remote guest layout', () => {
  const remoteId = 'gh:Misakago/langcore-live2d-package-template:octocat-langcore';
  const original = {
    main: { offsetX: -0.34, offsetY: 0.04, scale: 0.96, mirror: false, linked: false },
    guests: [
      {
        key: 'orig-1',
        characterId: remoteId,
        offsetX: 0.34,
        offsetY: -0.06,
        scale: 1.08,
        mirror: true,
        linked: true,
        front: true,
      },
    ],
  };

  const shareUrl = buildStudioShareUrl({
    baseHref: 'https://studio.example.com/',
    characterId: 'langcore',
    trackingMode: 'cursor',
    zoom: 0.88,
    panX: 0,
    panY: -0.06,
    backgroundStyle: 'studio',
    encodedCast: encodeCast(original),
    loadedPackageSpecs: ['Misakago/langcore-live2d-package-template'],
  });
  const sp = new URL(shareUrl).searchParams;

  const reg = makeRegistry(['langcore']);
  const plan = createInitialCastHydrationPlan({
    rawUrlCast: sp.get('cast'),
    rawStoredCast: null,
    isObsMode: false,
    hasInitialPackages: resolveInitialPackageSpecs({
      packageRepos: (sp.get('pkg') ?? '').split(','),
      accessoriesRepo: null,
    }).length > 0,
    resolvePackId: reg.resolve,
  });

  // Before ?pkg= finishes: stays solo (centered) while retaining pending hydration plan
  assert.deepEqual(plan.initialCast, createSoloCast());
  assert.ok(plan.pending);
  assert.equal(plan.pending.source, 'url');
  assert.equal(plan.pending.hydratedAny, false);

  // Remote package loads and registers the character
  reg.register(remoteId);
  const step = hydratePendingCastStep(plan.pending, plan.initialCast, reg.resolve);
  assert.equal(step.changed, true);
  assert.equal(step.nextPending, null);
  assert.deepEqual(step.cast.main, original.main);
  assert.equal(step.cast.guests.length, 1);
  assert.equal(step.cast.guests[0].characterId, remoteId);
  assert.equal(step.cast.guests[0].offsetX, 0.34);
  assert.equal(step.cast.guests[0].offsetY, -0.06);
  assert.equal(step.cast.guests[0].scale, 1.08);
  assert.equal(step.cast.guests[0].mirror, true);
  assert.equal(step.cast.guests[0].linked, true);
  assert.equal(step.cast.guests[0].front, true);
});

test('mixed built-in + multi-repo remote cast hydrates progressively in exact order with stable React keys', () => {
  const remoteA = 'gh:Misakago/pkg-a:alice';
  const remoteB = 'gh:Misakago/pkg-b@v2:bob';
  const raw = encodeCast({
    main: { offsetX: 0, offsetY: 0, scale: 0.82, mirror: false, linked: false },
    guests: [
      { key: 'k1', characterId: remoteA, offsetX: 0.28, offsetY: 0, scale: 0.82, mirror: true, linked: true, front: false },
      { key: 'k2', characterId: 'langcore', offsetX: -0.28, offsetY: 0, scale: 0.82, mirror: false, linked: false, front: false },
      { key: 'k3', characterId: remoteB, offsetX: 0.84, offsetY: 0.05, scale: 0.82, mirror: false, linked: false, front: true },
    ],
  });

  const reg = makeRegistry(['langcore']);
  const plan = createInitialCastHydrationPlan({
    rawUrlCast: raw,
    rawStoredCast: null,
    isObsMode: false,
    hasInitialPackages: true,
    resolvePackId: reg.resolve,
  });

  // Startup: built-in guest resolves immediately; dead-stage recovery temporarily links everyone while solo-linked remoteA is pending
  assert.equal(plan.initialCast.guests.length, 1);
  assert.equal(plan.initialCast.guests[0].characterId, 'langcore');
  assert.equal(plan.initialCast.main.linked, true);
  assert.equal(plan.initialCast.guests[0].linked, true);
  const builtInKey = plan.initialCast.guests[0].key;
  assert.ok(plan.pending);

  // Unrelated package loads first -> no-op, preserves exact currentCast reference
  reg.register('gh:Misakago/pkg-unrelated:char');
  const noop = hydratePendingCastStep(plan.pending, plan.initialCast, reg.resolve);
  assert.equal(noop.changed, false);
  assert.equal(noop.cast, plan.initialCast);
  assert.ok(noop.nextPending);

  // pkg-a registers alice -> restores original linked flags (only alice linked) and preserves builtInKey
  reg.register(remoteA);
  const step1 = hydratePendingCastStep(noop.nextPending, noop.cast, reg.resolve);
  assert.equal(step1.changed, true);
  assert.ok(step1.nextPending);
  assert.equal(step1.nextPending.hydratedAny, true);
  assert.deepEqual(
    step1.cast.guests.map((g) => g.characterId),
    [remoteA, 'langcore']
  );
  assert.equal(step1.cast.guests[1].key, builtInKey);
  assert.equal(step1.cast.main.linked, false);
  assert.equal(step1.cast.guests[0].linked, true);
  assert.equal(step1.cast.guests[1].linked, false);
  const aliceKey = step1.cast.guests[0].key;

  // pkg-b registers bob -> resolves all 3 slots in original order and clears pending
  reg.register(remoteB);
  const step2 = hydratePendingCastStep(step1.nextPending, step1.cast, reg.resolve);
  assert.equal(step2.changed, true);
  assert.equal(step2.nextPending, null);
  assert.deepEqual(
    step2.cast.guests.map((g) => g.characterId),
    [remoteA, 'langcore', remoteB]
  );
  assert.equal(step2.cast.guests[0].key, aliceKey);
  assert.equal(step2.cast.guests[1].key, builtInKey);
  assert.equal(step2.cast.guests[2].front, true);
  assert.equal(step2.cast.guests[2].offsetY, 0.05);
});

test('duplicate remote character guests (twins) both hydrate with distinct keys and layouts', () => {
  const remoteId = 'gh:Misakago/pkg-a:twin';
  const raw = encodeCast({
    main: { offsetX: 0, offsetY: 0, scale: 0.92, mirror: false, linked: true },
    guests: [
      { key: 'a', characterId: remoteId, offsetX: -0.6, offsetY: 0, scale: 0.92, mirror: false, linked: true, front: false },
      { key: 'b', characterId: remoteId, offsetX: 0.6, offsetY: 0, scale: 0.92, mirror: true, linked: true, front: true },
    ],
  });

  const reg = makeRegistry(['langcore']);
  const plan = createInitialCastHydrationPlan({
    rawUrlCast: raw,
    rawStoredCast: null,
    isObsMode: false,
    hasInitialPackages: true,
    resolvePackId: reg.resolve,
  });

  reg.register(remoteId);
  const step = hydratePendingCastStep(plan.pending, plan.initialCast, reg.resolve);
  assert.equal(step.changed, true);
  assert.equal(step.nextPending, null);
  assert.equal(step.cast.guests.length, 2);
  assert.notEqual(step.cast.guests[0].key, step.cast.guests[1].key);
  assert.equal(step.cast.guests[0].mirror, false);
  assert.equal(step.cast.guests[1].mirror, true);
  assert.equal(step.cast.guests[1].front, true);
});

test('refresh with stored remote cast defers localStorage flush and OBS never reads localStorage', () => {
  const remoteId = 'gh:Misakago/pkg-a:alice';
  const storedRaw = `_~-0.34~0.00~1.00~l,${remoteId}~0.34~0.00~1.00~lm`;
  const reg = makeRegistry(['langcore']);

  // Non-OBS refresh with ?pkg= retains pending storage plan so mount does not wipe localStorage
  const refreshPlan = createInitialCastHydrationPlan({
    rawUrlCast: null,
    rawStoredCast: storedRaw,
    isObsMode: false,
    hasInitialPackages: true,
    resolvePackId: reg.resolve,
  });
  assert.deepEqual(refreshPlan.initialCast, createSoloCast());
  assert.ok(refreshPlan.pending);
  assert.equal(refreshPlan.pending.source, 'storage');

  // OBS mode with no URL cast must ignore localStorage completely
  const obsStoragePlan = createInitialCastHydrationPlan({
    rawUrlCast: null,
    rawStoredCast: storedRaw,
    isObsMode: true,
    hasInitialPackages: true,
    resolvePackId: reg.resolve,
  });
  assert.deepEqual(obsStoragePlan.initialCast, createSoloCast());
  assert.equal(obsStoragePlan.pending, null);

  // OBS mode WITH explicit ?pkg=...&cast=... URL DOES hydrate remote guests
  const obsUrlPlan = createInitialCastHydrationPlan({
    rawUrlCast: storedRaw,
    rawStoredCast: null,
    isObsMode: true,
    hasInitialPackages: true,
    resolvePackId: reg.resolve,
  });
  assert.ok(obsUrlPlan.pending);
  assert.equal(obsUrlPlan.pending.source, 'url');

  // Without ?pkg= auto-load, no dangling pending plan is created
  const noPkgPlan = createInitialCastHydrationPlan({
    rawUrlCast: null,
    rawStoredCast: storedRaw,
    isObsMode: false,
    hasInitialPackages: false,
    resolvePackId: reg.resolve,
  });
  assert.equal(noPkgPlan.pending, null);

  // Malformed URL cast falls back to stored remote cast when non-OBS and ?pkg= is present
  const malformedUrlPlan = createInitialCastHydrationPlan({
    rawUrlCast: 'not-a-valid-cast',
    rawStoredCast: storedRaw,
    isObsMode: false,
    hasInitialPackages: true,
    resolvePackId: reg.resolve,
  });
  assert.ok(malformedUrlPlan.pending);
  assert.equal(malformedUrlPlan.pending.source, 'storage');

  // Malformed gh: guest token does not keep pending hydration active
  const badTokenPlan = createInitialCastHydrationPlan({
    rawUrlCast: '_~0.00~0.00~1.00~l,gh:invalid~0.34~0.00~1.00~l',
    rawStoredCast: null,
    isObsMode: false,
    hasInitialPackages: true,
    resolvePackId: reg.resolve,
  });
  assert.equal(badTokenPlan.pending, null);
});

test('MAX_GUESTS slot cap clears pending immediately once 3 earlier slots are already resolved', () => {
  const reg = makeRegistry(['a', 'b', 'c']);
  const raw =
    '_~0.00~0.00~0.82~l,a~-0.84~0.00~0.82~l,b~-0.28~0.00~0.82~l,c~0.84~0.00~0.82~l,gh:Misakago/pkg-a:extra~0.28~0.00~0.82~l';
  const parsed = parseRawCast(raw);
  const resolved = resolveParsedCast(parsed, reg.resolve);
  assert.equal(resolved.cast.guests.length, MAX_GUESTS);
  assert.equal(resolved.unresolvedRemoteCount, 0);

  // But when the remote guest precedes built-in overflow entries, it remains pending and claims its slot once loaded
  const prioritizedRaw =
    '_~0.00~0.00~0.82~l,gh:Misakago/pkg-a:priority~-0.84~0.00~0.82~l,a~-0.28~0.00~0.82~l,b~0.28~0.00~0.82~l,c~0.84~0.00~0.82~l';
  const plan = createInitialCastHydrationPlan({
    rawUrlCast: prioritizedRaw,
    rawStoredCast: null,
    isObsMode: false,
    hasInitialPackages: true,
    resolvePackId: reg.resolve,
  });
  assert.deepEqual(plan.initialCast.guests.map((g) => g.characterId), ['a', 'b', 'c']);
  assert.ok(plan.pending);

  reg.register('gh:Misakago/pkg-a:priority');
  const hydrated = hydratePendingCastStep(plan.pending, plan.initialCast, reg.resolve);
  assert.equal(hydrated.changed, true);
  assert.equal(hydrated.nextPending, null);
  assert.deepEqual(
    hydrated.cast.guests.map((g) => g.characterId),
    ['gh:Misakago/pkg-a:priority', 'a', 'b']
  );
});

test('shouldFlushCastStorageOnAutoLoadComplete preserves stored cast on transient errors and cleans resolved/deleted casts', () => {
  // Clean completion (no fetch errors): always flush
  assert.equal(shouldFlushCastStorageOnAutoLoadComplete('storage', false, false), true);
  assert.equal(shouldFlushCastStorageOnAutoLoadComplete('storage', false, true), true);
  assert.equal(shouldFlushCastStorageOnAutoLoadComplete('url', false, false), true);
  assert.equal(shouldFlushCastStorageOnAutoLoadComplete('url', false, true), true);

  // Fetch error occurred: preserve localStorage unless a URL cast partially hydrated
  assert.equal(shouldFlushCastStorageOnAutoLoadComplete('storage', true, false), false);
  assert.equal(shouldFlushCastStorageOnAutoLoadComplete('storage', true, true), false);
  assert.equal(shouldFlushCastStorageOnAutoLoadComplete('url', true, false), false);
  assert.equal(shouldFlushCastStorageOnAutoLoadComplete('url', true, true), true);
});

test('end-to-end auto-load controller + pending cast hydration + user cancellation flow', async () => {
  const remoteA = 'gh:Misakago/pkg-a:alice';
  const remoteB = 'gh:Misakago/pkg-b:bob';
  const raw = `_~-0.60~0.00~0.92~l,${remoteA}~0.00~0.00~0.92~l,${remoteB}~0.60~0.00~0.92~lm`;
  const reg = makeRegistry(['langcore']);

  // 1. Partial completion when pkg-b fails (returns false): alice hydrates and onComplete reports hadError=true
  let liveCast;
  let pending;
  let persisted = raw;
  const plan = createInitialCastHydrationPlan({
    rawUrlCast: null,
    rawStoredCast: raw,
    isObsMode: false,
    hasInitialPackages: true,
    resolvePackId: reg.resolve,
  });
  liveCast = plan.initialCast;
  pending = plan.pending;

  const controller = createInitialPackageAutoLoadController(['Misakago/pkg-a', 'Misakago/pkg-b']);
  const completions = [];
  controller.start(
    async (spec) => {
      if (spec === 'Misakago/pkg-a') {
        reg.register(remoteA);
        if (pending) {
          const step = hydratePendingCastStep(pending, liveCast, reg.resolve);
          pending = step.nextPending;
          if (step.changed) liveCast = step.cast;
        }
        return true;
      }
      return false; // simulate transient error fetching pkg-b
    },
    ({ hadError }) => {
      completions.push(hadError);
      if (!pending) return;
      const prev = pending;
      pending = null;
      if (shouldFlushCastStorageOnAutoLoadComplete(prev.source, hadError, prev.hydratedAny)) {
        persisted = liveCast.guests.length ? encodeCast(liveCast) : '';
      }
    }
  );
  await flushMicrotasks();

  assert.deepEqual(completions, [true]);
  assert.equal(pending, null);
  assert.deepEqual(liveCast.guests.map((g) => g.characterId), [remoteA]);
  // Stored cast preserved across pkg-b's transient failure so next refresh can restore bob
  assert.equal(persisted, raw);

  // 2. Manual user edit before packages finish cancels pending hydration cleanly
  const reg2 = makeRegistry(['langcore']);
  const plan2 = createInitialCastHydrationPlan({
    rawUrlCast: raw,
    rawStoredCast: null,
    isObsMode: false,
    hasInitialPackages: true,
    resolvePackId: reg2.resolve,
  });
  let pending2 = plan2.pending;
  const userCast = decodeCastWithResolver('_~-0.34~0.00~1.00~l,langcore~0.34~0.00~1.00~l', reg2.resolve);
  assert.ok(userCast);
  // User manually edits cast -> cancel pending
  pending2 = null;
  reg2.register(remoteA, remoteB);
  const afterCancel = hydratePendingCastStep(pending2, userCast, reg2.resolve);
  assert.equal(afterCancel.changed, false);
  assert.equal(afterCancel.cast, userCast);
});
