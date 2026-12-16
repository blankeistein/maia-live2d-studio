import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createAgentDriverCore,
  isAgentDriverWsPath,
  isAllowedOrigin,
  isAuthorizedLocalRequest,
  isLocalHostHeader,
  isLoopbackAddress,
  mergeCachedStatePatch,
  parseByteRange,
  resolveSafeAudioPath,
  resolveSafeExportPath,
} from '../server/agentDriverCore.ts';
import {
  AgentDriverEngine,
  isClipAudioStillRunning,
  resolveClipDurationSec,
  sanitizePositiveDurationSec,
  sanitizeSpeechRate,
} from '../src/engine/agentDriver.ts';
import {
  applyEase,
  evaluateAgentKeyframes,
  getKeyframesDurationSec,
  sampleSemanticStateMotion,
} from '../src/engine/agentTimeline.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import {
  buildControlAvatarTool,
  buildSystemPrompt,
  createServerContentProcessor,
  normalizeModelName,
  pcm16ToWav,
} from '../scripts/agent-gemini-live.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

class MockWs extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1;
    this.sent = [];
    this.closed = false;
  }

  send(data) {
    this.sent.push(JSON.parse(data));
  }

  receive(obj) {
    this.emit('message', JSON.stringify(obj));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.emit('close');
  }
}

function makeMockReq({
  method = 'GET',
  url = '/api/agent/status',
  host = '127.0.0.1:5173',
  remoteAddress = '127.0.0.1',
  origin,
  range,
  body,
} = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host };
  if (origin !== undefined) req.headers.origin = origin;
  if (range !== undefined) req.headers.range = range;
  req.socket = { remoteAddress };

  queueMicrotask(() => {
    if (body !== undefined) {
      const buf = Buffer.isBuffer(body)
        ? body
        : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
      req.emit('data', buf);
    }
    req.emit('end');
  });
  return req;
}

function makeMockRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.chunks = [];
  res.setHeader = (k, v) => {
    res.headers[k.toLowerCase()] = v;
  };
  res.write = (chunk) => {
    res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return true;
  };
  res.end = (chunk) => {
    if (chunk !== undefined) {
      res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    res.ended = true;
    res.emit('finish');
  };
  res.getBuffer = () => Buffer.concat(res.chunks);
  res.getJson = () => JSON.parse(res.getBuffer().toString('utf8'));
  return res;
}

test('WS path and local-first loopback security guards reject non-local traffic', () => {
  assert.equal(isAgentDriverWsPath('/ws/agent-driver'), true);
  assert.equal(isAgentDriverWsPath('/ws/agent-driver?role=pet'), true);
  assert.equal(isAgentDriverWsPath('/pet-ws?role=pet'), false);
  assert.equal(isAgentDriverWsPath('/ws/agent-driver/extra'), false);

  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('192.168.1.42'), false);
  assert.equal(isLoopbackAddress('10.0.0.5'), false);
  assert.equal(isLoopbackAddress(undefined), false);

  assert.equal(isLocalHostHeader('127.0.0.1:5173'), true);
  assert.equal(isLocalHostHeader('localhost:5173'), true);
  assert.equal(isLocalHostHeader('[::1]:5173'), true);
  assert.equal(isLocalHostHeader('192.168.1.42:5173'), false);

  assert.equal(isAllowedOrigin(undefined, false), true);
  assert.equal(isAllowedOrigin('http://localhost:5173', false), true);
  assert.equal(isAllowedOrigin('http://127.0.0.1:5173', false), true);
  assert.equal(isAllowedOrigin('https://evil.example.com', false), false);
  assert.equal(isAllowedOrigin('https://evil.example.com', true), true);

  assert.equal(
    isAuthorizedLocalRequest(
      { headers: { host: '127.0.0.1:5173' }, socket: { remoteAddress: '127.0.0.1' } },
      false
    ),
    true
  );
  assert.equal(
    isAuthorizedLocalRequest(
      { headers: { host: '127.0.0.1:5173' }, socket: { remoteAddress: '192.168.1.88' } },
      false
    ),
    false
  );
  assert.equal(
    isAuthorizedLocalRequest(
      {
        headers: { host: '127.0.0.1:5173', origin: 'https://attacker.test' },
        socket: { remoteAddress: '127.0.0.1' },
      },
      false
    ),
    false
  );
});

