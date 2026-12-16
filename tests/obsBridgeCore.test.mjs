import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

class MockWs extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1; // OPEN
    this.sent = [];
  }
  send(data) {
    this.sent.push(JSON.parse(String(data)));
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
}

function createMockReq(method, url, { host = 'localhost:5173', origin, remoteAddress = '127.0.0.1' } = {}) {
  return {
    method,
    url,
    headers: {
      host,
      ...(origin !== undefined ? { origin } : {}),
    },
    socket: { remoteAddress },
  };
}

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    end(chunk = '') {
      this.body += String(chunk);
    },
  };
}

function makeSnapshot(overrides = {}) {
  return {
    characterId: 'langcore',
    packageRepos: [],
    activeExpressionId: 'happy',
    partStates: {
      hair_bangs: { visible: true, opacity: 0.75 },
      prop_headset: { visible: false, opacity: 1 },
    },
    physicsConfig: {
      enabled: true,
      hairElasticity: 1,
      bodySway: 1,
      eyeBlinkAuto: true,
      breathing: true,
      windStrength: 0,
    },
    trackingConfig: {
      mode: 'webcam',
      smoothing: 0.35,
      headSensitivity: 1.15,
      eyeSensitivity: 1.15,
      mouthSensitivity: 1.15,
      mirror: true,
      showLandmarks: true,
      privacyMode: true,
    },
    stageCast: {
      main: { offsetX: 0, offsetY: 0, scale: 1, mirror: false, linked: true },
      guests: [],
    },
    wornAccessories: [],
    view: { zoom: 1.12, panX: 0.05, panY: -0.08 },
    updatedAt: 1700000000000,
    ...overrides,
  };
}

test('isObsWsUpgradePath isolates /ws/obs-mirror from Vite HMR and other bridges', async () => {
  const { isObsWsUpgradePath } = await import('../server/obsBridgeCore.ts');

  assert.equal(isObsWsUpgradePath('/ws/obs-mirror?role=studio'), true);
  assert.equal(isObsWsUpgradePath('/ws/obs-mirror?role=obs'), true);
  assert.equal(isObsWsUpgradePath('/ws/obs-mirror'), true);
  assert.equal(isObsWsUpgradePath('/pet-ws?role=studio'), false);
  assert.equal(isObsWsUpgradePath('/ws/agent-driver?role=studio'), false);
  assert.equal(isObsWsUpgradePath('/?token=vite-hmr'), false);
  assert.equal(isObsWsUpgradePath(undefined), false);
});

test('isAuthorizedObsRequest enforces loopback host/ip/origin unless allowLan is enabled', async () => {
  const { isAuthorizedObsRequest } = await import('../server/obsBridgeCore.ts');

  assert.equal(
    isAuthorizedObsRequest(
      createMockReq('GET', '/api/obs/status', {
        host: 'localhost:5173',
        origin: 'http://localhost:5173',
        remoteAddress: '127.0.0.1',
      }),
      false
    ),
    true
  );
  assert.equal(
    isAuthorizedObsRequest(
      createMockReq('GET', '/api/obs/status', {
        host: '127.0.0.1:4173',
        remoteAddress: '::ffff:127.0.0.1',
      }),
      false
    ),
    true
  );
  // Rejects LAN IP, non-local Host, or external Origin by default
  assert.equal(
    isAuthorizedObsRequest(
      createMockReq('GET', '/api/obs/status', {
        host: 'localhost:5173',
        remoteAddress: '192.168.1.42',
      }),
      false
    ),
    false
  );
  assert.equal(
    isAuthorizedObsRequest(
      createMockReq('GET', '/api/obs/status', {
        host: '192.168.1.10:5173',
        remoteAddress: '127.0.0.1',
      }),
      false
    ),
    false
  );
  assert.equal(
    isAuthorizedObsRequest(
      createMockReq('GET', '/api/obs/status', {
        host: 'localhost:5173',
        origin: 'https://evil.example.com',
        remoteAddress: '127.0.0.1',
      }),
      false
    ),
    false
  );
  // Opt-in LAN streaming mode allows LAN requests
  assert.equal(
    isAuthorizedObsRequest(
      createMockReq('GET', '/api/obs/status', {
        host: '192.168.1.10:5173',
        origin: 'http://192.168.1.10:5173',
        remoteAddress: '192.168.1.42',
      }),
      true
    ),
    true
  );
});

