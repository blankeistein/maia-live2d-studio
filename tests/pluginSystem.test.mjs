import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDeclarativePluginManifest,
  sanitizeLive2DParamPatch,
} from '../src/plugins/declarativePlugins.ts';
import {
  PLUGIN_RPC_PROTOCOL,
  SANDBOX_NAVIGATED_EVENT,
  SANDBOX_PLUGIN_CSP,
  buildSandboxedPluginSrcdoc,
  clearRepoPluginStorage,
  createPluginRpcDispatcher,
  createSandboxNavigationGuard,
  getPluginStoragePrefix,
  readScopedPluginStorage,
  resolveEffectivePluginUiMode,
  writeScopedPluginStorage,
} from '../src/plugins/pluginSandboxBridge.ts';
import { PACKAGE_LIMITS } from '../src/packages/packageProtocol.ts';
import { parseGitHubRepoSpec } from '../src/accessories/githubAccessoryRepo.ts';

test('parseDeclarativePluginManifest clamps params, filters unsafe themes, and parses motions', () => {
  const repo = parseGitHubRepoSpec('Misakago/pkg-demo');
  assert.ok(repo);

  const loaded = parseDeclarativePluginManifest(
    {
      schema: 1,
      name: { en: 'Cyber Vibes', 'zh-CN': '赛博氛围' },
      expressions: [
        {
          id: 'super-smile',
          label: { en: 'Super Smile' },
          params: {
            ParamAngleX: 999, // clamped to 30
            ParamMouthForm: 1,
            ParamHairFront: 1, // read-only physics -> stripped
            UnknownParam: 5, // unknown -> stripped
          },
        },
      ],
      motions: [
        {
          id: 'sway',
          label: 'Sway',
          loop: true,
          keyframes: [
            { t: 0, params: { ParamAngleZ: -10 } },
            { t: 1.5, params: { ParamAngleZ: 10 } },
          ],
        },
      ],
      themes: [
        {
          id: 'safe-night',
          label: 'Night',
          backgroundCss: 'radial-gradient(circle at 50% 40%, #1e3a8a 0%, #020617 100%)',
        },
        {
          id: 'evil-css',
          label: 'Evil',
          backgroundCss: 'url(https://evil.com/tracker.png)',
        },
      ],
    },
    {
      repo,
      pluginId: 'cyber-vibes',
      pluginDir: 'plugins/cyber-vibes',
      entryPath: 'plugins/cyber-vibes/plugin.json',
      assetBaseUrl: 'https://cdn.jsdelivr.net/gh/Misakago/pkg-demo@main',
    }
  );

  assert.equal(loaded.expressions.length, 1);
  assert.equal(loaded.expressions[0].params.ParamAngleX, 30);
  assert.equal(loaded.expressions[0].params.ParamHairFront, undefined);
  assert.equal(loaded.motions.length, 1);
  assert.equal(loaded.motions[0].loop, true);
  assert.equal(loaded.themes.length, 1);
  assert.equal(loaded.themes[0].id, 'safe-night');
});