test('resolveSafeExportPath and resolveSafeAudioPath block traversal, bad extensions, and symlink escapes', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-sandbox-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-outside-'));
  try {
    fs.mkdirSync(path.join(tmpRoot, 'exports', 'audio'), { recursive: true });
    fs.symlinkSync(outsideDir, path.join(tmpRoot, 'exports', 'escape-link'));

    const validExport = resolveSafeExportPath(tmpRoot, 'exports/takes/clip1.webm');
    assert.equal(validExport, path.join(tmpRoot, 'exports', 'takes', 'clip1.webm'));

    const validExportShort = resolveSafeExportPath(tmpRoot, 'clip2.webm');
    assert.equal(validExportShort, path.join(tmpRoot, 'exports', 'clip2.webm'));

    assert.throws(() => resolveSafeExportPath(tmpRoot, '../evil.webm'));
    assert.throws(() => resolveSafeExportPath(tmpRoot, '/tmp/abs.webm'));
    assert.throws(() => resolveSafeExportPath(tmpRoot, 'payload.html'));
    assert.throws(() => resolveSafeExportPath(tmpRoot, 'script.sh'));
    assert.throws(() => resolveSafeExportPath(tmpRoot, 'escape-link/pwn.webm'));

    const validAudio = resolveSafeAudioPath(tmpRoot, 'line1.wav');
    assert.equal(validAudio, path.join(tmpRoot, 'exports', 'audio', 'line1.wav'));
    assert.throws(() => resolveSafeAudioPath(tmpRoot, '../clip1.webm'));
    assert.throws(() => resolveSafeAudioPath(tmpRoot, 'secret.txt'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('agentTimeline interpolates sparse multi-channel keyframes accurately and clamps bounds', () => {
  assert.equal(applyEase(0, 'easeInOut'), 0);
  assert.equal(applyEase(1, 'easeInOut'), 1);
  assert.equal(applyEase(0.5, 'linear'), 0.5);
  assert.ok(applyEase(0.5, 'easeOut') > 0.5);

  const keyframes = [
    { t: 2.0, ease: 'linear', params: { ParamAngleX: 20 } },
    { t: 0.0, params: { ParamAngleX: 0, ParamArmL: 0 } },
    { t: 1.0, ease: 'linear', params: { ParamArmL: 1 } },
  ];

  assert.equal(getKeyframesDurationSec(keyframes), 2.0);

  const mid = evaluateAgentKeyframes(keyframes, 0.5);
  assert.ok(Math.abs((mid.ParamAngleX ?? 0) - 5) < 1e-6);
  assert.ok(Math.abs((mid.ParamArmL ?? 0) - 0.5) < 1e-6);

  const pastEnd = evaluateAgentKeyframes(keyframes, 5.0);
  assert.equal(pastEnd.ParamAngleX, 20);
  assert.equal(pastEnd.ParamArmL, 1);

  // Malformed keyframes arrays containing null/non-object entries must never throw
  assert.equal(getKeyframesDurationSec([null, undefined, { t: 1.5, params: {} }]), 1.5);
  assert.deepEqual(evaluateAgentKeyframes([null, { t: 0, params: { ParamAngleX: 12 } }], 0), {
    ParamAngleX: 12,
  });
  assert.equal(getKeyframesDurationSec('not-an-array'), 0);
  assert.deepEqual(evaluateAgentKeyframes('not-an-array', 0), {});

  assert.deepEqual(sampleSemanticStateMotion('idle', 1.2), {});
  const thinking = sampleSemanticStateMotion('thinking', 0.5);
  assert.equal(typeof thinking.ParamAngleZ, 'number');
  assert.equal(typeof thinking.ParamEyeBallY, 'number');
});

test('createAgentDriverCore enforces loopback, primary routing, capability discovery, state caching, and export/audio IO', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-core-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false, maxExportBytes: 64 });

  try {
    // 1. Non-local request must be rejected with 403
    const lanRes = makeMockRes();
    const handledLan = await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/status', remoteAddress: '192.168.1.99' }),
      lanRes
    );
    assert.equal(handledLan, true);
    assert.equal(lanRes.statusCode, 403);

    // 2. Perform with 0 connected clients fails honestly with 503
    const noClientRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/perform',
        body: { speech: { text: 'hello' } },
      }),
      noClientRes
    );
    assert.equal(noClientRes.statusCode, 503);
    assert.equal(noClientRes.getJson().error, 'NO_CONNECTED_CLIENT');

    // 3. State can be pre-configured before clients connect and synced on connect
    const preStateRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/state',
        body: { state: 'thinking', props: { prop_demo: true } },
      }),
      preStateRes
    );
    assert.equal(preStateRes.statusCode, 200);
    assert.equal(preStateRes.getJson().state, 'thinking');

    // 4. Connect studio first, then pet -> pet becomes primary
    const studioWs = new MockWs();
    const studioId = core.handleWsConnection(studioWs, 'studio');
    assert.equal(studioWs.sent[0].type, 'welcome');
    assert.equal(studioWs.sent[0].primary, true);
    assert.equal(studioWs.sent[1].type, 'state');
    assert.equal(studioWs.sent[1].payload.state, 'thinking');

    studioWs.receive({
      type: 'hello',
      capabilities: {
        role: 'studio',
        characterId: 'char-a',
        availableCharacters: ['char-a', 'char-b'],
        expressions: ['neutral', 'happy'],
        props: [{ id: 'prop_demo', label: 'Demo Prop', visible: true }],
        canRecord: true,
      },
    });

    const petWs = new MockWs();
    const petId = core.handleWsConnection(petWs, 'pet');
    assert.equal(petWs.sent[0].type, 'welcome');
    assert.equal(petWs.sent[0].primary, true);
    assert.equal(studioWs.sent.at(-1).type, 'role:primary');
    assert.equal(studioWs.sent.at(-1).primary, false);

    // 5. Status reports both clients and self-discovered capabilities
    const statusRes = makeMockRes();
    await core.handleHttpRequest(makeMockReq({ url: '/api/agent/status' }), statusRes);
    assert.equal(statusRes.statusCode, 200);
    const status = statusRes.getJson();
    assert.equal(status.connectedClients, 2);
    assert.equal(status.primaryClientId, petId);
    const studioInfo = status.clients.find((c) => c.clientId === studioId);
    assert.deepEqual(studioInfo.expressions, ['neutral', 'happy']);
    assert.equal(studioInfo.props[0].id, 'prop_demo');

    // 6. Perform with target: 'all' delivers to both clients but grants allowAudio ONLY to primary (no echo!)
    const performRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/perform',
        body: {
          requestId: 'req-1',
          target: 'all',
          mode: 'queue',
          speech: { text: 'test audio owner' },
        },
      }),
      performRes
    );
    assert.equal(performRes.statusCode, 200);
    assert.equal(performRes.getJson().deliveredTo, 2);
    assert.equal(performRes.getJson().audioOwnerClientId, petId);
    const petPerformMsg = petWs.sent.find((m) => m.type === 'perform' && m.requestId === 'req-1');
    const studioPerformMsg = studioWs.sent.find((m) => m.type === 'perform' && m.requestId === 'req-1');
    assert.equal(petPerformMsg.allowAudio, true);
    assert.equal(studioPerformMsg.allowAudio, false);

    // 7. Reject unsafe record.outputPath before dispatching
    const badRecordRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/perform',
        body: { record: { outputPath: '../escape.html' } },
      }),
      badRecordRes
    );
    assert.equal(badRecordRes.statusCode, 400);

    // 8. Interrupt resets active state and broadcasts to connected clients
    const intrRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/interrupt',
        body: { resetState: true },
      }),
      intrRes
    );
    assert.equal(intrRes.statusCode, 200);
    assert.equal(core.getStatus().state, 'idle');
    assert.equal(petWs.sent.at(-1).type, 'interrupt');
    assert.equal(petWs.sent.at(-1).resetState, true);

    // 9. Pet disconnect promotes studio back to primary
    petWs.close();
    assert.equal(core.getStatus().primaryClientId, studioId);

    // 10. Export upload writes .webm safely and rejects oversized payloads
    const uploadOkRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/upload-export?path=demo.webm',
        body: Buffer.from('WEBM_HEADER_BYTES'),
      }),
      uploadOkRes
    );
    assert.equal(uploadOkRes.statusCode, 200);
    assert.equal(fs.readFileSync(path.join(tmpRoot, 'exports', 'demo.webm'), 'utf8'), 'WEBM_HEADER_BYTES');

    const uploadTooBigRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/upload-export?path=huge.webm',
        body: Buffer.alloc(128, 1),
      }),
      uploadTooBigRes
    );
    assert.equal(uploadTooBigRes.statusCode, 413);

    // 11. Audio streaming supports 200 and Range 206, rejects traversal
    const audioDir = path.join(tmpRoot, 'exports', 'audio');
    fs.mkdirSync(audioDir, { recursive: true });
    fs.writeFileSync(path.join(audioDir, 'clip.wav'), '0123456789ABCDEF');

    const audioRangeRes = makeMockRes();
    const audioRangeDone = new Promise((resolve) => audioRangeRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/clip.wav', range: 'bytes=4-9' }),
      audioRangeRes
    );
    await audioRangeDone;
    assert.equal(audioRangeRes.statusCode, 206);
    assert.equal(audioRangeRes.headers['content-range'], 'bytes 4-9/16');
    assert.equal(audioRangeRes.getBuffer().toString('utf8'), '456789');

    const audioBadRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/..%2Fdemo.webm' }),
      audioBadRes
    );
    assert.equal(audioBadRes.statusCode, 400);
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('MCP stdio server lists standard tools and calls live agent driver HTTP bridge', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-mcp-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });

  const server = http.createServer((req, res) => {
    void core.handleHttpRequest(req, res).then((handled) => {
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'scripts', 'agent-mcp-server.mjs')], {
    env: { ...process.env, AGENT_DRIVER_URL: baseUrl },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const responses = [];
  let buf = '';
  const waiters = new Map();

  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      responses.push(msg);
      const w = waiters.get(msg.id);
      if (w) {
        waiters.delete(msg.id);
        w(msg);
      }
    }
  });

  const rpc = (id, method, params) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`MCP RPC timeout on ${method}`)), 5000);
      waiters.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    const init = await rpc(1, 'initialize', {});
    assert.equal(init.result.serverInfo.name, 'langcore-live2d-agent-driver');

    const list = await rpc(2, 'tools/list', {});
    const toolNames = list.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('avatar_get_capabilities'));
    assert.ok(toolNames.includes('avatar_perform'));
    assert.ok(toolNames.includes('avatar_set_state'));
    assert.ok(toolNames.includes('avatar_toggle_props'));
    assert.ok(toolNames.includes('avatar_interrupt'));

    const cap = await rpc(3, 'tools/call', { name: 'avatar_get_capabilities', arguments: {} });
    assert.equal(cap.result.isError, false);
    const parsed = JSON.parse(cap.result.content[0].text);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.connectedClients, 0);
  } finally {
    child.kill();
    await new Promise((resolve) => server.close(resolve));
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Gemini Live helper builds valid WAV headers, dynamic character-agnostic tool schemas, and supports --help', async () => {
  assert.equal(
    normalizeModelName('gemini-2.5-flash-native-audio-latest'),
    'models/gemini-2.5-flash-native-audio-latest'
  );
  assert.equal(normalizeModelName('models/custom-live'), 'models/custom-live');

  const pcm = Buffer.alloc(4800, 0);
  const wav = pcm16ToWav(pcm, 24000);
  assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), pcm.length);
  assert.equal(wav.length, 44 + pcm.length);

  // Character with props -> includes props schema dynamically
  const toolWithProps = buildControlAvatarTool({
    characterId: 'pack-a',
    expressions: ['default', 'happy'],
    props: [{ id: 'prop_badge', label: 'Badge', labelZh: '徽章', visible: false }],
  });
  const paramsWithProps = toolWithProps.functionDeclarations[0].parameters;
  assert.deepEqual(paramsWithProps.properties.expression.enum, ['default', 'happy']);
  assert.equal(paramsWithProps.properties.props.properties.prop_badge.type, 'BOOLEAN');

  // Character without props -> omits empty props object cleanly
  const toolNoProps = buildControlAvatarTool({
    characterId: 'pack-b',
    expressions: ['default'],
    props: [],
  });
  assert.equal(toolNoProps.functionDeclarations[0].parameters.properties.props, undefined);

  assert.equal(buildSystemPrompt({ characterId: 'pack-a', props: [] }, 'Custom persona'), 'Custom persona');
  assert.ok(buildSystemPrompt({ characterId: 'pack-a', props: [] }).includes('pack-a'));

  // CLI --help exits cleanly with 0 and never requires an API key
  const helpResult = await new Promise((resolve, reject) => {
    const proc = spawn(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'agent-gemini-live.mjs'), '--help'],
      { env: { ...process.env, GEMINI_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let out = '';
    proc.stdout.on('data', (c) => {
      out += c.toString('utf8');
    });
    proc.on('error', reject);
    proc.on('close', (code) => resolve({ code, out }));
  });
  assert.equal(helpResult.code, 0);
  assert.ok(helpResult.out.includes('GEMINI_API_KEY'));
});

