#!/usr/bin/env node
/**
 * Optional zero-hardcoding example bridge connecting a Gemini Live (`bidiGenerateContent`)
 * full-duplex audio + function-calling session to LangCore Live2D Studio's Agent Driver Bridge.
 *
 * All credentials, endpoints, models, voices, and personas come from environment variables;
 * available characters, expressions, and props are discovered dynamically at runtime from
 * `GET /api/agent/status`.
 *
 * Environment variables:
 *   GEMINI_API_KEY       Required. Your Gemini API key (never committed to source).
 *   AGENT_DRIVER_URL     Optional. Local Studio bridge URL (default: http://127.0.0.1:5173).
 *   GEMINI_LIVE_MODEL    Optional. Bidi model name (default: models/gemini-2.5-flash-native-audio-latest).
 *   GEMINI_VOICE         Optional. Prebuilt voice name (default: Aoede).
 *   GEMINI_WS_BASE_URL   Optional. Custom WebSocket base URL for compatible proxies.
 *   AGENT_SYSTEM_PROMPT  Optional. Custom persona instruction overriding the auto-generated prompt.
 */

import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:5173';
const DEFAULT_LIVE_MODEL = 'models/gemini-2.5-flash-native-audio-latest';
const DEFAULT_VOICE = 'Aoede';
const DEFAULT_WS_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export function normalizeModelName(rawModel) {
  const trimmed = String(rawModel || DEFAULT_LIVE_MODEL).trim();
  if (!trimmed) return DEFAULT_LIVE_MODEL;
  return trimmed.startsWith('models/') ? trimmed : `models/${trimmed}`;
}

export function pcm16ToWav(pcmBuf, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuf.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuf.length, 40);
  return Buffer.concat([header, pcmBuf]);
}

export function buildControlAvatarTool(capabilities) {
  const expressions =
    Array.isArray(capabilities?.expressions) && capabilities.expressions.length > 0
      ? capabilities.expressions
      : ['default', 'happy', 'surprised'];

  const properties = {
    expression: {
      type: 'STRING',
      enum: expressions,
      description: 'Expression preset ID discovered from the connected Live2D client.',
    },
    state: {
      type: 'STRING',
      enum: ['idle', 'listening', 'thinking', 'speaking', 'working', 'error'],
      description: 'High-level semantic idle/motion state.',
    },
  };

  const propsList = Array.isArray(capabilities?.props) ? capabilities.props : [];
  if (propsList.length > 0) {
    const propProperties = {};
    for (const p of propsList) {
      if (!p || typeof p.id !== 'string' || !p.id) continue;
      const desc = [p.label, p.labelZh].filter(Boolean).join(' / ');
      propProperties[p.id] = {
        type: 'BOOLEAN',
        description: desc || p.id,
      };
    }
    if (Object.keys(propProperties).length > 0) {
      properties.props = {
        type: 'OBJECT',
        description: 'Declarative character props to show or hide.',
        properties: propProperties,
      };
    }
  }

  return {
    functionDeclarations: [
      {
        name: 'control_avatar',
        description:
          'Update the connected Live2D avatar expression, semantic state, and optional declarative props before speaking.',
        parameters: {
          type: 'OBJECT',
          properties,
          required: ['expression'],
        },
      },
    ],
  };
}

export function buildSystemPrompt(capabilities, customPrompt) {
  if (typeof customPrompt === 'string' && customPrompt.trim().length > 0) {
    return customPrompt.trim();
  }
  const charId = capabilities?.characterId || 'avatar';
  const propCount = Array.isArray(capabilities?.props) ? capabilities.props.length : 0;
  const propHint =
    propCount > 0 ? ' and toggle any fitting character props' : '';
  return [
    `You are acting as a live interactive Live2D VTuber avatar (active pack: ${charId}).`,
    `Before every spoken reply, call the control_avatar tool to choose an expression${propHint}.`,
    'After receiving the tool response, reply concisely in natural spoken language matching the user language.',
  ].join(' ');
}

