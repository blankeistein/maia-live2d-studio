import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOUD_PROVIDERS,
  cloudVoiceId,
  extractPrefixedPresetVoiceName,
  matchCloudProvider,
  normalizePrefixedCloudVoice,
  resolveCloudSpeechPayload,
  syncCloudVoiceForModelChange,
} from '../src/engine/cloudTtsProviders.ts';
import { SpeechEngine } from '../src/engine/speech.ts';

function createRunningAudioContextCtor() {
  return class MockAudioContext {
    constructor() {
      this.state = 'running';
      this.currentTime = 0;
      this.sampleRate = 16000;
      this.destination = {};
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
    decodeAudioData() {
      const length = 8000;
      const data = new Float32Array(length);
      for (let i = 1000; i < 7000; i++) data[i] = Math.sin(i * 0.1) * 0.4;
      return Promise.resolve({
        duration: 0.5,
        length,
        numberOfChannels: 1,
        sampleRate: 16000,
        getChannelData: () => data,
      });
    }
    createBufferSource() {
      return { buffer: null, onended: null, connect() {}, start() {}, stop() {} };
    }
    createAnalyser() {
      return {
        fftSize: 2048,
        smoothingTimeConstant: 0.45,
        frequencyBinCount: 1024,
        connect() {},
        getFloatFrequencyData(arr) {
          arr.fill(-100);
        },
      };
    }
  };
}

test('matchCloudProvider matches service roots and pasted /audio/speech endpoints', () => {
  for (const url of [
    'https://api.siliconflow.cn/v1',
    'https://api.siliconflow.cn/v1/',
    'https://api.siliconflow.cn/v1/audio/speech',
    'https://api.siliconflow.cn/v1/audio/speech/',
    ' HTTPS://API.SILICONFLOW.CN/v1/audio/speech/ ',
    'https://api.siliconflow.cn:443/v1/audio/speech',
  ]) {
    assert.equal(matchCloudProvider(url)?.id, 'siliconflow', url);
  }

  assert.equal(matchCloudProvider('https://api.openai.com/v1/audio/speech')?.id, 'openai');
  assert.equal(matchCloudProvider('https://api.groq.com/openai/v1/audio/speech/')?.id, 'groq');

  for (const unmatched of [
    '',
    'http://api.siliconflow.cn/v1',
    'https://api.siliconflow.cn/v1?proxy=1',
    'https://api.siliconflow.cn/v2',
    'https://api.siliconflow.cn/v1/audio/speech/audio/speech',
    'https://api.siliconflow.cn/v1/AUDIO/SPEECH',
    'https://custom-tts.example/v1/audio/speech',
    'not-a-url',
  ]) {
    assert.equal(matchCloudProvider(unmatched), null, unmatched);
  }
});

test('syncCloudVoiceForModelChange updates SiliconFlow preset prefixes across model switches', () => {
  const baseUrl = 'https://api.siliconflow.cn/v1';

  assert.equal(
    syncCloudVoiceForModelChange({
      baseUrl,
      previousModel: 'FunAudioLLM/CosyVoice2-0.5B',
      nextModel: 'fnlp/MOSS-TTSD-v0.5',
      cloudVoice: 'FunAudioLLM/CosyVoice2-0.5B:anna',
    }),
    'fnlp/MOSS-TTSD-v0.5:anna'
  );

  // Switching back preserves whichever preset voice was selected
  assert.equal(
    syncCloudVoiceForModelChange({
      baseUrl: 'https://api.siliconflow.cn/v1/audio/speech',
      previousModel: 'fnlp/MOSS-TTSD-v0.5',
      nextModel: 'FunAudioLLM/CosyVoice2-0.5B',
      cloudVoice: 'fnlp/MOSS-TTSD-v0.5:claire',
    }),
    'FunAudioLLM/CosyVoice2-0.5B:claire'
  );
});

test('syncCloudVoiceForModelChange stays coherent through incremental typing, clearing, and pasting', () => {
  const baseUrl = 'https://api.siliconflow.cn/v1';
  let model = 'FunAudioLLM/CosyVoice2-0.5B';
  let voice = 'FunAudioLLM/CosyVoice2-0.5B:diana';

  for (const nextModel of [
    'FunAudioLLM/CosyVoice2-0.5',
    '',
    'IndexTeam/IndexTTS-2',
    ' fnlp/MOSS-TTSD-v0.5 ',
  ]) {
    voice = syncCloudVoiceForModelChange({
      baseUrl,
      previousModel: model,
      nextModel,
      cloudVoice: voice,
    });
    model = nextModel;
  }

  assert.equal(voice, 'fnlp/MOSS-TTSD-v0.5:diana');

  // Empty model temporarily falls back to defaultModel, matching cloudVoiceId()
  const sf = CLOUD_PROVIDERS.find((p) => p.id === 'siliconflow');
  assert.ok(sf);
  const cleared = syncCloudVoiceForModelChange({
    baseUrl,
    previousModel: 'fnlp/MOSS-TTSD-v0.5',
    nextModel: '',
    cloudVoice: 'fnlp/MOSS-TTSD-v0.5:diana',
  });
  assert.equal(cleared, cloudVoiceId(sf, '', 'diana'));
  assert.equal(cleared, 'FunAudioLLM/CosyVoice2-0.5B:diana');
});

test('custom SiliconFlow voice URIs and non-prefixed providers are preserved untouched', () => {
  // SiliconFlow uploaded custom voice URI (`speech:...`)
  assert.equal(
    syncCloudVoiceForModelChange({
      baseUrl: 'https://api.siliconflow.cn/v1',
      previousModel: 'FunAudioLLM/CosyVoice2-0.5B',
      nextModel: 'fnlp/MOSS-TTSD-v0.5',
      cloudVoice: 'speech:my-cloned-voice:cm123abc',
    }),
    'speech:my-cloned-voice:cm123abc'
  );

  // Unknown suffix under the previous model (custom speaker name)
  assert.equal(
    syncCloudVoiceForModelChange({
      baseUrl: 'https://api.siliconflow.cn/v1',
      previousModel: 'FunAudioLLM/CosyVoice2-0.5B',
      nextModel: 'fnlp/MOSS-TTSD-v0.5',
      cloudVoice: 'FunAudioLLM/CosyVoice2-0.5B:my_custom_speaker',
    }),
    'FunAudioLLM/CosyVoice2-0.5B:my_custom_speaker'
  );

  // OpenAI & Groq do not prefix voices with models
  assert.equal(
    syncCloudVoiceForModelChange({
      baseUrl: 'https://api.openai.com/v1',
      previousModel: 'gpt-4o-mini-tts',
      nextModel: 'tts-1-hd',
      cloudVoice: 'alloy',
    }),
    'alloy'
  );
  assert.equal(
    syncCloudVoiceForModelChange({
      baseUrl: 'https://api.groq.com/openai/v1',
      previousModel: 'playai-tts',
      nextModel: 'playai-tts-arabic',
      cloudVoice: 'Aaliyah-PlayAI',
    }),
    'Aaliyah-PlayAI'
  );

  // Custom third-party endpoint
  assert.equal(
    syncCloudVoiceForModelChange({
      baseUrl: 'https://custom.example/v1',
      previousModel: 'org/model-a',
      nextModel: 'org/model-b',
      cloudVoice: 'org/model-a:anna',
    }),
    'org/model-a:anna'
  );
});

test('normalizePrefixedCloudVoice and resolveCloudSpeechPayload heal stale built-in prefixes and empty defaults', () => {
  const sf = CLOUD_PROVIDERS.find((p) => p.id === 'siliconflow');
  assert.ok(sf);
  assert.equal(extractPrefixedPresetVoiceName(sf, 'FunAudioLLM/CosyVoice2-0.5B:bella'), 'bella');
  assert.equal(extractPrefixedPresetVoiceName(sf, 'speech:user-voice:42'), null);

  assert.equal(
    normalizePrefixedCloudVoice(
      'https://api.siliconflow.cn/v1',
      'fnlp/MOSS-TTSD-v0.5',
      'FunAudioLLM/CosyVoice2-0.5B:anna'
    ),
    'fnlp/MOSS-TTSD-v0.5:anna'
  );
  assert.equal(
    normalizePrefixedCloudVoice(
      'https://api.siliconflow.cn/v1',
      'fnlp/MOSS-TTSD-v0.5',
      'speech:user-voice:42'
    ),
    'speech:user-voice:42'
  );

  assert.deepEqual(
    resolveCloudSpeechPayload({
      cloudBaseUrl: 'https://api.siliconflow.cn/v1/audio/speech',
      cloudModel: '',
      cloudVoice: '',
    }),
    {
      model: 'FunAudioLLM/CosyVoice2-0.5B',
      voice: 'FunAudioLLM/CosyVoice2-0.5B:anna',
    }
  );
  assert.deepEqual(
    resolveCloudSpeechPayload({
      cloudBaseUrl: 'https://custom.example/v1',
      cloudModel: '',
      cloudVoice: '',
    }),
    {
      model: 'tts-1',
      voice: 'alloy',
    }
  );
});

test('SpeechEngine.updateSettings syncs SiliconFlow cloudVoice on model switch and sends matching payload', async () => {
  const payloads = [];
  const fetchImpl = async (_url, init) => {
    payloads.push(JSON.parse(init.body));
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(16),
    };
  };

  const engine = new SpeechEngine({
    fetchImpl,
    audioContextCtor: createRunningAudioContextCtor(),
  });

  // Select SiliconFlow via pasted full /audio/speech URL
  engine.updateSettings({
    engine: 'cloud',
    cloudBaseUrl: 'https://api.siliconflow.cn/v1/audio/speech',
    cloudApiKey: 'sf-test-key',
    cloudModel: 'FunAudioLLM/CosyVoice2-0.5B',
    cloudVoice: 'FunAudioLLM/CosyVoice2-0.5B:anna',
  });

  // Switch model without explicitly passing cloudVoice (mirrors SpeechPanel model <input>)
  engine.updateSettings({ cloudModel: 'fnlp/MOSS-TTSD-v0.5' });
  assert.equal(engine.getSnapshot().settings.cloudModel, 'fnlp/MOSS-TTSD-v0.5');
  assert.equal(engine.getSnapshot().settings.cloudVoice, 'fnlp/MOSS-TTSD-v0.5:anna');

  await engine.speak('你好');
  engine.stop();
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].model, 'fnlp/MOSS-TTSD-v0.5');
  assert.equal(payloads[0].voice, 'fnlp/MOSS-TTSD-v0.5:anna');

  // Custom SiliconFlow voice URI stays intact across model switches
  engine.updateSettings({ cloudVoice: 'speech:my-voice:xyz' });
  engine.updateSettings({ cloudModel: 'FunAudioLLM/CosyVoice2-0.5B' });
  assert.equal(engine.getSnapshot().settings.cloudVoice, 'speech:my-voice:xyz');

  await engine.speak('测试自定义音色');
  engine.stop();
  assert.equal(payloads.length, 2);
  assert.equal(payloads[1].model, 'FunAudioLLM/CosyVoice2-0.5B');
  assert.equal(payloads[1].voice, 'speech:my-voice:xyz');
});