test('parseByteRange and /api/agent/audio clamp short-file ranges and support RFC 9110 suffix ranges', async () => {
  assert.deepEqual(parseByteRange(undefined, 16), { kind: 'ignore' });
  assert.deepEqual(parseByteRange('Bytes=0-5', 16), { kind: 'range', start: 0, end: 5 });
  assert.deepEqual(parseByteRange('items=0-5', 16), { kind: 'ignore' });
  assert.deepEqual(parseByteRange('bytes=0-65535', 16), { kind: 'range', start: 0, end: 15 });
  assert.deepEqual(parseByteRange('bytes=-6', 16), { kind: 'range', start: 10, end: 15 });
  assert.deepEqual(parseByteRange('bytes=-500', 16), { kind: 'range', start: 0, end: 15 });
  assert.deepEqual(parseByteRange('bytes=4-', 16), { kind: 'range', start: 4, end: 15 });
  assert.deepEqual(parseByteRange('bytes=16-20', 16), { kind: 'unsatisfiable' });
  assert.deepEqual(parseByteRange('bytes=10-5', 16), { kind: 'unsatisfiable' });
  assert.deepEqual(parseByteRange('bytes=-0', 16), { kind: 'unsatisfiable' });
  assert.deepEqual(parseByteRange('bytes=-', 16), { kind: 'ignore' });
  assert.deepEqual(parseByteRange('bytes=0-10', 0), { kind: 'unsatisfiable' });

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-range-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });
  try {
    const audioDir = path.join(tmpRoot, 'exports', 'audio');
    fs.mkdirSync(audioDir, { recursive: true });
    fs.writeFileSync(path.join(audioDir, 'short.wav'), '0123456789ABCDEF');

    // Overshoot probe (typical browser 0-65535 probe on short file) -> 206 clamped to EOF
    const clampRes = makeMockRes();
    const clampDone = new Promise((resolve) => clampRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=0-65535' }),
      clampRes
    );
    await clampDone;
    assert.equal(clampRes.statusCode, 206);
    assert.equal(clampRes.headers['content-range'], 'bytes 0-15/16');
    assert.equal(clampRes.headers['content-length'], '16');
    assert.equal(clampRes.getBuffer().toString('utf8'), '0123456789ABCDEF');

    // Suffix range bytes=-6 -> last 6 bytes
    const suffixRes = makeMockRes();
    const suffixDone = new Promise((resolve) => suffixRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=-6' }),
      suffixRes
    );
    await suffixDone;
    assert.equal(suffixRes.statusCode, 206);
    assert.equal(suffixRes.headers['content-range'], 'bytes 10-15/16');
    assert.equal(suffixRes.headers['content-length'], '6');
    assert.equal(suffixRes.getBuffer().toString('utf8'), 'ABCDEF');

    // Malformed syntax bytes=- is ignored per RFC 9110 -> 200 OK full body
    const malformedRangeRes = makeMockRes();
    const malformedRangeDone = new Promise((resolve) => malformedRangeRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=-' }),
      malformedRangeRes
    );
    await malformedRangeDone;
    assert.equal(malformedRangeRes.statusCode, 200);
    assert.equal(malformedRangeRes.getBuffer().toString('utf8'), '0123456789ABCDEF');

    // Start past EOF -> 416
    const oobRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=16-30' }),
      oobRes
    );
    assert.equal(oobRes.statusCode, 416);
    assert.equal(oobRes.headers['content-range'], 'bytes */16');
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('aborted or prematurely closed export uploads clean up temp files and settle cleanly', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-abort-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });
  try {
    // Case 1: req emits 'aborted' mid-stream
    const req1 = new EventEmitter();
    req1.method = 'POST';
    req1.url = '/api/agent/upload-export?path=aborted1.webm';
    req1.headers = { host: '127.0.0.1:5173' };
    req1.socket = { remoteAddress: '127.0.0.1' };
    req1.complete = false;
    const res1 = makeMockRes();
    const p1 = core.handleHttpRequest(req1, res1);
    req1.emit('data', Buffer.from('PARTIAL_DATA'));
    req1.emit('aborted');
    await p1;

    // Case 2: req emits 'close' with complete === false (Node 18+ disconnect behavior)
    const req2 = new EventEmitter();
    req2.method = 'POST';
    req2.url = '/api/agent/upload-export?path=aborted2.webm';
    req2.headers = { host: '127.0.0.1:5173' };
    req2.socket = { remoteAddress: '127.0.0.1' };
    req2.complete = false;
    const res2 = makeMockRes();
    const p2 = core.handleHttpRequest(req2, res2);
    req2.emit('data', Buffer.from('PARTIAL_DATA_2'));
    req2.emit('close');
    await p2;

    // Case 3: res emits 'close' before writableEnded
    const req3 = new EventEmitter();
    req3.method = 'POST';
    req3.url = '/api/agent/upload-export?path=aborted3.webm';
    req3.headers = { host: '127.0.0.1:5173' };
    req3.socket = { remoteAddress: '127.0.0.1' };
    req3.complete = false;
    const res3 = makeMockRes();
    const p3 = core.handleHttpRequest(req3, res3);
    req3.emit('data', Buffer.from('PARTIAL_DATA_3'));
    res3.emit('close');
    await p3;

    const leftover = fs.readdirSync(path.join(tmpRoot, 'exports'));
    assert.deepEqual(leftover, []);
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('POST /api/agent/state clears stale cachedStatePatch.params when transitioning to idle', async () => {
  const merged1 = mergeCachedStatePatch(
    null,
    { state: 'thinking', params: { ParamAngleX: 20 } },
    'req-1'
  );
  assert.deepEqual(merged1.params, { ParamAngleX: 20 });

  const mergedIdle = mergeCachedStatePatch(merged1, { state: 'idle' }, 'req-2');
  assert.equal(mergedIdle.state, 'idle');
  assert.equal('params' in mergedIdle, false);

  const mergedExplicitIdle = mergeCachedStatePatch(
    merged1,
    { state: 'idle', params: { ParamAngleX: 5 } },
    'req-3'
  );
  assert.deepEqual(mergedExplicitIdle.params, { ParamAngleX: 5 });

  // Non-state patch (e.g. expression-only) while in idle must preserve explicit params, matching client
  const mergedExprOnIdle = mergeCachedStatePatch(
    mergedExplicitIdle,
    { expression: 'happy' },
    'req-3b'
  );
  assert.deepEqual(mergedExprOnIdle.params, { ParamAngleX: 5 });
  assert.equal(mergedExprOnIdle.expression, 'happy');

  // Malformed non-object params/props must not corrupt cached state; null params explicitly clears params
  const mergedMalformed = mergeCachedStatePatch(
    { state: 'thinking', params: { ParamAngleX: 20 }, props: { prop_demo: true } },
    { params: 'bad', props: 'bad' },
    'req-4'
  );
  assert.deepEqual(mergedMalformed.params, { ParamAngleX: 20 });
  assert.deepEqual(mergedMalformed.props, { prop_demo: true });

  const mergedNullParams = mergeCachedStatePatch(
    merged1,
    { params: null },
    'req-5'
  );
  assert.equal('params' in mergedNullParams, false);

  // End-to-end check: newly connected tab after idle transition must not receive old params
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-state-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });
  try {
    // Aborted JSON request settles cleanly without hanging
    const abortJsonReq = new EventEmitter();
    abortJsonReq.method = 'POST';
    abortJsonReq.url = '/api/agent/state';
    abortJsonReq.headers = { host: '127.0.0.1:5173' };
    abortJsonReq.socket = { remoteAddress: '127.0.0.1' };
    abortJsonReq.complete = false;
    const abortJsonRes = makeMockRes();
    const abortPromise = core.handleHttpRequest(abortJsonReq, abortJsonRes);
    abortJsonReq.emit('data', Buffer.from('{"state":"thin'));
    abortJsonReq.emit('aborted');
    await abortPromise;
    assert.equal(abortJsonRes.statusCode, 400);

    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/state',
        body: { state: 'thinking', params: { ParamAngleX: 20 } },
      }),
      makeMockRes()
    );
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/state',
        body: { state: 'idle' },
      }),
      makeMockRes()
    );

    const lateWs = new MockWs();
    core.handleWsConnection(lateWs, 'studio');
    const syncMsg = lateWs.sent.find((m) => m.type === 'state');
    assert.ok(syncMsg);
    assert.equal(syncMsg.payload.state, 'idle');
    assert.equal(syncMsg.payload.params, undefined);
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('AgentDriverEngine prevents queue deadlocks on startClip errors, non-finite durations, audio errors/pauses, and paused Studio mode', async () => {
  assert.equal(sanitizePositiveDurationSec('bad', 0), 0);
  assert.equal(sanitizePositiveDurationSec('', 0), 0);
  assert.equal(sanitizePositiveDurationSec('   ', 0), 0);
  assert.equal(sanitizePositiveDurationSec(true, 0), 0);
  assert.equal(sanitizePositiveDurationSec(NaN, 0), 0);
  assert.equal(sanitizePositiveDurationSec(-3, 0), 0);
  assert.equal(sanitizePositiveDurationSec(2.5, 0), 2.5);
  assert.equal(sanitizePositiveDurationSec('3', 0), 3);
  assert.equal(sanitizePositiveDurationSec(' 2.5 ', 0), 2.5);
  assert.equal(sanitizeSpeechRate('fast'), 1);
  assert.equal(sanitizeSpeechRate('  '), 1);
  assert.equal(sanitizeSpeechRate(true), 1);
  assert.equal(sanitizeSpeechRate(0), 1);
  assert.equal(sanitizeSpeechRate('1.5'), 1.5);
  assert.equal(sanitizeSpeechRate(10), 4);
  assert.equal(
    resolveClipDurationSec({ durationSec: Number.NaN, speech: { durationSec: 'bad' } }, 0, 0),
    0.25
  );
  assert.equal(resolveClipDurationSec({ durationSec: '3' }, 0, 0), 3);

  const waitFor = async (predicate, timeoutMs = 1500) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await new Promise((r) => setTimeout(r, 15));
    }
  };

  // Audio completion helper guards audioStarting, error, paused, and ended
  assert.equal(isClipAudioStillRunning({ audioStarting: true, audioEl: null, audioEnded: false }), true);
  assert.equal(
    isClipAudioStillRunning({
      audioStarting: false,
      audioEl: { ended: false, paused: false, error: null },
      audioEnded: false,
    }),
    true
  );
  assert.equal(
    isClipAudioStillRunning({
      audioStarting: false,
      audioEl: { ended: false, paused: true, error: null },
      audioEnded: false,
    }),
    false
  );
  assert.equal(
    isClipAudioStillRunning({
      audioStarting: false,
      audioEl: { ended: false, paused: false, error: { code: 4 } },
      audioEnded: false,
    }),
    false
  );

  // Runtime engine test with mock WebSocket + mock Audio + mock AudioContext
  const origWs = globalThis.WebSocket;
  const origAudio = globalThis.Audio;
  const origAudioCtx = globalThis.AudioContext;
  const createdSockets = [];
  const createdAudios = [];
  const createdAudioCtxs = [];
  let failNextAudioCtor = false;
  let hangNextAudioResume = false;
  let failNextAnalyser = false;

  class FakeWebSocket extends EventTarget {
    static OPEN = 1;
    static CONNECTING = 0;
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 1;
      this.sent = [];
      createdSockets.push(this);
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.readyState = 3;
    }
    deliver(msg) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(msg) }));
    }
  }

  class FakeAudio extends EventTarget {
    constructor() {
      super();
      if (failNextAudioCtor) {
        failNextAudioCtor = false;
        throw new Error('audio constructor boom');
      }
      this.paused = true;
      this.ended = false;
      this.error = null;
      this.currentTime = 0;
      this.duration = Number.NaN;
      this.src = '';
      createdAudios.push(this);
    }
    pause() {
      this.paused = true;
    }
    async play() {
      this.paused = false;
    }
  }

  class FakeAudioContext extends EventTarget {
    constructor() {
      super();
      this.state = hangNextAudioResume ? 'suspended' : 'running';
      this.closed = false;
      this.createMediaElementSourceCalled = false;
      this.sourceDisconnectCount = 0;
      this.destination = {};
      createdAudioCtxs.push(this);
    }
    resume() {
      if (hangNextAudioResume) {
        hangNextAudioResume = false;
        return new Promise(() => {});
      }
      this.state = 'running';
      return Promise.resolve();
    }
    createMediaElementSource() {
      this.createMediaElementSourceCalled = true;
      return {
        connect() {},
        disconnect: () => {
          this.sourceDisconnectCount += 1;
        },
      };
    }
    createAnalyser() {
      if (failNextAnalyser) {
        failNextAnalyser = false;
        throw new Error('analyser init failed');
      }
      return {
        fftSize: 1024,
        smoothingTimeConstant: 0.5,
        connect() {},
        disconnect() {},
        getByteTimeDomainData(buf) {
          buf.fill(200);
        },
      };
    }
    close() {
      this.closed = true;
      this.state = 'closed';
      return Promise.resolve();
    }
  }

  globalThis.WebSocket = FakeWebSocket;
  globalThis.Audio = FakeAudio;
  globalThis.AudioContext = FakeAudioContext;

  try {
    let throwFirst = true;
    const expressions = [];
    const engine = new AgentDriverEngine({
      role: 'studio',
      getCanvas: () => null,
      getCapabilities: () => ({
        role: 'studio',
        characterId: 'test',
        availableCharacters: ['test'],
        expressions: ['happy'],
        props: [],
        canRecord: false,
      }),
      onExpression: (expr) => {
        if (throwFirst) {
          throwFirst = false;
          throw new Error('boom in hook');
        }
        expressions.push(expr);
      },
    });
    engine.connect('ws://127.0.0.1:5173/ws/agent-driver?role=studio');
    const ws = createdSockets[0];

    // 1. Throwing inside startClip must NOT deadlock startingClip; queued clip 2 must run
    ws.deliver({
      type: 'perform',
      requestId: 'clip-throw',
      mode: 'queue',
      payload: { expression: 'happy', durationSec: 0.25 },
      allowAudio: false,
      allowRecord: false,
    });
    ws.deliver({
      type: 'perform',
      requestId: 'clip-recover',
      mode: 'queue',
      payload: { expression: 'happy', durationSec: 'not-a-number' },
      allowAudio: false,
      allowRecord: false,
    });
    await new Promise((r) => setTimeout(r, 15));

    assert.ok(ws.sent.some((m) => m.type === 'event' && m.event === 'error' && m.requestId === 'clip-throw'));
    assert.ok(ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'clip-recover'));
    assert.deepEqual(expressions, ['happy']);

    // 2. Non-finite durationSec ('not-a-number') resolves to 0.25s and finishes cleanly
    await new Promise((r) => setTimeout(r, 280));
    const working = createDefaultParams();
    engine.sample(working, 0.016);
    assert.ok(ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'clip-recover'));

    // 2b. Async throw inside startClip (including after creating blob URL) drains already-queued clip & revokes URL
    const origRevokeObjectURL = URL.revokeObjectURL;
    const revokedUrls = [];
    URL.revokeObjectURL = (url) => {
      revokedUrls.push(url);
      return origRevokeObjectURL.call(URL, url);
    };
    try {
      failNextAudioCtor = true;
      ws.deliver({
        type: 'perform',
        requestId: 'clip-async-throw',
        mode: 'queue',
        payload: {
          durationSec: 0.25,
          speech: { text: 'hello world', audioBase64: Buffer.from('RIFF').toString('base64') },
        },
        allowAudio: true,
        allowRecord: false,
      });
      ws.deliver({
        type: 'perform',
        requestId: 'clip-queued-after-async-throw',
        mode: 'queue',
        payload: { durationSec: 0.25, keyframes: [null, { t: 0, params: { ParamAngleX: 5 } }] },
        allowAudio: false,
        allowRecord: false,
      });
      await waitFor(() =>
        ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'clip-queued-after-async-throw')
      );
      assert.equal(revokedUrls.length, 1);
      assert.ok(ws.sent.some((m) => m.type === 'event' && m.event === 'queued' && m.requestId === 'clip-queued-after-async-throw'));
      const asyncErrEvt = ws.sent.find(
        (m) => m.type === 'event' && m.event === 'error' && m.requestId === 'clip-async-throw'
      );
      assert.ok(asyncErrEvt);
      // Shifted next clip before emitting error, matching finishActiveClip
      assert.equal(asyncErrEvt.queueLength, 0);
      assert.ok(ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'clip-queued-after-async-throw'));
      await new Promise((r) => setTimeout(r, 280));
      engine.sample(working, 0.016);
      assert.ok(ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'clip-queued-after-async-throw'));
    } finally {
      URL.revokeObjectURL = origRevokeObjectURL;
    }

    // 2c. Slow/hanging suspended AudioContext.resume() times out without blocking playback,
    // keeps context alive to attach RMS analyser via `statechange`, and reuses shared context.
    hangNextAudioResume = true;
    ws.deliver({
      type: 'perform',
      requestId: 'clip-hanging-ctx',
      mode: 'queue',
      payload: { durationSec: 0.25, speech: { audioUrl: '/api/agent/audio/ok.wav' } },
      allowAudio: true,
      allowRecord: false,
    });
    await waitFor(() =>
      ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'clip-hanging-ctx')
    );
    const suspendedCtx = createdAudioCtxs.at(-1);
    assert.ok(suspendedCtx);
    assert.equal(suspendedCtx.closed, false);
    assert.equal(suspendedCtx.createMediaElementSourceCalled, false);
    assert.ok(ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'clip-hanging-ctx'));
    const hangingAudio = createdAudios.at(-1);
    assert.ok(hangingAudio);
    assert.equal(hangingAudio.paused, false);

    // Simulate slow audio stack waking up mid-clip -> statechange attaches AnalyserNode and drives RMS mouth
    suspendedCtx.state = 'running';
    suspendedCtx.dispatchEvent(new Event('statechange'));
    assert.equal(suspendedCtx.createMediaElementSourceCalled, true);
    const rmsSample = createDefaultParams();
    engine.sample(rmsSample, 0.05);
    assert.ok(rmsSample.ParamMouthOpenY > 0.05);

    hangingAudio.ended = true;
    hangingAudio.dispatchEvent(new Event('ended'));
    await new Promise((r) => setTimeout(r, 280));
    engine.sample(working, 0.016);
    assert.ok(ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'clip-hanging-ctx'));

    // 3. Audio element 'error' finishes clip cleanly and reuses shared AudioContext
    const ctxCountBeforeReuse = createdAudioCtxs.length;
    ws.deliver({
      type: 'perform',
      requestId: 'clip-audio-err',
      mode: 'queue',
      payload: { durationSec: 0.25, speech: { audioUrl: '/api/agent/audio/broken.wav' } },
      allowAudio: true,
      allowRecord: false,
    });
    await waitFor(() =>
      ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'clip-audio-err')
    );
    assert.equal(createdAudioCtxs.length, ctxCountBeforeReuse);
    const audio1 = createdAudios.at(-1);
    assert.ok(audio1);
    audio1.error = { code: 4 };
    audio1.dispatchEvent(new Event('error'));
    await new Promise((r) => setTimeout(r, 280));
    engine.sample(working, 0.016);
    assert.ok(ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'clip-audio-err'));

    // 3b. Partial Web Audio setup failure (createAnalyser throws after createMediaElementSource)
    // disconnects the created source node cleanly and falls back to direct <audio> playback
    const disconnectsBefore = suspendedCtx.sourceDisconnectCount;
    failNextAnalyser = true;
    ws.deliver({
      type: 'perform',
      requestId: 'clip-analyser-fail',
      mode: 'queue',
      payload: { durationSec: 0.25, speech: { audioUrl: '/api/agent/audio/fallback.wav' } },
      allowAudio: true,
      allowRecord: false,
    });
    await waitFor(() =>
      ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'clip-analyser-fail')
    );
    assert.equal(suspendedCtx.sourceDisconnectCount, disconnectsBefore + 1);
    const fallbackAudio = createdAudios.at(-1);
    assert.ok(fallbackAudio);
    assert.equal(fallbackAudio.paused, false);
    fallbackAudio.ended = true;
    fallbackAudio.dispatchEvent(new Event('ended'));
    await new Promise((r) => setTimeout(r, 280));
    engine.sample(working, 0.016);
    assert.ok(ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'clip-analyser-fail'));

    // 4. Paused Studio emits terminal events only for owned (`allowAudio`) clips, notifies bridge capabilities,
    // and never snaps back to stale pre-pause poses on resume.
    // 4a. Owned active + queued clips emit interrupted on pause, and owned incoming performs emit error
    ws.deliver({
      type: 'perform',
      requestId: 'clip-owned-active',
      mode: 'queue',
      payload: { durationSec: 5, keyframes: [{ t: 0, params: { ParamAngleX: 25 } }] },
      allowAudio: true,
      allowRecord: false,
    });
    ws.deliver({
      type: 'perform',
      requestId: 'clip-owned-queued',
      mode: 'queue',
      payload: { durationSec: 5 },
      allowAudio: true,
      allowRecord: false,
    });
    await waitFor(() =>
      ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'clip-owned-active')
    );
    const prePauseFrame = createDefaultParams();
    engine.sample(prePauseFrame, 0.016);
    assert.equal(prePauseFrame.ParamAngleX, 25);

    engine.setPaused(true);
    assert.equal(engine.isPaused(), true);
    assert.equal(engine.isActive(), false);
    assert.equal(engine.sample(working, 0.016), false);
    assert.ok(
      ws.sent.some(
        (m) => m.type === 'event' && m.event === 'interrupted' && m.requestId === 'clip-owned-active' && m.queueLength === 0
      )
    );
    assert.ok(
      ws.sent.some(
        (m) => m.type === 'event' && m.event === 'interrupted' && m.requestId === 'clip-owned-queued' && m.queueLength === 0
      )
    );
    assert.equal(ws.sent.at(-1).type, 'capabilities');
    assert.equal(ws.sent.at(-1).capabilities.paused, true);

    // Incoming perform owned by Studio while paused emits terminal error; non-owned (`target: all` secondary) stays silent
    ws.deliver({
      type: 'perform',
      requestId: 'clip-paused-owned-incoming',
      mode: 'queue',
      payload: { durationSec: 5 },
      allowAudio: true,
      allowRecord: false,
    });
    ws.deliver({
      type: 'perform',
      requestId: 'clip-paused-secondary-incoming',
      mode: 'queue',
      payload: { durationSec: 5 },
      allowAudio: false,
      allowRecord: false,
    });
    assert.ok(
      ws.sent.some(
        (m) => m.type === 'event' && m.event === 'error' && m.requestId === 'clip-paused-owned-incoming' && m.queueLength === 0
      )
    );
    assert.equal(ws.sent.some((m) => m.requestId === 'clip-paused-secondary-incoming'), false);

    // 4b. Resuming into `listening` after dropping a ParamAngleX: 25 clip must NOT snap near 25
    ws.deliver({
      type: 'state',
      requestId: 'state-listening-during-pause',
      payload: { state: 'listening' },
    });
    engine.setPaused(false);
    assert.equal(engine.isActive(), true);
    assert.equal(ws.sent.at(-1).type, 'capabilities');
    assert.equal(ws.sent.at(-1).capabilities.paused, false);
    const listeningResume = createDefaultParams();
    engine.sample(listeningResume, 0.016);
    assert.ok(Math.abs(listeningResume.ParamAngleX) < 5);

    // 4c. Thinking with ParamAngleX: 25 -> pause -> idle -> resume must NOT blend from stale 25
    ws.deliver({
      type: 'state',
      requestId: 'state-thinking-25',
      payload: { state: 'thinking', params: { ParamAngleX: 25 } },
    });
    const thinkFrame = createDefaultParams();
    for (let i = 0; i < 60; i++) engine.sample(thinkFrame, 0.05);
    assert.ok(thinkFrame.ParamAngleX > 20);
    engine.setPaused(true);
    ws.deliver({
      type: 'state',
      requestId: 'state-idle-while-paused',
      payload: { state: 'idle' },
    });
    engine.setPaused(false);
    const idleResume = createDefaultParams();
    assert.equal(engine.sample(idleResume, 0.016), false);
    assert.equal(idleResume.ParamAngleX, 0);

    // 4c-ii. Clearing explicit idle params via `params: null` smoothly blends out instead of snapping
    ws.deliver({
      type: 'state',
      requestId: 'state-idle-with-params',
      payload: { state: 'idle', params: { ParamAngleX: 12 } },
    });
    const idleParamFrame = createDefaultParams();
    for (let i = 0; i < 40; i++) engine.sample(idleParamFrame, 0.05);
    assert.ok(idleParamFrame.ParamAngleX > 10);
    ws.deliver({
      type: 'state',
      requestId: 'state-idle-clear-null',
      payload: { params: null },
    });
    assert.equal(engine.isActive(), true);
    const blendFrame = createDefaultParams();
    assert.equal(engine.sample(blendFrame, 0.05), true);
    assert.ok(blendFrame.ParamAngleX > 0 && blendFrame.ParamAngleX < 12);

    // 4d. Non-owned (`allowAudio: false`) active clip dropped by pause must NOT emit a conflicting interrupted event
    ws.deliver({
      type: 'perform',
      requestId: 'clip-secondary-active',
      mode: 'queue',
      payload: { durationSec: 5 },
      allowAudio: false,
      allowRecord: false,
    });
    await waitFor(() =>
      ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'clip-secondary-active')
    );
    const sentBeforeSecondaryPause = ws.sent.length;
    engine.setPaused(true);
    const afterSecondaryPause = ws.sent.slice(sentBeforeSecondaryPause);
    assert.equal(afterSecondaryPause.some((m) => m.type === 'event' && m.event === 'interrupted'), false);
    assert.equal(afterSecondaryPause.at(-1).type, 'capabilities');
    assert.equal(afterSecondaryPause.at(-1).capabilities.paused, true);

    engine.setPaused(false);
    ws.deliver({
      type: 'perform',
      requestId: 'clip-after-pet',
      mode: 'queue',
      payload: { durationSec: 0.25 },
      allowAudio: false,
      allowRecord: false,
    });
    await waitFor(() =>
      ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'clip-after-pet')
    );
    assert.ok(ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'clip-after-pet'));

    engine.dispose();
    assert.equal(suspendedCtx.closed, true);
  } finally {
    globalThis.WebSocket = origWs;
    globalThis.Audio = origAudio;
    globalThis.AudioContext = origAudioCtx;
  }
});