function printHelp() {
  console.log(`LangCore Live2D Studio — Gemini Live Example Bridge

Usage:
  GEMINI_API_KEY="<your-key>" npm run agent:gemini-live

Environment variables:
  GEMINI_API_KEY       Required. Gemini API key (never hardcode or commit).
  AGENT_DRIVER_URL     Optional. Agent Driver HTTP bridge URL (default: ${DEFAULT_BRIDGE_URL}).
  GEMINI_LIVE_MODEL    Optional. Bidi audio model (default: ${DEFAULT_LIVE_MODEL}).
  GEMINI_VOICE         Optional. Prebuilt voice name (default: ${DEFAULT_VOICE}).
  GEMINI_WS_BASE_URL   Optional. Custom WebSocket endpoint for compatible proxies.
  AGENT_SYSTEM_PROMPT  Optional. Custom persona system instruction.

Interactive commands:
  <message>            Send a message; avatar updates expression/props and speaks live.
  /stop                Immediately interrupt current speech and flush queue (barge-in).
  /status              Print current /api/agent/status summary.
  /quit                Close session and exit.
`);
}

async function callBridge(baseUrl, method, pathname, body) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  try {
    return { ok: res.ok, status: res.status, data: JSON.parse(text) };
  } catch {
    return { ok: res.ok, status: res.status, data: { raw: text } };
  }
}

export function createServerContentProcessor({
  sendBridge,
  onFinishTurn,
  log = (msg) => console.log(msg),
}) {
  let pcmChunks = [];
  let transcript = '';

  function reset() {
    pcmChunks = [];
    transcript = '';
  }

  async function handleServerContent(sc) {
    if (!sc || typeof sc !== 'object') return;

    if (sc.interrupted) {
      reset();
      try {
        await sendBridge('POST', '/api/agent/interrupt', { resetState: false });
      } finally {
        onFinishTurn();
      }
      return;
    }

    if (sc.modelTurn?.parts) {
      for (const part of sc.modelTurn.parts) {
        if (part.inlineData?.data) {
          pcmChunks.push(Buffer.from(part.inlineData.data, 'base64'));
        }
      }
    }

    if (sc.outputTranscription?.text) {
      transcript += sc.outputTranscription.text;
    }

    if (sc.turnComplete) {
      const chunks = pcmChunks;
      const spokenText = transcript.trim();
      reset();
      try {
        if (chunks.length > 0) {
          const wav = pcm16ToWav(Buffer.concat(chunks), 24000);
          log(`  [Avatar]: ${spokenText || '(audio clip)'}`);
          await sendBridge('POST', '/api/agent/perform', {
            mode: 'queue',
            speech: {
              text: spokenText,
              audioBase64: wav.toString('base64'),
              audioMime: 'audio/wav',
            },
          });
        } else if (spokenText) {
          log(`  [Avatar]: ${spokenText}`);
        }
      } finally {
        onFinishTurn();
      }
    }
  }

  return { reset, handleServerContent };
}

