// Offline tests for the optional Apify fallback. Run after `npm run build`: npm test
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { withApifyFallback, TranscriptUnavailableError } from '../dist/services/apify-fallback.js';

const BLOCKED = new Error('[YoutubeTranscript] 🚨 Transcript is disabled on this video (jNQXAC9IVRw)');
const OK = {
  status: 'ok', videoId: 'jNQXAC9IVRw', language: 'en',
  segments: [{ start: 1.2, end: 3.36, text: 'All right, so here we are' }, { start: 3.36, end: 5.0, text: 'in front of the elephants' }],
};

function fakeFetch(body, status = 200) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return { ok: status < 400, status, json: async () => body };
  };
  f.calls = calls;
  return f;
}

beforeEach(() => { delete process.env.APIFY_TOKEN; });

test('without APIFY_TOKEN the original error is thrown and Apify is never called', async () => {
  const f = fakeFetch([OK]);
  await assert.rejects(withApifyFallback('jNQXAC9IVRw', 'en', async () => { throw BLOCKED; }, f), BLOCKED);
  assert.equal(f.calls.length, 0);
});

test('a direct fetch that works never touches Apify', async () => {
  process.env.APIFY_TOKEN = 'apify-token';
  const f = fakeFetch([OK]);
  const lines = [{ text: 'hi', offset: 0, duration: 1000 }];
  assert.deepEqual(await withApifyFallback('jNQXAC9IVRw', 'en', async () => lines, f), lines);
  assert.equal(f.calls.length, 0);
});

test('a refused request is retried once through Apify, in ms like youtube-transcript', async () => {
  process.env.APIFY_TOKEN = 'apify-token';
  const f = fakeFetch([OK]);
  const lines = await withApifyFallback('jNQXAC9IVRw', 'en', async () => { throw BLOCKED; }, f);
  assert.deepEqual(lines, [
    { text: 'All right, so here we are', offset: 1200, duration: 2160, lang: 'en' },
    { text: 'in front of the elephants', offset: 3360, duration: 1640, lang: 'en' },
  ]);
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].url, /stonebridgeapi~youtube-transcript-api\/run-sync-get-dataset-items/);
  assert.equal(f.calls[0].init.headers.Authorization, 'Bearer apify-token');
  assert.deepEqual(f.calls[0].body.videos, ['jNQXAC9IVRw']);
  assert.equal(f.calls[0].body.language, 'en');
  assert.equal(f.calls[0].body.fallbackToDefault, false);
});

test('a missing language is not retried', async () => {
  process.env.APIFY_TOKEN = 'apify-token';
  const f = fakeFetch([OK]);
  const missing = new Error('[YoutubeTranscript] 🚨 No transcripts are available in fr this video (jNQXAC9IVRw). Available languages: en');
  await assert.rejects(withApifyFallback('jNQXAC9IVRw', 'fr', async () => { throw missing; }, f), missing);
  assert.equal(f.calls.length, 0);
});

test('when Apify finds no captions, the error says so', async () => {
  process.env.APIFY_TOKEN = 'apify-token';
  const f = fakeFetch([{ status: 'no_transcript', videoId: 'aaaaaaaaaaa' }]);
  await assert.rejects(withApifyFallback('aaaaaaaaaaa', 'en', async () => { throw BLOCKED; }, f),
    (e) => e instanceof TranscriptUnavailableError && /no captions/.test(e.message));
});

test('when Apify finds another language, the error names it', async () => {
  process.env.APIFY_TOKEN = 'apify-token';
  const f = fakeFetch([{ status: 'no_transcript', videoId: 'jNQXAC9IVRw', availableDefaultLanguage: 'de' }]);
  await assert.rejects(withApifyFallback('jNQXAC9IVRw', 'ja', async () => { throw BLOCKED; }, f), /default transcript is in de/);
});

test('if the fallback fails for any other reason, the original error is thrown', async () => {
  process.env.APIFY_TOKEN = 'apify-token';
  for (const f of [fakeFetch({ error: { message: 'invalid token' } }, 401), fakeFetch([]), fakeFetch([{ status: 'error', error: 'x' }])]) {
    await assert.rejects(withApifyFallback('jNQXAC9IVRw', 'en', async () => { throw BLOCKED; }, f), BLOCKED);
  }
  const broken = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(withApifyFallback('jNQXAC9IVRw', 'en', async () => { throw BLOCKED; }, broken), BLOCKED);
});