test('Bridge excludes paused clients from primary routing, handles audio read errors cleanly, and fails post-body upload write errors', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-review-'));
  const audioDir = path.join(tmpRoot, 'exports', 'audio');
  fs.mkdirSync(audioDir, { recursive: true });
  const bigAudioPath = path.join(audioDir, 'stream.wav');
  fs.writeFileSync(bigAudioPath, Buffer.alloc(1024 * 256, 0x41));

  // 1. Paused Studio excluded from primary routing until Pet connects or Studio resumes
  const coreRouting = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });
  try {
    const studioWs = new MockWs();
    const studioId = coreRouting.handleWsConnection(studioWs, 'studio');
    assert.equal(coreRouting.getStatus().primaryClientId, studioId);

    // Studio pauses when Desktop Pet process spawns (before Pet WS connects)
    studioWs.receive({
      type: 'capabilities',
      capabilities: {
        role: 'studio',
        characterId: 'char-a',
        availableCharacters: ['char-a'],
        expressions: ['neutral'],
        props: [],
        canRecord: true,
        paused: true,
      },
    });
    assert.equal(coreRouting.getStatus().primaryClientId, null);

    // Default target: 'primary' must fail honestly with 503 instead of silently dropping on paused Studio
    const pausedRes = makeMockRes();
    await coreRouting.handleHttpRequest(
      makeMockReq({ method: 'POST', url: '/api/agent/perform', body: { speech: { text: 'hi' } } }),
      pausedRes
    );
    assert.equal(pausedRes.statusCode, 503);
    assert.equal(pausedRes.getJson().error, 'NO_CONNECTED_CLIENT');

    // Pet connects -> becomes primary; paused Studio state reply must not zero out Pet's queueLength
    const petWs = new MockWs();
    const petId = coreRouting.handleWsConnection(petWs, 'pet');
    assert.equal(coreRouting.getStatus().primaryClientId, petId);
    petWs.receive({ type: 'event', event: 'queued', requestId: 'pet-q', queueLength: 2, ts: Date.now() });
    studioWs.receive({ type: 'event', event: 'state', requestId: 'st-1', queueLength: 0, ts: Date.now() });
    assert.equal(coreRouting.getStatus().queueLength, 2);

    // Pet closes and Studio resumes -> Studio becomes primary again
    petWs.close();
    assert.equal(coreRouting.getStatus().primaryClientId, null);
    studioWs.receive({
      type: 'capabilities',
      capabilities: {
        role: 'studio',
        characterId: 'char-a',
        availableCharacters: ['char-a'],
        expressions: ['neutral'],
        props: [],
        canRecord: true,
        paused: false,
      },
    });
    assert.equal(coreRouting.getStatus().primaryClientId, studioId);
  } finally {
    await coreRouting.dispose();
  }

  // 2. Real HTTP audio read errors: pre-first-byte returns clean 500 JSON (no stale Content-Length),
  //    mid-stream destroys response immediately so clients never hang waiting for remaining bytes.
  let audioErrorMode = 'before-first-byte';
  const coreAudio = createAgentDriverCore({
    projectRoot: tmpRoot,
    allowLan: false,
    createReadStream: () => {
      let pushed = false;
      return new Readable({
        read() {
          if (audioErrorMode === 'before-first-byte') {
            queueMicrotask(() => this.destroy(new Error('EIO before first byte')));
            return;
          }
          if (!pushed) {
            pushed = true;
            this.push(Buffer.alloc(65536, 0x42));
            setTimeout(() => this.destroy(new Error('EIO mid-stream')), 10);
          }
        },
      });
    },
  });
  const server = http.createServer((req, res) => {
    void coreAudio.handleHttpRequest(req, res).then((handled) => {
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // 2a. Error before first byte -> clean 500 JSON response & immediate 'end'
    audioErrorMode = 'before-first-byte';
    const preErrResult = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for 500 audio error response')), 1500);
      const req = http.get(`http://127.0.0.1:${port}/api/agent/audio/stream.wav`, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          clearTimeout(timer);
          resolve({
            statusCode: res.statusCode,
            contentLength: res.headers['content-length'],
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      });
      req.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    assert.equal(preErrResult.statusCode, 500);
    assert.notEqual(preErrResult.contentLength, String(1024 * 256));
    assert.equal(JSON.parse(preErrResult.body).ok, false);

    // 2b. Error mid-stream -> connection aborted/closed immediately, never hanging for missing bytes
    audioErrorMode = 'mid-stream';
    const midErrResult = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for mid-stream audio abort')), 1500);
      let bytes = 0;
      let statusCode = 0;
      const done = (reason) => {
        clearTimeout(timer);
        resolve({ statusCode, bytes, reason });
      };
      const req = http.get(`http://127.0.0.1:${port}/api/agent/audio/stream.wav`, (res) => {
        statusCode = res.statusCode ?? 0;
        res.on('data', (c) => {
          bytes += c.length;
        });
        res.on('aborted', () => done('aborted'));
        res.on('error', () => done('res-error'));
        res.on('close', () => {
          if (!res.complete) done('incomplete-close');
        });
        res.on('end', () => done('unexpected-clean-end'));
      });
      req.on('error', () => done('req-error'));
    });
    assert.equal(midErrResult.statusCode, 200);
    assert.equal(midErrResult.bytes, 65536);
    assert.notEqual(midErrResult.reason, 'unexpected-clean-end');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await coreAudio.dispose();
  }

  // 3. Post-body export write error (`ENOSPC` in _write after req 'end') waits for stream 'close'
  //    (even when autoDestroy already flipped `destroyed = true`), unlinks temp file, returns 500, and never renames
  let writeStreamClosedBeforeFinish = false;
  const coreUploadErr = createAgentDriverCore({
    projectRoot: tmpRoot,
    allowLan: false,
    createWriteStream: (tmpPath) => {
      fs.writeFileSync(tmpPath, '');
      const s = new Writable({
        write(_chunk, _enc, cb) {
          setTimeout(() => cb(new Error('ENOSPC: no space left on device')), 20);
        },
        destroy(err, cb) {
          setTimeout(() => cb(err), 15);
        },
      });
      s.once('close', () => {
        writeStreamClosedBeforeFinish = true;
      });
      return s;
    },
  });
  try {
    const uploadRes = makeMockRes();
    await coreUploadErr.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/upload-export?path=enospc.webm',
        body: Buffer.alloc(1024, 0x55),
      }),
      uploadRes
    );
    assert.equal(writeStreamClosedBeforeFinish, true);
    assert.equal(uploadRes.statusCode, 500);
    assert.equal(uploadRes.getJson().ok, false);
    assert.match(uploadRes.getJson().error, /ENOSPC/);
    assert.equal(fs.existsSync(path.join(tmpRoot, 'exports', 'enospc.webm')), false);
    const leftover = fs.readdirSync(path.join(tmpRoot, 'exports')).filter((f) => f !== 'audio');
    assert.deepEqual(leftover, []);
  } finally {
    await coreUploadErr.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Gemini Live serverContent processor resolves turnComplete with zero audio chunks and on bridge error', async () => {
  const calls = [];
  let finished = 0;
  const proc = createServerContentProcessor({
    sendBridge: async (method, pathname, body) => {
      calls.push({ method, pathname, body });
      return { ok: true, status: 200, data: {} };
    },
    onFinishTurn: () => {
      finished += 1;
    },
    log: () => {},
  });

  // Zero-audio turnComplete (e.g. tool-call-only turn) must still call onFinishTurn
  await proc.handleServerContent({ turnComplete: true });
  assert.equal(finished, 1);
  assert.equal(calls.length, 0);

  // Audio turnComplete posts WAV to /api/agent/perform and calls onFinishTurn
  const pcm = Buffer.alloc(64, 1);
  await proc.handleServerContent({
    modelTurn: { parts: [{ inlineData: { data: pcm.toString('base64') } }] },
    outputTranscription: { text: 'hello' },
  });
  await proc.handleServerContent({ turnComplete: true });
  assert.equal(finished, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].pathname, '/api/agent/perform');
  assert.equal(calls[0].body.speech.text, 'hello');
  assert.equal(calls[0].body.speech.audioMime, 'audio/wav');

  // Bridge error during turnComplete still calls onFinishTurn (no hang)
  let errFinished = 0;
  const errProc = createServerContentProcessor({
    sendBridge: async () => {
      throw new Error('bridge offline');
    },
    onFinishTurn: () => {
      errFinished += 1;
    },
    log: () => {},
  });
  await errProc.handleServerContent({
    modelTurn: { parts: [{ inlineData: { data: pcm.toString('base64') } }] },
  });
  await assert.rejects(() => errProc.handleServerContent({ turnComplete: true }), /bridge offline/);
  assert.equal(errFinished, 1);
});