test('HTTP /api/obs/status responds cleanly and enforces localhost & GET', async () => {
  const { createObsBridgeCore } = await import('../server/obsBridgeCore.ts');
  const core = createObsBridgeCore();

  // Unrelated path ignored
  const resOther = createMockRes();
  assert.equal(core.handleHttpRequest(createMockReq('GET', '/api/pet/status'), resOther), false);

  // GET /api/obs/status
  const resOk = createMockRes();
  assert.equal(core.handleHttpRequest(createMockReq('GET', '/api/obs/status'), resOk), true);
  assert.equal(resOk.statusCode, 200);
  assert.deepEqual(JSON.parse(resOk.body), {
    available: true,
    studioCount: 0,
    obsCount: 0,
  });

  // POST rejected with 405
  const resPost = createMockRes();
  assert.equal(core.handleHttpRequest(createMockReq('POST', '/api/obs/status'), resPost), true);
  assert.equal(resPost.statusCode, 405);

  // Non-local rejected with 403
  const resForbidden = createMockRes();
  assert.equal(
    core.handleHttpRequest(
      createMockReq('GET', '/api/obs/status', { host: '192.168.1.10:5173', remoteAddress: '192.168.1.99' }),
      resForbidden
    ),
    true
  );
  assert.equal(resForbidden.statusCode, 403);
  core.dispose();
});

test('OBS bridge replays cached state/frame, broadcasts to multiple OBS clients, and notifies disconnect', async () => {
  const { createObsBridgeCore } = await import('../server/obsBridgeCore.ts');
  const core = createObsBridgeCore();

  const studioWs = new MockWs();
  core.handleWsConnection(studioWs, 'studio');
  assert.deepEqual(studioWs.sent.at(-1), {
    type: 'obs:status',
    status: { available: true, studioCount: 1, obsCount: 0, isPrimary: true },
  });

  const snap = makeSnapshot({ characterId: 'dafeiyu' });
  studioWs.emit('message', JSON.stringify({ type: 'state:sync', state: snap }));

  // OBS #1 connects -> immediately receives studio:connection + cached snapshot
  const obs1 = new MockWs();
  core.handleWsConnection(obs1, 'obs');
  assert.deepEqual(obs1.sent[0], { type: 'studio:connection', connected: true });
  assert.equal(obs1.sent[1].type, 'state:sync');
  assert.equal(obs1.sent[1].state.characterId, 'dafeiyu');
  assert.equal(obs1.sent[1].state.partStates.hair_bangs.opacity, 0.75);
  assert.deepEqual(studioWs.sent.at(-1), {
    type: 'obs:status',
    status: { available: true, studioCount: 1, obsCount: 1, isPrimary: true },
  });

  // Live frame broadcast & caching
  const frame1 = { params: [12.5, -3.25, 0], ts: 123456 };
  studioWs.emit('message', JSON.stringify({ type: 'frame:params', frame: frame1 }));
  assert.deepEqual(obs1.sent.at(-1), { type: 'frame:params', frame: frame1 });

  // OBS #2 joins -> gets connection + snapshot + latest frame
  const obs2 = new MockWs();
  core.handleWsConnection(obs2, 'obs');
  assert.deepEqual(obs2.sent[0], { type: 'studio:connection', connected: true });
  assert.equal(obs2.sent[1].type, 'state:sync');
  assert.deepEqual(obs2.sent[2], { type: 'frame:params', frame: frame1 });
  assert.deepEqual(studioWs.sent.at(-1), {
    type: 'obs:status',
    status: { available: true, studioCount: 1, obsCount: 2, isPrimary: true },
  });

  // OBS client messages are ignored (cannot spoof Studio state)
  obs1.emit('message', JSON.stringify({ type: 'state:sync', state: makeSnapshot({ characterId: 'spoof' }) }));
  assert.equal(obs2.sent.length, 3);

  // Malformed or oversized payloads from Studio are safely ignored
  studioWs.emit('message', '{not valid json');
  studioWs.emit('message', JSON.stringify({ type: 'frame:params', frame: { bad: true } }));
  assert.equal(obs1.sent.length, 3);

  // Studio disconnects -> all OBS clients notified immediately and stale cached frame cleared
  studioWs.close();
  assert.deepEqual(obs1.sent.at(-1), { type: 'studio:connection', connected: false });
  assert.deepEqual(obs2.sent.at(-1), { type: 'studio:connection', connected: false });

  // New OBS #3 connects while Studio is offline -> sees connected:false + last snapshot, no stale frame
  const obs3 = new MockWs();
  core.handleWsConnection(obs3, 'obs');
  assert.deepEqual(obs3.sent[0], { type: 'studio:connection', connected: false });
  assert.equal(obs3.sent[1].type, 'state:sync');
  assert.equal(obs3.sent.length, 2);

  obs1.close();
  obs2.close();
  obs3.close();
  assert.deepEqual(core.getStatus(), { available: true, studioCount: 0, obsCount: 0 });
  core.dispose();
});

