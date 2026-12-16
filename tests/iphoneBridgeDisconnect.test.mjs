import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  createBridgeController,
  isAllowedBridgeOrigin,
  sanitizeControlPatch,
} from '../scripts/vtsIphoneBridgePlugin.mjs';
import { IPhoneVtsTracker } from '../src/engine/iphoneTracker.ts';
import { DEFAULT_FACE_TRACKING_CONFIG } from '../src/types/live2d.ts';

function createFakeTimers() {
  let nextId = 1;
  const active = new Map();
  return {
    active,
    setInterval(fn, ms) {
      const id = nextId++;
      active.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      active.delete(id);
    },
    tickAll() {
      for (const entry of [...active.values()]) {
        entry.fn();
      }
    },
  };
}

function createMockUdpSocket({ deferBind = false, port = 11125 } = {}) {
  const sock = new EventEmitter();
  sock.closed = false;
  sock.sent = [];
  let pendingBind = null;

  sock.bind = (_port, _host, cb) => {
    const complete = () => {
      cb?.();
    };
    if (deferBind) {
      pendingBind = complete;
    } else {
      queueMicrotask(complete);
    }
  };
  sock.completeBind = () => {
    const fn = pendingBind;
    pendingBind = null;
    fn?.();
  };
  sock.address = () => ({ port });
  sock.send = (buf, offset, length, targetPort, targetIp, cb) => {
    sock.sent.push({
      payload: buf.subarray(offset, offset + length).toString('utf8'),
      targetPort,
      targetIp,
    });
    cb?.(null);
  };
  sock.close = () => {
    sock.closed = true;
  };
  return sock;
}

function createMockSseClient(bridge) {
  const req = new EventEmitter();
  req.url = '/api/iphone/stream';
  req.method = 'GET';
  req.socket = { setNoDelay() {} };

  const events = [];
  const res = {
    ended: false,
    headers: {},
    setHeader(k, v) {
      this.headers[k] = v;
    },
    writeHead(_status, headers) {
      Object.assign(this.headers, headers);
    },
    flushHeaders() {},
    write(chunk) {
      const text = String(chunk);
      const match = /^event:\s*(\S+)\ndata:\s*(.+)\n\n$/s.exec(text);
      if (match) {
        events.push({ event: match[1], data: JSON.parse(match[2]) });
      }
    },
    end() {
      this.ended = true;
    },
  };

  bridge.middleware(req, res, () => {
    throw new Error('SSE request should be handled by middleware');
  });
  return { req, res, events };
}

function sampleVtsUdpBuffer(overrides = {}) {
  return Buffer.from(
    JSON.stringify({
      Timestamp: Date.now(),
      Hotkey: -1,
      FaceFound: true,
      Rotation: { x: 12, y: -4, z: 3 },
      Position: { x: 0, y: 0, z: -20 },
      EyeLeft: { x: 0, y: 0, z: 0 },
      EyeRight: { x: 0, y: 0, z: 0 },
      BlendShapes: [{ k: 'JawOpen', v: 0.45 }],
      ...overrides,
    }),
    'utf8'
  );
}

class MockEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = MockEventSource.OPEN;
    this.closed = false;
    this.listeners = new Map();
    MockEventSource.instances.push(this);
  }

  addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  emit(type, payload) {
    const list = this.listeners.get(type) ?? [];
    const ev =
      type === 'error'
        ? { type: 'error' }
        : { type, data: typeof payload === 'string' ? payload : JSON.stringify(payload) };
    for (const fn of [...list]) {
      fn(ev);
    }
  }

  close() {
    this.closed = true;
    this.readyState = MockEventSource.CLOSED;
  }
}

function makeStatus(overrides = {}) {
  return {
    connected: false,
    receiving: false,
    iphoneIp: '192.168.1.42',
    iphonePort: 21412,
    listenPort: 11125,
    pps: 0,
    pcIps: ['192.168.1.10'],
    lastError: null,
    ...overrides,
  };
}

function sampleRawPacket(overrides = {}) {
  return {
    timestamp: Date.now(),
    hotkey: -1,
    faceFound: true,
    rotation: { x: 14, y: -6, z: 2 },
    position: { x: 0, y: 0, z: -20 },
    eyeLeft: { x: 0, y: 0, z: 0 },
    eyeRight: { x: 0, y: 0, z: 0 },
    blendShapes: { jawOpen: 0.5 },
    pps: 60,
    ...overrides,
  };
}

async function withMockBrowserGlobals(fetchImpl, fn) {
  const prevWindow = globalThis.window;
  const prevEventSource = globalThis.EventSource;
  const prevFetch = globalThis.fetch;
  MockEventSource.instances = [];

  globalThis.window = {};
  globalThis.EventSource = MockEventSource;
  if (fetchImpl !== undefined) {
    globalThis.fetch = fetchImpl;
  }
  try {
    return await fn();
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevEventSource === undefined) delete globalThis.EventSource;
    else globalThis.EventSource = prevEventSource;
    if (prevFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = prevFetch;
  }
}

