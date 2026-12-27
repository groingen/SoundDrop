import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveQualities, watchFormats } from '../extension/api/youtube-core.js';

const watchChoices = (response, id) => resolveQualities(watchFormats(response, id));
const id = '12345678901';
const track = {
  url: 'https://test.googlevideo.com/v',
  mimeType: 'video/mp4',
  height: 720,
  contentLength: '120',
  audioQuality: 'medium',
};
const response = {
  videoDetails: { videoId: id },
  playabilityStatus: { status: 'OK' },
  streamingData: { formats: [track] },
};
test('verified public watch page exposes its own direct formats', async (t) => {
  assert.equal((await watchChoices(response, id))[0].bytes, 120);
  assert.deepEqual(await watchChoices(response, 'another-id'), []);
  assert.deepEqual(
    await watchChoices({ ...response, playabilityStatus: { status: 'LOGIN_REQUIRED' } }, id),
    [],
  );
});
test('ignore protected and unrelated media', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  for (const change of [
    { drmFamilies: ['protected'] },
    { url: 'https://example.com/v' },
    { url: null },
    { contentLength: 0 },
  ])
    assert.deepEqual(
      await watchChoices(
        { ...response, streamingData: { formats: [{ ...track, ...change }] } },
        id,
      ),
      [],
    );
});
