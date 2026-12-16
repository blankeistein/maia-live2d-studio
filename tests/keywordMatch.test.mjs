import assert from 'node:assert/strict';
import test from 'node:test';
import {
  matchesKeywordQuery,
  parseKeywordTokens,
} from '../src/characters/keywordMatch.ts';

test('matchesKeywordQuery prevents Latin/ASCII and Cyrillic substring false triggers via per-edge non-CJK word boundaries', () => {
  assert.equal(matchesKeywordQuery('I am a streamer today', ['ame']), false);
  assert.equal(matchesKeywordQuery('let us play a game', ['ame']), false);
  assert.equal(matchesKeywordQuery('check the camera feed', ['ame']), false);
  assert.equal(matchesKeywordQuery('staying alive on stream', ['live']), false);
  assert.equal(matchesKeywordQuery('pick a category', ['cat']), false);
  assert.equal(matchesKeywordQuery('super_ame_mode', ['ame']), false);
  assert.equal(matchesKeywordQuery('милый котик', ['кот']), false);
  assert.equal(matchesKeywordQuery('милый кот!', ['кот']), true);
});

test('matchesKeywordQuery matches unspaced CJK+Latin/digit and symbolic-edge speech transcripts', () => {
  assert.equal(matchesKeywordQuery('切换到Ame', ['ame']), true);
  assert.equal(matchesKeywordQuery('Ameちゃん', ['ame']), true);
  assert.equal(matchesKeywordQuery('来个wink吧', ['wink']), true);
  assert.equal(matchesKeywordQuery('我喜欢AI娘直播', ['AI娘']), true);
  assert.equal(matchesKeywordQuery('这是2.5D模型', ['2.5D']), true);
  assert.equal(matchesKeywordQuery('看看v2版本', ['v2']), true);
  assert.equal(matchesKeywordQuery('学习C++代码', ['c++']), true);
  assert.equal(matchesKeywordQuery('천사가 왔어', ['천사']), true);
  assert.equal(matchesKeywordQuery('윙크해줘', ['윙크']), true);
  assert.equal(matchesKeywordQuery('Ame로 변신', ['ame']), true);
});

test('matchesKeywordQuery matches standalone Latin/ASCII tokens case-insensitively and after NFKC normalization', () => {
  assert.equal(matchesKeywordQuery('hello ame!', ['ame']), true);
  assert.equal(matchesKeywordQuery('Switch to AME now', ['ame']), true);
  assert.equal(matchesKeywordQuery('ＡＭＥ please', ['ame']), true);
  assert.equal(matchesKeywordQuery('go LIVE right now', ['live']), true);
  assert.equal(matchesKeywordQuery('a cute cat.', ['cat']), true);
  assert.equal(matchesKeywordQuery('give me a peace sign', ['wink', 'peace']), true);
});

test('matchesKeywordQuery matches CJK/Kana substrings only when token length >= 2', () => {
  assert.equal(matchesKeywordQuery('我要哭了', ['哭', '泪']), false);
  assert.equal(matchesKeywordQuery('ぴえん哭哭好委屈', ['ぴえん', '哭哭']), true);
  assert.equal(matchesKeywordQuery('现在配信開始吧', ['配信開始', '配信开始']), true);
  assert.equal(matchesKeywordQuery('配信終了おつかれさま', ['配信終了']), true);
  assert.equal(matchesKeywordQuery('', ['配信開始']), false);
  assert.equal(matchesKeywordQuery('hello', []), false);
});

test('parseKeywordTokens normalizes both whitespace-delimited strings and string arrays', () => {
  assert.deepEqual(parseKeywordTokens('  wink  剪刀手\tpeace  '), ['wink', '剪刀手', 'peace']);
  assert.deepEqual(parseKeywordTokens(['光环', '天使 halo', '']), ['光环', '天使', 'halo']);
  assert.deepEqual(parseKeywordTokens(undefined), []);
});