test('SpeechEngine heals stale SiliconFlow voice prefix loaded from localStorage', async () => {
  const store = new Map([
    [
      'live2d-studio-speech',
      JSON.stringify({
        engine: 'cloud',
        cloudBaseUrl: 'https://api.siliconflow.cn/v1',
        cloudApiKey: 'sf-key',
        cloudModel: 'fnlp/MOSS-TTSD-v0.5',
        cloudVoice: 'FunAudioLLM/CosyVoice2-0.5B:anna',
      }),
    ],
  ]);
  const prevWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    },
  };

  try {
    const payloads = [];
    const engine = new SpeechEngine({
      fetchImpl: async (_url, init) => {
        payloads.push(JSON.parse(init.body));
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => new ArrayBuffer(16),
        };
      },
      audioContextCtor: createRunningAudioContextCtor(),
    });

    assert.equal(engine.getSnapshot().settings.cloudModel, 'fnlp/MOSS-TTSD-v0.5');
    assert.equal(engine.getSnapshot().settings.cloudVoice, 'fnlp/MOSS-TTSD-v0.5:anna');

    await engine.speak('恢复校验');
    engine.stop();
    assert.equal(payloads[0].model, 'fnlp/MOSS-TTSD-v0.5');
    assert.equal(payloads[0].voice, 'fnlp/MOSS-TTSD-v0.5:anna');
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});

test('SpeechEngine tolerates malformed non-string cloud fields in localStorage without losing sibling settings', () => {
  const store = new Map([
    [
      'live2d-studio-speech',
      JSON.stringify({
        engine: 'cloud',
        rate: 1.25,
        cloudBaseUrl: 'https://api.siliconflow.cn/v1',
        cloudApiKey: 'keep-key',
        cloudModel: null,
        cloudVoice: 12345,
      }),
    ],
  ]);
  const prevWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    },
  };

  try {
    const engine = new SpeechEngine({ audioContextCtor: createRunningAudioContextCtor() });
    const { settings } = engine.getSnapshot();
    assert.equal(settings.rate, 1.25);
    assert.equal(settings.cloudApiKey, 'keep-key');
    assert.equal(settings.cloudBaseUrl, 'https://api.siliconflow.cn/v1');
    assert.equal(typeof settings.cloudModel, 'string');
    assert.equal(typeof settings.cloudVoice, 'string');
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});