// Issue #243 regression tests: agent driver queue/audio/Range/upload/state
// reliability fixes and Gemini Live zero-audio turn completion.
// ---------------------------------------------------------------------------

import { WebSocketServer } from 'ws';

class FakeAudio {
  static instances = [];
  constructor(src) {
    this.src = src ?? '';
    this.paused = true;
    this.ended = false;
    this.error = null;
    this.currentTime = 0;
    this.duration = NaN;
    this.crossOrigin = undefined;
    this.preload = undefined;
    this._listeners = new Map();
    FakeAudio.instances.push(this);
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  emit(type) {
    for (const fn of this._listeners.get(type) ?? []) fn();
  }
  async play() {
    this.paused = false;
  }
  pause() {
    this.paused = true;
  }
}

class StubWebSocket extends EventEmitter {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  constructor(url) {
    super();
    this.url = url;
    this.readyState = StubWebSocket.OPEN;
    this.sent = [];
    queueMicrotask(() => this.emit('open'));
  }
  addEventListener(type, fn) {
    this.on(type, fn);
  }
  removeEventListener(type, fn) {
    this.off(type, fn);
  }
  send(data) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.emit('close');
  }
  serverSend(frame) {
    this.emit('message', { data: JSON.stringify(frame) });
  }
}

function installBrowserStubs() {
  FakeAudio.instances.length = 0;
  const prev = {
    window: globalThis.window,
    Audio: globalThis.Audio,
    WebSocket: globalThis.WebSocket,
    URL: globalThis.URL,
  };
  let lastSocket = null;
  globalThis.window = {
    setTimeout: (fn, _ms) => setTimeout(fn, 0),
    clearTimeout: (id) => clearTimeout(id),
    location: { protocol: 'http:', host: '127.0.0.1:5173' },
  };
  globalThis.Audio = FakeAudio;
  globalThis.URL = class extends URL {
    static createObjectURL = () => 'blob:stub';
    static revokeObjectURL = () => {};
  };
  globalThis.WebSocket = class extends StubWebSocket {
    constructor(url) {
      super(url);
      lastSocket = this;
    }
  };
  return {
    socket: () => lastSocket,
    restore() {
      globalThis.window = prev.window;
      globalThis.Audio = prev.Audio;
      globalThis.WebSocket = prev.WebSocket;
      globalThis.URL = prev.URL;
    },
  };
}