async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printHelp();
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error('Error: GEMINI_API_KEY environment variable is required. Run with --help for usage.');
    process.exit(1);
  }

  const bridgeUrl = (process.env.AGENT_DRIVER_URL || DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
  const model = normalizeModelName(process.env.GEMINI_LIVE_MODEL);
  const voice = (process.env.GEMINI_VOICE || DEFAULT_VOICE).trim() || DEFAULT_VOICE;
  const wsBase = (process.env.GEMINI_WS_BASE_URL || DEFAULT_WS_BASE).trim();

  const statusResp = await callBridge(bridgeUrl, 'GET', '/api/agent/status');
  if (!statusResp.ok || !statusResp.data?.connectedClients) {
    console.error(
      `No Live2D client connected at ${bridgeUrl}. Start "npm run dev" and open Studio (or Desktop Pet) first.`
    );
    process.exit(1);
  }

  const primary =
    statusResp.data.clients.find((c) => c.primary) || statusResp.data.clients[0];
  console.log(
    `[Bridge] Connected to ${primary.role} (character=${primary.characterId}, expressions=${primary.expressions.length}, props=${primary.props.length})`
  );

  const wsUrl = `${wsBase}?key=${encodeURIComponent(apiKey)}`;
  const ws = new WebSocket(wsUrl);

  let pendingTurnResolve = null;
  let sessionClosed = false;

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  function finishTurn() {
    if (pendingTurnResolve) {
      const resolve = pendingTurnResolve;
      pendingTurnResolve = null;
      resolve();
    }
  }

  function closeSession() {
    if (sessionClosed) return;
    sessionClosed = true;
    finishTurn();
    rl.close();
  }

  rl.on('close', () => {
    sessionClosed = true;
    finishTurn();
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  });

  const serverContentProcessor = createServerContentProcessor({
    sendBridge: (method, pathname, body) => callBridge(bridgeUrl, method, pathname, body),
    onFinishTurn: finishTurn,
  });

  function promptUser() {
    if (sessionClosed) return;
    rl.question('\nYou > ', async (rawInput) => {
      if (sessionClosed) return;
      const text = rawInput.trim();
      if (!text) return promptUser();

      if (text === '/quit' || text === '/exit') {
        closeSession();
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
        return;
      }

      try {
        if (text === '/stop') {
          await callBridge(bridgeUrl, 'POST', '/api/agent/interrupt', { resetState: true });
          console.log('  [Interrupted]');
          if (!sessionClosed) promptUser();
          return;
        }

        if (text === '/status') {
          const latest = await callBridge(bridgeUrl, 'GET', '/api/agent/status');
          console.log(JSON.stringify(latest.data, null, 2));
          if (!sessionClosed) promptUser();
          return;
        }

        await callBridge(bridgeUrl, 'POST', '/api/agent/state', { state: 'thinking' });
        if (sessionClosed || ws.readyState !== WebSocket.OPEN) return;
        serverContentProcessor.reset();
        const turnDone = new Promise((resolve) => {
          pendingTurnResolve = resolve;
        });
        ws.send(
          JSON.stringify({
            clientContent: {
              turns: [{ role: 'user', parts: [{ text }] }],
              turnComplete: true,
            },
          })
        );
        await turnDone;
      } catch (err) {
        finishTurn();
        console.error('[Bridge Error]', err instanceof Error ? err.message : String(err));
      }
      if (!sessionClosed) {
        promptUser();
      }
    });
  }

  ws.on('open', () => {
    ws.send(
      JSON.stringify({
        setup: {
          model,
          systemInstruction: {
            parts: [{ text: buildSystemPrompt(primary, process.env.AGENT_SYSTEM_PROMPT) }],
          },
          tools: [buildControlAvatarTool(primary)],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
            },
          },
          outputAudioTranscription: {},
        },
      })
    );
  });

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      return;
    }

    if (msg.setupComplete) {
      console.log(`[Live Ready] model=${model} voice=${voice} (type /stop to barge-in, /quit to exit)`);
      promptUser();
      return;
    }

    if (msg.toolCall?.functionCalls) {
      const responses = [];
      for (const fc of msg.toolCall.functionCalls) {
        console.log(`  [Tool] ${fc.name}:`, JSON.stringify(fc.args));
        try {
          const applied = await callBridge(bridgeUrl, 'POST', '/api/agent/state', fc.args);
          responses.push({
            id: fc.id,
            name: fc.name,
            response: { ok: applied.ok, status: applied.status },
          });
        } catch (err) {
          responses.push({
            id: fc.id,
            name: fc.name,
            response: { ok: false, error: err instanceof Error ? err.message : String(err) },
          });
        }
      }
      if (!sessionClosed && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ toolResponse: { functionResponses: responses } }));
      }
      return;
    }

    if (msg.serverContent) {
      try {
        await serverContentProcessor.handleServerContent(msg.serverContent);
      } catch (err) {
        console.error('[Bridge Error]', err instanceof Error ? err.message : String(err));
      }
    }
  });

  ws.on('error', (err) => {
    console.error('[Live WS Error]', err.message);
    if (ws.readyState !== WebSocket.OPEN) {
      closeSession();
    }
  });

  ws.on('close', () => {
    closeSession();
  });
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  void main();
}