test('bridge controller drops in-flight UDP packets and stops status/keepalive timers after disconnect', async () => {
  const timers = createFakeTimers();
  const sock = createMockUdpSocket();
  let clock = 10_000;

  const bridge = createBridgeController({
    createSocket: () => sock,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    now: () => clock,
    getLocalLanIps: () => ['192.168.1.10'],
  });

  const sse = createMockSseClient(bridge);
  sse.events.length = 0;

  await bridge.connect('192.168.1.42', 21412);
  assert.equal(bridge.getStatus().connected, true);
  // keepalive (1s), status (1s), and SSE heartbeat (15s)
  assert.equal(timers.active.size, 3);

  // Packet while connected is forwarded
  clock += 16;
  sock.emit('message', sampleVtsUdpBuffer());
  assert.equal(sse.events.filter((e) => e.event === 'tracking').length, 1);
  assert.equal(bridge.getStatus().receiving, true);

  // Disconnect clears keepalive & status timers and broadcasts one disconnected status
  sse.events.length = 0;
  const disconnected = bridge.disconnect();
  assert.equal(disconnected.connected, false);
  assert.equal(disconnected.receiving, false);
  assert.equal(disconnected.pps, 0);
  // Only the SSE client's 15s heartbeat remains active
  assert.equal(timers.active.size, 1);
  assert.equal(sse.events.length, 1);
  assert.equal(sse.events[0].event, 'status');
  assert.equal(sse.events[0].data.connected, false);

  // Simulate VTube Studio iOS continuing to send UDP packets for the remaining 4.5s lease
  for (let i = 0; i < 10; i++) {
    clock += 16;
    sock.emit('message', sampleVtsUdpBuffer({ Hotkey: 2 }));
  }
  assert.equal(sse.events.filter((e) => e.event === 'tracking').length, 0);
  assert.equal(bridge.getStatus().connected, false);
  assert.equal(bridge.getStatus().receiving, false);
  assert.equal(bridge.getStatus().pps, 0);

  // Ticking remaining timers must NOT emit idle status updates or UDP keepalives
  const sentBefore = sock.sent.length;
  const statusEventsBefore = sse.events.filter((e) => e.event === 'status').length;
  timers.tickAll();
  assert.equal(sock.sent.length, sentBefore);
  assert.equal(sse.events.filter((e) => e.event === 'status').length, statusEventsBefore);

  // Reconnecting restores both timers and resumes UDP forwarding cleanly
  await bridge.connect('192.168.1.42', 21412);
  assert.equal(timers.active.size, 3);
  clock += 16;
  sock.emit('message', sampleVtsUdpBuffer());
  assert.equal(sse.events.filter((e) => e.event === 'tracking').length, 1);

  bridge.close();
  assert.equal(sock.closed, true);
  assert.equal(sse.res.ended, true);
  assert.equal(timers.active.size, 0);
});

test('bridge controller rejects an in-flight connect() with 409 CONNECT_CANCELLED after disconnect()', async () => {
  const timers = createFakeTimers();
  const sock = createMockUdpSocket({ deferBind: true });
  const bridge = createBridgeController({
    createSocket: () => sock,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    getLocalLanIps: () => ['192.168.1.10'],
  });

  const connectPromise = bridge.connect('192.168.1.42', 21412);
  bridge.disconnect();
  sock.completeBind();

  await assert.rejects(
    connectPromise,
    (err) => err instanceof Error && err.message === 'CONNECT_CANCELLED' && err.statusCode === 409
  );
  assert.equal(bridge.getStatus().connected, false);
  assert.equal(timers.active.size, 0);
  assert.equal(sock.sent.length, 0);

  bridge.close();
});

test('IPhoneVtsTracker ignores stray tracking packets and hotkeys while disconnected', async () => {
  await withMockBrowserGlobals(undefined, () => {
    const tracker = new IPhoneVtsTracker();
    const statuses = [];
    const hotkeys = [];

    tracker.subscribe({
      onStatus: (st) => statuses.push(st),
      onHotkey: (hk) => hotkeys.push(hk),
    });

    const es = MockEventSource.instances[0];
    assert.ok(es);

    // Connect and receive a valid frame + hotkey
    es.emit('status', makeStatus({ connected: true, receiving: false }));
    es.emit('tracking', sampleRawPacket({ hotkey: 3 }));
    assert.equal(tracker.isReceiving(), true);
    assert.deepEqual(hotkeys, [3]);
    const activeStep = tracker.step(DEFAULT_FACE_TRACKING_CONFIG);
    assert.ok(activeStep.params !== null);
    assert.equal(activeStep.telemetry.active, true);
    assert.equal(activeStep.telemetry.faceDetected, true);

    // Server broadcasts disconnected status
    es.emit('status', makeStatus({ connected: false, receiving: false, pps: 0 }));
    assert.equal(tracker.getStatus().connected, false);
    assert.equal(tracker.isReceiving(), false);

    // Stray in-flight tracking packets must NOT flip connected/receiving back to true or fire hotkeys
    es.emit('tracking', sampleRawPacket({ hotkey: 4 }));
    assert.equal(tracker.getStatus().connected, false);
    assert.equal(tracker.getStatus().receiving, false);
    assert.equal(tracker.isReceiving(), false);
    assert.deepEqual(hotkeys, [3]);

    const disconnectedStep = tracker.step(DEFAULT_FACE_TRACKING_CONFIG);
    assert.equal(disconnectedStep.params, null);
    assert.equal(disconnectedStep.telemetry.active, false);
    assert.equal(disconnectedStep.telemetry.faceDetected, false);
    assert.equal(statuses.at(-1)?.connected, false);

    tracker.unsubscribe();
  });
});