function makeEngineHooks(extra = {}) {
  return {
    role: 'studio',
    getCanvas: () => null,
    getCapabilities: () => ({
      role: 'studio',
      characterId: 'char-a',
      expressions: ['neutral'],
      props: [],
    }),
    ...extra,
  };
}

async function waitFor(predicate, timeoutMs = 2000, stepMs = 10) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  return false;
}

test('startClip failure resets startingClip and drains the queue instead of deadlocking it', async () => {
  const stubs = installBrowserStubs();
  try {
    const engine = new AgentDriverEngine(
      makeEngineHooks({
        onCharacter: () => {
          throw new Error('boom: hook failure');
        },
      })
    );
    engine.connect('ws://stub');
    const ws = stubs.socket();
    await waitFor(() => ws.sent.length > 0);

    const keyframes = [{ t: 0.05, params: { ParamEyeLOpen: 0.5 } }];
    ws.serverSend({
      type: 'perform',
      requestId: 'clip-a',
      mode: 'queue',
      payload: { characterId: 'char-x' },
      allowAudio: false,
      allowRecord: false,
    });
    ws.serverSend({
      type: 'perform',
      requestId: 'clip-b',
      mode: 'queue',
      payload: { keyframes },
      allowAudio: false,
      allowRecord: false,
    });
    ws.serverSend({
      type: 'perform',
      requestId: 'clip-c',
      mode: 'queue',
      payload: { keyframes },
      allowAudio: false,
      allowRecord: false,
    });

    // Drive the frame loop until the queue drains past the failed clip.
    const drained = await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.06);
      return ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'clip-c');
    });
    assert.ok(
      drained,
      'queue should drain past the failed clip; got events: ' +
        JSON.stringify(ws.sent.map((m) => m.event ?? m.type))
    );

    const errorA = ws.sent.find((m) => m.type === 'event' && m.event === 'error' && m.requestId === 'clip-a');
    assert.ok(errorA, 'failed clip should surface an error event');
    assert.ok(
      !ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'clip-a'),
      'failed clip must not activate'
    );

    engine.dispose();
  } finally {
    stubs.restore();
  }
});

