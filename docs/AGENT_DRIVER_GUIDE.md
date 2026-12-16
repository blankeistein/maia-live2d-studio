# Agent Driver Bridge (`Fixes #54`)

Drive any character in **LangCore Live2D Studio** (Web Studio, OBS browser source, or Electron Desktop Pet) programmatically from an AI Agent — whether a Neuro-sama-style streaming VTuber brain or a Coding Agent companion (Claude Code, Codex, Cursor, OpenClaw).

The bridge is **TTS-agnostic** and **character-pack-agnostic**: bring any TTS provider (Edge-TTS, CosyVoice, GPT-SoVITS, ElevenLabs, OpenAI) or drive text-only AIUEO visemes, and discover the active character's expressions and declarative props dynamically at runtime.

---

## Architecture

- **Server Core**: `server/agentDriverCore.ts` + thin Vite dev plugin `server/agentDriverPlugin.ts`
- **WebSocket**: `ws://127.0.0.1:5173/ws/agent-driver?role=studio|pet`
- **HTTP Control API**: `http://127.0.0.1:5173/api/agent/*`
- **Frontend Runtime**: `src/engine/agentDriver.ts` + pure timeline math `src/engine/agentTimeline.ts`
- **Zero-Dependency MCP Wrapper**: `scripts/agent-mcp-server.mjs` (`npm run mcp:agent`)

### Security Model (Local-First)

Because Vite dev binds `host: true` by default, the Agent Driver bridge **strictly enforces loopback access** (`127.0.0.1`, `::1`, `localhost` + `Host` + `Origin` validation) and returns `403` for non-local requests.
- To explicitly allow LAN clients on a trusted private network, launch dev with `AGENT_DRIVER_ALLOW_LAN=1 npm run dev`.
- Export uploads (`POST /api/agent/upload-export`) are confined inside `exports/` with a `.webm` allowlist, symlink escape checks, and a 128 MB cap.
- Local audio streaming (`GET /api/agent/audio/*`) is confined inside `exports/audio/` with a `.wav`/`.mp3`/`.ogg`/`.webm` allowlist and supports HTTP `Range` requests.

---

## HTTP API Quick Start

Start the dev server (`npm run dev`) and open `http://127.0.0.1:5173/` (or launch Desktop Pet).

### 1. Discover Connected Clients & Capabilities

```bash
curl -s http://127.0.0.1:5173/api/agent/status | jq
```

Returns connected `studio` / `pet` clients, which client is `primary`, current `characterId`, `availableCharacters`, `expressions`, and declarative `props` (with live `visible` flags).

### 2. Set Semantic State, Expression & Props (Coding Agent Hooks)

```bash
curl -s -X POST http://127.0.0.1:5173/api/agent/state \
  -H 'Content-Type: application/json' \
  -d '{
    "state": "thinking",
    "expression": "focused",
    "props": {}
  }'
```

Supported `state` values: `idle`, `listening`, `thinking`, `speaking`, `working`, `error`. Optional persistent parameter overrides can be passed via `params`; transitioning to `state: "idle"` without `params` or explicitly passing `"params": null` clears them.

### 3. Stream Speech & Keyframe Performances (FIFO Queue)

```bash
curl -s -X POST http://127.0.0.1:5173/api/agent/perform \
  -H 'Content-Type: application/json' \
  -d '{
    "mode": "queue",
    "expression": "happy",
    "speech": {
      "text": "Hello! I am running live as an AI Live2D companion.",
      "rate": 1.05
    },
    "keyframes": [
      { "t": 0.0, "params": { "ParamAngleX": 0, "ParamAngleZ": 0 } },
      { "t": 0.6, "ease": "easeInOut", "params": { "ParamAngleX": 14, "ParamAngleZ": -6 } },
      { "t": 1.4, "ease": "easeOut", "params": { "ParamAngleX": -10, "ParamAngleZ": 5 } }
    ]
  }'
```

- **External TTS Audio**: pass either `speech.audioBase64` (+ `speech.audioMime`, e.g. `audio/wav`) or `speech.audioUrl` (e.g. `/api/agent/audio/line1.wav` placed under `exports/audio/`). Web Audio `AnalyserNode` RMS automatically fuses with the `viseme.ts` AIUEO mouth timeline.
- **Multi-Client Audio Safety**: when both Web Studio and Desktop Pet are open, `target: "primary"` (the default) routes audio and recording to a single primary owner (`pet` if open, else `studio`) to prevent audio echo or export file collisions.
- **Optional Transparent WebM Export**: include `"record": { "outputPath": "exports/demo.webm", "fps": 30 }` to record the WebGL2 canvas and save directly into `exports/`.

### 4. Instant Barge-In / Interrupt

```bash
curl -s -X POST http://127.0.0.1:5173/api/agent/interrupt \
  -H 'Content-Type: application/json' \
  -d '{ "resetState": true }'
```