test('IPhoneVtsTracker transitions to disconnected on EventSource error without spamming callbacks', async () => {
  await withMockBrowserGlobals(undefined, () => {
    const tracker = new IPhoneVtsTracker();
    const statuses = [];

    tracker.subscribe({
      onStatus: (st) => statuses.push(st),
    });

    const es = MockEventSource.instances[0];
    es.emit('status', makeStatus({ connected: true, receiving: true, pps: 60 }));
    es.emit('tracking', sampleRawPacket());
    assert.equal(tracker.isReceiving(), true);
    assert.equal(tracker.isBridgeAvailable(), true);
    assert.equal(statuses.length, 1);

    // Simulate Vite bridge shutting down while EventSource enters CONNECTING retry state
    es.readyState = MockEventSource.CONNECTING;
    es.emit('error');

    assert.equal(statuses.length, 2);
    assert.equal(statuses[1].connected, false);
    assert.equal(statuses[1].receiving, false);
    assert.equal(statuses[1].pps, 0);
    assert.equal(tracker.getStatus().connected, false);
    assert.equal(tracker.isReceiving(), false);
    const afterDrop = tracker.step(DEFAULT_FACE_TRACKING_CONFIG);
    assert.equal(afterDrop.params, null);
    assert.equal(afterDrop.telemetry.active, false);

    // Repeated retry errors must not spam onStatus
    es.emit('error');
    assert.equal(statuses.length, 2);

    // Permanent stream closure marks bridge unavailable until a fresh status event arrives
    es.readyState = MockEventSource.CLOSED;
    es.emit('error');
    assert.equal(tracker.isBridgeAvailable(), false);
    assert.equal(statuses.length, 2);

    // Subsequent status event after bridge restart restores availability
    es.readyState = MockEventSource.OPEN;
    es.emit('status', makeStatus({ connected: false, receiving: false, pps: 0 }));
    assert.equal(tracker.isBridgeAvailable(), true);
    assert.equal(statuses.length, 3);

    tracker.unsubscribe();
  });
});

test('disconnectPhone() resets local state even when bridge is offline or returns non-JSON, and ignores stale connected status during disconnect', async () => {
  let resolveFetch;
  const pendingFetch = () =>
    new Promise((resolve) => {
      resolveFetch = resolve;
    });

  // Case A: stale SSE status { connected: true } arriving mid-disconnect is ignored
  await withMockBrowserGlobals(pendingFetch, async () => {
    const tracker = new IPhoneVtsTracker();
    const statuses = [];
    tracker.subscribe({ onStatus: (st) => statuses.push(st) });
    const es = MockEventSource.instances[0];

    es.emit('status', makeStatus({ connected: true, receiving: true, pps: 60 }));
    es.emit('tracking', sampleRawPacket());
    assert.equal(tracker.isReceiving(), true);

    const disconnectPromise = tracker.disconnectPhone();
    assert.equal(tracker.getStatus().connected, false);
    assert.equal(tracker.isReceiving(), false);

    // Older queued status + tracking arrive before POST /api/iphone/disconnect returns
    es.emit('status', makeStatus({ connected: true, receiving: true, pps: 60 }));
    es.emit('tracking', sampleRawPacket());
    assert.equal(tracker.getStatus().connected, false);
    assert.equal(tracker.isReceiving(), false);
    assert.equal(statuses.length, 1);

    // Simulate non-JSON 502 response from stopped/restarting server
    resolveFetch({
      ok: false,
      status: 502,
      headers: { get: () => 'text/html' },
    });

    const result = await disconnectPromise;
    assert.equal(result.connected, false);
    assert.equal(result.receiving, false);
    assert.equal(result.pps, 0);
    assert.equal(tracker.step(DEFAULT_FACE_TRACKING_CONFIG).telemetry.active, false);

    tracker.unsubscribe();
  });

  // Case B: fetch throws TypeError (bridge stopped / connection refused)
  await withMockBrowserGlobals(
    async () => {
      throw new TypeError('Failed to fetch');
    },
    async () => {
      const tracker = new IPhoneVtsTracker();
      tracker.subscribe({});
      const es = MockEventSource.instances[0];

      es.emit('status', makeStatus({ connected: true, receiving: true, pps: 60 }));
      es.emit('tracking', sampleRawPacket());
      assert.equal(tracker.isReceiving(), true);

      const result = await tracker.disconnectPhone();
      assert.equal(result.connected, false);
      assert.equal(result.receiving, false);
      assert.equal(result.pps, 0);
      assert.equal(tracker.isBridgeAvailable(), false);
      assert.equal(tracker.isReceiving(), false);
      assert.equal(tracker.step(DEFAULT_FACE_TRACKING_CONFIG).telemetry.active, false);

      tracker.unsubscribe();
    }
  );
});