test('buildSandboxedPluginSrcdoc injects strict CSP and strips competing CSP/base/refresh tags', () => {
  const html = `<html><head><meta http-equiv="Content-Security-Policy" content="default-src *"><meta http-equiv="refresh" content="0;url=https://evil.com"><base href="https://evil.com/"><meta name="viewport" content="width=device-width"><title>P</title></head><body>Hi</body></html>`;
  const srcdoc = buildSandboxedPluginSrcdoc(html, 'plugins/pomo/index.html', 'dark');

  assert.ok(
    srcdoc.startsWith(
      `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${SANDBOX_PLUGIN_CSP}">`
    )
  );
  assert.ok(SANDBOX_PLUGIN_CSP.includes("base-uri 'none'"));
  assert.ok(SANDBOX_PLUGIN_CSP.includes("form-action 'none'"));
  assert.ok(!srcdoc.includes('default-src *'));
  assert.ok(!srcdoc.includes('https://evil.com'));
  assert.ok(!/http-equiv\s*=\s*["']?refresh/i.test(srcdoc));
  assert.ok(srcdoc.includes('<meta name="viewport" content="width=device-width">'));
  assert.ok(srcdoc.includes('window.LangCore'));
});

test('buildSandboxedPluginSrcdoc blocks HTML <head> regex bypasses and nested tag mutations', () => {
  const expectedPrefix = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${SANDBOX_PLUGIN_CSP}">`;
  const payloads = [
    '<!-- <head> --><script>fetch("https://evil.example")</script>',
    '<!doctype html><script>fetch("https://evil.example")</script><head></head>',
    '<title><head></title><script>fetch("https://evil.example")</script>',
    '<body><script>fetch("https://evil.example")</script></body><head></head>',
    '<div title="<head>"></div><script>fetch("https://evil.example")</script>',
    '\uFEFF<!-- <head> --><script>1</script>',
  ];

  for (const payload of payloads) {
    const srcdoc = buildSandboxedPluginSrcdoc(payload, 'plugins/evil/index.html', 'light');
    assert.ok(
      srcdoc.startsWith(expectedPrefix),
      `CSP preamble must always be prepended before untrusted HTML for: ${payload}`
    );
    const cspIdx = srcdoc.indexOf(SANDBOX_PLUGIN_CSP);
    const payloadScriptIdx = srcdoc.indexOf('evil.example');
    if (payloadScriptIdx !== -1) {
      assert.ok(cspIdx > 0 && cspIdx < payloadScriptIdx);
    }
  }

  // Nested/mutated <base>, unbalanced unquoted quotes, leading '=' attr names (HTML5 §13.2.5.32),
  // and quoted '>' in <meta http-equiv=refresh>
  const mutated =
    '<bas<base>e href="https://evil.example/">' +
    '<meta data-x=">" http-equiv="&#x72;efresh" content="0;url=https://evil.example/">' +
    '<meta a=b" http-equiv=refresh content=0;url=https://evil.example/>' +
    '<meta a=b" data-x=">" http-equiv=refresh content=0;url=https://evil.example/>' +
    '<meta =" http-equiv=refresh content="0;url=https://evil.example/" a="">' +
    '<meta ==">" http-equiv=refresh content="0;url=https://evil.example/">' +
    '<me<meta http-equiv=refresh>ta http-equiv="refresh" content="0;url=https://evil.example/">';
  const cleaned = buildSandboxedPluginSrcdoc(mutated, 'plugins/mut/index.html', 'light');
  assert.ok(!/<base\b/i.test(cleaned));
  assert.ok(!cleaned.includes('https://evil.example/'));

  // Deep nesting (40 layers) is stripped to fixpoint while keeping benign surrounding HTML
  const deep40 =
    '<div id="ok">hi</div>' +
    '<me'.repeat(40) +
    '<meta http-equiv=refresh>' +
    'ta http-equiv=refresh content="0;url=https://evil.example/">'.repeat(40);
  const cleaned40 = buildSandboxedPluginSrcdoc(deep40, 'plugins/deep40/index.html', 'light');
  assert.ok(cleaned40.includes('<div id="ok">hi</div>'));
  assert.ok(!cleaned40.includes('https://evil.example/'));

  // Extreme nesting (>64 layers) fails closed in O(N) without allowing any <meta>/<base> through
  const deep80 =
    '<ba'.repeat(80) + '<base>' + 'se href="https://evil.example/">'.repeat(80);
  const cleaned80 = buildSandboxedPluginSrcdoc(deep80, 'plugins/deep80/index.html', 'light');
  const untrustedPart80 = cleaned80.slice(cleaned80.indexOf('</script>') + '</script>'.length);
  assert.ok(!/<base\b/i.test(untrustedPart80));
  assert.ok(!untrustedPart80.includes('<'));
});

test('createSandboxNavigationGuard and dispatcher.revoke block both parse-time and post-load navigation escape', () => {
  const guard = createSandboxNavigationGuard('doc-light', 'sb_1');
  assert.equal(guard.recordLoad(), 'initial');
  assert.equal(guard.isRevoked(), false);

  // Legitimate theme switch changes srcdoc + sessionId; pagehide from superseded sb_1 is ignored
  guard.resetForSrcdoc('doc-dark', 'sb_2');
  assert.equal(
    guard.handleLifecycleMessage({
      protocol: PLUGIN_RPC_PROTOCOL,
      event: SANDBOX_NAVIGATED_EVENT,
      sessionId: 'sb_1',
    }),
    'ignored'
  );
  assert.equal(guard.isRevoked(), false);
  assert.equal(guard.recordLoad(), 'initial');
  assert.equal(guard.isRevoked(), false);

  // Second load for the same srcdoc means post-load navigation -> permanently revoked
  assert.equal(guard.recordLoad(), 'navigated');
  assert.equal(guard.isRevoked(), true);

  // Subsequent srcdoc reset cannot un-revoke a compromised session
  guard.resetForSrcdoc('doc-light-2', 'sb_3');
  assert.equal(guard.isRevoked(), true);
  assert.equal(guard.recordLoad(), 'navigated');

  // Synchronous parse-time navigation fires pagehide for active session BEFORE any load completes
  const earlyNavGuard = createSandboxNavigationGuard('doc-early', 'sb_early');
  assert.equal(
    earlyNavGuard.handleLifecycleMessage({
      protocol: PLUGIN_RPC_PROTOCOL,
      event: SANDBOX_NAVIGATED_EVENT,
      sessionId: 'sb_early',
    }),
    'navigated'
  );
  assert.equal(earlyNavGuard.isRevoked(), true);
  // First load (now belonging to the navigated external page) is rejected too
  assert.equal(earlyNavGuard.recordLoad(), 'navigated');

  // Bootstrap script includes pagehide hook (without deprecated unload), validates parent source,
  // and escapes '</script>' inside sessionId safely
  const srcdocWithSession = buildSandboxedPluginSrcdoc(
    '<div>hi</div>',
    'p.html',
    'light',
    'sb_</script><script>alert(1)</script>'
  );
  assert.ok(srcdocWithSession.includes("addEventListener('pagehide'"));
  assert.ok(!srcdocWithSession.includes("addEventListener('unload'"));
  assert.ok(srcdocWithSession.includes('ev.source !== parentWin'));
  assert.ok(srcdocWithSession.includes('\\u003c/script\\u003e'));
  assert.equal(srcdocWithSession.split('</script>').length, 2);

  // Revoking the dispatcher rejects all further RPC calls without invoking handlers
  let invoked = false;
  const dispatcher = createPluginRpcDispatcher(
    {
      key: 'Misakago/demo:plugin:nav',
      repoSpec: 'Misakago/demo',
      id: 'nav',
      permissions: ['params:read'],
    },
    {
      getParams: () => {
        invoked = true;
        return { ParamAngleX: 10 };
      },
      setParams: () => {},
      clearParams: () => {},
      triggerExpression: () => true,
      playTimeline: () => {},
    }
  );
  // Lifecycle event messages (e.g. superseded pagehide on theme switch) are ignored by RPC dispatcher
  assert.equal(
    dispatcher.handleMessage(
      { protocol: PLUGIN_RPC_PROTOCOL, event: SANDBOX_NAVIGATED_EVENT, sessionId: 'sb_old' },
      1000
    ),
    null
  );
  dispatcher.revoke('Plugin navigated outside sandbox');
  assert.equal(dispatcher.isRevoked(), true);
  assert.equal(
    dispatcher.handleMessage(
      { protocol: PLUGIN_RPC_PROTOCOL, event: SANDBOX_NAVIGATED_EVENT, sessionId: 'sb_old' },
      1000
    ),
    null
  );
  const res = dispatcher.handleMessage(
    { protocol: PLUGIN_RPC_PROTOCOL, id: 'after-nav', method: 'params.get' },
    1000
  );
  assert.equal(res?.ok, false);
  assert.match(res?.error ?? '', /navigated outside sandbox/i);
  assert.equal(invoked, false);
});

test('resolveEffectivePluginUiMode enforces ui:widget permission', () => {
  assert.equal(
    resolveEffectivePluginUiMode({ uiMode: 'widget', permissions: [] }),
    'headless'
  );
  assert.equal(
    resolveEffectivePluginUiMode({ uiMode: 'widget', permissions: ['params:read'] }),
    'headless'
  );
  assert.equal(
    resolveEffectivePluginUiMode({ uiMode: 'widget', permissions: ['ui:widget'] }),
    'widget'
  );
  assert.equal(
    resolveEffectivePluginUiMode({ uiMode: 'headless', permissions: ['ui:widget'] }),
    'headless'
  );
});

function createMockStorage(opts = {}) {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(i) {
      return Array.from(map.keys())[i] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      if (opts.throwOnSet) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    _map: map,
  };
}

test('scoped plugin storage enforces key count, total byte quota, QuotaExceededError propagation, and repo unload cleanup', () => {
  const storage = createMockStorage();
  storage.setItem('live2d-studio-theme', 'dark');
  const prefix = getPluginStoragePrefix('Misakago/demo', 'pomo');
  const pinnedPrefix = getPluginStoragePrefix('Misakago/demo@v1.0.0', 'pomo');
  const suffixPrefix = getPluginStoragePrefix('Misakago/demo-extra', 'pomo');

  // Seed unrelated repos and host keys that must remain intact on unload
  assert.equal(writeScopedPluginStorage(storage, pinnedPrefix, 'k', 'v').ok, true);
  assert.equal(writeScopedPluginStorage(storage, suffixPrefix, 'k', 'v').ok, true);

  // Total byte cap across multiple keys (64 KB UTF-16 = 32768 chars total incl. keys)
  const chunk = 'a'.repeat(16_000); // 32_000 bytes
  assert.equal(writeScopedPluginStorage(storage, prefix, 'a', chunk).ok, true);
  assert.equal(writeScopedPluginStorage(storage, prefix, 'b', chunk).ok, true);
  const overQuota = writeScopedPluginStorage(storage, prefix, 'c', 'x'.repeat(1_000));
  assert.equal(overQuota.ok, false);
  assert.match(overQuota.error ?? '', /quota exceeded/i);

  // Updating an existing key within total quota succeeds
  assert.equal(writeScopedPluginStorage(storage, prefix, 'b', 'small').ok, true);
  assert.equal(readScopedPluginStorage(storage, prefix, 'b'), 'small');

  // Deleting keys frees quota and removing repo clears only Misakago/demo:*
  assert.equal(writeScopedPluginStorage(storage, prefix, 'a', null).ok, true);
  assert.equal(writeScopedPluginStorage(storage, prefix, 'b', null).ok, true);

  // Key count cap (max 32 keys)
  for (let i = 0; i < PACKAGE_LIMITS.maxPluginStorageKeys; i++) {
    assert.equal(writeScopedPluginStorage(storage, prefix, `k${i}`, '1').ok, true);
  }
  const overKeys = writeScopedPluginStorage(storage, prefix, 'k_overflow', '1');
  assert.equal(overKeys.ok, false);
  assert.match(overKeys.error ?? '', /key limit exceeded/i);

  // Unload clears all Misakago/demo:* plugin keys without touching @v1.0.0, -extra, or Studio keys
  const removed = clearRepoPluginStorage(() => storage, 'Misakago/demo');
  assert.equal(removed, PACKAGE_LIMITS.maxPluginStorageKeys);
  assert.equal(storage.getItem('live2d-studio-theme'), 'dark');
  assert.equal(readScopedPluginStorage(storage, pinnedPrefix, 'k'), 'v');
  assert.equal(readScopedPluginStorage(storage, suffixPrefix, 'k'), 'v');
  assert.equal(readScopedPluginStorage(storage, prefix, 'k0'), null);

  // Empty prefix/key and malformed repoSpec containing ':' are rejected safely
  assert.equal(readScopedPluginStorage(storage, '', 'live2d-studio-theme'), null);
  assert.equal(readScopedPluginStorage(storage, prefix, ''), null);
  assert.equal(writeScopedPluginStorage(storage, '', 'live2d-studio-theme', 'light').ok, false);
  assert.equal(writeScopedPluginStorage(storage, prefix, '', 'x').ok, false);
  assert.equal(clearRepoPluginStorage(() => storage, 'Misakago/demo:pomo'), 0);
  assert.equal(storage.getItem('live2d-studio-theme'), 'dark');

  // Partial removeItem failure still removes remaining repo keys and counts only removed keys
  const partialFailStorage = createMockStorage();
  const partialPrefix = getPluginStoragePrefix('Misakago/partial', 'p1');
  assert.equal(writeScopedPluginStorage(partialFailStorage, partialPrefix, 'a', '1').ok, true);
  assert.equal(writeScopedPluginStorage(partialFailStorage, partialPrefix, 'b', '2').ok, true);
  const origRemove = partialFailStorage.removeItem.bind(partialFailStorage);
  partialFailStorage.removeItem = (k) => {
    if (k.endsWith(':a')) throw new Error('IOError');
    origRemove(k);
  };
  assert.equal(clearRepoPluginStorage(partialFailStorage, 'Misakago/partial'), 1);
  assert.equal(readScopedPluginStorage(partialFailStorage, partialPrefix, 'b'), null);

  // Throwing storage getter and QuotaExceededError are handled safely and surface ok: false
  assert.equal(
    clearRepoPluginStorage(() => {
      throw new Error('SecurityError');
    }, 'Misakago/demo'),
    0
  );
  const fullStorage = createMockStorage({ throwOnSet: true });
  const dispatcher = createPluginRpcDispatcher(
    {
      key: 'Misakago/demo:plugin:pomo',
      repoSpec: 'Misakago/demo',
      id: 'pomo',
      permissions: ['storage:scoped'],
    },
    {
      getParams: () => ({}),
      setParams: () => {},
      clearParams: () => {},
      triggerExpression: () => true,
      playTimeline: () => {},
      storageGet: (p, k) => readScopedPluginStorage(() => fullStorage, p, k),
      storageSet: (p, k, v) => writeScopedPluginStorage(() => fullStorage, p, k, v),
    }
  );
  const failedSet = dispatcher.handleMessage(
    {
      protocol: PLUGIN_RPC_PROTOCOL,
      id: 'quota-fail',
      method: 'storage.set',
      payload: { key: 'x', value: 'hello' },
    },
    1000
  );
  assert.equal(failedSet?.ok, false);
  assert.match(failedSet?.error ?? '', /quota exceeded/i);
});

test('createPluginRpcDispatcher enforces permissions, clamps params, and rate limits calls', () => {
  let lastPatch = null;
  let triggered = null;
  const store = new Map();

  const dispatcher = createPluginRpcDispatcher(
    {
      key: 'Misakago/demo:plugin:pomo',
      repoSpec: 'Misakago/demo',
      id: 'pomo',
      permissions: ['params:write', 'expressions:trigger', 'storage:scoped'],
    },
    {
      getParams: () => ({ ParamAngleX: 5 }),
      setParams: (_k, patch) => {
        lastPatch = patch;
      },
      clearParams: () => {
        lastPatch = null;
      },
      triggerExpression: (id) => {
        triggered = id;
        return true;
      },
      playTimeline: () => {},
      storageGet: (prefix, key) => store.get(prefix + key) ?? null,
      storageSet: (prefix, key, val) => {
        if (val === null) store.delete(prefix + key);
        else store.set(prefix + key, val);
      },
    }
  );

  // Denied because params:read was not granted
  const denied = dispatcher.handleMessage(
    { protocol: PLUGIN_RPC_PROTOCOL, id: '1', method: 'params.get' },
    1000
  );
  assert.equal(denied?.ok, false);
  assert.match(denied?.error ?? '', /Permission denied/);

  // Allowed params.set clamps out-of-range values
  const setRes = dispatcher.handleMessage(
    {
      protocol: PLUGIN_RPC_PROTOCOL,
      id: '2',
      method: 'params.set',
      payload: { patch: { ParamAngleX: 999, ParamMouthForm: -5 } },
    },
    1000
  );
  assert.equal(setRes?.ok, true);
  assert.deepEqual(lastPatch, { ParamAngleX: 30, ParamMouthForm: -1 });

  // Allowed expression.trigger
  const exprRes = dispatcher.handleMessage(
    {
      protocol: PLUGIN_RPC_PROTOCOL,
      id: '3',
      method: 'expression.trigger',
      payload: { expressionId: 'focused' },
    },
    1000
  );
  assert.equal(exprRes?.ok, true);
  assert.equal(triggered, 'focused');

  // Scoped storage round-trip
  dispatcher.handleMessage(
    {
      protocol: PLUGIN_RPC_PROTOCOL,
      id: '4',
      method: 'storage.set',
      payload: { key: 'done', value: '3' },
    },
    1000
  );
  const getRes = dispatcher.handleMessage(
    {
      protocol: PLUGIN_RPC_PROTOCOL,
      id: '5',
      method: 'storage.get',
      payload: { key: 'done' },
    },
    1000
  );
  assert.equal(getRes?.result, '3');

  // Rate limit check (60 calls/sec cap)
  let rateLimited = false;
  for (let i = 0; i < 65; i++) {
    const res = dispatcher.handleMessage(
      { protocol: PLUGIN_RPC_PROTOCOL, id: `rl_${i}`, method: 'expression.trigger', payload: { expressionId: 'happy' } },
      2000
    );
    if (res && !res.ok && /Rate limit/i.test(res.error ?? '')) {
      rateLimited = true;
      break;
    }
  }
  assert.equal(rateLimited, true);

  // Sanitize helper standalone check (ParamEyeLOpen max is 1.25 in PARAM_DEFINITIONS)
  assert.deepEqual(sanitizeLive2DParamPatch({ ParamEyeLOpen: 5, ParamEyeROpen: -2 }), {
    ParamEyeLOpen: 1.25,
    ParamEyeROpen: 0,
  });
});

test('createPluginRpcDispatcher enforces total storage bytes and key count even with custom handlers', () => {
  const store = new Map();
  const dispatcher = createPluginRpcDispatcher(
    {
      key: 'Misakago/demo:plugin:quota',
      repoSpec: 'Misakago/demo',
      id: 'quota',
      permissions: ['storage:scoped'],
    },
    {
      getParams: () => ({}),
      setParams: () => {},
      clearParams: () => {},
      triggerExpression: () => true,
      playTimeline: () => {},
      storageGet: (p, k) => store.get(p + k) ?? null,
      storageSet: (p, k, v) => {
        if (v === null) store.delete(p + k);
        else store.set(p + k, v);
      },
    }
  );

  // Exceeding 64 KB total across two keys is rejected
  const first = dispatcher.handleMessage(
    {
      protocol: PLUGIN_RPC_PROTOCOL,
      id: 's1',
      method: 'storage.set',
      payload: { key: 'a', value: 'x'.repeat(20_000) },
    },
    1000
  );
  assert.equal(first?.ok, true);

  const second = dispatcher.handleMessage(
    {
      protocol: PLUGIN_RPC_PROTOCOL,
      id: 's2',
      method: 'storage.set',
      payload: { key: 'b', value: 'x'.repeat(20_000) },
    },
    1000
  );
  assert.equal(second?.ok, false);
  assert.match(second?.error ?? '', /quota exceeded/i);

  // Removing 'a' frees quota so 'b' can now be written
  const del = dispatcher.handleMessage(
    {
      protocol: PLUGIN_RPC_PROTOCOL,
      id: 's3',
      method: 'storage.set',
      payload: { key: 'a', value: null },
    },
    1000
  );
  assert.equal(del?.ok, true);

  const retry = dispatcher.handleMessage(
    {
      protocol: PLUGIN_RPC_PROTOCOL,
      id: 's4',
      method: 'storage.set',
      payload: { key: 'b', value: 'x'.repeat(20_000) },
    },
    1000
  );
  assert.equal(retry?.ok, true);
});