test('interrupt during startClip does not let a superseded call drop the newer clip', async () => {
  const stubs = installBrowserStubs();
  try {
    const engine = new AgentDriverEngine(makeEngineHooks());
    engine.connect('ws://stub');
    const ws = stubs.socket();
    await waitFor(() => ws.sent.length > 0);

    ws.serverSend({
      type: 'perform',
      requestId: 'clip-a',
      mode: 'queue',
      payload: { speech: { text: 'hello' } },
      allowAudio: false,
      allowRecord: false,
    });
    ws.serverSend({
      type: 'perform',
      requestId: 'clip-b',
      mode: 'interrupt',
      payload: { speech: { text: 'world' } },
      allowAudio: false,
      allowRecord: false,
    });
    ws.serverSend({
      type: 'perform',
      requestId: 'clip-d',
      mode: 'queue',
      payload: { keyframes: [{ t: 0.05, params: { ParamEyeLOpen: 0.5 } }] },
      allowAudio: false,
      allowRecord: false,
    });

    const drained = await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.06);
      return ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'clip-d');
    });
    assert.ok(drained, 'queued clip-d should finish with done');
    assert.ok(
      ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'clip-b'),
      'newer clip-b must emit started instead of being silently dropped'
    );
    assert.ok(
      ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'clip-b'),
      'newer clip-b must finish with done'
    );

    engine.dispose();
  } finally {
    stubs.restore();
  }
});

test('non-finite durationSec no longer wedges the active clip forever', async () => {
  const stubs = installBrowserStubs();
  try {
    const engine = new AgentDriverEngine(makeEngineHooks());
    engine.connect('ws://stub');
    const ws = stubs.socket();
    await waitFor(() => ws.sent.length > 0);

    ws.serverSend({
      type: 'perform',
      requestId: 'nan-clip',
      mode: 'queue',
      payload: { speech: { text: 'hello', durationSec: 'oops' } },
      allowAudio: false,
      allowRecord: false,
    });

    const finished = await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.06);
      return ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'nan-clip');
    }, 1500);
    assert.ok(finished, 'clip with non-finite duration must finish via the sanitized fallback duration');
    engine.dispose();
  } finally {
    stubs.restore();
  }
});

test('numeric string durationSec is honored like on main', async () => {
  const stubs = installBrowserStubs();
  try {
    const engine = new AgentDriverEngine(makeEngineHooks());
    engine.connect('ws://stub');
    const ws = stubs.socket();
    await waitFor(() => ws.sent.length > 0);

    ws.serverSend({
      type: 'perform',
      requestId: 'str-dur-clip',
      mode: 'queue',
      payload: { speech: { text: 'hi', durationSec: '1.2' } },
      allowAudio: false,
      allowRecord: false,
    });

    const started = await waitFor(() =>
      ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'str-dur-clip')
    );
    assert.ok(started, 'clip should start');

    let elapsed = 0;
    await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.05);
      elapsed += 0.05;
      return elapsed >= 0.55;
    }, 1500, 50);
    assert.equal(
      ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'str-dur-clip'),
      false,
      'numeric string durationSec="1.2" must not have finished after ~0.5s'
    );

    const finished = await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.05);
      elapsed += 0.05;
      return ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'str-dur-clip');
    }, 1500, 50);
    assert.ok(finished && elapsed <= 1.5, `clip should finish by ~1.4s (elapsed=${elapsed.toFixed(2)}s)`);
    engine.dispose();
  } finally {
    stubs.restore();
  }
});

test('audio element error and external pause let the active clip finish', async () => {
  const stubs = installBrowserStubs();
  try {
    const engine = new AgentDriverEngine(makeEngineHooks());
    engine.connect('ws://stub');
    const ws = stubs.socket();
    await waitFor(() => ws.sent.length > 0);

    // Case 1: audio stream/decode failure fires the 'error' event on the element.
    ws.serverSend({
      type: 'perform',
      requestId: 'err-clip',
      mode: 'queue',
      payload: { speech: { audioUrl: 'http://127.0.0.1:1/broken.wav' } },
      allowAudio: true,
      allowRecord: false,
    });
    await waitFor(() => FakeAudio.instances.length > 0);
    const broken = FakeAudio.instances[0];
    await waitFor(() => !broken.paused); // play() started
    broken.error = new Error('decode failure');
    broken.emit('error');

    const errDone = await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.06);
      return ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'err-clip');
    }, 1500);
    assert.ok(errDone, 'clip must finish when the audio element errors');

    // Case 2: external pause must not hold the clip open forever.
    ws.serverSend({
      type: 'perform',
      requestId: 'paused-clip',
      mode: 'queue',
      payload: { speech: { audioUrl: 'http://127.0.0.1:1/paused.wav' } },
      allowAudio: true,
      allowRecord: false,
    });
    await waitFor(() => FakeAudio.instances.length > 1);
    const pausedEl = FakeAudio.instances[1];
    await waitFor(() => !pausedEl.paused);
    pausedEl.pause(); // someone else paused playback

    const pausedDone = await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.06);
      return ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'paused-clip');
    }, 1500);
    assert.ok(pausedDone, 'clip must finish when playback is paused externally');

    // Case 3: mid-playback audio error emits an error event with media error detail and finishes the clip.
    ws.serverSend({
      type: 'perform',
      requestId: 'decode-err-clip',
      mode: 'queue',
      payload: {
        speech: {
          audioBase64: Buffer.from('RIFFstub').toString('base64'),
          audioMime: 'audio/wav',
        },
      },
      allowAudio: true,
      allowRecord: false,
    });
    await waitFor(() => FakeAudio.instances.length > 2);
    const decodeErrEl = FakeAudio.instances[2];
    await waitFor(() =>
      ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'decode-err-clip')
    );
    decodeErrEl.error = { message: 'DECODE_ERROR' };
    decodeErrEl.emit('error');

    const decodeErrEvent = ws.sent.find(
      (m) => m.type === 'event' && m.event === 'error' && m.requestId === 'decode-err-clip'
    );
    assert.ok(decodeErrEvent, 'mid-playback audio error must emit an error event');
    assert.ok(
      String(decodeErrEvent.detail).includes('DECODE_ERROR'),
      `error event detail should contain DECODE_ERROR; got: ${decodeErrEvent.detail}`
    );

    const decodeErrDone = await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.06);
      return ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'decode-err-clip');
    }, 1500);
    assert.ok(decodeErrDone, 'clip must still finish with done after mid-playback audio error');
    engine.dispose();
  } finally {
    stubs.restore();
  }
});