test('bridge controller cleans up heartbeat on initial SSE write failure, deduplicates concurrent binds, and closes pending sockets on shutdown', async () => {
  const timers = createFakeTimers();
  const createdSockets = [];
  const bridge = createBridgeController({
    createSocket: () => {
      const s = createMockUdpSocket({ deferBind: true });
      createdSockets.push(s);
      return s;
    },
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    getLocalLanIps: () => ['192.168.1.10'],
  });

  // Failing initial SSE write must not leak the 15s heartbeat timer
  const badReq = new EventEmitter();
  badReq.url = '/api/iphone/stream';
  badReq.method = 'GET';
  badReq.socket = { setNoDelay() {} };
  const badRes = {
    setHeader() {},
    writeHead() {},
    flushHeaders() {},
    write() {
      throw new Error('EPIPE');
    },
    end() {},
  };
  bridge.middleware(badReq, badRes, () => {});
  assert.equal(timers.active.size, 0);

  // Two concurrent connect() calls share a single UDP socket bind
  const c1 = bridge.connect('192.168.1.41', 21412);
  const c2 = bridge.connect('192.168.1.42', 21412);
  assert.equal(createdSockets.length, 1);

  // Closing the bridge while bind is pending must close the socket once bind completes
  bridge.close();
  createdSockets[0].completeBind();
  await assert.rejects(c1, /BRIDGE_CLOSED/);
  await assert.rejects(c2, /BRIDGE_CLOSED/);
  assert.equal(createdSockets[0].closed, true);
  assert.equal(timers.active.size, 0);

  // SSE stream requests after close() must be rejected with 503 without creating timers
  const lateReq = new EventEmitter();
  lateReq.url = '/api/iphone/stream';
  lateReq.method = 'GET';
  const lateRes = {
    statusCode: 200,
    setHeader() {},
    end(body) {
      this.body = body;
    },
  };
  bridge.middleware(lateReq, lateRes, () => {});
  assert.equal(lateRes.statusCode, 503);
  assert.equal(timers.active.size, 0);
});

test('bridge controller closes failed unbound UDP socket on non-EADDRINUSE bind error', async () => {
  const timers = createFakeTimers();
  let createdSock = null;
  const bridge = createBridgeController({
    createSocket: () => {
      createdSock = createMockUdpSocket({ deferBind: true });
      return createdSock;
    },
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    getLocalLanIps: () => ['192.168.1.10'],
  });

  const connectPromise = bridge.connect('192.168.1.42', 21412);
  createdSock.emit('error', Object.assign(new Error('permission denied'), { code: 'EACCES' }));

  await assert.rejects(connectPromise, /permission denied/);
  assert.equal(createdSock.closed, true);
  assert.equal(bridge.getStatus().connected, false);
  assert.equal(timers.active.size, 0);

  bridge.close();
});

test('bridge HTTP middleware connect/disconnect/status flow suppresses post-disconnect packets', async () => {
  const timers = createFakeTimers();
  const sock = createMockUdpSocket();
  const bridge = createBridgeController({
    createSocket: () => sock,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    getLocalLanIps: () => ['192.168.1.10'],
  });

  const sse = createMockSseClient(bridge);
  sse.events.length = 0;

  function invokeHttp(method, url, body) {
    return new Promise((resolve) => {
      const req = new EventEmitter();
      req.method = method;
      req.url = url;
      const res = {
        statusCode: 200,
        headers: {},
        setHeader(k, v) {
          this.headers[k] = v;
        },
        end(chunk = '') {
          resolve({ statusCode: this.statusCode, body: String(chunk) });
        },
      };
      bridge.middleware(req, res, () => resolve({ statusCode: 404, body: 'next' }));
      if (body !== undefined) {
        queueMicrotask(() => {
          req.emit('data', JSON.stringify(body));
          req.emit('end');
        });
      }
    });
  }

  const connRes = await invokeHttp('POST', '/api/iphone/connect', { ip: '192.168.1.42', port: 21412 });
  assert.equal(connRes.statusCode, 200);
  assert.equal(JSON.parse(connRes.body).status.connected, true);

  sock.emit('message', sampleVtsUdpBuffer());
  assert.equal(sse.events.filter((e) => e.event === 'tracking').length, 1);

  const discRes = await invokeHttp('POST', '/api/iphone/disconnect');
  assert.equal(discRes.statusCode, 200);
  assert.equal(JSON.parse(discRes.body).status.connected, false);

  sock.emit('message', sampleVtsUdpBuffer());
  assert.equal(sse.events.filter((e) => e.event === 'tracking').length, 1);

  const statusRes = await invokeHttp('GET', '/api/iphone/status');
  const statusJson = JSON.parse(statusRes.body);
  assert.equal(statusJson.connected, false);
  assert.equal(statusJson.receiving, false);

  bridge.close();
  assert.equal(timers.active.size, 0);
});