Flushes queued clips, stops active audio immediately, and smoothly blends parameters back to idle over ~0.35 s (no harsh snap-back).

---

## MCP Integration (Claude Code / Codex / Cursor / OpenClaw)

Add the zero-dependency stdio MCP server to your agent config:

```json
{
  "mcpServers": {
    "live2d-avatar": {
      "command": "node",
      "args": ["scripts/agent-mcp-server.mjs"],
      "env": {
        "AGENT_DRIVER_URL": "http://127.0.0.1:5173"
      }
    }
  }
}
```

Exposed MCP tools:
- `avatar_get_capabilities` — inspect active character, expressions, and props
- `avatar_perform` — queue or interrupt speech + keyframe clips
- `avatar_set_state` — update semantic state (`idle`/`listening`/`thinking`/`speaking`/`working`/`error`), expression, or character
- `avatar_toggle_props` — toggle character props discovered via `avatar_get_capabilities`
- `avatar_interrupt` — immediate barge-in and queue flush

---

## Live Voice & Native TTS Integration Guide (Zero Hardcoding)

The bridge stays completely **TTS-agnostic** and **provider-agnostic**. Below are two tested recipes for wiring real-time voice models (such as Gemini Live / Gemini Native TTS, or any OpenAI-compatible TTS) via environment variables — never commit API keys or hardcode character/prop IDs.

### Pattern A — Full-Duplex Live Voice + Function Calling (`npm run agent:gemini-live`)

Use a single bidirectional WebSocket (`BidiGenerateContent`) so the model autonomously calls `control_avatar` (updating expression/props via `POST /api/agent/state`) and streams 24 kHz native audio + live transcription directly into `POST /api/agent/perform` (with `/stop` mapped to `POST /api/agent/interrupt`).

1. Start Studio (`npm run dev`), open `http://127.0.0.1:5173/`, and click the canvas once to unlock browser audio autoplay.
2. Launch the included zero-hardcoding example client (`scripts/agent-gemini-live.mjs`):

```bash
export GEMINI_API_KEY="<your-api-key>"
# Optional overrides (all have safe defaults):
# export AGENT_DRIVER_URL="http://127.0.0.1:5173"
# export GEMINI_LIVE_MODEL="models/gemini-2.5-flash-native-audio-latest"  # or any bidiGenerateContent model your key supports
# export GEMINI_VOICE="Aoede"
# export AGENT_SYSTEM_PROMPT="Custom persona instructions..."

npm run agent:gemini-live
```

How the loop works:
1. Queries `GET /api/agent/status` once at startup and dynamically registers the active character's `expressions` and `props` as the `control_avatar` tool schema.
2. Sends user turns over the Live WebSocket while putting the avatar into `state: "thinking"`.
3. Executes incoming `toolCall` requests against `POST /api/agent/state` and returns `toolResponse` immediately.
4. Wraps the streamed 24 kHz 16-bit mono PCM chunks in a standard WAV header and posts `{ mode: "queue", speech: { text, audioBase64, audioMime: "audio/wav" } }` to `POST /api/agent/perform`, fusing Web Audio RMS energy with AIUEO visemes.
5. Forwards server `interrupted` signals (or `/stop`) directly to `POST /api/agent/interrupt`.

### Pattern B — Turn-Based Director LLM + Native TTS (`audioBase64` / `audioUrl`)

If you prefer decoupling the text brain from an external TTS model (e.g., Gemini Native TTS, OpenAI `/audio/speech`, Edge-TTS, CosyVoice, GPT-SoVITS):

1. **Discover capabilities** via `GET /api/agent/status` and inject `expressions` + `props` into your LLM prompt so the model outputs structured JSON `{ line, expression, props, keyframes }`.
2. **Synthesize speech** with any TTS endpoint (example with Gemini Native TTS using environment variables only):

```bash
curl -s "https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_TTS_MODEL}:generateContent" \
  -H "Content-Type: application/json" \
  -H "X-goog-api-key: ${GEMINI_API_KEY}" \
  -d '{
    "contents": [{ "parts": [{ "text": "Hello from the Agent Driver Bridge!" }] }],
    "generationConfig": {
      "responseModalities": ["AUDIO"],
      "speechConfig": {
        "voiceConfig": { "prebuiltVoiceConfig": { "voiceName": "Aoede" } }
      }
    }
  }'
```

3. **Deliver to Live2D** by either:
   - Passing inline `speech.audioBase64` + `speech.audioMime` (e.g. `"audio/wav"`) directly in `POST /api/agent/perform` (zero temporary files), or
   - Writing the file into `exports/audio/<clip>.wav` and passing `"audioUrl": "/api/agent/audio/<clip>.wav"` (streamed with HTTP `Range` support).