test('primary Studio arbitration prevents frame flicker across multiple Studio tabs and promotes cleanly', async () => {
  const { createObsBridgeCore } = await import('../server/obsBridgeCore.ts');
  const core = createObsBridgeCore();

  const obs = new MockWs();
  core.handleWsConnection(obs, 'obs');

  const studioA = new MockWs();
  core.handleWsConnection(studioA, 'studio');

  const studioB = new MockWs();
  core.handleWsConnection(studioB, 'studio');
  // Latest connected Studio (B) is primary; A is demoted to non-primary
  assert.deepEqual(studioA.sent.at(-1), {
    type: 'obs:status',
    status: { available: true, studioCount: 2, obsCount: 1, isPrimary: false },
  });
  assert.deepEqual(studioB.sent.at(-1), {
    type: 'obs:status',
    status: { available: true, studioCount: 2, obsCount: 1, isPrimary: true },
  });

  // Frames from secondary (A) are ignored while B is primary
  const beforeCount = obs.sent.length;
  studioA.emit('message', JSON.stringify({ type: 'frame:params', frame: { params: [1], ts: 10 } }));
  assert.equal(obs.sent.length, beforeCount);

  // Frames from primary (B) are relayed
  studioB.emit('message', JSON.stringify({ type: 'frame:params', frame: { params: [2], ts: 20 } }));
  assert.deepEqual(obs.sent.at(-1), { type: 'frame:params', frame: { params: [2], ts: 20 } });

  // Interacting with Studio A (sending state:sync) promotes A to primary & updates status on both tabs
  studioA.emit('message', JSON.stringify({ type: 'state:sync', state: makeSnapshot({ characterId: 'langcore' }) }));
  assert.equal(studioA.sent.at(-1).status.isPrimary, true);
  assert.equal(studioB.sent.at(-1).status.isPrimary, false);
  studioB.emit('message', JSON.stringify({ type: 'frame:params', frame: { params: [99], ts: 30 } }));
  studioA.emit('message', JSON.stringify({ type: 'frame:params', frame: { params: [7], ts: 40 } }));
  assert.deepEqual(obs.sent.at(-1), { type: 'frame:params', frame: { params: [7], ts: 40 } });

  // Closing primary (A) promotes remaining Studio (B) without emitting studio:connection false
  studioA.close();
  assert.equal(studioB.sent.at(-1).status.isPrimary, true);
  assert.equal(studioB.sent.at(-1).status.studioCount, 1);
  assert.notEqual(obs.sent.at(-1).type, 'studio:connection');
  studioB.emit('message', JSON.stringify({ type: 'frame:params', frame: { params: [42], ts: 50 } }));
  assert.deepEqual(obs.sent.at(-1), { type: 'frame:params', frame: { params: [42], ts: 50 } });

  // Invalid non-finite view values in state:sync are rejected
  const obsLenBeforeBad = obs.sent.length;
  studioB.emit(
    'message',
    JSON.stringify({
      type: 'state:sync',
      state: makeSnapshot({ view: { zoom: null, panX: 0, panY: 0 } }),
    })
  );
  assert.equal(obs.sent.length, obsLenBeforeBad);

  // Closing last Studio (B) notifies OBS of disconnect
  studioB.close();
  assert.deepEqual(obs.sent.at(-1), { type: 'studio:connection', connected: false });

  obs.close();
  core.dispose();
});