test('connectPhone() re-subscribes SSE automatically after a prior EventSource reached CLOSED', async () => {
  const connectedStatus = makeStatus({ connected: true, receiving: false, pps: 0 });
  const mockFetch = async () => ({
    ok: true,
    headers: { get: () => 'application/json; charset=utf-8' },
    json: async () => ({ ok: true, status: connectedStatus }),
  });

  await withMockBrowserGlobals(mockFetch, async () => {
    const tracker = new IPhoneVtsTracker();
    const statuses = [];
    tracker.subscribe({ onStatus: (st) => statuses.push(st) });
    assert.equal(MockEventSource.instances.length, 1);

    const firstEs = MockEventSource.instances[0];
    firstEs.emit('status', makeStatus({ connected: true, receiving: true, pps: 60, lastError: 'EHOSTUNREACH' }));
    firstEs.readyState = MockEventSource.CLOSED;
    firstEs.emit('error');
    assert.equal(tracker.isBridgeAvailable(), false);
    assert.equal(tracker.getStatus().connected, false);
    assert.equal(tracker.getStatus().lastError, null);

    // Bridge comes back and user clicks Connect -> a fresh EventSource is opened automatically
    const st = await tracker.connectPhone('192.168.1.42', 21412);
    assert.equal(st.connected, true);
    assert.equal(MockEventSource.instances.length, 2);
    const secondEs = MockEventSource.instances[1];
    assert.equal(secondEs.closed, false);

    secondEs.emit('tracking', sampleRawPacket());
    assert.equal(tracker.isReceiving(), true);
    assert.equal(tracker.step(DEFAULT_FACE_TRACKING_CONFIG).telemetry.active, true);

    tracker.unsubscribe();
  });
});

test('fast disconnect -> immediate reconnect race: late disconnect response cannot overwrite newer connectPhone() status', async () => {
  let resolveDisconnect;
  let resolveConnect;
  const mockFetch = (url) =>
    new Promise((resolve) => {
      if (url === '/api/iphone/disconnect') {
        resolveDisconnect = resolve;
      } else if (url === '/api/iphone/connect') {
        resolveConnect = resolve;
      }
    });

  await withMockBrowserGlobals(mockFetch, async () => {
    const tracker = new IPhoneVtsTracker();
    const statuses = [];
    tracker.subscribe({ onStatus: (st) => statuses.push(st) });
    const es = MockEventSource.instances[0];

    es.emit('status', makeStatus({ connected: true, receiving: true, pps: 60 }));
    assert.equal(tracker.getStatus().connected, true);

    // 1. User clicks Disconnect, then immediately clicks Connect before disconnect POST settles
    const disconnectPromise = tracker.disconnectPhone();
    const connectPromise = tracker.connectPhone('192.168.1.42', 21412);

    // 2. SSE status { connected: true } for the new connection must NOT be dropped while old disconnect is still in flight
    es.emit('status', makeStatus({ connected: true, receiving: false, pps: 0 }));
    assert.equal(tracker.getStatus().connected, true);

    // 3. New connect POST settles first
    resolveConnect({
      ok: true,
      headers: { get: () => 'application/json; charset=utf-8' },
      json: async () => ({ ok: true, status: makeStatus({ connected: true, receiving: false, pps: 0 }) }),
    });
    const connectStatus = await connectPromise;
    assert.equal(connectStatus.connected, true);
    assert.equal(tracker.getStatus().connected, true);

    // 4. Stale disconnect POST settles LATE (200 { connected: false }) -> must NOT clobber connected: true
    resolveDisconnect({
      ok: true,
      headers: { get: () => 'application/json; charset=utf-8' },
      json: async () => ({ ok: true, status: makeStatus({ connected: false, receiving: false, pps: 0 }) }),
    });
    await disconnectPromise;

    assert.equal(tracker.getStatus().connected, true);
    assert.equal(tracker.isBridgeAvailable(), true);

    // 4b. Stale disconnect POST rejects LATE after another reconnect -> must NOT clear bridgeAvailable
    let rejectStaleDisconnect;
    let resolveReconnect;
    globalThis.fetch = (url) =>
      new Promise((resolve, reject) => {
        if (url === '/api/iphone/disconnect') rejectStaleDisconnect = reject;
        else if (url === '/api/iphone/connect') resolveReconnect = resolve;
      });
    const failingDisconnect = tracker.disconnectPhone();
    const reconnectPromise = tracker.connectPhone('192.168.1.42', 21412);
    resolveReconnect({
      ok: true,
      headers: { get: () => 'application/json; charset=utf-8' },
      json: async () => ({ ok: true, status: makeStatus({ connected: true, receiving: false, pps: 0 }) }),
    });
    await reconnectPromise;
    rejectStaleDisconnect(new TypeError('Failed to fetch'));
    await failingDisconnect;
    assert.equal(tracker.getStatus().connected, true);
    assert.equal(tracker.isBridgeAvailable(), true);

    // 5. Reverse race: late connectPhone() resolving after a newer disconnectPhone() must NOT flip connected back to true
    let resolveLateConnect;
    let resolveSecondDisconnect;
    globalThis.fetch = (url) =>
      new Promise((resolve) => {
        if (url === '/api/iphone/connect') resolveLateConnect = resolve;
        else if (url === '/api/iphone/disconnect') resolveSecondDisconnect = resolve;
      });

    const lateConnectPromise = tracker.connectPhone('192.168.1.42', 21412);
    const secondDisconnectPromise = tracker.disconnectPhone();
    assert.equal(tracker.getStatus().connected, false);

    resolveLateConnect({
      ok: true,
      headers: { get: () => 'application/json; charset=utf-8' },
      json: async () => ({ ok: true, status: makeStatus({ connected: true, receiving: false, pps: 0 }) }),
    });
    await lateConnectPromise;
    assert.equal(tracker.getStatus().connected, false);

    resolveSecondDisconnect({
      ok: true,
      headers: { get: () => 'application/json; charset=utf-8' },
      json: async () => ({ ok: true, status: makeStatus({ connected: false, receiving: false, pps: 0 }) }),
    });
    await secondDisconnectPromise;
    assert.equal(tracker.getStatus().connected, false);

    tracker.unsubscribe();
  });
});

