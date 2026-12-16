import test from 'node:test';
import assert from 'node:assert/strict';
import { buildVisemeTimeline, findSegmentByChar } from '../src/engine/viseme.ts';
import { SpeechEngine } from '../src/engine/speech.ts';

function nonRestVisemes(tl) {
  return tl.segments.filter((s) => s.viseme !== 'REST').map((s) => s.viseme);
}

function withMockBrowserSpeech(fn, options = {}) {
  const prevWindow = globalThis.window;
  const spoken = [];
  let nextTimerId = 1;
  const timeouts = new Map();
  const intervals = new Map();
  const clearedTimeoutIds = [];

  class MockSpeechSynthesisUtterance {
    constructor(text) {
      this.text = text;
      this.voice = null;
      this.lang = '';
      this.rate = 1;
      this.pitch = 1;
      this.volume = 1;
      this.onstart = null;
      this.onboundary = null;
      this.onend = null;
      this.onerror = null;
    }
  }

  const speechSynthesis = {
    speaking: false,
    pending: false,
    getVoices: () => [
      { voiceURI: 'ko-local', name: 'Korean Local', lang: 'ko-KR', localService: true },
      { voiceURI: 'ja-local', name: 'Japanese Local', lang: 'ja-JP', localService: true },
      { voiceURI: 'en-local', name: 'English Local', lang: 'en-US', localService: true },
    ],
    addEventListener() {},
    removeEventListener() {},
    speak(utter) {
      if (options.onSpeak) options.onSpeak(utter);
      this.speaking = true;
      spoken.push(utter);
    },
    cancel() {
      this.speaking = false;
      this.pending = false;
    },
  };

  function flushTimeouts(maxDelayMs = 100) {
    const due = [...timeouts.entries()].filter(([, entry]) => entry.delay <= maxDelayMs);
    for (const [id, entry] of due) {
      timeouts.delete(id);
      entry.cb();
    }
  }

  globalThis.window = {
    speechSynthesis,
    SpeechSynthesisUtterance: MockSpeechSynthesisUtterance,
    setTimeout(cb, delay = 0) {
      const id = nextTimerId++;
      timeouts.set(id, { cb, delay });
      return id;
    },
    clearTimeout(id) {
      if (timeouts.delete(id)) clearedTimeoutIds.push(id);
    },
    setInterval(cb, delay = 0) {
      const id = nextTimerId++;
      intervals.set(id, { cb, delay });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    localStorage: {
      getItem: () => null,
      setItem() {},
    },
  };

  return Promise.resolve()
    .then(() =>
      fn({
        speechSynthesis,
        spoken,
        flushTimeouts,
        getPendingTimeouts: () => [...timeouts.keys()],
        getClearedTimeoutIds: () => [...clearedTimeoutIds],
      })
    )
    .finally(() => {
      timeouts.clear();
      intervals.clear();
      if (prevWindow === undefined) {
        delete globalThis.window;
      } else {
        globalThis.window = prevWindow;
      }
    });
}

test('Japanese kana rows map や/ゆ/よ/わ/を (hiragana & katakana) and rare/voiced kana to true AIUEO columns', async () => {
  const cases = [
    ['や', ['A']],
    ['ゆ', ['U']],
    ['よ', ['O']],
    ['ヤ', ['A']],
    ['ユ', ['U']],
    ['ヨ', ['O']],
    ['わ', ['A']],
    ['を', ['O']],
    ['ワ', ['A']],
    ['ヲ', ['O']],
    ['ゐ', ['I']],
    ['ゑ', ['E']],
    ['ヰ', ['I']],
    ['ヱ', ['E']],
    ['ゔ', ['U']],
    ['ヴ', ['U']],
    ['ヷ', ['A']],
    ['ヸ', ['I']],
    ['ヹ', ['E']],
    ['ヺ', ['O']],
    ['ゎ', ['A']],
    ['ヮ', ['A']],
    ['ヵ', ['A']],
    ['ヶ', ['E']],
  ];

  for (const [kana, expected] of cases) {
    const tl = await buildVisemeTimeline(kana, 1);
    assert.deepEqual(nonRestVisemes(tl), expected, `expected ${kana} -> ${expected.join(',')}`);
    assert.ok(tl.totalMs > 0, `expected positive duration for ${kana}`);
  }

  // Prolonged mark extends the corrected vowel rather than REST
  const prolonged = await buildVisemeTimeline('ユー', 1);
  assert.deepEqual(nonRestVisemes(prolonged), ['U']);
  const baseYu = await buildVisemeTimeline('ユ', 1);
  assert.ok(prolonged.totalMs > baseYu.totalMs + 100);

  // Small glides ゃ/ゅ/ょ remain unchanged
  assert.deepEqual(nonRestVisemes(await buildVisemeTimeline('ゃ')), ['I', 'A']);
  assert.deepEqual(nonRestVisemes(await buildVisemeTimeline('ゅ')), ['I', 'U']);
  assert.deepEqual(nonRestVisemes(await buildVisemeTimeline('ょ')), ['I', 'O']);
});

test('Korean Hangul syllables (NFC and macOS NFD) decompose into accurate AIUEO visemes with bilabial closures', async () => {
  // All 21 medial vowels on neutral initial ㅇ (U+C544 + medial*28)
  const expectedByMedial = [
    ['아', ['A']],
    ['애', ['E']],
    ['야', ['I', 'A']],
    ['얘', ['I', 'E']],
    ['어', ['O']],
    ['에', ['E']],
    ['여', ['I', 'O']],
    ['예', ['I', 'E']],
    ['오', ['O']],
    ['와', ['O', 'A']],
    ['왜', ['O', 'E']],
    ['외', ['O', 'E']],
    ['요', ['I', 'O']],
    ['우', ['U']],
    ['워', ['U', 'O']],
    ['웨', ['U', 'E']],
    ['위', ['U', 'I']],
    ['유', ['I', 'U']],
    ['으', ['U']],
    ['의', ['U', 'I']],
    ['이', ['I']],
  ];

  for (const [syllable, expected] of expectedByMedial) {
    const tl = await buildVisemeTimeline(syllable, 1);
    assert.deepEqual(
      nonRestVisemes(tl),
      expected,
      `expected Hangul ${syllable} -> ${expected.join(',')}`
    );
    assert.ok(tl.totalMs > 0);
  }

  // Bilabial initials (ㅁ/ㅂ/ㅃ/ㅍ) emit a leading REST closure, unlike non-bilabial ㅇ
  for (const bilabial of ['마', '바', '빠', '파']) {
    const tl = await buildVisemeTimeline(bilabial, 1);
    assert.equal(tl.segments[0]?.viseme, 'REST', `expected bilabial closure on ${bilabial}`);
    assert.equal(tl.segments[1]?.viseme, 'A', `expected vowel A on ${bilabial}`);
  }
  const openA = await buildVisemeTimeline('아', 1);
  assert.equal(openA.segments[0]?.viseme, 'A');

  // Unpunctuated Korean and built-in Korean sample both produce active speech timelines
  const hello = await buildVisemeTimeline('안녕하세요', 1);
  assert.ok(hello.totalMs > 700, `expected >700ms for 안녕하세요, got ${hello.totalMs}`);
  assert.deepEqual(nonRestVisemes(hello), ['A', 'I', 'O', 'A', 'E', 'I', 'O']);

  // NFD-decomposed Korean (common on macOS/Safari) matches NFC visemes and keeps exact UTF-16 charIndex
  const helloNfdText = '안녕하세요'.normalize('NFD');
  const helloNfd = await buildVisemeTimeline(helloNfdText, 1);
  assert.deepEqual(nonRestVisemes(helloNfd), nonRestVisemes(hello));
  assert.equal(helloNfd.totalMs, hello.totalMs);
  // '안' is 3 NFD code units (0..2), so '녕' starts at UTF-16 index 3
  assert.equal(findSegmentByChar(helloNfd, 3)?.viseme, 'I');
  // NFD bilabial initial preserves leading REST closure
  const bilabialNfd = await buildVisemeTimeline('마음'.normalize('NFD'), 1);
  assert.equal(bilabialNfd.segments[0]?.viseme, 'REST');
  assert.equal(bilabialNfd.segments[1]?.viseme, 'A');
  assert.equal(bilabialNfd.segments[2]?.viseme, 'U');

  const builtInSample = await buildVisemeTimeline('안녕하세요, 어핵짱입니다! 오늘도 함께 힘내요.', 1);
  assert.ok(nonRestVisemes(builtInSample).length >= 15);
  assert.ok(builtInSample.segments.some((s) => s.viseme === 'REST'));
});

test('Korean compatibility Jamo (vowels and consonants) produce non-empty viseme timelines', async () => {
  const cry = await buildVisemeTimeline('ㅠㅠ', 1);
  assert.deepEqual(nonRestVisemes(cry), ['I', 'U', 'I', 'U']);

  const laugh = await buildVisemeTimeline('ㅋㅋㅋ', 1);
  assert.ok(laugh.totalMs > 0);
  assert.ok(nonRestVisemes(laugh).length > 0);
});

test('SpeechEngine retains active SpeechSynthesisUtterance across chunks, ignores stale callbacks, and detects ko-KR for NFD/Jamo', async () => {
  await withMockBrowserSpeech(async ({ speechSynthesis, spoken, flushTimeouts }) => {
    const engine = new SpeechEngine();
    engine.updateSettings({ engine: 'browser' });

    await engine.speak('안녕하세요! 반갑습니다.');

    // Active utterance is retained immediately even before the 30ms speak delay fires
    const retainedBeforeTimer = Object.values(engine).find(
      (v) => v instanceof window.SpeechSynthesisUtterance
    );
    assert.ok(retainedBeforeTimer, 'expected SpeechEngine to retain activeUtterance before timer fires');
    assert.equal(typeof retainedBeforeTimer.onend, 'function');
    assert.equal(typeof retainedBeforeTimer.onboundary, 'function');

    // Flush the 30ms delayed synth.speak() deterministically
    flushTimeouts(30);
    assert.equal(spoken.length, 1);
    const firstUtter = spoken[0];
    assert.equal(firstUtter, retainedBeforeTimer);
    assert.equal(firstUtter.lang, 'ko-KR');

    // Capture chunk-1 handler before completion to verify stale callbacks cannot skip chunk 2
    const capturedFirstOnEnd = firstUtter.onend;

    // Start + boundary + mouth sampling drive open mouth for Korean speech
    firstUtter.onstart();
    assert.equal(engine.getSnapshot().status, 'speaking');
    firstUtter.onboundary({ charIndex: 0 });
    const mouth = { open: 0, form: 0, funnel: 0, pucker: 0 };
    assert.equal(engine.sampleMouth(mouth, 0.05), true);
    assert.ok(mouth.open > 0.1, `expected Korean speech to open mouth, got open=${mouth.open}`);

    // Finishing chunk 1 detaches chunk 1 handlers and retains chunk 2
    firstUtter.onend();
    assert.equal(firstUtter.onstart, null);
    assert.equal(firstUtter.onboundary, null);
    assert.equal(firstUtter.onend, null);
    assert.equal(firstUtter.onerror, null);

    flushTimeouts(30);
    assert.equal(spoken.length, 2);
    const secondUtter = spoken[1];
    assert.ok(
      Object.values(engine).includes(secondUtter),
      'expected SpeechEngine to retain second chunk utterance'
    );

    // Late/replayed chunk-1 onend must be ignored while chunk 2 is active
    capturedFirstOnEnd();
    assert.ok(
      Object.values(engine).includes(secondUtter),
      'stale chunk-1 callback must not advance or release chunk 2'
    );

    // Finishing final chunk releases strong reference and returns to idle
    speechSynthesis.speaking = false;
    secondUtter.onend();
    assert.equal(secondUtter.onend, null);
    assert.equal(
      Object.values(engine).some((v) => v instanceof window.SpeechSynthesisUtterance),
      false
    );
    assert.equal(engine.getSnapshot().status, 'idle');

    // NFD Korean and compatibility Jamo both select ko-KR
    await engine.speak('ㅠㅠ');
    flushTimeouts(30);
    assert.equal(spoken[2].lang, 'ko-KR');
    engine.stop();

    await engine.speak('안녕하세요'.normalize('NFD'));
    flushTimeouts(30);
    assert.equal(spoken[3].lang, 'ko-KR');
    engine.stop();
  });
});

test('SpeechEngine stop() before 30ms delay cancels pending synth.speak() timer and detaches utterance handlers', async () => {
  await withMockBrowserSpeech(async ({ spoken, flushTimeouts, getPendingTimeouts, getClearedTimeoutIds }) => {
    const engine = new SpeechEngine();
    engine.updateSettings({ engine: 'browser' });

    await engine.speak('ゆよを');
    const retained = Object.values(engine).find((v) => v instanceof window.SpeechSynthesisUtterance);
    assert.ok(retained);

    engine.stop();
    assert.equal(retained.onstart, null);
    assert.equal(retained.onboundary, null);
    assert.equal(retained.onend, null);
    assert.equal(retained.onerror, null);
    assert.equal(
      Object.values(engine).some((v) => v instanceof window.SpeechSynthesisUtterance),
      false
    );
    assert.ok(getClearedTimeoutIds().length >= 2, 'expected both startTimer and speakTimer to be cleared');
    assert.deepEqual(getPendingTimeouts(), [], 'expected no dangling timeouts after stop()');

    // Flushing timers must not invoke synth.speak after stop()
    flushTimeouts(100);
    assert.equal(spoken.length, 0);
    assert.equal(engine.getSnapshot().status, 'idle');
  });
});

test('SpeechEngine releases activeUtterance and detaches handlers on speechSynthesis error, canceled, and synchronous speak throw', async () => {
  await withMockBrowserSpeech(async ({ spoken, flushTimeouts }) => {
    const engine = new SpeechEngine();
    engine.updateSettings({ engine: 'browser' });

    await engine.speak('Hello world');
    flushTimeouts(30);
    assert.equal(spoken.length, 1);
    const utter1 = spoken[0];

    utter1.onerror({ error: 'synthesis-failed' });
    assert.equal(utter1.onerror, null);
    assert.equal(utter1.onend, null);
    assert.equal(
      Object.values(engine).some((v) => v instanceof window.SpeechSynthesisUtterance),
      false
    );
    assert.equal(engine.getSnapshot().status, 'error');

    // Canceled error transitions cleanly back to idle and releases activeUtterance
    await engine.speak('Second try');
    flushTimeouts(30);
    const utter2 = spoken[1];
    utter2.onerror({ error: 'canceled' });
    assert.equal(utter2.onerror, null);
    assert.equal(
      Object.values(engine).some((v) => v instanceof window.SpeechSynthesisUtterance),
      false
    );
    assert.equal(engine.getSnapshot().status, 'idle');
  });

  // Synchronous throw inside synth.speak() also releases activeUtterance and sets error state
  await withMockBrowserSpeech(
    async ({ flushTimeouts }) => {
      const engine = new SpeechEngine();
      engine.updateSettings({ engine: 'browser' });

      await engine.speak('Throw test');
      const retained = Object.values(engine).find(
        (v) => v instanceof window.SpeechSynthesisUtterance
      );
      assert.ok(retained);

      flushTimeouts(30);
      assert.equal(retained.onend, null);
      assert.equal(retained.onerror, null);
      assert.equal(
        Object.values(engine).some((v) => v instanceof window.SpeechSynthesisUtterance),
        false
      );
      assert.equal(engine.getSnapshot().status, 'error');
    },
    {
      onSpeak() {
        throw new Error('speech engine busy');
      },
    }
  );
});