test('encodeParamValues / decodeParamValues round-trip cleanly with quantization & fallback', async () => {
  const { createDefaultParams } = await import('../src/types/live2d.ts');
  const {
    OBS_PARAM_ORDER,
    encodeParamValues,
    decodeParamValues,
    paramsArrayChanged,
  } = await import('../src/types/obsBridge.ts');

  const src = createDefaultParams();
  src.ParamAngleX = 14.123456;
  src.ParamEyeLOpen = 0.23456;
  src.ParamEyeBallDiffX = -0.34567;
  src.ParamEyeBallDiffY = 0.12344;
  src.ParamMouthOpenY = 0.88888;
  src.ParamMouthTongueOut = 0.65432;
  src.ParamMouthPress = 0.43219;
  src.ParamMouthShrug = 0.56789;
  src.ParamMouthUpperUp = 0.65432;
  src.ParamMouthLowerDown = 0.34567;
  src.ParamNoseSneer = 0.78901;
  src.ParamHairFront = -0.45678;

  assert.ok(OBS_PARAM_ORDER.includes('ParamMouthTongueOut'));

  const buf = [];
  const encoded = encodeParamValues(src, buf);
  assert.equal(encoded, buf);
  assert.equal(encoded.length, OBS_PARAM_ORDER.length);

  const scratch = createDefaultParams();
  const decoded = decodeParamValues(encoded, scratch);
  assert.equal(decoded, scratch);
  assert.equal(decoded.ParamAngleX, 14.1235);
  assert.equal(decoded.ParamEyeLOpen, 0.2346);
  assert.equal(decoded.ParamEyeBallDiffX, -0.3457);
  assert.equal(decoded.ParamEyeBallDiffY, 0.1234);
  assert.equal(decoded.ParamMouthOpenY, 0.8889);
  assert.equal(decoded.ParamMouthTongueOut, 0.6543);
  assert.equal(decoded.ParamMouthPress, 0.4322);
  assert.equal(decoded.ParamMouthShrug, 0.5679);
  assert.equal(decoded.ParamMouthUpperUp, 0.6543);
  assert.equal(decoded.ParamMouthLowerDown, 0.3457);
  assert.equal(decoded.ParamNoseSneer, 0.789);
  assert.equal(decoded.ParamHairFront, -0.4568);

  // Dirty check detects subtle changes & skips identical frames
  assert.equal(paramsArrayChanged(encoded.slice(), encoded), false);
  const nudged = encoded.slice();
  nudged[0] += 0.001;
  assert.equal(paramsArrayChanged(encoded, nudged), true);

  // Short / malformed arrays safely fall back to parameter defaults
  const partial = decodeParamValues([NaN, 5]);
  assert.equal(partial.ParamAngleX, 0);
  assert.equal(partial.ParamAngleY, 5);
  assert.equal(partial.ParamEyeLOpen, 1);
  assert.equal(partial.ParamEyeBallDiffX, 0);
  assert.equal(partial.ParamEyeBallDiffY, 0);
  assert.equal(partial.ParamMouthTongueOut, 0);
  assert.equal(partial.ParamMouthPress, 0);
  assert.equal(partial.ParamMouthShrug, 0);
  assert.equal(partial.ParamMouthUpperUp, 0);
  assert.equal(partial.ParamMouthLowerDown, 0);
  assert.equal(partial.ParamNoseSneer, 0);
});