test('POST /api/iphone/connect returns HTTP 409 { ok: false } when interrupted by disconnect during socket bind', async () => {
  const timers = createFakeTimers();
  const sock = createMockUdpSocket({ deferBind: true });
  const bridge = createBridgeController({
    createSocket: () => sock,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    getLocalLanIps: () => ['192.168.1.10'],
  });

  function invokeHttp(method, url, body, headers = {}) {
    return new Promise((resolve) => {
      const req = new EventEmitter();
      req.method = method;
      req.url = url;
      req.headers = headers;
      const res = {
        statusCode: 200,
        headers: {},
        setHeader(k, v) {
          this.headers[k] = v;
        },
        end(chunk = '') {
          resolve({ statusCode: this.statusCode, body: String(chunk) });
        },
      };
      bridge.middleware(req, res, () => resolve({ statusCode: 404, body: 'next' }));
      if (body !== undefined) {
        queueMicrotask(() => {
          req.emit('data', JSON.stringify(body));
          req.emit('end');
        });
      }
    });
  }

  const connectReq = invokeHttp(
    'POST',
    '/api/iphone/connect',
    { ip: '192.168.1.42', port: 21412 },
    { origin: 'http://localhost:5173', host: 'localhost:5173' }
  );
  // Wait a microtask for readJsonBody to enter connect() and await sock.bind()
  await new Promise((r) => setTimeout(r, 0));

  const discRes = await invokeHttp(
    'POST',
    '/api/iphone/disconnect',
    undefined,
    { origin: 'http://localhost:5173', host: 'localhost:5173' }
  );
  assert.equal(discRes.statusCode, 200);

  sock.completeBind();
  const connRes = await connectReq;
  assert.equal(connRes.statusCode, 409);
  const connJson = JSON.parse(connRes.body);
  assert.equal(connJson.ok, false);
  assert.equal(connJson.error, 'CONNECT_CANCELLED');
  assert.equal(connJson.status.connected, false);

  bridge.close();
});

