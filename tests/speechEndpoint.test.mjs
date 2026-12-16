import test from 'node:test';
import assert from 'node:assert/strict';
import { speechEndpoint, speechEndpointChanged } from '../src/engine/speechEndpoint.ts';

test('speech endpoint accepts service roots, complete URLs and local providers', () => {
  const expected = 'https://speech.example/v1/audio/speech?model=1';
  assert.equal(speechEndpoint(' https://speech.example/v1/?model=1 '), expected);
  assert.equal(speechEndpoint(expected), expected);
  assert.equal(speechEndpoint('http://localhost:9200/'), 'http://localhost:9200/audio/speech');
  for (const invalid of ['', '/v1', 'file:///speech', 'https://user:pass@host/v1', 'https://host/#profile']) {
    assert.equal(speechEndpoint(invalid), null);
  }
});

test('changing the speech destination invalidates the old credential, equivalent URLs keep it', () => {
  const root = 'https://voice.example/v1';
  assert.equal(speechEndpointChanged(root, root + '/audio/speech/'), false);
  assert.equal(speechEndpointChanged(root, 'https://other.example/v1'), true);
  assert.equal(speechEndpointChanged(root, root + '/custom'), true);
  assert.equal(speechEndpointChanged(root, ''), true);
});