test('resolveObsViewLock and buildObsTransparentUrl support live follow & explicit lock', async () => {
  const { resolveObsViewLock, buildObsTransparentUrl } = await import('../src/types/obsBridge.ts');

  // Bare ?obs=1 follows Studio framing
  assert.equal(resolveObsViewLock('?obs=1'), false);
  assert.equal(resolveObsViewLock('?obs=1&char=langcore'), false);

  // Explicit lockView=1 locks framing
  assert.equal(resolveObsViewLock('?obs=1&char=langcore&lockView=1'), true);
  assert.equal(resolveObsViewLock('?obs=1&lockView=true'), true);

  // Legacy URLs with explicit zoom/pan stay locked for backward compatibility
  assert.equal(resolveObsViewLock('?obs=1&char=langcore&zoom=1.25&panY=-0.18'), true);
  assert.equal(resolveObsViewLock('?obs=1&panX=0.10'), true);

  // Explicit lockView=0 overrides zoom/pan lock
  assert.equal(resolveObsViewLock('?obs=1&zoom=1.25&lockView=0'), false);

  // URL builder round-trips (default clean URL omits lock/zoom params so Studio toggle controls live)
  const cleanUrl = buildObsTransparentUrl({
    origin: 'http://localhost:5173',
    pathname: '/',
    characterId: 'langcore',
  });
  assert.equal(cleanUrl, 'http://localhost:5173/?obs=1&char=langcore');
  assert.equal(resolveObsViewLock(new URL(cleanUrl).search), false);

  const followUrl = buildObsTransparentUrl({
    origin: 'http://localhost:5173',
    pathname: '/',
    characterId: 'langcore',
    lockView: false,
    view: { zoom: 1.2, panX: 0.1, panY: -0.05 },
  });
  assert.equal(followUrl, 'http://localhost:5173/?obs=1&char=langcore');
  assert.equal(resolveObsViewLock(new URL(followUrl).search), false);

  const lockedUrl = buildObsTransparentUrl({
    origin: 'http://localhost:5173',
    pathname: '/',
    characterId: 'dafeiyu',
    lockView: true,
    view: { zoom: 1.25, panX: 0.05, panY: -0.18 },
  });
  assert.equal(
    lockedUrl,
    'http://localhost:5173/?obs=1&char=dafeiyu&lockView=1&zoom=1.25&panX=0.05&panY=-0.18'
  );
  assert.equal(resolveObsViewLock(new URL(lockedUrl).search), true);
});

test('resolveObsDriverTier follows 4-tier priority (studio -> iphone -> explicit -> idle)', async () => {
  const { resolveObsDriverTier } = await import('../src/types/obsBridge.ts');

  // Tier 1: Studio connected & fresh frame wins over everything
  assert.equal(
    resolveObsDriverTier({
      studioConnected: true,
      lastStudioFrameAgeMs: 40,
      iphoneReceiving: true,
      explicitWebcam: true,
      explicitDemo: true,
    }),
    'studio-mirror'
  );

  // Tier 2: Studio stalled/offline -> seamless fallback to direct iPhone
  assert.equal(
    resolveObsDriverTier({
      studioConnected: true,
      lastStudioFrameAgeMs: 2500,
      iphoneReceiving: true,
      explicitWebcam: true,
      explicitDemo: false,
    }),
    'iphone-direct'
  );
  assert.equal(
    resolveObsDriverTier({
      studioConnected: false,
      lastStudioFrameAgeMs: 10,
      iphoneReceiving: true,
      explicitWebcam: false,
      explicitDemo: false,
    }),
    'iphone-direct'
  );

  // Tier 3: Standalone explicit webcam or demo when Studio & iPhone are inactive
  assert.equal(
    resolveObsDriverTier({
      studioConnected: false,
      lastStudioFrameAgeMs: Infinity,
      iphoneReceiving: false,
      explicitWebcam: true,
      explicitDemo: false,
    }),
    'explicit-local'
  );
  assert.equal(
    resolveObsDriverTier({
      studioConnected: false,
      lastStudioFrameAgeMs: Infinity,
      iphoneReceiving: false,
      explicitWebcam: false,
      explicitDemo: true,
    }),
    'explicit-local'
  );

  // Tier 4: Idle hold
  assert.equal(
    resolveObsDriverTier({
      studioConnected: false,
      lastStudioFrameAgeMs: Infinity,
      iphoneReceiving: false,
      explicitWebcam: false,
      explicitDemo: false,
    }),
    'idle-hold'
  );
});