test('audio Range requests: suffix ranges, end clamping, 416 for out-of-bounds starts, 200 when unsupported/malformed', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-range-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });
  try {
    const audioDir = path.join(tmpRoot, 'exports', 'audio');
    fs.mkdirSync(audioDir, { recursive: true });
    fs.writeFileSync(path.join(audioDir, 'short.wav'), '0123456789'); // 10 bytes

    // Suffix range: last 4 bytes.
    const suffixRes = makeMockRes();
    const suffixDone = new Promise((resolve) => suffixRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=-4' }),
      suffixRes
    );
    await suffixDone;
    assert.equal(suffixRes.statusCode, 206);
    assert.equal(suffixRes.headers['content-range'], 'bytes 6-9/10');
    assert.equal(suffixRes.getBuffer().toString('utf8'), '6789');

    // Open-ended range past EOF clamps instead of 416.
    const clampRes = makeMockRes();
    const clampDone = new Promise((resolve) => clampRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=2-' }),
      clampRes
    );
    await clampDone;
    assert.equal(clampRes.statusCode, 206);
    assert.equal(clampRes.headers['content-range'], 'bytes 2-9/10');
    assert.equal(clampRes.getBuffer().toString('utf8'), '23456789');

    // Explicit end past EOF clamps (browser probes like bytes=0-65535).
    const probeRes = makeMockRes();
    const probeDone = new Promise((resolve) => probeRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=0-65535' }),
      probeRes
    );
    await probeDone;
    assert.equal(probeRes.statusCode, 206);
    assert.equal(probeRes.headers['content-range'], 'bytes 0-9/10');
    assert.equal(probeRes.getBuffer().toString('utf8'), '0123456789');

    // Suffix larger than the file returns the whole file.
    const wholeRes = makeMockRes();
    const wholeDone = new Promise((resolve) => wholeRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=-500' }),
      wholeRes
    );
    await wholeDone;
    assert.equal(wholeRes.statusCode, 206);
    assert.equal(wholeRes.headers['content-range'], 'bytes 0-9/10');
    assert.equal(wholeRes.getBuffer().toString('utf8'), '0123456789');

    // Unsatifiable start keeps 416 semantics.
    const unsatRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=42-43' }),
      unsatRes
    );
    assert.equal(unsatRes.statusCode, 416);
    assert.equal(unsatRes.headers['content-range'], 'bytes */10');

    // Valid single range still returns 206 partial.
    const partialRes = makeMockRes();
    const partialDone = new Promise((resolve) => partialRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=2-5' }),
      partialRes
    );
    await partialDone;
    assert.equal(partialRes.statusCode, 206);
    assert.equal(partialRes.headers['content-range'], 'bytes 2-5/10');
    assert.equal(partialRes.getBuffer().toString('utf8'), '2345');

    // Unsupported or malformed Range headers are ignored per RFC 9110 §14.2 and served with 200 full body.
    for (const badRange of ['bytes=0-1,5-9', 'items=0-5']) {
      const fullRes = makeMockRes();
      const fullDone = new Promise((resolve) => fullRes.once('finish', resolve));
      await core.handleHttpRequest(
        makeMockReq({ url: '/api/agent/audio/short.wav', range: badRange }),
        fullRes
      );
      await fullDone;
      assert.equal(fullRes.statusCode, 200, `Range ${badRange} should fall back to 200`);
      assert.equal(fullRes.getBuffer().toString('utf8'), '0123456789', `Range ${badRange} should return full body`);
    }
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('aborted export uploads clean up temp files and keep the server responsive', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-abort-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });
  const server = http.createServer((req, res) => {
    void core.handleHttpRequest(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();

  try {
    const req = http.request({
      host: '127.0.0.1',
      port: addr.port,
      method: 'POST',
      path: '/api/agent/upload-export?path=aborted.webm',
      headers: { host: '127.0.0.1', 'content-length': '1000' },
    });
    req.on('error', () => {}); // destroy() triggers a client-side error; expected
    req.write(Buffer.alloc(20, 7));
    req.destroy();
    await new Promise((resolve) => setTimeout(resolve, 250));

    const exportsDir = path.join(tmpRoot, 'exports');
    const leftovers = fs.existsSync(exportsDir)
      ? fs.readdirSync(exportsDir).filter((n) => n.startsWith('.tmp-') || n === 'aborted.webm')
      : [];
    assert.deepEqual(leftovers, [], 'aborted upload must not leave temp or partial files');

    // The request handler promise must have resolved: server still responsive.
    const followRes = makeMockRes();
    const handled = await core.handleHttpRequest(makeMockReq({ url: '/api/agent/status' }), followRes);
    assert.equal(handled, true);
    assert.equal(followRes.statusCode, 200);
  } finally {
    server.close();
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('export upload aborted before the write stream opens leaves no temp file', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-early-abort-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });
  try {
    const req = makeMockReq({ method: 'POST', url: '/api/agent/upload-export?path=early.webm' });
    const res = makeMockRes();
    const pending = core.handleHttpRequest(req, res);
    req.emit('aborted');
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 100));

    const exportsDir = path.join(tmpRoot, 'exports');
    const leftovers = fs.existsSync(exportsDir)
      ? fs.readdirSync(exportsDir).filter((n) => n.includes('.tmp-') || n === 'early.webm')
      : [];
    assert.deepEqual(leftovers, [], 'early-aborted upload must not leave any temp or partial file');
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('idle state transitions clear stale cached params for newly connected clients', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-idle-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });
  try {
    const thinkingRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/state',
        body: { state: 'thinking', params: { ParamAngleX: 20 } },
      }),
      thinkingRes
    );
    assert.equal(thinkingRes.statusCode, 200);

    const idleRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({ method: 'POST', url: '/api/agent/state', body: { state: 'idle' } }),
      idleRes
    );
    assert.equal(idleRes.statusCode, 200);

    const ws = new MockWs();
    core.handleWsConnection(ws, 'studio');
    const sync = ws.sent.find((m) => m.type === 'state');
    assert.ok(sync, 'new client must receive the cached state sync');
    assert.equal(sync.payload.state, 'idle');
    assert.equal(
      sync.payload.params,
      undefined,
      'stale params must not be re-applied to clients that connect after idle'
    );
    ws.close();
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('state cache replaces params like live clients instead of merging them', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-state-replace-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });
  try {
    const firstRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/state',
        body: { state: 'thinking', params: { ParamAngleX: 20, ParamEyeLOpen: 0.3 } },
      }),
      firstRes
    );
    assert.equal(firstRes.statusCode, 200);

    const ws1 = new MockWs();
    core.handleWsConnection(ws1, 'studio');
    const sync1 = ws1.sent.find((m) => m.type === 'state');
    assert.ok(sync1, 'first client must receive cached state sync');
    assert.deepEqual(sync1.payload.params, { ParamAngleX: 20, ParamEyeLOpen: 0.3 });
    ws1.close();

    const secondRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/state',
        body: { params: { ParamAngleX: 5 } },
      }),
      secondRes
    );
    assert.equal(secondRes.statusCode, 200);

    const ws2 = new MockWs();
    core.handleWsConnection(ws2, 'studio');
    const sync2 = ws2.sent.find((m) => m.type === 'state');
    assert.ok(sync2, 'reconnecting client must receive cached state sync');
    assert.deepEqual(sync2.payload.params, { ParamAngleX: 5 });
    ws2.close();
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Gemini Live CLI finishes turns that end with no audio chunks (tool-call-only turns)', async () => {
  const bridge = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'GET' && pathname === '/api/agent/status') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          connectedClients: 1,
          clients: [
            {
              role: 'studio',
              primary: true,
              characterId: 'char-a',
              expressions: ['neutral'],
              props: [],
            },
          ],
        })
      );
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise((resolve) => bridge.listen(0, '127.0.0.1', resolve));
  const bridgePort = bridge.address().port;

  const wss = new WebSocketServer({ port: 0 });
  await new Promise((resolve) => wss.once('listening', resolve));
  const wsPort = wss.address().port;

  const framesReceived = [];
  wss.on('connection', (socket) => {
    socket.send(JSON.stringify({ setupComplete: {} }));
    socket.on('message', (data) => {
      let frame;
      try {
        frame = JSON.parse(String(data));
      } catch {
        return;
      }
      framesReceived.push(frame);
      // Emulate a backend that answers every user turn with turnComplete and no audio
      // (e.g. tool-call-only turns).
      if (frame.clientContent) {
        socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
      }
    });
  });

  const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'agent-gemini-live.mjs');
  const child = spawn(process.execPath, [scriptPath], {
    env: {
      ...process.env,
      GEMINI_API_KEY: 'stub-key',
      AGENT_DRIVER_URL: `http://127.0.0.1:${bridgePort}`,
      GEMINI_WS_BASE_URL: `ws://127.0.0.1:${wsPort}`,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => {
    stdout += c.toString('utf8');
  });
  child.stderr.on('data', (c) => {
    stderr += c.toString('utf8');
  });

  try {
    assert.ok(
      await waitFor(() => stdout.includes('[Live Ready]'), 5000, 20),
      'child should reach Live Ready after setupComplete; stderr: ' + stderr
    );

    child.stdin.write('hi\n');
    assert.ok(
      await waitFor(() => framesReceived.some((f) => f.clientContent), 3000, 20),
      'child should send the user turn over the Live socket'
    );

    // turnComplete with zero audio chunks must still finish the turn and re-prompt.
    const reprompted = await waitFor(
      () => stdout.split('You >').length - 1 >= 2,
      4000,
      20
    );
    assert.ok(reprompted, 'zero-audio turnComplete must finish the turn and return to the prompt');
  } finally {
    child.kill('SIGKILL');
    wss.close();
    bridge.close();
  }
});