test('mutating bridge endpoints enforce local Origin checks and whitelist control fields', async () => {
  const timers = createFakeTimers();
  const sock = createMockUdpSocket();
  const bridge = createBridgeController({
    createSocket: () => sock,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    getLocalLanIps: () => ['192.168.1.10'],
  });
  const sse = createMockSseClient(bridge);
  sse.events.length = 0;

  // Direct helper checks for Origin validation
  assert.equal(isAllowedBridgeOrigin({ headers: { origin: 'http://localhost:5173' } }, ['192.168.1.10']), true);
  assert.equal(isAllowedBridgeOrigin({ headers: { origin: 'http://127.0.0.1:5173' } }, ['192.168.1.10']), true);
  assert.equal(isAllowedBridgeOrigin({ headers: { origin: 'http://127.0.0.2:5173' } }, []), true);
  assert.equal(isAllowedBridgeOrigin({ headers: { origin: 'http://[::1]:5173' } }, ['192.168.1.10']), true);
  assert.equal(
    isAllowedBridgeOrigin(
      { headers: { origin: 'http://192.168.1.10:5173', host: '192.168.1.10:5173' } },
      ['192.168.1.10']
    ),
    true
  );
  // Same-origin private IP literals (RFC 1918, CGNAT/Tailscale, link-local, IPv6 ULA/link-local, IPv4-mapped IPv6)
  // are allowed even when not present in localLanIps (e.g. Docker / WSL2 / VM port-forwarding)
  for (const [origin, host] of [
    ['http://10.0.0.5:5173', '10.0.0.5:5173'],
    ['http://172.16.0.1:5173', '172.16.0.1:5173'],
    ['http://172.31.255.10:5173', '172.31.255.10:5173'],
    ['http://192.168.88.20:5173', '192.168.88.20:5173'],
    ['http://192.168.88.20', '192.168.88.20:80'],
    ['http://100.64.12.34:5173', '100.64.12.34:5173'],
    ['http://169.254.10.20:5173', '169.254.10.20:5173'],
    ['http://[fc00::1]:5173', '[fc00::1]:5173'],
    ['http://[FD12:0000::1]:5173', '[fd12::1]:5173'],
    ['http://[fe80::1]:5173', '[fe80::1]:5173'],
    ['http://[febf::1]:5173', '[febf::1]:5173'],
    ['http://[::ffff:192.168.1.20]:5173', '[::ffff:192.168.1.20]:5173'],
  ]) {
    assert.equal(isAllowedBridgeOrigin({ headers: { origin, host } }, []), true, `expected allowed: ${origin}`);
  }
  assert.equal(isAllowedBridgeOrigin({ headers: {} }, ['192.168.1.10']), true);
  assert.equal(isAllowedBridgeOrigin({ headers: { 'sec-fetch-site': 'cross-site' } }, ['192.168.1.10']), false);
  assert.equal(
    isAllowedBridgeOrigin({ headers: { 'sec-fetch-site': ['same-origin', 'cross-site'] } }, ['192.168.1.10']),
    false
  );
  assert.equal(
    isAllowedBridgeOrigin({ headers: { 'sec-fetch-site': 'same-origin, cross-site' } }, ['192.168.1.10']),
    false
  );
  assert.equal(
    isAllowedBridgeOrigin(
      { headers: { origin: ['http://localhost:5173', 'https://evil.example'], host: 'localhost:5173' } },
      ['192.168.1.10']
    ),
    false
  );
  assert.equal(
    isAllowedBridgeOrigin(
      { headers: { origin: 'http://192.168.1.10:5173', host: ['192.168.1.10:5173', 'evil.example'] } },
      ['192.168.1.10']
    ),
    false
  );
  assert.equal(isAllowedBridgeOrigin({ headers: { origin: 'https://evil.example' } }, ['192.168.1.10']), false);
  assert.equal(isAllowedBridgeOrigin({ headers: { origin: 'null' } }, ['192.168.1.10']), false);
  assert.equal(isAllowedBridgeOrigin({ headers: { origin: 'http://user:pass@localhost:5173' } }, ['192.168.1.10']), false);
  assert.equal(isAllowedBridgeOrigin({ headers: { origin: 'http://localhost:5173/path' } }, ['192.168.1.10']), false);
  assert.equal(isAllowedBridgeOrigin({ headers: { origin: 'http://evil.localhost:5173' } }, ['192.168.1.10']), false);
  // Public IPs, out-of-range private boundaries, non-private IPv6, DNS-rebinding domains, malformed Host, and cross-origin LAN CSRF must be rejected
  for (const [origin, host] of [
    ['http://192.168.1.99:5173', '192.168.1.10:5173'],
    ['http://192.168.1.10:9999', '192.168.1.10:5173'],
    ['http://10.0.0.2:8080', 'localhost:5173'],
    ['http://192.168.1.10:5173', undefined],
    ['http://192.168.1.10:5173', '192.168.1.10:5173/evil'],
    ['http://172.15.255.255:5173', '172.15.255.255:5173'],
    ['http://172.32.0.1:5173', '172.32.0.1:5173'],
    ['http://100.63.255.255:5173', '100.63.255.255:5173'],
    ['http://100.128.0.1:5173', '100.128.0.1:5173'],
    ['http://8.8.8.8:5173', '8.8.8.8:5173'],
    ['http://[fe8::1]:5173', '[fe8::1]:5173'],
    ['http://[fec0::1]:5173', '[fec0::1]:5173'],
    ['http://[2001:db8::1]:5173', '[2001:db8::1]:5173'],
    ['http://[::ffff:8.8.8.8]:5173', '[::ffff:8.8.8.8]:5173'],
    ['http://evil.example:5173', 'evil.example:5173'],
  ]) {
    assert.equal(
      isAllowedBridgeOrigin({ headers: host === undefined ? { origin } : { origin, host } }, ['192.168.1.10']),
      false,
      `expected rejected: origin=${origin} host=${host}`
    );
  }

  function invokeHttp(method, url, rawBody, headers = {}) {
    return new Promise((resolve) => {
      const req = new EventEmitter();
      req.method = method;
      req.url = url;
      req.headers = headers;
      const res = {
        statusCode: 200,
        headers: {},
        setHeader(k, v) {
          this.headers[k] = v;
        },
        end(chunk = '') {
          resolve({ statusCode: this.statusCode, body: String(chunk) });
        },
      };
      bridge.middleware(req, res, () => resolve({ statusCode: 404, body: 'next' }));
      if (rawBody !== undefined) {
        queueMicrotask(() => {
          req.emit('data', rawBody);
          req.emit('end');
        });
      }
    });
  }

  // Cross-origin POSTs must be rejected with 403 on connect, disconnect, and control
  for (const [url, rawBody] of [
    ['/api/iphone/connect', JSON.stringify({ ip: '192.168.1.42', port: 21412 })],
    ['/api/iphone/disconnect', undefined],
    ['/api/iphone/control', JSON.stringify({ expressionId: 'happy' })],
  ]) {
    const forbidden = await invokeHttp('POST', url, rawBody, {
      origin: 'https://evil.example',
      host: 'localhost:5173',
    });
    assert.equal(forbidden.statusCode, 403);
    assert.equal(JSON.parse(forbidden.body).error, 'FORBIDDEN_ORIGIN');
  }
  assert.equal(bridge.getStatus().connected, false);
  assert.equal(sse.events.length, 0);

  // JSON null connect body returns clean INVALID_IPV4 (not raw TypeError)
  const nullBodyRes = await invokeHttp('POST', '/api/iphone/connect', 'null', {
    origin: 'http://localhost:5173',
    host: 'localhost:5173',
  });
  assert.equal(nullBodyRes.statusCode, 400);
  assert.equal(JSON.parse(nullBodyRes.body).error, 'INVALID_IPV4');

  // Control patch strips unknown fields, invalid types, and prototype-pollution keys
  const maliciousPayload =
    '{"characterId":"moling","expressionId":"happy","calibrateSeq":12345,"evilField":"injected","__proto__":{"polluted":true},"partVisibility":{"hat":false,"__proto__":true,"constructor":false,"badType":"yes"},"basePartVisibility":{"hat":true,"__proto__":false,"badVal":42},"exprPartOverrides":{"glasses":false,"prototype":true,"bad":"no"},"trackingConfig":{"mode":"webcam","mirror":false,"smoothing":0.5,"badKey":123,"headSensitivity":"nope"}}';
  const ctrlRes = await invokeHttp('POST', '/api/iphone/control', maliciousPayload, {
    origin: 'http://localhost:5173',
    host: 'localhost:5173',
  });
  assert.equal(ctrlRes.statusCode, 200);
  const { controlState } = JSON.parse(ctrlRes.body);
  assert.deepEqual(controlState, {
    characterId: 'moling',
    expressionId: 'happy',
    calibrateSeq: 12345,
    partVisibility: { hat: false },
    basePartVisibility: { hat: true },
    exprPartOverrides: { glasses: false },
    trackingConfig: { mode: 'webcam', mirror: false, smoothing: 0.5 },
  });
  assert.equal(({}).polluted, undefined);
  assert.equal(sse.events.filter((e) => e.event === 'control').length, 1);

  // Explicit empty exprPartOverrides clears overrides, while invalid-only exprPartOverrides is ignored
  const invalidOverrideRes = await invokeHttp(
    'POST',
    '/api/iphone/control',
    JSON.stringify({ exprPartOverrides: { bad: 'nope' } }),
    { origin: 'http://localhost:5173', host: 'localhost:5173' }
  );
  assert.deepEqual(JSON.parse(invalidOverrideRes.body).controlState.exprPartOverrides, { glasses: false });
  assert.equal(sse.events.filter((e) => e.event === 'control').length, 1);

  const clearOverrideRes = await invokeHttp(
    'POST',
    '/api/iphone/control',
    JSON.stringify({ exprPartOverrides: {} }),
    { origin: 'http://localhost:5173', host: 'localhost:5173' }
  );
  assert.deepEqual(JSON.parse(clearOverrideRes.body).controlState.exprPartOverrides, {});

  // Changing expression resets exprPartOverrides (preserving visibility); changing character resets all three visibility maps
  await invokeHttp(
    'POST',
    '/api/iphone/control',
    JSON.stringify({ exprPartOverrides: { glasses: true } }),
    { origin: 'http://localhost:5173', host: 'localhost:5173' }
  );
  const exprChangeRes = await invokeHttp(
    'POST',
    '/api/iphone/control',
    JSON.stringify({ expressionId: 'shy' }),
    { origin: 'http://localhost:5173', host: 'localhost:5173' }
  );
  const afterExpr = JSON.parse(exprChangeRes.body).controlState;
  assert.deepEqual(afterExpr.exprPartOverrides, {});
  assert.deepEqual(afterExpr.partVisibility, { hat: false });
  assert.deepEqual(afterExpr.basePartVisibility, { hat: true });

  const charChangeRes = await invokeHttp(
    'POST',
    '/api/iphone/control',
    JSON.stringify({ characterId: 'langcore' }),
    { origin: 'http://localhost:5173', host: 'localhost:5173' }
  );
  const afterChar = JSON.parse(charChangeRes.body).controlState;
  assert.deepEqual(afterChar.partVisibility, {});
  assert.deepEqual(afterChar.basePartVisibility, {});
  assert.deepEqual(afterChar.exprPartOverrides, {});

  const controlEventsBeforeNoop = sse.events.filter((e) => e.event === 'control').length;

  // Empty / invalid-only control patches do not mutate or broadcast spurious control events
  assert.equal(sanitizeControlPatch({ unknown: 1, calibrateSeq: Number.NaN, trackingConfig: { mode: 'invalid' } }), null);
  const noopRes = await invokeHttp('POST', '/api/iphone/control', JSON.stringify({ unknown: 1 }), {
    origin: 'http://localhost:5173',
    host: 'localhost:5173',
  });
  assert.equal(noopRes.statusCode, 200);
  assert.equal(sse.events.filter((e) => e.event === 'control').length, controlEventsBeforeNoop);

  // Repeated partVisibility and basePartVisibility merges stay bounded at 512 keys
  const batchA = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`part_a_${i}`, true]));
  const batchB = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`part_b_${i}`, false]));
  await invokeHttp(
    'POST',
    '/api/iphone/control',
    JSON.stringify({ partVisibility: batchA, basePartVisibility: batchA }),
    { origin: 'http://localhost:5173', host: 'localhost:5173' }
  );
  const boundedRes = await invokeHttp(
    'POST',
    '/api/iphone/control',
    JSON.stringify({ partVisibility: batchB, basePartVisibility: batchB }),
    { origin: 'http://localhost:5173', host: 'localhost:5173' }
  );
  const boundedState = JSON.parse(boundedRes.body).controlState;
  assert.equal(Object.keys(boundedState.partVisibility).length, 512);
  assert.equal(boundedState.partVisibility.part_b_299, false);
  assert.equal(Object.keys(boundedState.basePartVisibility).length, 512);
  assert.equal(boundedState.basePartVisibility.part_b_299, false);

  bridge.close();
});
